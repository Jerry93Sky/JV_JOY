import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

const [action, report] = process.argv.slice(2)
const port = { seed: 3381, upgrade: 3382, rollback: 3383, 'formula-pricing': 3382 }[action]
assert.ok(port && report, 'Use seed, upgrade, rollback or formula-pricing with a local evidence file.')
const url = 'http://127.0.0.1:' + port
const lab = JSON.parse(await readFile(new URL('../../r73-lab.env.local', import.meta.url), 'utf8'))
const chromeRequire = createRequire(new URL('../../apps/frontend/package.json', import.meta.url))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value
const hashJson = value => sha(JSON.stringify(canonical(value)))

async function request(path, { method = 'GET', token, data, status = 200 } = {}) {
  const headers = token ? { Authorization: 'Bearer ' + token } : {}
  const form = data instanceof FormData
  if (!form && data !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetch(url + path, { method, headers, signal: AbortSignal.timeout(25_000), redirect: 'manual',
    body: form || data === undefined ? data : JSON.stringify(data) })
  assert.equal(response.status, status, method + ' ' + path)
  return response
}

const admin = await (await request('/api/auth/login', { method: 'POST',
  data: { login: 'admin', password: lab.ADMIN_INITIAL_PASSWORD } })).json()
assert.equal(admin.user.role, 'OWNER')
const token = admin.token
const get = async (path, credentials = token) => (await request('/api' + path, { token: credentials })).json()
const post = async (path, data, status = 201, credentials = token) => (await request('/api' + path,
  { method: 'POST', token: credentials, data, status })).json()
const patch = async (path, data, credentials = token, status = 200) =>
  request('/api' + path, { method: 'PATCH', token: credentials, data, status })

async function snapshots(evidence) {
  const issued = await get('/jv/proposal-issuance/' + evidence.proposalId)
  const invoice = await get('/jv/deals/' + evidence.commercialDealId + '/invoice-drafts/' + evidence.invoiceId)
  const order = await get('/jv/orders/' + evidence.orderId)
  const revisions = await get('/jv/orders/' + evidence.orderId + '/revisions')
  const calculations = await get('/jv/orders/' + evidence.orderId + '/calculation-snapshots')
  const frozen = await Promise.all(calculations.map(item => get('/jv/orders/' + evidence.orderId + '/calculation-snapshots/' + item.id)))
  assert.ok(revisions.length >= 2 && frozen.length > 0 && issued.issue && invoice.source?.commercial)
  return {
    issued: hashJson(issued), invoice: hashJson(invoice), order: hashJson(order), revisions: hashJson(revisions),
    frozen: hashJson(frozen), version: order.version, revisionCount: revisions.length,
    total: invoice.source.commercial.totalSalePrice,
  }
}

async function calculation(systemId, width) {
  const result = await post('/systems/' + systemId + '/calculate', { inputs: { width, height: 800, leaves: 2 } }, 200)
  assert.deepEqual(result.calcErrors, [])
  assert.deepEqual(result.componentErrors, [])
  assert.deepEqual(result.glassErrors, [])
  return {
    parameters: result.context, component: result.components[0]?.quantity,
    glass: result.glasses.map(({ widthMm, heightMm, quantity, totalSqm }) => ({ widthMm, heightMm, quantity, totalSqm })),
    install: result.install, warnings: result.warnings,
  }
}

if (action === 'seed') {
  const run = 'R73-' + randomUUID()
  const seed = { users: {}, files: [], deals: [] }
  for (const role of ['ADMIN', 'USER', 'ENGINEER', 'GUEST']) {
    const login = run + role
    const user = await post('/users', { login, password: lab.ADMIN_INITIAL_PASSWORD, role, firstName: 'Synthetic', lastName: role })
    seed.users[role] = { id: user.id, login }
  }
  const company = await post('/companies', { name: run, type: 'OOO', bankAccounts: [{ accountNum: 'synthetic', bik: 'synthetic' }] })
  const contact = await post('/contacts', { firstName: 'Synthetic', lastName: run, phone: run, companyIds: [company.id] })
  const supplier = await post('/suppliers', { name: run })
  const type = await post('/products/types', { name: run })
  const product = await post('/products', { name: run, sku: run, typeId: type.id, unit: 'шт', priceRetail: 125 })
  const receipt = await post('/receipts', { supplierId: supplier.id, items: [{ productId: product.id, quantity: 3, costPrice: 42 }] })
  const lead = await post('/leads', { contactId: contact.id, companyId: company.id, assigneeId: seed.users.USER.id })
  const privateDeal = await post('/deals', { contactId: contact.id, companyId: company.id, assigneeId: admin.user.id, direction: 'PRIVATE' })
  const closed = await post('/deals', { contactId: contact.id, companyId: company.id, assigneeId: seed.users.USER.id, direction: 'PRIVATE' })
  await patch('/deals/' + closed.id, { stage: 'COMPLETED' })
  Object.assign(seed, { company: company.id, contact: contact.id, lead: lead.id, receipt: receipt.id, product: product.id,
    deals: [privateDeal.id, closed.id], closed: closed.id })

  const system = await post('/systems', { name: run + ' supported' })
  const unsupported = await post('/systems', { name: run + ' needs review' })
  const params = '/systems/' + system.id + '/parameters'
  for (const [variable, formula] of [
    ['pitch', 'round(width / 7, 2)'], ['piece', 'if(width >= 1200, pitch * leaves, 0)'],
    ['offset', 'max(floor(width / 10), 0)'], ['difference', 'abs(width - 1200)'],
    ['rounded', 'ceil(height / 3)'], ['root', 'sqrt(16)'], ['label', '"JV" + leaves'],
    ['equal', 'width === 1200 && leaves === 2'], ['power', 'leaves ** 2 + width % 7'],
  ]) await post(params, { name: variable, variable, formula, type: 'NUMBER', paramKind: 'CALCULATED' })
  const invalidParams = '/systems/' + unsupported.id + '/parameters'
  for (const [variable, formula] of [['legacyCall', 'Math.sin(width)'], ['broken', 'width + )'], ['legacyIndex', 'label[0]']]) {
    await post(invalidParams, { name: variable, variable, formula, type: 'NUMBER', paramKind: 'CALCULATED' })
  }
  await patch('/systems/' + system.id, { installFormula: 'round(piece * 1.17, 2)', installCostFormula: 'round(piece / 2, 2)' })
  await post('/systems/' + system.id + '/components', { productId: product.id, formula: 'round(width / 1000, 3)' })
  await post('/systems/' + system.id + '/glasses', {
    name: 'Synthetic glass', widthFormula: 'width - 20', heightFormula: 'height - 10', quantityFormula: 'leaves', complexity: 'PLAIN',
  })
  await post('/settings/services', { name: run + ' service', priceFormula: 'round(width * 0.125, 2)' })
  seed.systemId = system.id
  seed.bms = await Promise.all([1199, 1200, 1201].map(width => calculation(system.id, width)))
  assert.deepEqual(seed.bms.map(result => result.parameters.piece), [0, 342.86, 343.14])

  const { chromium } = chromeRequire('playwright')
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  let pdf
  try {
    const page = await browser.newPage()
    await page.setContent('<p>Synthetic JV R7.3 rehearsal PDF</p>')
    pdf = await page.pdf()
  } finally { await browser.close() }
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9YcQSM0AAAAASUVORK5CYII=', 'base64')
  for (const [route, name, bytes, mime] of [
    ['/deals/' + privateDeal.id + '/upload', 'rehearsal.pdf', pdf, 'application/pdf'],
    ['/companies/' + company.id + '/upload', 'rehearsal.png', png, 'image/png'],
    ['/receipts/' + receipt.id + '/upload', 'receipt.png', png, 'image/png'],
  ]) {
    const form = new FormData()
    form.append('file', new Blob([bytes], { type: mime }), name)
    const result = await post(route, form, 200)
    seed.files.push({ url: (result.file ?? result).url, sha256: sha(bytes), mime })
  }

  const orders = await get('/jv/orders')
  for (const row of (await get('/jv/proposal-issuance')).items.filter(row => row.issue)) {
    const issued = await get('/jv/proposal-issuance/' + row.id)
    if (!issued.deal) continue
    const drafts = await get('/jv/deals/' + issued.deal.id + '/invoice-drafts')
    const invoice = drafts.items.find(item => item.proposalId === row.id)
    const order = orders.find(item => item.number === row.order.number)
    if (!invoice || !order) continue
    Object.assign(seed, { orderId: order.id, invoiceId: invoice.id, proposalId: row.id,
      commercialDealId: issued.deal.id, issuedNumber: issued.issue.number })
    break
  }
  assert.ok(seed.invoiceId, 'Run the isolated P6 commercial scenario before creating the rehearsal evidence.')
  seed.commercial = await snapshots(seed)
  await writeFile(report, JSON.stringify(seed, null, 2), { flag: 'wx' })
  console.log(JSON.stringify({ operation: 'seed', files: seed.files.length, formulaVectors: seed.bms.length, revisions: seed.commercial.revisionCount }))
} else if (action === 'formula-pricing') {
  const seed = JSON.parse(await readFile(report, 'utf8'))
  async function priceFormulas(port) {
    const base = 'http://127.0.0.1:' + port
    async function send(path, method, data, status, token) {
      const response = await fetch(base + '/api' + path, { method, signal: AbortSignal.timeout(25_000),
        headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
        body: JSON.stringify(data) })
      assert.equal(response.status, status, port + ' ' + path)
      return response.json()
    }
    const { user, token } = await send('/auth/login', 'POST', { login: 'admin', password: lab.ADMIN_INITIAL_PASSWORD }, 200)
    const system = await send('/systems', 'POST', { name: 'Synthetic pricing ' + randomUUID() }, 201, token)
    await send('/systems/' + system.id, 'PATCH', {
      glassFormula: 'round(width / 7, 2)', installFormula: 'width * 2',
    }, 200, token)
    const service = await send('/settings/services', 'POST', {
      name: 'Synthetic pricing ' + randomUUID(), priceFormula: 'round(width * 0.125, 2)',
    }, 201, token)
    const deal = await send('/deals', 'POST', { contactId: seed.contact, assigneeId: user.id,
      direction: 'PRIVATE', includeInstall: true, glassSupply: 'OURS' }, 201, token)
    await send('/deals/' + deal.id + '/systems', 'POST', {
      systemId: system.id, systemName: system.name, inputParams: { width: 1201 }, calcParams: {},
    }, 201, token)
    const { unitPrice } = await send('/deals/' + deal.id + '/services', 'POST', { serviceId: service.id }, 201, token)
    const { calcInstallPrice, calcGlassPrice } = await send('/deals/' + deal.id + '/recalc-extras', 'POST', {}, 200, token)
    return { service: Number(unitPrice), install: calcInstallPrice, glass: calcGlassPrice }
  }
  // Only the two restored rehearsal targets receive these extra synthetic rows.
  const results = await Promise.all([priceFormulas(3383), priceFormulas(3382)])
  assert.deepEqual(results[0], results[1])
  assert.deepEqual(results[1], { service: 150.13, install: 2402, glass: 171.57 * 1.3 })
  console.log(JSON.stringify({ operation: action, exactMatches: 3, values: results[1] }))
} else {
  const seed = JSON.parse(await readFile(report, 'utf8'))
  assert.deepEqual(await snapshots(seed), seed.commercial)
  assert.equal((await get('/contacts/' + seed.contact)).companies[0].company.id, seed.company)
  assert.equal((await get('/deals/' + seed.closed)).stage, 'COMPLETED')
  assert.equal((await get('/leads/' + seed.lead)).assigneeId, seed.users.USER.id)
  assert.equal((await get('/receipts/' + seed.receipt)).items[0].productId, seed.product)
  assert.deepEqual(await Promise.all([1199, 1200, 1201].map(width => calculation(seed.systemId, width))), seed.bms)
  const member = await post('/auth/login', { login: seed.users.USER.login, password: lab.ADMIN_INITIAL_PASSWORD }, 200)
  assert.equal(member.user.id, seed.users.USER.id)
  assert.equal(member.user.role, 'USER')
  for (const file of seed.files) {
    const download = await request(action === 'upgrade' ? '/api' + file.url : file.url, { token })
    assert.equal(sha(Buffer.from(await download.arrayBuffer())), file.sha256)
    if (action === 'upgrade') await request(file.url, { status: 401 })
  }
  if (action === 'upgrade') {
    await request('/api' + seed.files[0].url, { token: member.token, status: 404 })
    await request('/api/deals/' + seed.deals[0], { token: member.token, status: 404 })
    await patch('/deals/' + seed.closed, { address: 'Synthetic blocked edit' }, member.token, 409)
    await patch('/users/' + seed.users.USER.id, { isActive: false })
    await request('/api/deals/' + seed.closed, { token: member.token, status: 401 })
    await patch('/users/' + seed.users.USER.id, { isActive: true })
  }
  console.log(JSON.stringify({ operation: action, exactCommercialDocuments: true, exactLegacyCalculations: seed.bms.length,
    matchedFiles: seed.files.length, revisions: seed.commercial.revisionCount, oldPassword: true }))
}
