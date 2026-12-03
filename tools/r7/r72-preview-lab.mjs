import assert from 'node:assert/strict'
import { fork, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import { monitorEventLoopDelay, performance, PerformanceObserver } from 'node:perf_hooks'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const root = new URL('../../', import.meta.url)
const requireBackend = createRequire(new URL('apps/backend/package.json', root))
const compiled = file => requireBackend('./dist/apps/backend/src/' + file)
const { getJvUiFormConfig } = compiled('domain/jv/jvCalculationService')
const r73 = process.env.R73_LAB === '1'
const local = JSON.parse(readFileSync(new URL(r73 ? 'r73-lab.env.local' : 'r72.env.local', root), 'utf8'))
const port = r73 ? 3385 : 3377
const baseUrl = 'http://127.0.0.1:' + port
const host = '127.0.0.1'
const dbName = r73 ? 'jv_r73_lab' : 'jv_r72'
const dbUser = r73 ? 'r73lab' : 'r72test'
const dbPort = r73 ? 55478 : 55472
const uploadRoot = fileURLToPath(new URL(r73 ? 'r73-soak-uploads.local/' : 'r72-uploads.local/', root))
const allowedContainer = r73 ? 'jv-r73-lab-soak' : 'jv-r72-source'

function database(command) {
  const docker = args => execFileSync('docker', ['--context', 'desktop-linux', ...args], { encoding: 'utf8', timeout: 30000 }).trim()
  assert.ok(docker(['context', 'inspect', 'desktop-linux', '--format', '{{.Endpoints.docker.Host}}']).startsWith('npipe://'))
  assert.equal(docker(['inspect', '--format',
    '{{index .Config.Labels "com.jvjoy.environment"}}|{{index .Config.Labels "com.jvjoy.database-role"}}|{{.State.Health.Status}}|{{range .Mounts}}{{.Name}} {{end}}', allowedContainer]),
  r73 ? 'r73-lab|soak|healthy|jv-r73-lab_soak' : 'r72|source|healthy|jv-r72-source-data')
  assert.equal(docker(['port', allowedContainer, '5432/tcp']), '127.0.0.1:' + dbPort)
  return docker(['exec', allowedContainer, 'psql', '-XAtq', '-U', dbUser, '-d', dbName, '-c', command])
}

if (process.argv[2] === '--serve') {
  assert.ok(process.send, 'Use the laboratory driver to start the server.')
  const count = Number(process.argv[3])
  assert.ok([0, 2, 4].includes(count))
  process.env.DATABASE_URL = 'postgresql://' + dbUser + ':' + encodeURIComponent(local.POSTGRES_PASSWORD) + '@' + host + ':' + dbPort + '/' + dbName
  process.env.JWT_SECRET = local.JWT_SECRET
  process.env.BMS_UPLOAD_DIR = uploadRoot
  for (const scope of ['PREVIEW', 'TRACE', 'WRITE', 'FILES']) process.env['BMS_RATE_' + scope] = '9999'
  const app = requireBackend('fastify')({ logger: r73 ? { level: 'error' } : false, requestTimeout: 15_000 })
  const active = new Map()
  app.addHook('onRequest', async request => { active.set(request.id, /uploads?/.test(request.routeOptions.url ?? '')) })
  app.addHook('onResponse', async request => { active.delete(request.id) })
  app.addHook('onRequestAbort', async request => { active.delete(request.id) })
  app.addHook('onTimeout', async request => { active.delete(request.id) })
  if (r73) app.addHook('onError', async (request, _reply, error) => {
    request.log.error({ route: request.routeOptions.url, errorType: error.name, technicalCode: error.code }, 'R73 lab request failed')
  })
  const { prisma } = compiled('lib/prisma')
  const { PreviewPool } = compiled('domain/jv/experiments/previewPool')
  const pool = count ? new PreviewPool(count) : null
  await compiled('plugins').registerPlugins(app)
  compiled('lib/operations').registerOperations(app, () => prisma.$queryRaw`SELECT 1`)
  await compiled('routes').registerRoutes(app, pool ? { executePreview: pool.execute.bind(pool) } : undefined)
  app.addHook('onClose', async () => { await prisma.$disconnect() })
  await app.listen({ port, host })
  const delay = monitorEventLoopDelay({ resolution: 10 })
  delay.enable()
  let gc = { count: 0, ms: 0 }
  const observer = new PerformanceObserver(list => {
    for (const event of list.getEntries()) { gc.count++; gc.ms += event.duration }
  })
  observer.observe({ entryTypes: ['gc'] })
  let peakRss = process.memoryUsage.rss()
  const sample = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage.rss()) }, 250).unref()
  process.on('message', async event => {
    if (event === 'measure' || event === 'measure-after-gc') {
      if (event === 'measure-after-gc') global.gc?.()
      let database = null
      if (r73) {
        try {
          const [stats] = await prisma.$queryRaw`SELECT numbackends, xact_commit::text, xact_rollback::text,
            blks_read::text, blks_hit::text FROM pg_stat_database WHERE datname=current_database()`
          database = Object.values(stats).map(Number)
        } catch { /* Missing telemetry is recorded explicitly without aborting HTTP requests. */ }
      }
      process.send({ memory: process.memoryUsage(), peakRss, cpu: process.cpuUsage(), gc,
        eventLoopP95Ms: delay.percentile(95) / 1e6, pool: pool?.stats() ?? null, active: active.size,
        activeFiles: [...active.values()].filter(Boolean).length, ...(r73 ? { database } : {}) })
      delay.reset()
      gc = { count: 0, ms: 0 }
    }
    if (event === 'stop') {
      clearInterval(sample)
      delay.disable()
      observer.disconnect()
      await pool?.close()
      await app.close()
      process.disconnect()
    }
  })
  process.send('ready')
} else {
  const [output, fixturePath] = process.argv.slice(2)
  assert.ok(output && fixturePath, 'Specify an output JSON and the local R7.2 file drill receipt.')
  assert.equal(database('SELECT current_database()'), dbName)
  const evidence = JSON.parse(readFileSync(fixturePath, 'utf8'))
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: fileURLToPath(root), encoding: 'utf8' }).trim()
  const result = { commit, node: process.version, cpu: os.cpus()[0].model, logicalCpus: os.cpus().length,
    totalRamMiB: Math.round(os.totalmem() / 2 ** 20), postgres: database('SHOW server_version'), bench: [], parity: [], failure: {}, soak: [] }
  const flush = () => writeFileSync(output, JSON.stringify(result, null, 2) + '\n')
  const databaseSample = () => database('SELECT numbackends,xact_commit,xact_rollback,blks_read,blks_hit FROM pg_stat_database WHERE datname=current_database()').split('|').map(Number)
  result.databaseBefore = databaseSample()
  const config = getJvUiFormConfig('COMPLETATION')
  const complete = { orderId: 'r72-complete-mixed', profile: 'COMPLETATION', uiSchemaVersion: config.schemaVersion,
    rulesVersion: config.rulesVersion, positions: config.verifiedGlassOffExample }
  const firstPosition = complete.positions[0]
  const partial = { ...complete, orderId: 'r72-partial', positions: [{ ...firstPosition,
    calculation: { ...firstPosition.calculation, 'input.widthMm': '4001' } }, ...complete.positions.slice(1)] }
  const manifests = JSON.parse(readFileSync(new URL('docs/jv/fixtures/unified-order-all-seven-inputs.json', root), 'utf8'))
  const retailFixture = manifests.scenarios.find(s => s.profile === 'RETAIL')
  const retail = { orderId: 'r72-retail-mixed', profile: 'RETAIL', rulesVersion: getJvUiFormConfig('RETAIL').rulesVersion,
    positions: retailFixture.engineInput.positions.map(({ id, slot, family, quantity, calculation: source }) => {
      const calculation = structuredClone(source)
      if (family === 'LINE') { delete calculation.priceSnapshot; delete calculation.glassSnapshot; delete calculation.paintSnapshot }
      else if (family === 'FRONT') delete calculation.commercial.snapshot
      else delete calculation.snapshot
      return { id, slot, family, quantity, calculation }
    }) }
  const single = { ...complete, orderId: 'r73-single', positions: complete.positions.slice(0, 1) }
  const cases = [complete, retail, partial, { profile: 'INVALID' }, ...(r73 ? [single] : [])]
  const previewPath = '/api/jv/orders/calculate-preview-v1'
  let server
  const start = async count => {
    const child = fork(fileURLToPath(import.meta.url), ['--serve', String(count)],
      { stdio: ['ignore', 'inherit', 'inherit', 'ipc'], execArgv: r73 ? ['--expose-gc'] : process.execArgv })
    server = child
    const online = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Laboratory HTTP listen timeout')), 10_000)
      child.once('message', value => { clearTimeout(timer); resolve(value) })
      child.once('exit', code => { clearTimeout(timer); reject(new Error('Laboratory HTTP child exited: ' + code)) })
    })
    assert.equal(await online, 'ready')
  }
  const stop = async (hard = false) => {
    const child = server
    server = undefined
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, 'exit')
    if (hard) child.kill('SIGKILL')
    else child.send('stop')
    await exited
  }
  const measure = async (afterGc = false) => {
    const reply = once(server, 'message')
    server.send(afterGc ? 'measure-after-gc' : 'measure')
    return (await reply)[0]
  }
  let soakMetrics
  async function request(url, token, body, method = body === undefined ? 'GET' : 'POST',
    signal = AbortSignal.timeout(15_000), retryRead = true) {
    const begin = performance.now()
    const headers = token ? { authorization: 'Bearer ' + token } : {}
    const data = body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body)
    if (typeof data === 'string') headers['content-type'] = 'application/json'
    try {
      const response = await fetch(baseUrl + url, { method, headers, body: data, signal })
      const payload = (response.headers.get('content-type') ?? '').includes('application/json')
        ? await response.json() : (await response.arrayBuffer()).byteLength
      const ms = performance.now() - begin
      if (soakMetrics) {
        soakMetrics.status[response.status] = (soakMetrics.status[response.status] ?? 0) + 1
        if (response.ok) soakMetrics.durations.push(ms)
        if (response.ok && url === previewPath) soakMetrics.preview.push(ms)
        // Preserve the original HTTP outcome. A single retry of a read can
        // measure recovery from a disconnected local database without
        // repeating writes or accepting sustained request failures.
        if (r73 && method === 'GET' && retryRead && response.status === 503 && payload.error?.code === 'DATABASE_UNAVAILABLE') {
          soakMetrics.readRetries++
          await sleep(1000)
          return request(url, token, body, method, undefined, false)
        }
      }
      return { status: response.status, payload, ms }
    } catch (error) {
      if (soakMetrics) soakMetrics.errors[error.name] = (soakMetrics.errors[error.name] ?? 0) + 1
      throw error
    }
  }
  const admin = { login: 'admin', password: local.ADMIN_INITIAL_PASSWORD }
  const login = async credentials => {
    const response = await request('/api/auth/login', undefined, credentials)
    assert.equal(response.status, 200)
    return response.payload.token
  }
  const actors = [admin, ...Array.from({ length: 3 }, () => ({ login: 'r72-lab-' + randomUUID(), password: randomUUID() }))]
  const stable = ({ correlationId, traceHandle, ...body }) => body.error
    ? { error: Object.fromEntries(Object.entries(body.error).filter(([key]) => key !== 'correlationId')) } : body
  const percentile = (values, rate) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * rate) - 1]
  const trace = async (token, handle, position) => {
    const steps = []
    let total
    do {
      const params = new URLSearchParams({ position, offset: String(steps.length), limit: '100' })
      const response = await request('/api/jv/orders/results/' + handle + '/trace?' + params, token)
      assert.equal(response.status, 200)
      steps.push(...response.payload.steps)
      total = response.payload.total
    } while (steps.length < total)
    return steps
  }
  let reference
  const soakOnly = process.env.R72_SOAK_ONLY === '1'
  const benchOnly = process.env.R73_BENCH_ONLY === '1'
  try {
    for (const workers of soakOnly ? [0] : [0, 2, 4]) {
      await start(workers)
      const owner = await login(admin)
      if (!workers) {
        for (const credentials of actors.slice(1)) {
          const response = await request('/api/users', owner, { ...credentials, firstName: 'Synthetic', lastName: 'R72 lab', role: 'ADMIN' })
          assert.equal(response.status, 201)
        }
      }
      const tokens = [owner, ...await Promise.all(actors.slice(1).map(login))]
      const observed = []
      for (const [index, body] of cases.entries()) {
        const actor = tokens[index % tokens.length]
        const response = await request(previewPath, actor, body)
        if (index !== 3) {
          assert.equal(response.status, 200, JSON.stringify(response.payload).slice(0, 250))
          assert.equal(response.payload.status, index === 2 ? 'PARTIAL' : 'COMPLETE')
          assert.ok(response.payload.traceHandle)
          const handle = response.payload.traceHandle
          const foreign = await request('/api/jv/orders/results/' + handle + '/trace', tokens[(index + 1) % tokens.length])
          assert.equal(foreign.status, 404)
          const positionIds = ['', ...response.payload.calculation.positions.map(p => p.id)]
          const traces = await Promise.all(positionIds.map(position => trace(actor, handle, position)))
          observed.push({ status: response.status, output: stable(response.payload), traces })
        } else {
          assert.equal(response.status, 400)
          observed.push({ status: response.status, output: stable(response.payload) })
        }
      }
      if (!workers) reference = observed
      else assert.deepEqual(observed, reference)
      result.parity.push({ workers, cases: observed.map(record => ({ http: record.status, result: record.output.status, traceSteps: record.traces?.flat().length })) })
      for (const parallel of soakOnly ? [] : [1, 2, 4, 8]) {
        const before = await measure()
        const begin = performance.now()
        const responses = []
        await Promise.all(Array.from({ length: parallel }, async (_, lane) => {
          for (let iteration = lane; iteration < 48; iteration += parallel) {
            const response = await request(previewPath, tokens[iteration % tokens.length], cases[iteration % cases.length])
            assert.equal(response.status, reference[iteration % cases.length].status)
            assert.deepEqual(stable(response.payload), reference[iteration % cases.length].output)
            responses.push(response)
          }
        }))
        const duration = performance.now() - begin
        const after = await measure()
        const good = responses.filter(response => response.status === 200).map(response => response.ms)
        result.bench.push({ workers, parallel, requests: responses.length, validPerSec: good.length / duration * 1000,
          p50: percentile(good, .5), p95: percentile(good, .95), p99: percentile(good, .99),
          cpuMs: (after.cpu.user + after.cpu.system - before.cpu.user - before.cpu.system) / 1000,
          rssMiB: after.memory.rss / 2 ** 20, heapMiB: after.memory.heapUsed / 2 ** 20, gc: after.gc,
          eventLoopP95Ms: after.eventLoopP95Ms, pool: after.pool })
      }
      if (workers === 2) {
        const burst = await Promise.all(Array.from({ length: 28 }, (_, i) => request(previewPath, tokens[i % tokens.length], complete)))
        const refused = burst.filter(x => x.status === 503 && x.payload.error.code === 'JV_QUEUE_FULL').length
        assert.ok(refused > 0)
        assert.ok(burst.every(x => x.status === 200 || x.status === 503))
        const abort = new AbortController()
        const abandoned = request(previewPath, owner, complete, 'POST', abort.signal).catch(error => error.name)
        setTimeout(() => abort.abort(), 5)
        await abandoned
        const before = await measure()
        assert.equal((await request(previewPath, owner, complete)).status, 200)
        const { PreviewPool } = compiled('domain/jv/experiments/previewPool')
        const timeoutPool = new PreviewPool(2, 1, 1)
        try {
          await assert.rejects(timeoutPool.execute(complete, new AbortController().signal), { code: 'JV_JOB_TIMEOUT' })
        } finally { await timeoutPool.close() }
        result.failure = { refused, poolAfterAbort: before.pool, inProcessTimeout: true }
      }
      await stop()
      flush()
    }

    if (benchOnly) process.exit(0)
    await start(0)
    const token = await login(admin)
    const soakTokens = r73 ? [token, ...await Promise.all(actors.slice(1).map(login))] : [token]
    const sourceFile = evidence.files.find(file => file.mime === 'image/png')
    const orderId = evidence.orderId
    const first = await request('/api/jv/orders/' + orderId, token)
    assert.equal(first.status, 200)
    const orderPath = '/api/jv/orders/' + orderId
    const deal = await request('/api/deals/' + evidence.deals[0], token)
    assert.equal(deal.status, 200)
    assert.ok(deal.payload.contactId)
    const commercialSeed = await request('/api/jv/orders', token, {
      profile: complete.profile, uiSchemaVersion: complete.uiSchemaVersion, rulesVersion: complete.rulesVersion,
      dealId: evidence.deals[0], positions: complete.positions.map(({ calculation, ...position }) => ({ ...position, inputs: calculation })),
    })
    assert.equal(commercialSeed.status, 201)
    const commercialPath = '/api/jv/orders/' + commercialSeed.payload.id
    const soakSeconds = Number(r73 ? process.env.R73_SOAK_SECONDS ?? 1800 : process.env.R72_SOAK_SECONDS ?? 120)
    assert.ok(Number.isInteger(soakSeconds) && soakSeconds >= 30 && soakSeconds <= (r73 ? 3600 : 900))
    let saved = first.payload
    result.soakOperations = { iterations: 0, revisionsWritten: 0, filesWritten: 0, proposalsCreated: 0 }
    const startedSoak = performance.now()
    soakMetrics = { status: {}, errors: {}, durations: [], preview: [], readRetries: 0 }
    const summarize = (values) => values.length ? Object.fromEntries([.50, .95, .99].map(value =>
      ['p' + Math.round(value * 100), percentile(values, value)])) : null
    const record = () => {
      const elapsedSeconds = (performance.now() - startedSoak) / 1000
      const count = Object.values(soakMetrics.status).reduce((a, b) => a + b, 0)
      result.soakSummary = { elapsedSeconds, count, rps: count / elapsedSeconds, users: soakTokens.length,
        status: soakMetrics.status, errors: soakMetrics.errors, readRetries: soakMetrics.readRetries,
        latency: summarize(soakMetrics.durations),
        previewLatency: summarize(soakMetrics.preview) }
      flush()
    }
    for (let second = 0; second < soakSeconds; second++) {
      const started = performance.now()
      const activityToken = soakTokens[second % soakTokens.length]
      const caseId = (r73 ? [0, 1, 2, 4] : [0, 1, 2])[second % (r73 ? 4 : 3)]
      const preview = await request(previewPath, activityToken, cases[caseId])
      assert.equal(preview.status, 200)
      assert.deepEqual(stable(preview.payload), reference[caseId].output)
      const operations = [
        request('/api/jv/orders/' + orderId + '/revisions', activityToken),
        request('/api/jv/orders/results/' + preview.payload.traceHandle + '/trace', activityToken),
        request('/api' + sourceFile.url, activityToken),
      ]
      if (second % 10 === 0) {
        const written = await request(orderPath, token, { version: saved.version,
          draft: { ...saved.draft, contactId: second % 20 === 0 ? null : deal.payload.contactId } }, 'PUT')
        assert.equal(written.status, 200)
        if (written.payload.version > saved.version) result.soakOperations.revisionsWritten++
        saved = written.payload
        operations.push(request('/api/jv/deals/' + evidence.commercialDealId + '/invoice-drafts/' + evidence.invoiceId, token))
      }
      for (const response of await Promise.all(operations)) assert.equal(response.status, 200)
      if (r73 && second % 30 === 0) {
        const [contact, crm, issued, anonymous, conflict] = await Promise.all([
          request('/api/contacts/' + deal.payload.contactId, activityToken),
          request('/api/deals/' + deal.payload.id, activityToken),
          request('/api/jv/proposal-issuance/' + evidence.proposalId, token),
          request('/api' + sourceFile.url),
          request(orderPath, token, { version: saved.version + 100, draft: saved.draft }, 'PUT'),
        ])
        assert.deepEqual([contact.status, crm.status, issued.status, anonymous.status, conflict.status], [200, 200, 200, 401, 409])
      }
      if (second % 30 === 0) {
        const form = new FormData()
        const bytes = 32 * 1024
        form.append('file', new Blob(['a'.repeat(bytes)]), 'r72-lab.txt')
        const attached = await request('/api/deals/' + evidence.deals[0] + '/upload', token, form)
        assert.equal(attached.status, 200)
        const downloaded = await request('/api' + attached.payload.file.url, token)
        assert.equal(downloaded.status, 200)
        assert.equal(downloaded.payload, bytes)
        result.soakOperations.filesWritten++
      }
      if (second % 60 === 0) {
        if (r73) {
          const burst = await Promise.all([
            ...Array.from({ length: 8 }, (_, lane) => request(previewPath, soakTokens[lane % soakTokens.length], complete)),
            request('/api/contacts/' + deal.payload.contactId, token), request('/api/deals/' + deal.payload.id, token),
          ])
          assert.ok(burst.every(response => response.status === 200))
          for (const response of burst.slice(0, 8)) assert.deepEqual(stable(response.payload), reference[0].output)
        }
        const snapshot = await request(commercialPath + '/calculation-snapshots', token, { version: commercialSeed.payload.version })
        assert.equal(snapshot.status, 201, snapshot.payload.error?.code)
        const proposal = await request(commercialPath + '/proposal-drafts', token, { snapshotId: snapshot.payload.id })
        assert.equal(proposal.status, 201)
        assert.deepEqual(proposal.payload.payload.totalSalePrice, snapshot.payload.result.calculation.totalSalePrice)
        result.soakOperations.proposalsCreated++
      }
      result.soakOperations.iterations++
      if (second % (r73 ? 30 : 10) === 0) {
        result.soak.push({ second, previewMs: preview.ms, ...await measure(), ...(!r73 ? { database: databaseSample() } : {}) })
        record()
      }
      await sleep(Math.max(0, 1000 - (performance.now() - started)))
    }
    assert.ok(result.soakOperations.revisionsWritten > 0)
    if (r73) {
      const preGc = await measure()
      const postGc = await measure(true)
      result.quiescent = { preGc, postGc }
      assert.equal(postGc.active, 0)
      assert.equal(postGc.activeFiles, 0)
    }
    record()
    soakMetrics = undefined
    const pending = Array.from({ length: 8 }, () => request(previewPath, token, complete).then(response => response.status, error => error.name))
    await sleep(20)
    await stop(true)
    result.failure.interrupted = await Promise.all(pending)
    await start(0)
    assert.equal((await request('/health/ready')).status, 200)
    const reopened = await request(orderPath, token)
    assert.equal(reopened.status, 200)
    assert.equal(reopened.payload.version, saved.version)
    assert.deepEqual(reopened.payload.draft, saved.draft)
    const conflict = await request(orderPath, token, { version: saved.version - 1, draft: saved.draft }, 'PUT')
    assert.equal(conflict.status, 409)
    assert.equal((await request('/api' + sourceFile.url, token)).status, 200)
    result.failure.reopenVersion = saved.version
    result.failure.oldVersionConflict = 409
    result.failure.soakSeconds = soakSeconds
    result.databaseAfter = r73 ? (await measure()).database : databaseSample()
    flush()
  } finally {
    if (soakMetrics) {
      result.interruptedSoak = { status: soakMetrics.status, errors: soakMetrics.errors, readRetries: soakMetrics.readRetries }
      flush()
    }
    await stop()
  }
}
