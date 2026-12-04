import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'

const [action, value] = process.argv.slice(2)
if (action !== '--mode') {
  if (!action) throw new Error('Usage: node deploy/tester/benchmark-workers.mjs REPORT')
  const runs = [0,2,4].map(mode=>JSON.parse(execFileSync(process.execPath,
    [fileURLToPath(import.meta.url),'--mode',String(mode)],{encoding:'utf8'})))
  for (const run of runs) assert.deepEqual(run.observations,runs[0].observations)
  await writeFile(action,JSON.stringify({profile:'RETAIL',testIdentity:true,managedPrices:false,
    normalizedResultAndTraceEqual:true,runs:runs.map(({observations,...run})=>run)},null,2)+'\n')
} else {
  const workers = Number(value)
  assert.ok([0,2,4].includes(workers))
  process.env.DATABASE_URL = 'postgresql://unused:unused@127.0.0.1:1/isolated_preview'
  process.env.JWT_SECRET = randomBytes(48).toString('hex')
  process.env.BMS_RATE_PREVIEW = '1000'
  const requireBackend = createRequire(new URL('../../apps/backend/package.json',import.meta.url))
  const compiled = name=>requireBackend('./dist/apps/backend/src/'+name)
  const app = requireBackend('fastify')({logger:false})
  await compiled('plugins').registerPlugins(app,async identity=>identity)
  const { PreviewPool } = compiled('domain/jv/experiments/previewPool')
  const pool = workers ? new PreviewPool(workers) : null
  app.register(compiled('routes/jv').jvRoutes,{prefix:'/api/jv',
    ...(pool ? {executePreview:pool.execute.bind(pool)} : {})})
  const origin = await app.listen({host:'127.0.0.1',port:0})
  const headers = {authorization:`Bearer ${app.jwt.sign({id:'lab-only',role:'OWNER'})}`,'content-type':'application/json'}
  const config = await (await fetch(origin+'/api/jv/orders/form-config?profile=RETAIL',{headers})).json()
  const body = JSON.stringify({orderId:'worker-lab',profile:'RETAIL',rulesVersion:config.rulesVersion,uiSchemaVersion:config.schemaVersion,
    positions:config.frontDoorProfile.slots.map((family,index)=>({id:`position-${index}`,slot:index+1,family,quantity:'1',
      calculation:family==='FRONT'?config.frontDoorProfile.defaults:config.families[family],
      ...(family==='FRONT'?{configurationId:config.frontDoorProfile.id}:{})}))})
  async function preview() {
    const response = await fetch(origin+'/api/jv/orders/calculate-preview-v1',{headers,method:'POST',body,signal:AbortSignal.timeout(15000)})
    const data = await response.json()
    assert.equal(response.status,200)
    assert.equal(data.status,'COMPLETE')
    return data
  }
  const eventLoop = monitorEventLoopDelay({resolution:10})
  try {
    await Promise.all(Array.from({length:4},()=>preview()))
    const { traceHandle, correlationId: _correlationId, ...result } = await preview()
    const trace = await fetch(origin+`/api/jv/orders/results/${traceHandle}/trace?limit=100`,{headers})
    assert.equal(trace.status,200)
    const observations = {result,trace:await trace.json()}
    const results = []
    for (const concurrency of [1,4,8]) {
      eventLoop.enable()
      eventLoop.reset()
      const count = 24
      let next = 0
      let peakSampledRss = process.memoryUsage.rss()
      const latencies = []
      const time = performance.now()
      const cpu = process.cpuUsage()
      await Promise.all(Array.from({length:concurrency},async ()=>{
        while (next++ < count) {
          const started = performance.now()
          await preview()
          latencies.push(performance.now()-started)
          peakSampledRss = Math.max(peakSampledRss,process.memoryUsage.rss())
        }
      }))
      const elapsedMs = performance.now()-time
      const used = process.cpuUsage(cpu)
      const sorted = latencies.sort((a,b)=>a-b)
      results.push({concurrency,count,elapsedMs,rps:count*1000/elapsedMs,p50Ms:sorted[11],p95Ms:sorted[22],p99Ms:sorted[23],
        cpuMilliseconds:(used.user+used.system)/1000,peakSampledRss,eventLoopP95Ms:eventLoop.percentile(95)/1e6,pool:pool?.stats()??null})
    }
    console.log(JSON.stringify({workers,results,observations}))
  } finally {
    eventLoop.disable()
    await pool?.close()
    await app.close()
  }
}
