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
const local = JSON.parse(readFileSync(new URL('r72.env.local', root), 'utf8'))
const port = 3377
const baseUrl = 'http://127.0.0.1:' + port
const host = '127.0.0.1'
const dbName = 'jv_r72'
const uploadRoot = fileURLToPath(new URL('r72-uploads.local/', root))
const allowedContainer = 'jv-r72-source'

function database(command) {
  const docker = args => execFileSync('docker', ['--context', 'desktop-linux', ...args], { encoding: 'utf8', timeout: 5000 }).trim()
  assert.ok(docker(['context', 'inspect', 'desktop-linux', '--format', '{{.Endpoints.docker.Host}}']).startsWith('npipe://'))
  assert.equal(docker(['inspect', '--format',
    '{{index .Config.Labels "com.jvjoy.environment"}}|{{index .Config.Labels "com.jvjoy.database-role"}}|{{.State.Health.Status}}|{{range .Mounts}}{{.Name}} {{end}}', allowedContainer]), 'r72|source|healthy|jv-r72-source-data')
  assert.equal(docker(['port', allowedContainer, '5432/tcp']), '127.0.0.1:55472')
  return docker(['exec', allowedContainer, 'psql', '-XAtq', '-U', 'r72test', '-d', dbName, '-c', command])
}

if (process.argv[2] === '--serve') {
  assert.ok(process.send, 'Use the laboratory driver to start the server.')
  const count = Number(process.argv[3])
  assert.ok([0, 2, 4].includes(count))
  process.env.DATABASE_URL = 'postgresql://r72test:' + encodeURIComponent(local.POSTGRES_PASSWORD) + '@' + host + ':55472/' + dbName
  process.env.JWT_SECRET = local.JWT_SECRET
  process.env.BMS_UPLOAD_DIR = uploadRoot
  for (const scope of ['PREVIEW', 'TRACE', 'WRITE', 'FILES']) process.env['BMS_RATE_' + scope] = '9999'
  const app = requireBackend('fastify')({ logger: false, requestTimeout: 15_000 })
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
    if (event === 'measure') {
      process.send({ memory: process.memoryUsage(), peakRss, cpu: process.cpuUsage(), gc,
        eventLoopP95Ms: delay.percentile(95) / 1e6, pool: pool?.stats() ?? null })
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
    totalRamMiB: Math.round(os.totalmem() / 2 ** 20), bench: [], parity: [], failure: {}, soak: [] }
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
  const cases = [complete, retail, partial, { profile: 'INVALID' }]
  const previewPath = '/api/jv/orders/calculate-preview-v1'
  let server
  const start = async count => {
    const child = fork(fileURLToPath(import.meta.url), ['--serve', String(count)], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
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
  const measure = async () => {
    const reply = once(server, 'message')
    server.send('measure')
    return (await reply)[0]
  }
  async function request(url, token, body, method = body === undefined ? 'GET' : 'POST', signal = AbortSignal.timeout(15_000)) {
    const begin = performance.now()
    const headers = token ? { authorization: 'Bearer ' + token } : {}
    const data = body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body)
    if (typeof data === 'string') headers['content-type'] = 'application/json'
    const response = await fetch(baseUrl + url, { method, headers, body: data, signal })
    const payload = (response.headers.get('content-type') ?? '').includes('application/json')
      ? await response.json() : (await response.arrayBuffer()).byteLength
    return { status: response.status, payload, ms: performance.now() - begin }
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
        const response = await request(previewPath, tokens[index], body)
        if (index < 3) {
          assert.equal(response.status, 200, JSON.stringify(response.payload).slice(0, 250))
          assert.equal(response.payload.status, index === 2 ? 'PARTIAL' : 'COMPLETE')
          assert.ok(response.payload.traceHandle)
          const handle = response.payload.traceHandle
          const foreign = await request('/api/jv/orders/results/' + handle + '/trace', tokens[(index + 1) % tokens.length])
          assert.equal(foreign.status, 404)
          const positionIds = ['', ...response.payload.calculation.positions.map(p => p.id)]
          const traces = await Promise.all(positionIds.map(position => trace(tokens[index], handle, position)))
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

    await start(0)
    const token = await login(admin)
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
    const soakSeconds = Number(process.env.R72_SOAK_SECONDS ?? 120)
    assert.ok(Number.isInteger(soakSeconds) && soakSeconds >= 30 && soakSeconds <= 900)
    let saved = first.payload
    result.soakOperations = { iterations: 0, revisionsWritten: 0, filesWritten: 0, proposalsCreated: 0 }
    for (let second = 0; second < soakSeconds; second++) {
      const started = performance.now()
      const preview = await request(previewPath, token, cases[second % 3])
      assert.equal(preview.status, 200)
      assert.deepEqual(stable(preview.payload), reference[second % 3].output)
      const operations = [
        request('/api/jv/orders/' + orderId + '/revisions', token),
        request('/api/jv/orders/results/' + preview.payload.traceHandle + '/trace', token),
        request('/api' + sourceFile.url, token),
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
        const snapshot = await request(commercialPath + '/calculation-snapshots', token, { version: commercialSeed.payload.version })
        assert.equal(snapshot.status, 201, snapshot.payload.error?.code)
        const proposal = await request(commercialPath + '/proposal-drafts', token, { snapshotId: snapshot.payload.id })
        assert.equal(proposal.status, 201)
        assert.deepEqual(proposal.payload.payload.totalSalePrice, snapshot.payload.result.calculation.totalSalePrice)
        result.soakOperations.proposalsCreated++
      }
      result.soakOperations.iterations++
      if (second % 10 === 0) result.soak.push({ second, previewMs: preview.ms, ...await measure() })
      await sleep(Math.max(0, 1000 - (performance.now() - started)))
    }
    assert.ok(result.soakOperations.revisionsWritten > 0)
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
    result.databaseAfter = databaseSample()
    flush()
  } finally { await stop() }
}
