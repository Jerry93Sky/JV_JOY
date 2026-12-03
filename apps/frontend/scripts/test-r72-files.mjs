import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright'

const [action, report] = process.argv.slice(2)
const port = { source: 3375, restore: 3376, 'r73-soak': 3384, 'r73-upgrade': 3382 }[action]
assert.ok(port && report)
const base = 'http://127.0.0.1:' + port
const adminPassword = process.env.JV_TEST_PASSWORD
assert.ok(adminPassword)
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

async function request(url, { method = 'GET', token, data, expected = 200 } = {}) {
  const headers = token ? { Authorization: 'Bearer ' + token } : {}
  if (data !== undefined && !(data instanceof FormData)) headers['Content-Type'] = 'application/json'
  const response = await fetch(base + url, {
    method, headers, body: data instanceof FormData || data === undefined ? data : JSON.stringify(data),
    signal: AbortSignal.timeout(90_000), redirect: 'manual',
  })
  assert.equal(response.status, expected, method + ' ' + url + ' expected ' + expected)
  return response
}

async function json(url, options) {
  return (await request(url, options)).json()
}

const admin = await json('/api/auth/login', { method: 'POST', data: { login: 'admin', password: adminPassword } })
assert.equal(admin.user.role, 'OWNER')
const token = admin.token
const post = (url, data, expected = 201, credentials = token) => json('/api' + url, { method: 'POST', token: credentials, data, expected })
const patch = (url, data, expected = 200, credentials = token) => request('/api' + url, { method: 'PATCH', token: credentials, data, expected })
const get = (url, credentials = token, expected = 200) => json('/api' + url, { token: credentials, expected })

async function sameFile(file, credentials = token) {
  const response = await request('/api' + file.url, { token: credentials })
  assert.match(response.headers.get('cache-control'), /no-store/)
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(response.headers.get('content-type'), file.mime)
  assert.equal(sha(Buffer.from(await response.arrayBuffer())), file.sha256)
}

if (action === 'restore' || action === 'r73-upgrade') {
  const evidence = JSON.parse(await readFile(report, 'utf8'))
  for (const file of evidence.files) {
    await sameFile(file)
    await request(file.url, { expected: 401 })
  }
  for (const dealId of evidence.deals) {
    const restored = await get('/deals/' + dealId)
    assert.ok(restored.files.length > 0)
  }
  const revisions = await get('/jv/orders/' + evidence.orderId + '/revisions')
  assert.equal(revisions.length, evidence.revisions)
  const invoice = await get('/jv/deals/' + evidence.commercialDealId + '/invoice-drafts/' + evidence.invoiceId)
  assert.equal(invoice.id, evidence.invoiceId)
  const proposal = await get('/jv/proposal-issuance/' + evidence.proposalId)
  assert.equal(proposal.issue?.number, evidence.issuedNumber)
  console.log(JSON.stringify({ operation: 'restore-http', matchedFiles: evidence.files.length, deals: evidence.deals.length, revisions: revisions.length, issuedProposal: true, invoiceDraft: true }))
} else {
  const run = randomUUID().replaceAll('-', '').slice(0, 10)
  const userCredentials = { login: 'r72-file-' + run, password: randomUUID() }
  const worker = await post('/users', { ...userCredentials, firstName: 'Test', lastName: 'Attachment', role: 'USER' })
  const guestCredentials = { login: 'r72-guest-' + run, password: randomUUID() }
  await post('/users', { ...guestCredentials, firstName: 'Test', lastName: 'Guest', role: 'GUEST' })
  const member = (await post('/auth/login', userCredentials, 200)).token
  const guest = (await post('/auth/login', guestCredentials, 200)).token
  const companies = []
  for (let n = 0; n < 3; n++) companies.push(await post('/companies', { name: `R72 recovery ${run} ${n}`, type: 'OOO' }))
  const contacts = []
  for (const [index, company] of companies.entries()) {
    contacts.push(await post('/contacts', { firstName: 'Test', lastName: 'Recovery', phone: `r72-${run}-${index}`, companyIds: [company.id] }))
  }
  const privateDeal = await post('/deals', { contactId: contacts[0].id, companyId: companies[0].id, assigneeId: admin.user.id, direction: 'PRIVATE' })
  const assignedDeal = await post('/deals', { contactId: contacts[1].id, companyId: companies[1].id, assigneeId: worker.id, direction: 'PRIVATE' })
  for (const [index, priceFormula] of ['round(width / 3, 2)', 'Math.sin(1)', 'width + ),'].entries()) {
    await post('/settings/services', { name: `R72 formula ${run} ${index}`, priceFormula })
  }
  const pdfName = 'r72-synthetic.pdf'
  const pngName = 'r72-synthetic.png'
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9YcQSM0AAAAASUVORK5CYII=', 'base64')
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const evidence = { files: [], deals: [privateDeal.id, assignedDeal.id] }
  async function upload(route, name, bytes, mime, credentials = token, expected = 200) {
    const form = new FormData()
    form.append('file', new Blob([bytes], { type: mime }), name)
    const result = await post(route, form, expected, credentials)
    if (expected !== 200) return
    const file = { url: (result.file ?? result).url, sha256: sha(bytes), mime }
    evidence.files.push(file)
    return file
  }
  try {
    const context = await browser.newContext({ acceptDownloads: true })
    const synthetic = await context.newPage()
    await synthetic.setContent('<p>JV R7.2 synthetic recovery test</p>')
    const pdf = await synthetic.pdf()
    await synthetic.close()
    const a = await upload('/deals/' + privateDeal.id + '/upload', pdfName, pdf, 'application/pdf')
    const b = await upload('/deals/' + assignedDeal.id + '/upload', pngName, png, 'image/png', member)
    await upload('/companies/' + companies[0].id + '/upload', pngName, png, 'image/png')
    await upload('/deals/' + privateDeal.id + '/upload', 'opaque.txt', Buffer.from('R72 opaque synthetic data'), 'application/octet-stream')
    await upload('/deals/' + privateDeal.id + '/upload', 'r72-large.bin', Buffer.alloc(20 * 1024 * 1024, 17), 'application/octet-stream')
    await upload('/deals/' + privateDeal.id + '/upload', 'r72-too-large.bin', Buffer.alloc(51 * 1024 * 1024), 'application/octet-stream', token, 413)
    assert.match((await request('/api' + a.url, { token, method: 'HEAD' })).headers.get('content-disposition'), /^inline;/)
    assert.match((await request('/api' + a.url + '?download=1', { token, method: 'HEAD' })).headers.get('content-disposition'), /^attachment;/)
    await request(a.url, { expected: 401 })
    await request('/api' + a.url, { expected: 401 })
    await request('/api' + a.url, { token: member, expected: 404 })
    await request('/api' + a.url, { token: guest, expected: 404 })
    await request('/api' + a.url.replace(privateDeal.id, assignedDeal.id), { token: member, expected: 404 })
    await request('/api/deals/' + privateDeal.id, { token: member, expected: 404 })
    await patch('/deals/' + privateDeal.id, { assigneeId: worker.id }, 404, member)
    await patch('/deals/' + assignedDeal.id, { assigneeId: admin.user.id }, 403, member)
    await patch('/deals/' + assignedDeal.id + '/extras', { creatorId: worker.id }, 400, member)
    await request('/api' + b.url.replace(/[^/]+$/, 'missing.png'), { token, expected: 404 })
    await request('/api/jv/orders', { token: member, expected: 403 })
    await request('/api/jv/orders/results/' + 'a'.repeat(43) + '/trace', { token: member, expected: 403 })
    await sameFile(b, member)
    await request('/api' + evidence.files[2].url, { token: member, expected: 404 })
    await Promise.all([...evidence.files, evidence.files[4], evidence.files[4], evidence.files[4]].map(file => sameFile(file)))
    await patch('/users/' + worker.id, { role: 'OWNER' }, 403)
    await patch('/users/' + worker.id, { role: 'ADMIN' })
    await request('/api' + a.url, { token: member })
    await patch('/users/' + worker.id, { role: 'USER' })
    await request('/api' + a.url, { token: member, expected: 404 })
    await patch('/users/' + worker.id, { isActive: false })
    await request('/api' + b.url, { token: member, expected: 401 })

    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(base + '/login')
    assert.equal(new URL(page.url()).origin, base)
    await page.getByLabel('Логин', { exact: true }).fill('admin')
    await page.getByLabel('Пароль', { exact: true }).fill(adminPassword)
    await page.getByRole('button', { name: 'Войти', exact: true }).click()
    await page.waitForURL(url => url.pathname !== '/login')
    await page.goto(base + '/deals?open=deal:' + assignedDeal.id)
    const preview = page.waitForEvent('popup')
    await page.getByRole('button', { name: pngName, exact: true }).click()
    const popup = await preview
    await popup.waitForURL(url => url.protocol === 'blob:')
    assert.equal(await popup.locator('img').evaluate(img => img.naturalWidth), 1)
    await popup.close()
    await page.goto(base + '/deals?open=deal:' + privateDeal.id)
    const pdfResponse = page.waitForResponse(response => response.url().endsWith(a.url))
    const pdfPopup = page.waitForEvent('popup')
    await page.getByRole('button', { name: pdfName, exact: true }).click()
    assert.equal((await pdfResponse).headers()['content-type'], 'application/pdf')
    const viewer = await pdfPopup
    await viewer.waitForURL(url => url.protocol === 'blob:')
    await viewer.close()
    const downloading = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Скачать ' + pdfName, exact: true }).click()
    const received = await downloading
    assert.equal(received.suggestedFilename(), pdfName)
    assert.equal(sha(await readFile(await received.path())), a.sha256)
    await page.goto(base + '/clients?open=company:' + companies[0].id)
    await page.getByRole('heading', { name: 'Файлы компании', exact: true }).waitFor()
    const companyImage = page.waitForEvent('popup')
    await page.getByRole('button', { name: pngName, exact: true }).click()
    const companyViewer = await companyImage
    await companyViewer.waitForURL(url => url.protocol === 'blob:')
    assert.equal(await companyViewer.locator('img').evaluate(img => img.naturalWidth), 1)
    await companyViewer.close()
    assert.deepEqual(errors, [])
    const orders = await get('/jv/orders')
    for (const issued of (await get('/jv/proposal-issuance')).items) {
      if (!issued.issue) continue
      const document = await get('/jv/proposal-issuance/' + issued.id)
      const dealId = document.deal?.id
      if (!dealId) continue
      const invoice = (await get('/jv/deals/' + dealId + '/invoice-drafts')).items.find(draft => draft.proposalId === issued.id)
      const order = orders.find(item => item.number === issued.order.number)
      if (!invoice || !order) continue
      const saved = await get('/jv/orders/' + order.id)
      evidence.commercialDealId = dealId
      const replica = await post('/jv/orders', { ...saved.draft, contactId: contacts[0].id, dealId: privateDeal.id })
      await request('/api/jv/orders/' + replica.id, { method: 'PUT', token, data: { version: 1,
        draft: { ...saved.draft, contactId: contacts[1].id, dealId: privateDeal.id } } })
      evidence.orderId = replica.id
      evidence.revisions = (await get('/jv/orders/' + replica.id + '/revisions')).length
      evidence.invoiceId = invoice.id
      evidence.proposalId = issued.id
      evidence.issuedNumber = document.issue.number
      break
    }
    assert.ok(evidence.revisions >= 2 && evidence.invoiceId && evidence.proposalId, 'Run the isolated Chrome commerce flow before this drill.')
    await writeFile(report, JSON.stringify(evidence, null, 2))
    console.log(JSON.stringify({ operation: 'source-http', files: evidence.files.length, concurrentDownloads: 8, maxTestFileMiB: 20,
      rejectedFileMiB: 51, googleChrome: browser.version(), png: true, pdf: true, companyCard: true, exactDownload: true, oldTokenRevoked: true }))
  } finally { await browser.close() }
}
