import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { makePriceWorkbook } from '../../../tools/r6/price-workbook-fixture.mjs'

const origin = process.env.JV_TEST_BACKEND ?? 'http://127.0.0.1:3318'
assert.ok(['http://127.0.0.1:3388', 'http://127.0.0.1:3318'].includes(origin))
const password = process.env.JV_TEST_PASSWORD
assert.ok(password)
let token
async function request(path, method = 'GET', body) {
  const response = await fetch(origin + '/api' + path, { method,
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000),
  })
  assert.ok(response.ok, path + ' → ' + response.status)
  return response.json()
}
token = (await request('/auth/login', 'POST', { login: 'admin', password })).token
const prefix = '/jv/price-catalogs/COMPLETATION'
const versions = await request(prefix + '/versions')
assert.equal(versions.activeVersionId, null, 'Start with the isolated baseline.')
const issuedRows = (await request('/jv/proposal-issuance')).items.filter(row => row.issue)
let old
for (const row of issuedRows) {
  const { deal } = await request('/jv/proposal-issuance/' + row.id)
  if (!deal) continue
  const invoices = await request('/jv/deals/' + deal.id + '/invoice-drafts')
  const invoice = invoices.items.find(x => x.proposalId === row.id)
  if (!invoice) continue
  const order = (await request('/jv/orders')).find(x => x.number === row.order.number)
  assert.ok(order)
  const captures = await request('/jv/orders/' + order.id + '/calculation-snapshots')
  assert.ok(captures.length)
  old = { order, paths: [
    '/jv/orders/' + order.id, '/jv/orders/' + order.id + '/revisions',
    '/jv/orders/' + order.id + '/calculation-snapshots/' + captures[0].id,
    '/jv/proposal-issuance/' + row.id, '/jv/deals/' + deal.id + '/invoice-drafts/' + invoice.id,
  ] }
  break
}
assert.ok(old, 'Run the isolated existing workflow for a historical issue and invoice draft.')
const historical = await Promise.all(old.paths.map(path => request(path)))
const draft = historical[0].draft
const previousDraft = await request('/jv/orders/calculate-preview-v1', 'POST', {
  profile: draft.profile, uiSchemaVersion: draft.uiSchemaVersion, rulesVersion: draft.rulesVersion,
  ...(draft.priceSnapshotVersion ? { priceSnapshotVersion: draft.priceSnapshotVersion } : {}),
  positions: draft.positions.map(({ inputs: calculation, ...position }) => ({ ...position, calculation })),
})
const errors = []
const browser = await chromium.launch({ channel: 'chrome', headless: true })
let activated
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  const button = name => page.getByRole('button', { name, exact: true })
  async function mutate(name, endpoint, expected) {
    const [response] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname.endsWith(endpoint) &&
        ['POST','PATCH'].includes(response.request().method())),
      button(name).click(),
    ])
    assert.equal(response.status(), expected, endpoint)
    return response.json()
  }
  async function calc(status = 'COMPLETE') {
    const result = await mutate('Рассчитать', '/calculate-preview-v1', 200)
    assert.equal(result.status, status)
    return result
  }
  await page.goto(origin + '/login')
  await page.getByLabel('Логин', { exact: true }).fill('admin')
  await page.getByLabel('Пароль', { exact: true }).fill(password)
  await button('Войти').click()
  await page.waitForURL(origin + '/leads')
  await page.goto(origin + '/jv/orders/new')
  await button('Добавить конструкцию').click()
  const before = await calc()
  const openEditor = await context.newPage()
  openEditor.on('pageerror', error => errors.push(error.message))
  await openEditor.goto(origin + '/jv/orders/new')
  await openEditor.getByText(versions.baselineToken, { exact:true }).waitFor()
  await page.goto(origin + '/settings')
  await button('Прайсы JV').click()
  await page.getByLabel('Причина изменения').fill('Синтетическое изменение R6.1')
  const version = await mutate('Создать черновик', '/COMPLETATION/versions', 201)
  const route = prefix + '/versions/' + version.id
  await page.getByLabel('Поиск', { exact: true }).fill('LN-010')
  await page.getByRole('row').filter({ hasText: 'LN-010' }).getByRole('button', { name: 'Изменить цену' }).click()
  await page.getByLabel('Новая цена LN-010').fill('5010,25')
  await mutate('Сохранить цену', '/rows', 200)
  await page.getByRole('status').filter({ hasText: 'Изменение сохранено' }).waitFor()
  const workbook = await makePriceWorkbook([['LN-010', '5010.25', 'п.м', 'RUB'], ['LN-020', '2800.50', 'п.м', 'RUB']])
  await page.getByLabel('Файл .xlsx или .xlsm, до 4 МиБ').setInputFiles({
    name: 'synthetic.xlsx', mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer:workbook,
  })
  const importPreview = await mutate('Предпросмотр импорта', '/import/preview', 200)
  assert.equal(importPreview.valid, true)
  assert.equal(importPreview.totals.CHANGED, 1)
  assert.equal(importPreview.totals.UNCHANGED, 1)
  const applied = await mutate('Применить импорт', '/import/apply', 200)
  assert.equal(applied.revision, 3)
  await button('Оценить изменения').click()
  await page.getByText('Контрольный расчёт завершён').waitFor()
  const impact = await request(route + '/impact')
  assert.notDeepEqual(impact.previous.sale, impact.proposed.sale)
  await mutate('Передать на согласование', '/submit', 200)
  await mutate('Утвердить', '/approve', 200)
  await button('Оценить изменения').click()
  const activation = await mutate('Активировать версию', '/activate', 200)
  assert.equal(activation.activeVersionId, version.id)
  activated = version.id
  await openEditor.getByRole('button', { name:'Новый заказ', exact:true }).click()
  await openEditor.getByText(version.token, { exact:true }).waitFor()
  await openEditor.close()
  await page.getByRole('row').filter({ hasText: 'LN-010' }).getByRole('button', { name: 'История', exact:true }).click()
  await page.getByText('4857.5 → 5010.25 ₽', { exact:false }).first().waitFor()
  await page.setViewportSize({ width:390, height:844 })
  await page.waitForFunction(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)
  const theme = page.getByLabel('Тема интерфейса')
  for (const mode of ['dark','system','light']) await theme.selectOption(mode)
  await page.setViewportSize({ width:1440, height:900 })
  await page.goto(origin + '/jv/orders/new')
  await button('Новый заказ').click()
  await button('Добавить конструкцию').click()
  const after = await calc()
  assert.equal(after.versions.priceCatalog.version, version.token)
  assert.deepEqual(after.calculation.totalSalePrice, impact.proposed.sale)
  assert.deepEqual(after.calculation.bom.map(x => [x.sku,x.quantity]), before.calculation.bom.map(x => [x.sku,x.quantity]))
  const saved = await mutate('Сохранить заказ', '/jv/orders', 201)
  assert.equal(saved.draft.priceSnapshotVersion, version.token)
  assert.deepEqual(await Promise.all(old.paths.map(path => request(path))), historical)
  await page.getByRole('button', { name: new RegExp('Заказ №' + old.order.number + ' · версия') }).click()
  await page.getByText('Заказ открыт.', { exact:false }).waitFor()
  const reopened = await calc(previousDraft.status)
  assert.deepEqual(reopened.calculation.totalSalePrice, previousDraft.calculation.totalSalePrice)
  assert.equal(reopened.versions.provider, previousDraft.versions.provider)
  assert.equal(reopened.versions.priceCatalog, undefined)
  await page.goto(origin + '/settings')
  await button('Прайсы JV').click()
  await page.getByLabel('Версия прайса', {exact:true}).selectOption('baseline')
  await page.getByLabel('Причина изменения').fill('Контроль возврата версии 1')
  await button('Оценить изменения').click()
  await mutate('Активировать версию', '/activate', 200)
  activated = undefined
  await page.goto(origin + '/jv/orders/new')
  await button('Новый заказ').click()
  await button('Добавить конструкцию').click()
  assert.deepEqual((await calc()).calculation.totalSalePrice,before.calculation.totalSalePrice)
  assert.deepEqual(errors, [])
  console.log('PASS Chrome: draft, manual price, XLSX, approval, activation, real JV, history, themes, mobile and rollback')
  console.log('PASS immutable historical order, revisions, calculation snapshot, issued proposal and invoice draft')
} finally {
  if (activated) await request(prefix + '/versions/baseline/activate', 'POST', { expected:activated, reason:'Изоляция лабораторной проверки' })
  await browser.close()
}
