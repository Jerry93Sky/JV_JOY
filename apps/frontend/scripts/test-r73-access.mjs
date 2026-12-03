import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'

const origin = 'http://127.0.0.1:3378'
const adminPassword = process.env.JV_TEST_PASSWORD
assert.ok(adminPassword, 'Set JV_TEST_PASSWORD for the isolated R7.3 backend.')
assert.equal((await fetch(origin + '/health/ready')).status, 200)

async function request(path, { method = 'GET', token, data, status = 200 } = {}) {
  const headers = token ? { Authorization: 'Bearer ' + token } : {}
  const multipart = data instanceof FormData
  if (data !== undefined && !multipart) headers['Content-Type'] = 'application/json'
  const response = await fetch(origin + path, { method, headers, signal: AbortSignal.timeout(15_000),
    body: data === undefined || multipart ? data : JSON.stringify(data) })
  assert.equal(response.status, status, method + ' ' + path)
  return response
}

const ownerCredentials = { login: 'admin', password: adminPassword }
const owner = await (await request('/api/auth/login', { method: 'POST', data: ownerCredentials })).json()
assert.equal(owner.user.role, 'OWNER')
const seed = async (path, data, status = 201) => (await request('/api' + path,
  { method: 'POST', token: owner.token, data, status })).json()
const id = randomUUID()
const staff = { login: 'r73-staff-' + id, password: randomUUID() }
const guest = { login: 'r73-guest-' + id, password: randomUUID() }
await seed('/users', { ...staff, role: 'USER', firstName: 'Synthetic', lastName: 'R73 staff' })
await seed('/users', { ...guest, role: 'GUEST', firstName: 'Synthetic', lastName: 'R73 guest' })
const contact = await seed('/contacts', { firstName: 'Synthetic', lastName: 'R73 contact', phone: id })
const company = await seed('/companies', { name: 'R73 company ' + id, type: 'OOO',
  bankAccounts: [{ accountNum: 'synthetic', bik: 'synthetic' }] })
const deal = await seed('/deals', { contactId: contact.id, assigneeId: owner.user.id, direction: 'PRIVATE' })
const bytes = Buffer.from('R7.3 isolated attachment\n')
const file = new FormData()
file.append('file', new Blob([bytes], { type: 'text/plain' }), 'r73-fixture.txt')
const uploaded = await seed('/deals/' + deal.id + '/upload', file, 200)
await request(uploaded.file.url, { status: 401 })
const direct = await request('/api' + uploaded.file.url, { token: owner.token })
assert.equal(direct.headers.get('x-content-type-options'), 'nosniff')
assert.deepEqual(Buffer.from(await direct.arrayBuffer()), bytes)

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const errors = []
const denied = 'У вашей роли нет доступа к этому разделу.'
async function signIn(credentials) {
  const context = await browser.newContext({ acceptDownloads: true })
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(origin + '/login')
  assert.equal(new URL(page.url()).origin, origin)
  await page.getByLabel('Логин', { exact: true }).fill(credentials.login)
  await page.getByLabel('Пароль', { exact: true }).fill(credentials.password)
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await page.waitForURL(url => url.pathname === '/leads')
  return { context, page }
}

try {
  const manager = await signIn(ownerCredentials)
  await manager.page.goto(origin + '/warehouse')
  await manager.page.getByRole('button', { name: 'Добавить товар' }).waitFor()
  await manager.page.getByRole('button', { name: 'Приход', exact: true }).waitFor()
  await manager.page.goto(origin + '/deals?open=deal:' + deal.id)
  const download = manager.page.waitForEvent('download')
  await manager.page.getByRole('button', { name: 'Скачать r73-fixture.txt' }).click()
  assert.deepEqual(await readFile(await (await download).path()), bytes)
  await manager.context.close()

  const employee = await signIn(staff)
  await employee.page.goto(origin + '/warehouse')
  await employee.page.getByRole('heading', { name: 'Склад', exact: true }).waitFor()
  assert.equal(await employee.page.getByRole('button', { name: 'Приход', exact: true }).count(), 0)
  assert.equal(await employee.page.getByRole('button', { name: 'Добавить товар' }).count(), 0)
  assert.equal(await employee.page.getByRole('link', { name: 'Финансы', exact: true }).count(), 0)
  for (const path of ['/finance', '/settings', '/systems']) {
    await employee.page.goto(origin + path)
    await employee.page.getByText(denied, { exact: true }).waitFor()
  }
  await employee.page.goto(origin + '/clients')
  await employee.page.getByRole('button', { name: 'Добавить контакт' }).waitFor()
  assert.equal(await employee.page.getByRole('button', { name: 'Удалить контакт' }).count(), 0)
  await employee.page.goto(origin + '/clients?open=company:' + company.id)
  await employee.page.getByRole('heading', { name: company.name, exact: false }).waitFor()
  await employee.page.getByRole('button', { name: 'Редактировать', exact: true }).click()
  const companyEditor = employee.page.getByRole('dialog', { name: 'Редактировать компанию' })
  await companyEditor.waitFor()
  assert.equal(await companyEditor.getByText('Расчётные счета', { exact: true }).count(), 0)
  await employee.context.close()

  const visitor = await signIn(guest)
  await visitor.page.getByText(denied, { exact: true }).waitFor()
  for (const path of ['/clients', '/warehouse', '/finance']) {
    await visitor.page.goto(origin + path)
    await visitor.page.getByText(denied, { exact: true }).waitFor()
  }
  await visitor.context.close()
  assert.deepEqual(errors, [])
  console.log(`PASS Chrome ${browser.version()} OWNER, staff, GUEST, multipart and authorized exact download`)
} finally {
  await browser.close()
}
