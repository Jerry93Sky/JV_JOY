import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import test from 'node:test'
import bcrypt from 'bcryptjs'
import Fastify from 'fastify'
import type { Role } from '@prisma/client'
import { registerPlugins } from '../../src/plugins'
import { registerRoutes } from '../../src/routes'
import { registerOperations } from '../../src/lib/operations'
import { prisma } from '../../src/lib/prisma'

test('legacy BMS enforces staff, management and deal permissions with current PostgreSQL roles', async () => {
  const db = new URL(process.env.DATABASE_URL ?? 'http://invalid')
  const testDatabase = db.pathname === '/jvtest'
    || (db.pathname === '/jv_r73' && db.port === '55474' && db.username === 'r73test')
    || (db.pathname === '/jv_r73_lab' && db.port === '55476' && db.username === 'r73lab')
  assert.ok(db.hostname === '127.0.0.1' && testDatabase, 'Use the isolated PostgreSQL R7.3 or CI database.')
  process.env.JWT_SECRET = randomBytes(32).toString('hex')
  const app = Fastify()
  await registerPlugins(app)
  registerOperations(app, () => prisma.$queryRaw`SELECT 1`)
  await registerRoutes(app)

  const run = 'r73-' + randomUUID()
  const password = randomUUID()
  const passwordHash = await bcrypt.hash(password, 10)
  async function login(role: Role, name: string) {
    const login = run + '-' + name
    const user = await prisma.user.create({ data: { login, password: passwordHash, role, firstName: 'Synthetic', lastName: name } })
    const response = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { login, password } })
    assert.equal(response.statusCode, 200)
    return { id: user.id, auth: { authorization: 'Bearer ' + response.json().token } }
  }
  const owner = await login('OWNER', 'owner')
  const admin = await login('ADMIN', 'admin')
  const user = await login('USER', 'user')
  const engineer = await login('ENGINEER', 'engineer')
  const guest = await login('GUEST', 'guest')

  const managers = [
    '/finance/summary?from=2026-01-01&to=2026-01-31', '/finance/expenses', '/finance/expense-categories',
    '/finance/services-comparison?from=2026-01-01&to=2026-01-31', '/finance/analytics?from=2026-01-01&to=2026-01-31',
    '/receipts', '/writeoffs', '/settings', '/settings/discount-thresholds',
  ]
  const staff = ['/products', '/products/types', '/suppliers', '/settings/services', '/systems',
    '/glass-types', '/vendors', '/contacts', '/companies', '/deals', '/leads', '/users']

  try {
    for (const route of managers) {
      for (const identity of [owner, admin, user, engineer, guest, null]) {
        const response = await app.inject({ url: '/api' + route, headers: identity?.auth })
        assert.equal(response.statusCode, !identity ? 401 : [owner, admin].includes(identity) ? 200 : 403, route)
      }
    }
    for (const route of staff) {
      for (const identity of [owner, admin, user, engineer, guest, null]) {
        const response = await app.inject({ url: '/api' + route, headers: identity?.auth })
        assert.equal(response.statusCode, !identity ? 401 : identity === guest ? 403 : 200, route)
      }
    }

    const assigned = (await app.inject({ url: '/api/users', headers: user.auth })).json()
    assert.ok(assigned.some((entry: { id: string }) => entry.id === engineer.id))
    assert.ok(assigned.every((entry: Record<string, unknown>) => entry.id !== guest.id && !('login' in entry) && !('role' in entry)))
    const managed = (await app.inject({ url: '/api/users', headers: owner.auth })).json()
    assert.ok(managed.some((entry: { id: string; login?: string }) => entry.id === guest.id && !!entry.login))

    const contact = await prisma.contact.create({ data: { firstName: 'R73', lastName: 'Contact', phone: run } })
    const company = await prisma.company.create({ data: { name: run, type: 'OOO',
      bankAccounts: { create: { accountNum: 'synthetic', bik: 'synthetic' } } } })
    const supplier = await prisma.supplier.create({ data: { name: run } })
    const productType = await prisma.productType.create({ data: { name: run } })
    const product = await prisma.product.create({ data: { sku: run, typeId: productType.id, unit: 'шт', name: run } })
    const deal = await prisma.deal.create({ data: { number: run, direction: 'PRIVATE',
      contactId: contact.id, companyId: company.id, creatorId: user.id, assigneeId: user.id } })

    const deniedWrites = [
      ['POST', '/products'], ['PATCH', '/products/' + product.id], ['POST', '/receipts'],
      ['POST', '/writeoffs'], ['POST', '/suppliers'], ['POST', '/finance/expenses'],
      ['POST', '/finance/expense-categories'], ['DELETE', '/contacts/' + contact.id], ['DELETE', '/companies/' + company.id],
    ] as const
    for (const [method, route] of deniedWrites) {
      for (const identity of [user, engineer, guest]) {
        const response = await app.inject({ method, url: '/api' + route, headers: identity.auth, payload: {} })
        assert.equal(response.statusCode, 403, method + ' ' + route)
      }
    }
    const ownsDeal = await app.inject({ url: '/api/deals/' + deal.id, headers: user.auth })
    assert.equal(ownsDeal.statusCode, 200)
    assert.equal((await app.inject({ url: '/api/deals/' + deal.id, headers: engineer.auth })).statusCode, 404)
    const code = (method: 'GET' | 'PATCH' | 'POST', route: string, identity: typeof owner, payload?: object) =>
      app.inject({ method, url: '/api' + route, headers: identity.auth, payload }).then(result => result.statusCode)
    const dealRoute = '/deals/' + deal.id
    assert.equal(await code('PATCH', dealRoute, user, { assigneeId: engineer.id }), 403)
    assert.equal(await code('PATCH', dealRoute, owner, { stage: 'COMPLETED' }), 400)
    assert.equal(await code('GET', '/leads/' + deal.id, owner), 404)
    const lead = await prisma.deal.create({ data: { number: run + '-lead', direction: 'PRIVATE',
      contactId: contact.id, creatorId: user.id, assigneeId: user.id, isLead: true } })
    assert.equal(await code('GET', '/leads/' + lead.id, user), 200)
    assert.equal(await code('GET', '/deals/' + lead.id, user), 404)
    await prisma.deal.update({ where: { id: deal.id }, data: { stage: 'COMPLETED' } })
    for (const identity of [owner, admin, user]) {
      assert.equal(await code('GET', dealRoute, identity), 200)
      assert.equal(await code('PATCH', dealRoute, identity, { address: 'synthetic closed edit' }), 409)
      assert.equal(await code('POST', dealRoute + '/tasks', identity, {}), 409)
    }
    assert.equal(await code('PATCH', dealRoute, engineer, { address: 'synthetic foreign edit' }), 404)
    assert.equal((await app.inject({ url: '/api/jv/deals/' + deal.id + '/issued-proposals', headers: engineer.auth })).statusCode, 200)
    const staffCompany = (await app.inject({ url: '/api/companies/' + company.id, headers: user.auth })).json()
    assert.equal('turnoverLastYear' in staffCompany, false)
    assert.equal('bankAccounts' in staffCompany, false)
    assert.equal(typeof staffCompany.currentDiscount, 'number')
    const companyRoute = '/api/companies/' + company.id
    const staffEdit = await app.inject({ method: 'PATCH', url: companyRoute, headers: user.auth, payload: { name: run + '-CRM' } })
    assert.equal(staffEdit.statusCode, 200)
    const staffBank = await app.inject({ method: 'PATCH', url: companyRoute, headers: user.auth, payload: { bankAccounts: [] } })
    assert.equal(staffBank.statusCode, 403)
    assert.equal(await prisma.bankAccount.count({ where: { companyId: company.id } }), 1)
    const managerBank = await app.inject({ method: 'PATCH', url: companyRoute, headers: admin.auth,
      payload: { bankAccounts: [{ accountNum: 'synthetic-updated', bik: 'synthetic' }] } })
    assert.equal(managerBank.statusCode, 200)
    assert.equal(managerBank.json().bankAccounts[0].accountNum, 'synthetic-updated')

    const write = await app.inject({ method: 'PATCH', url: '/api/products/' + product.id, headers: admin.auth, payload: { priceRetail: 100 } })
    assert.equal(write.statusCode, 200)
    assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).priceRetail.toNumber(), 100)
    const receipt = await app.inject({ method: 'POST', url: '/api/receipts', headers: owner.auth,
      payload: { supplierId: supplier.id, items: [{ productId: product.id, quantity: 2, costPrice: 42 }] } })
    assert.equal(receipt.statusCode, 201)
    assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).quantity.toNumber(), 2)

    await prisma.user.update({ where: { id: admin.id }, data: { role: 'USER' } })
    assert.equal((await app.inject({ url: '/api/receipts', headers: admin.auth })).statusCode, 403)
    assert.equal((await app.inject({ url: '/api/products', headers: admin.auth })).statusCode, 200)
    await prisma.user.update({ where: { id: admin.id }, data: { isActive: false } })
    assert.equal((await app.inject({ url: '/api/products', headers: admin.auth })).statusCode, 401)
  } finally {
    await app.close()
    await prisma.$disconnect()
  }
})
