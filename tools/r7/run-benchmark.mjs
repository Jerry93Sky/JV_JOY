import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const root = new URL('../..', import.meta.url)
const config = JSON.parse(readFileSync(new URL('r71.env.local', root), 'utf8'))
assert.equal(config.DB, 'jv_r71')
assert.equal(config.DB_PORT, 55471)
const output = process.argv[2]
assert.ok(output, 'Specify an output JSON path outside the repository.')
const port = '3373'
const labels = execFileSync('docker',['--context','desktop-linux','inspect','--format','{{index .Config.Labels "com.jvjoy.environment"}}|{{index .Config.Labels "com.jvjoy.database-role"}}','jv-r71-source'],{encoding:'utf8'}).trim()
assert.equal(labels,'r71|source')

const server = spawn(process.execPath,['--require',fileURLToPath(new URL('./perf-sampler.cjs',import.meta.url)),'dist/apps/backend/src/index.js'],{
  cwd:fileURLToPath(new URL('apps/backend',root)),windowsHide:true,stdio:['ignore','ignore','pipe'],
  env:{...process.env,BMS_HOST:'127.0.0.1',PORT:port,JWT_SECRET:config.JWT_SECRET,
    DATABASE_URL:'postgresql://r71test:'+config.POSTGRES_PASSWORD+'@127.0.0.1:55471/jv_r71'},
})
const metrics = []
createInterface({input:server.stderr}).on('line',line=>{
  if (line.startsWith('R71_METRIC ')) metrics.push(JSON.parse(line.slice(11)))
})
try {
  let ready = false
  for (let i=0;i<60;i++) {
    if (server.exitCode!==null) break
    try {
      ready = (await fetch('http://127.0.0.1:'+port+'/health/ready',{signal:AbortSignal.timeout(1000)})).ok
      if (ready) break
    } catch {}
    await wait(250)
  }
  assert.ok(ready && server.exitCode===null, 'Isolated benchmark server did not start.')
  const bench = spawn(process.execPath,[fileURLToPath(new URL('./benchmark.mjs',import.meta.url)),output],{
    stdio:'inherit',windowsHide:true,env:{...process.env,R71_BENCH_PORT:port},
  })
  const [code] = await once(bench,'exit')
  writeFileSync(output+'.server.json',JSON.stringify(metrics,null,2)+'\n')
  process.exitCode = code ?? 1
} finally {
  if (server.exitCode===null && server.signalCode===null) {
    const exit = once(server,'exit')
    server.kill('SIGKILL')
    await exit
  }
}
