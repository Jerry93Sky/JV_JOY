import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'

const [origin, configPath, stage, receiptPath] = process.argv.slice(2)
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? '') || !configPath || !['create','verify','load'].includes(stage) || !receiptPath) {
  throw new Error('Usage: smoke.mjs LOOPBACK_URL TESTER_ENV create|verify|load OUTPUT')
}
const settings = Object.fromEntries((await readFile(configPath,'utf8')).trim().split(/\r?\n/).map(line=>line.split('=')))
assert.match(settings.PROJECT,/^jv-tester-[0-9a-f]{16}$/)
assert.equal(Number(settings.JV_TESTER_PORT),Number(new URL(origin).port))
const metrics = []
let token
async function request(path, {method='GET', body, expect=200, name, auth=true}={}) {
  const started = performance.now()
  const response = await fetch(origin+path, {method, signal:AbortSignal.timeout(30000), headers:{
    ...(auth && token ? {authorization:`Bearer ${token}`} : {}), ...(body ? {'content-type':'application/json'} : {}),
  }, ...(body ? {body:JSON.stringify(body)} : {})})
  const raw = await response.text()
  if (name) metrics.push({name,ms:performance.now()-started,status:response.status,bytes:Buffer.byteLength(raw)})
  const data = response.headers.get('content-type')?.includes('application/json') ? JSON.parse(raw) : raw
  assert.equal(response.status, expect, `${method} ${path} ${data?.error?.code ?? ''}`)
  return data
}
await request('/health/ready')
assert.match(await request('/jv/orders/new'), /<div id="root">/)
await request('/api/jv/orders/form-config?profile=RETAIL',{expect:401,auth:false})
await request('/uploads/missing-test-attachment.pdf',{expect:401,auth:false})
const actor = await request('/api/auth/login',{method:'POST',body:{login:'admin',password:settings.JV_TESTER_ADMIN_PASSWORD},name:'login'})
token = actor.token
assert.equal(actor.user.role,'OWNER')
const config = await request('/api/jv/orders/form-config?profile=RETAIL',{name:'config'})
function makeDraft(all) {
  const families = all ? config.frontDoorProfile.slots : ['LINE']
  return {profile:'RETAIL',uiSchemaVersion:config.schemaVersion,rulesVersion:config.rulesVersion,priceSnapshotVersion:config.priceSnapshotVersion,
    positions:families.map((family, i) => ({id:randomUUID(),family,slot:i+1,quantity:'1',
      inputs:family==='FRONT' ? config.frontDoorProfile.defaults : config.families[family],
      ...(family==='FRONT'?{configurationId:config.frontDoorProfile.id}:{})}))}
}
async function calculate(draft, name='preview') {
  const body = {...draft,positions:draft.positions.map(({inputs,...position})=>({...position,calculation:inputs}))}
  return request('/api/jv/orders/calculate-preview-v1',{method:'POST',body,name})
}
if (stage === 'verify') {
  const receipt = JSON.parse(await readFile(receiptPath,'utf8'))
  const order = await request(`/api/jv/orders/${receipt.id}`)
  assert.equal(order.version,2)
  assert.equal(order.draft.positions[0].quantity,'2')
  const revisions = await request(`/api/jv/orders/${receipt.id}/revisions`)
  assert.deepEqual(revisions.map(item=>item.version),[2,1])
  console.log('Persisted order and both revisions verified')
} else if (stage === 'create') {
  const draft = makeDraft(true)
  const preview = await calculate(draft)
  assert.equal(preview.status,'COMPLETE')
  assert.equal(preview.calculation.positions.length,7)
  assert.ok(preview.calculation.totalSalePrice?.numerator)
  assert.ok(preview.calculation.bom.length)
  const trace = await request(`/api/jv/orders/results/${preview.traceHandle}/trace?limit=1`,{name:'trace'})
  assert.ok(Object.values(trace).some(value=>Array.isArray(value)&&value.length===1))
  const limited = await request('/api/jv/orders/form-config?profile=COMPLETATION')
  const incomplete = {profile:'COMPLETATION',uiSchemaVersion:limited.schemaVersion,rulesVersion:limited.rulesVersion,
    priceSnapshotVersion:limited.priceSnapshotVersion,
    positions:[{id:randomUUID(),slot:1,family:'FRONT',quantity:'1',inputs:limited.families.FRONT}]}
  const partial = await calculate(incomplete)
  assert.equal(partial.status,'PARTIAL')
  assert.equal(partial.calculation.totalSalePrice,undefined)
  const saved = await request('/api/jv/orders',{method:'POST',body:draft,expect:201,name:'save'})
  const changed = structuredClone(draft)
  changed.positions[0].quantity = '2'
  const next = await request(`/api/jv/orders/${saved.id}`,{method:'PUT',body:{version:1,draft:changed},name:'update'})
  assert.equal(next.version,2)
  await request(`/api/jv/orders/${saved.id}`,{method:'PUT',body:{version:1,draft:changed},expect:409})
  await writeFile(receiptPath,JSON.stringify({id:saved.id,price:preview.calculation.totalSalePrice,metrics},null,2))
  console.log('Docker authentication, COMPLETE, PARTIAL, BOM, trace, save and 409 verified')
} else {
  const results = []
  const quantile = (list,p) => list.slice().sort((a,b)=>a-b)[Math.ceil(list.length*p)-1]
  for (const concurrency of [1,2,5,10,20]) {
    const from = metrics.length
    const started = performance.now()
    await Promise.all(Array.from({length:concurrency},async () => {
      await request('/api/contacts',{name:'contacts'})
      await request('/api/deals',{name:'deals'})
      const draft = makeDraft(true)
      assert.equal((await calculate(draft,'allSeven')).status,'COMPLETE')
      const order = await request('/api/jv/orders',{method:'POST',body:draft,expect:201,name:'save'})
      await request(`/api/jv/orders/${order.id}/revisions`,{name:'history'})
    }))
    const elapsed = performance.now()-started
    const rows = metrics.slice(from)
    const byOperation = Object.fromEntries([...new Set(rows.map(r=>r.name))].map(name=>{
      const same = rows.filter(r=>r.name===name)
      const times = same.map(r=>r.ms)
      return [name,{p50:quantile(times,.5),p95:quantile(times,.95),p99:quantile(times,.99),bytes:same.map(r=>r.bytes)}]
    }))
    results.push({concurrency,elapsedMs:elapsed,requests:rows.length,rps:rows.length*1000/elapsed,byOperation})
  }
  await writeFile(receiptPath,JSON.stringify({singleOwnerIdentity:true,profile:'RETAIL',results},null,2)+'\n')
  console.log('Isolated mixed HTTP load passed at 1/2/5/10/20 concurrent sessions')
}
