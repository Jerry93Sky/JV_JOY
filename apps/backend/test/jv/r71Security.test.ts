import test from 'node:test'
import assert from 'node:assert/strict'
import Fastify from 'fastify'
import { Prisma } from '@prisma/client'
import { evaluateFormula, inspectFormula } from '../../src/lib/formulaEngine'
import { hardenUploadResponse, registerOperations } from '../../src/lib/operations'
import { registerPlugins } from '../../src/plugins'
import { authRoutes } from '../../src/routes/auth'
import { requireRole } from '../../src/lib/auth'
import { Role } from '@bms/shared'

test('BMS preflight distinguishes syntax, unsupported grammar and runtime inputs', () => {
  const context = { width: 1200, height: 2400, quantity: 3, profile: 'A' }
  const vectors = [
    ['round(width * 2 / quantity, 2)', 800],
    ['round(-1.25, 1)', -1.2],
    ['Math.round(-1.25, 1)', -1],
    ['if(width >= 1200 && profile == “A”, ceil(width / 333), missing)', 4],
    ['false && missing', false],
    ['profile === "A" ? sqrt(9) + 2 ** 3 : 0', 11],
    ['abs(−2) + floor(3.9) + min(2, 4) + max(5, 6)', 13],
  ] as const
  for (const [source, expected] of vectors) {
    assert.deepEqual(inspectFormula(source), { compatible: true })
    assert.equal(evaluateFormula(source, context), expected)
  }
  assert.deepEqual(inspectFormula('width + )'), { compatible: false, reason: 'SYNTAX' })
  assert.deepEqual(inspectFormula('Math.sin(width)'), { compatible: false, reason: 'UNSUPPORTED_FUNCTION' })
  assert.deepEqual(inspectFormula('width.value'), { compatible: false, reason: 'MemberExpression' })
  assert.deepEqual(inspectFormula('!'.repeat(65) + 'true'), { compatible: false, reason: 'DEPTH_LIMIT' })
  assert.deepEqual(inspectFormula(' '.repeat(4097)), { compatible: false, reason: 'LENGTH_LIMIT' })
  assert.deepEqual(inspectFormula('missing + width'), { compatible: true })
  assert.throws(() => evaluateFormula('missing + width', context))
  assert.equal(evaluateFormula('width / 0', context), Infinity)
})

test('BMS formulas preserve documented arithmetic and lazy branches', () => {
  const values = { width: 1200, height: 2400, type: 'double', count: 4, price: 200 }
  assert.equal(evaluateFormula('round(width * height / 1000000, 3)', values), 2.88)
  assert.equal(evaluateFormula('if(count > 5, price * 0.9, if(count > 3, price * 0.95, price))', values), 190)
  assert.equal(evaluateFormula("if(type == ‘double’ && width > 1000, ceil(width / 1000), missing)", values), 2)
  assert.equal(evaluateFormula("if(true, 'literal if(a,b,c)', missing)", values), 'literal if(a,b,c)')
  assert.equal(evaluateFormula('sqrt(9) + Math.max(2, 4) + 2 ** 3 ** 2', values), 519)
  assert.equal(evaluateFormula('Math.round(1.25) + round(1.25, 1)', values), 2.3)
})

test('BMS formulas reject syntax outside the expression allowlist, including inactive branches', () => {
  for (const expression of ['width.label', 'width = 2', '[1, 2]', 'unknown(1)', 'if(false, unknown(1), 0)', 'if(true, 1)', '0 '.repeat(2050)]) {
    assert.throws(() => evaluateFormula(expression, { width: 1200 }), /неподдерживаемое выражение/)
  }
})

test('JWT requires configured key, checks expiry and grants only permitted roles', async () => {
  const original = process.env.JWT_SECRET
  const app = Fastify()
  try {
    delete process.env.JWT_SECRET
    await assert.rejects(registerPlugins(app, async identity => identity), /JWT_SECRET/)
    process.env.JWT_SECRET = 'change-me-in-production'
    await assert.rejects(registerPlugins(app, async identity => identity), /JWT_SECRET/)
    process.env.JWT_SECRET = 'isolated-test-key'
    await registerPlugins(app, async identity => identity)
    await app.register(authRoutes, { prefix: '/auth' })
    app.get('/owner', { preHandler: requireRole(Role.OWNER) }, async () => ({ ok: true }))
    await app.ready()
    const user = app.jwt.sign({ id: 'guest', role: 'GUEST' })
    const valid = app.jwt.sign({ id: 'owner', role: 'OWNER' }, { expiresIn: '8h' })
    const expired = app.jwt.sign({ id: 'owner', role: 'OWNER', exp: 1 })
    for (const [token, expected] of [[user, 403], [expired, 401], [valid, 200]] as const) {
      const result = await app.inject({ url: '/owner', headers: { authorization: `Bearer ${token}` } })
      assert.equal(result.statusCode, expected)
    }
    assert.equal((await app.inject({ url: '/owner', cookies: { refreshToken: valid } })).statusCode, 401)
    assert.equal((await app.inject({ method: 'POST', url: '/auth/login', payload: { login: {}, password: 'synthetic' } })).statusCode, 400)
    assert.equal((await app.inject({ method: 'POST', url: '/auth/login', payload: { login: 'test', password: 'a'.repeat(5000) } })).statusCode, 413)
  } finally {
    await app.close()
    if (original === undefined) delete process.env.JWT_SECRET
    else process.env.JWT_SECRET = original
  }
})

test('operational endpoints isolate DB readiness and avoid exposing internal failures', async () => {
  let online = false
  let pending: Promise<void> | undefined
  let probes = 0
  const app = Fastify()
  registerOperations(app, async () => {
    probes++
    if (pending) await pending
    if (!online) throw new Error('test internal detail')
  })
  app.get('/fail', async () => { throw Object.assign(new Error('test internal detail'), { code: 'P1017' }) })
  app.get('/initial-connect-failure', async () => {
    throw new Prisma.PrismaClientInitializationError('test internal detail', Prisma.prismaVersion.client, 'P1001')
  })
  app.get('/upload', async (_request, reply) => {
    reply.type('text/html')
    hardenUploadResponse(reply)
    return 'synthetic upload'
  })
  try {
    assert.equal((await app.inject('/health/live')).statusCode, 200)
    let unblock!: () => void
    pending = new Promise(resolve => { unblock = resolve })
    const checks = await Promise.all([app.inject('/health/ready'), app.inject('/health/ready')])
    assert.deepEqual(checks.map(result => result.statusCode), [503, 503])
    assert.equal(probes, 1)
    unblock()
    pending = undefined
    await new Promise(resolve => setImmediate(resolve))
    online = true
    assert.equal((await app.inject('/health/ready')).statusCode, 200)
    const error = await app.inject('/fail')
    assert.equal(error.statusCode, 503)
    assert.equal(error.json().error.correlationId, error.headers['x-request-id'])
    assert.doesNotMatch(error.body, /test internal detail/)
    const startupConnectionError = await app.inject('/initial-connect-failure')
    assert.equal(startupConnectionError.statusCode, 503)
    assert.equal(startupConnectionError.json().error.code, 'DATABASE_UNAVAILABLE')
    assert.doesNotMatch(startupConnectionError.body, /test internal detail/)
    const upload = await app.inject('/upload')
    assert.equal(upload.headers['content-disposition'], 'attachment')
    assert.match(String(upload.headers['content-security-policy']), /sandbox/)
  } finally { await app.close() }
})
