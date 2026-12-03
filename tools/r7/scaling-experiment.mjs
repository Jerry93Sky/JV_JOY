import assert from 'node:assert/strict'
import { availableParallelism } from 'node:os'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { writeFileSync } from 'node:fs'

const backend = createRequire(new URL('../../apps/backend/package.json',import.meta.url))
const { calculateJvPreview, getJvUiFormConfig } = backend('./dist/apps/backend/src/domain/jv/jvCalculationService')
const { createResultDto } = backend('./dist/apps/backend/src/domain/jv/jvResultDto')
const config = getJvUiFormConfig('COMPLETATION')
const input = {
  profile:'COMPLETATION', uiSchemaVersion:config.schemaVersion, rulesVersion:config.rulesVersion,
  positions:config.verifiedGlassOffExample.map((p,i)=>({...p,id:'scale-'+i})),
}

function runCalculation() {
  const started = performance.now()
  const result = createResultDto(calculateJvPreview(input))
  const json = JSON.stringify(result)
  return [performance.now()-started,result.status,JSON.stringify(result.calculation.totalSalePrice),Buffer.byteLength(json)]
}

if (!isMainThread) {
  // Warm each isolate independently. Keep only scalar timing and verification data.
  for (let i=0;i<5;i++) runCalculation()
  parentPort.postMessage({ready:true})
  parentPort.on('message', () => {
    const samples = Array.from({length:workerData},runCalculation)
    parentPort.postMessage({samples})
  })
} else {
  const output = process.argv[2]
  assert.ok(output, 'Specify an output JSON path outside the repository.')
  const reference = runCalculation()
  assert.equal(reference[1],'COMPLETE')
  const rows = []
  function observe(worker, predicate) {
    return new Promise((resolve,reject) => {
      const timeout = setTimeout(()=> { cleanup(); reject(new Error('Worker experiment timed out.')) },60000)
      function cleanup() {
        clearTimeout(timeout)
        worker.off('message',message)
        worker.off('error',error)
        worker.off('exit',exit)
      }
      function message(value) { if (predicate(value)) {cleanup();resolve(value)} }
      function error(reason) {cleanup();reject(reason)}
      function exit(code) {cleanup();reject(new Error('Worker exited before verification: '+code))}
      worker.on('message',message)
      worker.on('error',error)
      worker.on('exit',exit)
    })
  }
  for (const workers of [1,2,4,8].filter(n=>n<=availableParallelism())) {
    for (let repetition=1; repetition<=3; repetition++) {
      const count = 96
      const pool = Array.from({length:workers}, () => new Worker(new URL(import.meta.url), {
        workerData:count/workers, resourceLimits:{maxOldGenerationSizeMb:192},
      }))
      try {
        await Promise.all(pool.map(worker=>observe(worker,message=>message.ready)))
        const start = performance.now()
        const jobs = pool.map(worker=>observe(worker,message=>Array.isArray(message.samples)))
        pool.forEach(worker=>worker.postMessage(null))
        const results = (await Promise.all(jobs)).flatMap(job=>job.samples)
        const elapsed = performance.now()-start
        assert.equal(results.length,count)
        for (const result of results) assert.deepEqual(result.slice(1),reference.slice(1))
        const sorted = results.map(row=>row[0]).sort((a,b)=>a-b)
        rows.push({workers,repetition,count,elapsedMs:+elapsed.toFixed(2),throughput:+(count*1000/elapsed).toFixed(2),
          serviceP95Ms:+sorted[Math.ceil(.95*count)-1].toFixed(2)})
      } finally { await Promise.all(pool.map(worker=>worker.terminate())) }
    }
  }
  const report = {commit:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),node:process.version,
    hostParallelism:availableParallelism(),scope:'calculation, DTO and JSON in workers without HTTP or PostgreSQL', rows}
  writeFileSync(output,JSON.stringify(report,null,2)+'\n')
  console.log(JSON.stringify(report))
}
