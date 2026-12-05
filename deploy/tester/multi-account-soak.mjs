import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'
import { setTimeout as sleep } from 'node:timers/promises'

const [origin, configPath, secondsArg, output, concurrencyArg='20', sampleDealId, snapshotView='full'] = process.argv.slice(2)
const seconds = Number(secondsArg)
const concurrency = Number(concurrencyArg)
const host = new URL(origin)
assert.ok(['http:', 'https:'].includes(host.protocol) && host.pathname === '/' && !host.username && !host.password)
assert.match(host.hostname, /^(127\.0\.0\.1|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/)
assert.ok(configPath && output && Number.isSafeInteger(seconds) && seconds >= 10 && seconds <= 3600)
assert.ok([1, 2, 5, 10, 20].includes(concurrency))
assert.ok(!sampleDealId || /^p2-deal-\d+$/.test(sampleDealId))
assert.ok(['full','summary'].includes(snapshotView))
const settings = Object.fromEntries((await readFile(configPath,'utf8')).trim().split(/\r?\n/).map(line=>line.split('=')))
assert.match(settings.PROJECT,/^jv-tester-[0-9a-f]{16}$/)
if (host.protocol==='http:') {
  assert.equal(host.hostname,'127.0.0.1')
  assert.equal(Number(settings.JV_TESTER_PORT),Number(host.port))
}
// Match the origin against a deployment marker, before sending credentials or writes.
const marker = await fetch(new URL('/__jv_tester_acceptance', host),{redirect:'error',signal:AbortSignal.timeout(10000)})
assert.equal(marker.status,200)
assert.equal((await marker.text()).trim(),settings.PROJECT)

const samples = new Map(), byteSamples = new Map(), statuses = {}, failures = []
let phase = 'setup', observedBytes = 0
async function request(actor, name, path, { method='GET', body, expected=200 }={}) {
  const start = performance.now()
  let status = 'NETWORK', bytes = 0
  try {
    const form = body instanceof FormData
    const response = await fetch(new URL(path,host),{method,redirect:'error',signal:AbortSignal.timeout(20000),headers:{
      ...(actor?.token ? {authorization:`Bearer ${actor.token}`} : {}),...(body && !form ? {'content-type':'application/json'} : {}),
    },...(body ? {body:form?body:JSON.stringify(body)} : {})})
    status = response.status
    const raw = await response.text()
    bytes = Buffer.byteLength(raw)
    const data = response.headers.get('content-type')?.includes('application/json') ? JSON.parse(raw) : raw
    assert.ok([expected].flat().includes(status),`${name}: ${status} ${typeof data.error==='object' ? data.error?.code : ''}`)
    return {status,data}
  } finally {
    if (phase === 'load') {
      statuses[status]=(statuses[status]??0)+1
      observedBytes+=bytes
      if (!samples.has(name)) samples.set(name,[])
      if (!byteSamples.has(name)) byteSamples.set(name,[])
      samples.get(name).push(performance.now()-start)
      byteSamples.get(name).push(bytes)
    }
  }
}
const loginSamples = []
const login = async (name,password) => {
  const start = performance.now()
  const result = await request(null,'login','/api/auth/login',{method:'POST',body:{login:name,password}})
  loginSamples.push(performance.now()-start)
  return result.data
}
const owner = await login('admin',settings.JV_TESTER_ADMIN_PASSWORD)
assert.equal(owner.user.role,'OWNER')
const roles = ['ADMIN','ENGINEER','USER','GUEST',...Array(10).fill('ADMIN'),...Array(2).fill('ENGINEER'),...Array(3).fill('USER')]
const runTag = randomBytes(5).toString('hex')
const actors = [owner]
for (const [i,role] of roles.entries()) {
  const name=`acceptance-${runTag}-${i+1}`, password=randomBytes(24).toString('hex')
  const account=(await request(owner,'createActor','/api/users',{method:'POST',expected:201,body:{login:name,password,firstName:'Synthetic',lastName:`Acceptance ${i+1}`,role}})).data
  const actor=await login(name,password)
  assert.equal(actor.user.id,account.id)
  assert.equal(actor.user.role, role)
  actors.push(actor)
}
assert.equal(new Set(actors.map(a=>a.user.id)).size,20)
const activeActors = actors.slice(0,concurrency)
const admins=actors.filter(a=>['OWNER','ADMIN'].includes(a.user.role))
const engineers=actors.filter(a=>a.user.role==='ENGINEER')
const retail=(await request(owner,'config','/api/jv/orders/form-config?profile=RETAIL')).data
const completion=(await request(owner,'config','/api/jv/orders/form-config?profile=COMPLETATION')).data
const readStaff = async actor => {
  const expected=actor.user.role==='GUEST'?403:200
  await request(actor,'contacts','/api/contacts',{expected})
  await request(actor,'deals','/api/deals',{expected})
  if (sampleDealId && expected === 200) {
    const manager = ['OWNER','ADMIN'].includes(actor.user.role)
    await request(actor,manager?'dealDetail':'dealScopeDenied',`/api/deals/${sampleDealId}`,{expected:manager?200:404})
  }
}
function makeDraft(all=true) {
  const cfg = all ? retail : completion
  const families = all ? cfg.frontDoorProfile.slots : ['FRONT']
  return {profile:cfg.profile,uiSchemaVersion:cfg.schemaVersion,rulesVersion:cfg.rulesVersion,priceSnapshotVersion:cfg.priceSnapshotVersion,
    positions:families.map((family,i)=>({id:randomUUID(),family,slot:i+1,quantity:'1',
      inputs:all&&family==='FRONT'?cfg.frontDoorProfile.defaults:cfg.families[family],
      ...(all&&family==='FRONT'?{configurationId:cfg.frontDoorProfile.id}:{})}))}
}
async function preview(actor,draft) {
  const body={...draft,positions:draft.positions.map(({inputs,...p})=>({...p,calculation:inputs}))}
  return (await request(actor,'preview','/api/jv/orders/calculate-preview-v1',{method:'POST',body})).data
}
const draft=makeDraft()
const order=(await request(owner,'createOrder','/api/jv/orders',{method:'POST',body:draft,expected:201})).data
const priceSample=await preview(owner,draft)
assert.equal(priceSample.status,'COMPLETE')
const price=priceSample.calculation.totalSalePrice
assert.ok(price?.numerator)
const partial=await preview(admins[1],makeDraft(false))
assert.equal(partial.status,'PARTIAL')
assert.equal(partial.calculation.totalSalePrice,undefined)
await request(admins[1],'crossActorTrace',`/api/jv/orders/results/${priceSample.traceHandle}/trace`,{expected:404})
await request(engineers[0],'engineerCannotCalculate','/api/jv/orders/form-config?profile=RETAIL',{expected:403})
await request(admins[1],'adminCannotIssue','/api/jv/proposal-issuance',{expected:403})
const changed = structuredClone(draft)
const competing = structuredClone(draft)
changed.positions[0].quantity='2'
competing.positions[0].quantity='3'
const updates=await Promise.all([changed,competing].map((draft,index)=>request(admins[index],'competingUpdate',`/api/jv/orders/${order.id}`,{method:'PUT',body:{version:1,draft},expected:[200,409]})))
assert.deepEqual(updates.map(r=>r.status).sort(),[200,409])
const revisions=(await request(owner,'history',`/api/jv/orders/${order.id}/revisions`)).data
assert.deepEqual(revisions.map(r=>r.version),[2,1])

const company=(await request(owner,'createCompany','/api/companies',{method:'POST',expected:201,body:{name:`Synthetic acceptance ${runTag}`,type:'OOO'}})).data
const attachmentBytes=`Independent synthetic file ${runTag}\n`
const form=new FormData()
form.append('file',new Blob([attachmentBytes],{type:'text/plain'}),'acceptance.txt')
const upload=(await request(owner,'upload',`/api/companies/${company.id}/upload`,{method:'POST',body:form})).data
const file=upload.file.url
assert.match(file,/^\/uploads\/companies\//)
await request(null,'anonymousFile',file,{expected:401})
assert.equal((await request(owner,'download',file)).data,attachmentBytes)

const actorWork = await Promise.all(admins.map(async actor=>{
  const shape=makeDraft()
  const own=(await request(actor,'createOrder','/api/jv/orders',{method:'POST',body:shape,expected:201})).data
  assert.equal(own.authorId,actor.user.id)
  return [actor.user.id,{shape,orderId:own.id,version:1}]
}))
const records=new Map(actorWork)
const roleCounts=Object.groupBy(activeActors,a=>a.user.role)
const began=new Date()
const started=performance.now(), until=started+seconds*1000
let iterations=0
const quantile=(a,p)=>a[Math.max(0,Math.ceil(a.length*p)-1)]
async function report(completed) {
  const duration=(performance.now()-started)/1000
  const n=Object.values(statuses).reduce((a,b)=>a+b,0)
  const byOperation=Object.fromEntries([...samples.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([key,raw])=>{
    const a=raw.slice().sort((x,y)=>x-y)
    const bytes=byteSamples.get(key).slice().sort((x,y)=>x-y)
    return [key,{count:a.length,p50Ms:quantile(a,.5),p95Ms:quantile(a,.95),p99Ms:quantile(a,.99),p95Bytes:quantile(bytes,.95)}]
  }))
  const loginTimes=loginSamples.slice().sort((x,y)=>x-y)
  const value={revision:settings.JV_TESTER_IMAGE.split(':').at(-1),startedUtc:began.toISOString(),requestedSeconds:seconds,durationSeconds:duration,
    completed,uniqueIdentities:activeActors.length,roles:Object.fromEntries(Object.entries(roleCounts).map(([k,v])=>[k,v.length])),iterations,snapshotView,
    statusCounts:statuses,requests:n,requestsPerSecond:n/duration,responseBytes:observedBytes,byOperation,failures,
    loginSetup:{count:loginTimes.length,p50Ms:quantile(loginTimes,.5),p95Ms:quantile(loginTimes,.95),p99Ms:quantile(loginTimes,.99)},
    checked:{traceOwnership:true,optimisticConflict:true,completeAndPartial:true,authenticatedAttachment:true,roleGuards:true},
    restartReceipt:{orderId:order.id,expectedVersion:2}}
  await writeFile(output+'.tmp',JSON.stringify(value,null,2)+'\n')
  await rename(output+'.tmp',output)
  console.log(JSON.stringify({durationSeconds:Math.round(duration),requests:n,statuses,unexpected:failures.length,completed}))
}

phase='load'
let checkpoint=Promise.resolve()
const timer=setInterval(()=>{checkpoint=checkpoint.then(()=>report(false))},60000)
try {
  await Promise.all(activeActors.map(async (actor,i)=>{
    await sleep(i*180)
    let cycle=0
    while (performance.now()<until) {
      try {
        cycle++
        await readStaff(actor)
        const work=records.get(actor.user.id)
        if (work) {
          if (cycle%4!==0) {
            const result=await preview(actor,work.shape)
            assert.deepEqual(result.calculation.totalSalePrice,price)
            if (cycle%4===1) await request(actor,'trace',`/api/jv/orders/results/${result.traceHandle}/trace?limit=20`)
          }
          if (cycle%5===0) {
            // Change the position identifier, leaving the verified door profile and price untouched.
            work.shape.positions[0].id=randomUUID()
            const updated=await request(actor,'save',`/api/jv/orders/${work.orderId}`,{method:'PUT',body:{version:work.version,draft:work.shape}})
            assert.equal(updated.data.version,++work.version)
            await request(actor,'history',`/api/jv/orders/${work.orderId}/revisions`)
          }
          if (cycle%20===0) {
            const view = snapshotView === 'summary' ? '?view=summary' : ''
            const saved=await request(actor,'snapshot',`/api/jv/orders/${work.orderId}/calculation-snapshots${view}`,{method:'POST',body:{version:work.version},expected:201})
            if (snapshotView === 'summary') assert.equal(saved.data.result,undefined)
            await request(actor,'proposalDraft',`/api/jv/orders/${work.orderId}/proposal-drafts`,{method:'POST',body:{snapshotId:saved.data.id},expected:201})
          }
        }
        if (actor.user.role==='ENGINEER'||actor.user.role==='OWNER') await request(actor,'proposalList','/api/jv/proposal-issuance')
        if (actor.user.role==='OWNER'||actor.user.role==='ADMIN'&&i<3) {
          if (cycle%5===0) assert.equal((await request(actor,'download',file)).data,attachmentBytes)
        }
        iterations++
      } catch(error) {
        failures.push({role:actor.user.role,cycle,code:error.code??null,message:error.message.slice(0,160)})
        if (failures.length>=20) return
      }
      await sleep(Math.min(5000+(i%5)*170,Math.max(0,until-performance.now())))
      if (failures.length>=20) return
    }
  }))
} finally {
  clearInterval(timer)
  await checkpoint
  await report(performance.now()>=until && failures.length===0)
}
phase='cleanup'
for (const account of actors.slice(1)) {
  const { data: disabled } = await request(owner,'deactivateActor',`/api/users/${account.user.id}`,{
    method:'PATCH',body:{isActive:false},
  })
  assert.equal(disabled.isActive,false)
}
if (failures.length) process.exitCode=1
