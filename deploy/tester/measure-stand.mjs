import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFile, readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'

const [config, secondsArg, output] = process.argv.slice(2)
const seconds = Number(secondsArg)
assert.ok(Number.isInteger(seconds) && seconds >= 15 && seconds <= 4000 && output)
const settings = Object.fromEntries((await readFile(config, 'utf8')).trim().split(/\r?\n/).map(line => line.split('=')))
const project = settings.PROJECT
assert.match(project, /^jv-tester-[0-9a-f]{16}$/)
const app = project+'-app-1'
const db = project+'-postgres-1'
const proxy = project+'-https'
function docker(...args) {
  return execFileSync('docker',args,{encoding:'utf8',timeout:8000}).trim()
}
assert.equal(docker('inspect','--format','{{index .Config.Labels "com.docker.compose.project"}}',db),project)
const sql = `SELECT json_build_object(
 'connections', numbackends, 'xactCommit', xact_commit, 'xactRollback', xact_rollback,
 'deadlocks', deadlocks, 'blockers', (SELECT COUNT(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'),
 'activeNonIdle', (SELECT COUNT(*) FROM pg_stat_activity WHERE datname=current_database() AND state='active' AND pid<>pg_backend_pid()),
 'longestXactMs', (SELECT COALESCE(MAX(EXTRACT(epoch FROM clock_timestamp()-xact_start)*1000),0)
                   FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND xact_start IS NOT NULL)
) FROM pg_stat_database WHERE datname=current_database()`
const deadline=Date.now()+seconds*1000
do {
  const utc=new Date().toISOString()
  try {
    const stats=docker('stats','--no-stream','--format','{{json .}}',app,db,proxy).split(/\r?\n/).map(line => {
      const {Name,CPUPerc,MemUsage,NetIO}=JSON.parse(line)
      return {service:Name.slice(project.length+1),cpu:CPUPerc,memory:MemUsage,net:NetIO}
    })
    const health=docker('inspect','--format','{{.State.Health.Status}}',app,db).split(/\r?\n/)
    const postgres=JSON.parse(docker('exec',db,'psql','-XAt','-v','ON_ERROR_STOP=1','-U','jvtester','-d','jvjoy_tester','-c',sql))
    await appendFile(output,JSON.stringify({utc,health,stats,postgres})+'\n')
  } catch (error) {
    await appendFile(output,JSON.stringify({utc,measurementError:error.code ?? 'FAILED'})+'\n')
  }
  await sleep(Math.min(10_000,Math.max(0,deadline-Date.now())))
} while (Date.now()<deadline)
