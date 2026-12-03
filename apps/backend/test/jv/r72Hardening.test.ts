import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import test from 'node:test'
import Fastify from 'fastify'
import { sign } from 'jsonwebtoken'
import { registerPlugins } from '../../src/plugins'
import { requireRole } from '../../src/lib/auth'
import { authRoutes } from '../../src/routes/auth'
import { parseUploadKey } from '../../src/routes/files'
import { evaluateFormula, inspectFormula } from '../../src/lib/formulaEngine'

test('JWT needs matching signature, algorithm, expiration and claims; live permissions are authoritative', async () => {
  const secret = randomBytes(32).toString('hex')
  process.env.JWT_SECRET = secret
  let role: 'OWNER' | 'USER' | null = 'OWNER'
  const app = Fastify()
  await registerPlugins(app, async identity => role && { id: identity.id, role })
  app.get('/owner', { preHandler: requireRole('OWNER') }, async () => ({ ok: true }))
  const session = app.jwt.sign({ id: 'synthetic-user', role: 'OWNER' })
  const request = (token: string) => app.inject({ url: '/owner', headers: { authorization: `Bearer ${token}` } })
  try {
    assert.equal((await request(session)).statusCode, 200)
    const signed = [
      sign({ id: 'synthetic-user', role: 'OWNER' }, randomBytes(32), { expiresIn: '1h' }),
      sign({ id: 'synthetic-user', role: 'OWNER' }, secret, { expiresIn: -1 }),
      sign({ id: 'synthetic-user', role: 'OWNER' }, secret, { algorithm: 'HS384', expiresIn: '1h' }),
      sign({ id: 'synthetic-user', role: 'OWNER' }, secret),
      sign({ role: 'OWNER' }, secret, { expiresIn: '1h' }),
      sign({ id: 'synthetic-user', role: 'UNKNOWN' }, secret, { expiresIn: '1h' }),
    ]
    for (const token of signed) assert.equal((await request(token)).statusCode, 401)
    role = 'USER'
    assert.equal((await request(session)).statusCode, 403)
    role = null
    assert.equal((await request(session)).statusCode, 401)
  } finally { await app.close() }
})

test('login and protected requests exhaust independent quotas; forwarding headers do not reset login limit', async () => {
  process.env.JWT_SECRET = randomBytes(32).toString('hex')
  process.env.BMS_RATE_LOGIN = '1'
  process.env.BMS_RATE_PREVIEW = '1'
  const app = Fastify()
  try {
    await registerPlugins(app, async identity => identity)
    await app.register(authRoutes, { prefix: '/api/auth' })
    app.post('/api/jv/orders/calculate-preview-v1', { preHandler: requireRole('OWNER') }, async () => ({ ok: true }))
    const login = (ip: string) => app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-forwarded-for': ip }, payload: {} })
    assert.equal((await login('192.0.2.1')).statusCode, 400)
    const limited = await login('192.0.2.2')
    assert.equal(limited.statusCode, 429)
    assert.ok(Number(limited.headers['retry-after']) > 0)
    const preview = (id: string) => app.inject({ method: 'POST', url: '/api/jv/orders/calculate-preview-v1',
      headers: { authorization: `Bearer ${app.jwt.sign({ id, role: 'OWNER' })}` }, payload: {} })
    assert.equal((await preview('first')).statusCode, 200)
    assert.equal((await preview('first')).statusCode, 429)
    assert.equal((await preview('second')).statusCode, 200)
  } finally {
    await app.close()
    delete process.env.BMS_RATE_LOGIN
    delete process.env.BMS_RATE_PREVIEW
  }
})

test('file keys accept only stored upload shapes', () => {
  assert.deepEqual(parseUploadKey('deals/example/file.pdf'), { kind: 'deals', id: 'example', name: 'file.pdf' })
  assert.deepEqual(parseUploadKey('receipts/file.png'), { kind: 'receipts', id: null, name: 'file.png' })
  for (const key of ['deals//file.pdf', 'companies/example', 'deals/example/file.pdf.partial', 'unknown/file.pdf']) {
    assert.equal(parseUploadKey(key), null)
  }
})

test('formula preflight uses the runtime AST compiler without invoking variable lookup or arithmetic', () => {
  const vectors = [
    { source: 'if(width>100, round(width/3, 2), 0)', input: { width: 120.5 }, expected: 40.17 },
    { source: 'Math.floor(4.5) + sqrt(16) * 2', input: {}, expected: 12 },
    { source: 'if(false, missing, 5)', input: {}, expected: 5 },
  ]
  for (const { source, input, expected } of vectors) {
    assert.deepEqual(inspectFormula(source), { compatible: true })
    assert.equal(evaluateFormula(source, input as Record<string, number>), expected)
  }
  assert.deepEqual(inspectFormula('width + ),'), { compatible: false, reason: 'SYNTAX' })
  assert.deepEqual(inspectFormula('Math.sin(1)'), { compatible: false, reason: 'UNSUPPORTED_FUNCTION' })
  assert.deepEqual(inspectFormula('width.value'), { compatible: false, reason: 'MemberExpression' })
  assert.deepEqual(inspectFormula(' '.repeat(4097)), { compatible: false, reason: 'LENGTH_LIMIT' })
})
