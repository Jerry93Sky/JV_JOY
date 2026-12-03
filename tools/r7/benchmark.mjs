import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { monitorEventLoopDelay, performance, PerformanceObserver } from 'node:perf_hooks'
import os from 'node:os'

const root = new URL('../..', import.meta.url)
const backendRequire = createRequire(new URL('apps/backend/package.json', root))
const { calculateJVOrder } = backendRequire('@bms/shared/jv')
const { calculateJvPreview, getJvUiFormConfig } = backendRequire('./dist/apps/backend/src/domain/jv/jvCalculationService')
const { createResultDto } = backendRequire('./dist/apps/backend/src/domain/jv/jvResultDto')
const config = JSON.parse(readFileSync(new URL('r71.env.local', root), 'utf8'))
assert.equal(config.API_PORT, 3371)
assert.equal(config.DB, 'jv_r71')
assert.equal(config.DB_PORT, 55471)
assert.equal(process.env.R71_BENCH_PORT, '3373', 'Run with tools/r7/run-benchmark.mjs.')
const host = 'http://127.0.0.1:3373'
const output = process.argv[2]
assert.ok(output, 'Specify an output JSON path outside the repository.')
const databaseStats = () => {
  const values = execFileSync('docker', ['--context', 'desktop-linux', 'exec', 'jv-r71-source',
    'psql', '-XAtq', '-U', 'r71test', '-d', 'jv_r71', '-c',
    'SELECT numbackends,xact_commit,xact_rollback,blks_read,blks_hit FROM pg_stat_database WHERE datname=current_database()'],
    { encoding:'utf8' }).trim().split('|').map(Number)
  return Object.fromEntries(['connections','commits','rollbacks','blocksRead','blocksHit'].map((key,i) => [key, values[i]]))
}
async function request(path, { method = 'GET', body, token, signal, key } = {}) {
  const started = performance.now()
  try {
    const response = await fetch(host + path, {
      method, signal: signal ?? AbortSignal.timeout(10_000),
      headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body ? { 'content-type': 'application/json' } : {}),
        ...(key ? { 'idempotency-key': key } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    const content = await response.text()
    return { status: response.status, ms: performance.now() - started, data: content ? JSON.parse(content) : null,
      bytes: Buffer.byteLength(content) }
  } catch (error) {
    if (['TimeoutError','AbortError'].includes(error.name)) return { status: error.name, ms: performance.now() - started, bytes: 0 }
    throw new Error('R7.1 local benchmark request failed', { cause: error })
  }
}
async function login(username, password) {
  const result = await request('/api/auth/login', { method:'POST', body:{login:username,password} })
  assert.equal(result.status, 200)
  return result.data
}
const owner = await login('admin', config.ADMIN_INITIAL_PASSWORD)
const profile = getJvUiFormConfig('COMPLETATION')
const base = {
  profile:'COMPLETATION', uiSchemaVersion:profile.schemaVersion, rulesVersion:profile.rulesVersion,
  positions:profile.verifiedGlassOffExample.map((p,i) => ({...p,id:'bench-'+i})),
}
const small = { ...base, positions: [base.positions[0]] }
const retail = getJvUiFormConfig('RETAIL')
const manifests = JSON.parse(readFileSync(new URL('docs/jv/fixtures/unified-order-all-seven-inputs.json', root), 'utf8'))
const retailFixture = manifests.scenarios.find(s => s.profile === 'RETAIL')
const retailOrder = {
  profile:'RETAIL', rulesVersion:retail.rulesVersion,
  positions:retailFixture.engineInput.positions.map(({id,slot,family,quantity,calculation:source}) => {
    const calculation = structuredClone(source)
    if (family === 'LINE') {
      delete calculation.priceSnapshot
      delete calculation.glassSnapshot
      delete calculation.paintSnapshot
    } else if (family === 'FRONT') delete calculation.commercial.snapshot
    else delete calculation.snapshot
    return { id, slot, family, quantity, calculation }
  }),
}
const preview = (body, token = owner.token, signal) =>
  request('/api/jv/orders/calculate-preview-v1', { method:'POST', body, token, signal })
const users = [owner]
for (let i=0; i<3; i++) {
  const loginName = 'r71-bench-' + randomUUID()
  const password = randomUUID()
  const created = await request('/api/users', { method:'POST', token:owner.token,
    body:{login:loginName,password,firstName:'Synthetic',lastName:'R71',role:'ADMIN'} })
  assert.equal(created.status, 201)
  users.push(await login(loginName, password))
}

function percentiles(values) {
  if (!values.length) return null
  const sorted = values.slice().sort((a,b) => a-b)
  return Object.fromEntries([.50,.95,.99].map(value =>
    ['p'+Math.round(value*100), +sorted[Math.ceil(value*sorted.length)-1].toFixed(2)]))
}
const warm = await Promise.all([preview(base),preview(small),preview(retailOrder)])
assert.ok(warm.every(x=>x.status === 200 && x.data.status === 'COMPLETE'))
const signatures = warm.map(x=>JSON.stringify(x.data.calculation.totalSalePrice))
const localTimings = {engine:[],preview:[],projection:[],stringify:[]}
for (const fixture of manifests.scenarios.slice(0,4)) {
  for (let i=0; i<10; i++) {
    const engine = performance.now()
    const result = calculateJVOrder(fixture.engineInput)
    assert.equal(result.status,'COMPLETE')
    localTimings.engine.push(performance.now()-engine)
    const start = performance.now()
    const raw = calculateJvPreview(base)
    const projection = performance.now()
    const formatted = createResultDto(raw)
    const json = performance.now()
    JSON.stringify(formatted)
    localTimings.preview.push(projection-start)
    localTimings.projection.push(json-projection)
    localTimings.stringify.push(performance.now()-json)
  }
}

const cases = []
async function sample(name, count, parallel, operation) {
  const statuses = {}
  const samples = []
  const cpu = process.cpuUsage()
  const memory = process.memoryUsage()
  let gc = 0
  let gcMs = 0
  const observer = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) { gc++; gcMs += entry.duration }
  })
  observer.observe({entryTypes:['gc']})
  const lag = monitorEventLoopDelay({resolution:10})
  lag.enable()
  await new Promise(resolve=>setTimeout(resolve,20))
  const start = performance.now()
  let next = 0
  let unexpected = 0
  let responseBytes = 0
  await Promise.all(Array.from({length:parallel}, async (_, slot) => {
    while (next<count) {
      const current = next++
      const result = await operation(current, users[slot % users.length])
      samples.push(result.ms)
      responseBytes += result.bytes
      statuses[result.status] = (statuses[result.status] ?? 0) + 1
      if (!result.expected) unexpected++
    }
  }))
  const elapsed = performance.now()-start
  await new Promise(resolve=>setTimeout(resolve,20))
  lag.disable()
  observer.disconnect()
  cases.push({name, count, parallel, elapsedMs:+elapsed.toFixed(2), opsPerSecond:+(count*1000/elapsed).toFixed(2),
    statuses, unexpected, bytes:responseBytes, latencyMs:percentiles(samples),
    clientCpuMs:Object.fromEntries(Object.entries(process.cpuUsage(cpu)).map(([k,v])=>[k,v/1000])),
    clientRssDelta:process.memoryUsage().rss-memory.rss, clientGc:{ count:gc, ms:gcMs },
    clientLoopP99Ms:+(lag.percentile(99)/1e6).toFixed(2), clientLoopMaxMs:+(lag.max/1e6).toFixed(2)})
}

function withExpected(result, expected) { return {...result, expected} }
function checkPreview(result, expected) {
  return withExpected(result, result.status===200 && result.data.status==='COMPLETE'
    && JSON.stringify(result.data.calculation.totalSalePrice)===expected)
}
function draft(dealId) {
  return { ...base, dealId, positions:base.positions.map(({calculation,...p}) => ({...p,inputs:calculation})) }
}
const before = databaseStats()
await sample('A ordinary',24,4,async (i,user) => {
  const requestId = randomUUID()
  const contact = await request('/api/contacts',{method:'POST',token:user.token,
    body:{firstName:'Synthetic',lastName:'R71 benchmark',phone:'r71-'+requestId}})
  if (contact.status!==201) return withExpected(contact,false)
  const deal = await request('/api/deals',{method:'POST',token:user.token,
    body:{contactId:contact.data.id,assigneeId:user.user.id,direction:'PRIVATE'}})
  if (deal.status!==201) return withExpected(deal,false)
  const order = await request('/api/jv/orders',{method:'POST',token:user.token,key:requestId,body:draft(deal.data.id)})
  return withExpected({...order,ms:contact.ms+deal.ms+order.ms},order.status===201)
})
for (const parallel of [1,2,4,8]) {
  await sample('B calculations',96,parallel,async (i,user) => {
    const index = i%3
    return checkPreview(await preview([base,small,retailOrder][index],user.token),signatures[index])
  })
}
const orders = await request('/api/jv/orders', {token:owner.token})
const existing = orders.data[0]
const template = await request('/api/jv/orders/'+existing.id,{token:owner.token})
const update = {version:template.data.version,draft:template.data.draft}
const issuedDeal = (await request('/api/jv/orders', {token:owner.token})).data.find(x=>x.version>=5)
const captures = issuedDeal ? (await request('/api/jv/orders/'+issuedDeal.id+'/calculation-snapshots',{token:owner.token})).data : []
const snapshot = captures?.length ? (await request('/api/jv/orders/'+issuedDeal.id+'/calculation-snapshots/'+captures[0].id,{token:owner.token})).data : null
assert.ok(snapshot?.input?.dealId, 'Run the browser document workflow first to seed the isolated commercial data.')
await sample('C mixed',120,4,async (i,user) => {
  const {token}=user
  if (i%6===0) return checkPreview(await preview(base,token),signatures[0])
  if (i%6===1) {
    const calculation = await preview(small,token)
    const trace = await request('/api/jv/orders/results/'+calculation.data.traceHandle+'/trace?limit=20',{token})
    return withExpected({...trace,ms:calculation.ms+trace.ms},trace.status===200)
  }
  if (i%6===2) {
    const save = await request('/api/jv/orders/'+existing.id,{method:'PUT',token,body:update})
    return withExpected(save, save.status===200 && save.data.version===update.version)
  }
  const route = ['/api/jv/orders/form-config?profile=RETAIL','/api/jv/orders/'+existing.id+'/revisions',
    '/api/jv/deals/'+snapshot.input.dealId+'/issued-proposals'][i%6-3]
  const read = await request(route,{token:i%6===5 ? owner.token : token})
  return withExpected(read,read.status===200)
})
await sample('D invalid/boundary/abort',48,4,async (i,user) => {
  const mode=i%3
  const body=structuredClone(small)
  body.positions[0].quantity = mode===0 ? '1000000' : '999999'
  const response=await preview(body,user.token,mode===2 ? AbortSignal.timeout(1) : undefined)
  return withExpected(response,mode===0 ? [400,422].includes(response.status)
    : mode===2 ? [200,'TimeoutError','AbortError'].includes(response.status) : response.status===200)
})
for (let window=0; window<3; window++) {
  await sample('E endurance window '+(window+1),180,4,async (i,user) =>
    checkPreview(await preview(i%2 ? base : retailOrder,user.token),signatures[i%2 ? 0 : 2]))
}

const report = {
  commit:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),
  node:process.version, postgres:execFileSync('docker',['--context','desktop-linux','exec','jv-r71-source',
    'postgres','--version'],{encoding:'utf8'}).trim(),
  os:os.platform(), arch:os.arch(), cpu:os.cpus()[0].model, logical:os.availableParallelism(), ramBytes:os.totalmem(),
  users:users.length, warmedResponseBytes:warm.map(x=>x.bytes),
  localPhaseMs:Object.fromEntries(Object.entries(localTimings).map(([k,v])=>[k,percentiles(v)])),
  before, after:databaseStats(), cases,
}
writeFileSync(output,JSON.stringify(report,null,2)+'\n')
console.log(JSON.stringify(report))
if (cases.some(c=>c.unexpected>0)) process.exitCode = 1
