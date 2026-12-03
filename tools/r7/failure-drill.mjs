import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'

const root = new URL('../..', import.meta.url)
const config = JSON.parse(readFileSync(new URL('r71.env.local', root), 'utf8'))
assert.equal(config.DB, 'jv_r71')
assert.equal(config.DB_PORT, 55471)
const container = 'jv-r71-source'
const dockerArgs = ['--context','desktop-linux']
function docker(...args) {
  return execFileSync('docker', [...dockerArgs,...args], {encoding:'utf8',timeout:60_000}).trim()
}
assert.ok(docker('context','inspect','desktop-linux','--format','{{.Endpoints.docker.Host}}').startsWith('npipe://'))
assert.equal(docker('inspect','--format','{{index .Config.Labels "com.jvjoy.environment"}}|{{index .Config.Labels "com.jvjoy.database-role"}}|{{range .Mounts}}{{.Name}}{{end}}',container),
  'r71|source|jv-r71-source-data')
assert.equal(docker('port',container,'5432'),'127.0.0.1:55471')
const address = 'http://127.0.0.1:3372'
const password = config.ADMIN_INITIAL_PASSWORD
let app
let lock
let dbStopped = false
let token

async function request(path, method='GET', body, extra={}) {
  const response = await fetch(address+path, {method, signal:AbortSignal.timeout(10_000),
    headers:{...(token?{authorization:'Bearer '+token}:{}),...(body?{'content-type':'application/json'}:{}),...extra},
    body:body?JSON.stringify(body):undefined})
  return { status:response.status, data:await response.json() }
}
async function waitReady() {
  for (let i=0;i<60;i++) {
    if (app.exitCode!==null) throw new Error('R7.1 probe backend exited while starting.')
    try { if ((await request('/health/ready')).status===200) return } catch {}
    await wait(250)
  }
  throw new Error('Timed out waiting for isolated R7.1 readiness.')
}
async function backend() {
  app = spawn(process.execPath,['dist/apps/backend/src/index.js'],{
    cwd:fileURLToPath(new URL('apps/backend',root)),windowsHide:true,stdio:'ignore',
    env:{...process.env,BMS_HOST:'127.0.0.1',PORT:'3372',JWT_SECRET:config.JWT_SECRET,
      DATABASE_URL:'postgresql://r71test:'+config.POSTGRES_PASSWORD+'@127.0.0.1:55471/jv_r71?connect_timeout=2&pool_timeout=2'},
  })
  await waitReady()
  const login = await request('/api/auth/login','POST',{login:'admin',password})
  assert.equal(login.status,200)
  token = login.data.token
}
async function stopBackend() {
  if (!app || app.exitCode!==null || app.signalCode!==null) return
  const exit = once(app,'exit')
  app.kill('SIGKILL')
  await exit
}
async function acquireRevisionLock() {
  lock = spawn('docker',[...dockerArgs,'exec','-i',container,'psql','-XAtq','-v','ON_ERROR_STOP=1','-U','r71test','-d','jv_r71'],
    {windowsHide:true,stdio:['pipe','pipe','ignore']})
  lock.stdin.on('error',()=>{})
  const controller=AbortSignal.timeout(5000)
  lock.stdin.write('BEGIN; LOCK TABLE "JvOrderRevision" IN ACCESS EXCLUSIVE MODE; SELECT \'r71_lock_ready\';\n')
  for (;;) {
    const [chunk] = await once(lock.stdout, 'data', {signal:controller})
    if (chunk.toString().includes('r71_lock_ready')) return
  }
}
async function releaseRevisionLock() {
  if (!lock || lock.exitCode!==null || lock.signalCode!==null) return
  const exit = once(lock,'exit')
  lock.stdin.end('ROLLBACK;\n')
  await exit
}
async function waitBlocked() {
  for (let i=0;i<25;i++) {
    const count = docker('exec',container,'psql','-XAtq','-U','r71test','-d','jv_r71','-c',
      "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%INSERT%JvOrderRevision%'")
    if (Number(count)>0) return
    await wait(75)
  }
  throw new Error('No blocked revision insert observed.')
}
async function assertVersion(orderApi, number) {
  const [order, history] = await Promise.all([request(orderApi),request(orderApi+'/revisions')])
  assert.equal(order.status,200)
  assert.equal(history.status,200)
  assert.equal(order.data.version,number)
  assert.deepEqual(history.data.map(r=>r.version),Array.from({length:number},(_,i)=>number-i))
  assert.deepEqual(history.data[0].snapshot,order.data.draft)
  return order.data
}
function startUpdated(orderApi, order, quantity) {
  const draft = structuredClone(order.draft)
  draft.positions[0].quantity = quantity
  return { call:request(orderApi,'PUT',{version:order.version,draft}).catch(error=>({status:error.name})),draft }
}

try {
  await backend()
  const { data:ui } = await request('/api/jv/orders/form-config?profile=COMPLETATION')
  const draft = {profile:'COMPLETATION',uiSchemaVersion:ui.schemaVersion,rulesVersion:ui.rulesVersion,
    positions:[{id:'p1',family:'LINE',slot:1,quantity:'1',inputs:ui.families.LINE}]}
  const key = {'idempotency-key':'r71-fault-'+randomUUID()}
  // Simulate retry after the first response is lost to the caller.
  assert.equal((await request('/api/jv/orders','POST',draft,key)).status,201)
  const repeated = await request('/api/jv/orders','POST',draft,key)
  assert.equal(repeated.status,200)
  const orderApi = '/api/jv/orders/'+repeated.data.id
  let order = await assertVersion(orderApi,1)

  await acquireRevisionLock()
  const interrupted = startUpdated(orderApi,order,'2')
  await waitBlocked()
  await stopBackend()
  assert.notEqual((await interrupted.call).status,200)
  await releaseRevisionLock()
  await backend()
  order = await assertVersion(orderApi,1)
  assert.equal((await request(orderApi,'PUT',{version:1,draft:interrupted.draft})).status,200)
  order = await assertVersion(orderApi,2)
  console.log('PASS killed backend during blocked revision INSERT: transaction rolled back; retry committed exactly once')

  await acquireRevisionLock()
  const outage = startUpdated(orderApi,order,'3')
  await waitBlocked()
  dbStopped = true
  docker('stop','-t','2',container)
  assert.notEqual((await outage.call).status,200)
  assert.equal((await request('/health/live')).status,200)
  assert.equal((await request('/health/ready')).status,503)
  await releaseRevisionLock()
  docker('start',container)
  dbStopped = false
  await waitReady()
  await assertVersion(orderApi,2)
  assert.equal((await request(orderApi,'PUT',{version:2,draft:outage.draft})).status,200)
  await assertVersion(orderApi,3)
  console.log('PASS PostgreSQL outage during blocked revision INSERT: liveness 200, readiness 503, atomic recovery and retry')
} finally {
  await releaseRevisionLock()
  if (dbStopped) docker('start',container)
  await stopBackend()
}
