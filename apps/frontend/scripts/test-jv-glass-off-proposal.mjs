import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { writeFile } from 'node:fs/promises'

const backend = process.env.JV_TEST_BACKEND ?? 'http://127.0.0.1:3318'
const password = process.env.JV_TEST_PASSWORD
assert.ok(password, 'Set JV_TEST_PASSWORD for the isolated backend')
const vite = process.env.JV_TEST_DIRECT === '1' ? null : await createServer({
  configFile: 'vite.config.ts',
  server: { host: '127.0.0.1', port: 0, proxy: { '/api': { target: backend } } },
})
await vite?.listen()
let browser
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext()
  const page = await context.newPage()
  const base = vite ? `http://127.0.0.1:${vite.httpServer.address().port}` : backend
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const button = name => page.getByRole('button', { name, exact: true })
  async function post(name, path, status) {
    const pending = page.waitForResponse(r => new URL(r.url()).pathname.endsWith(path) && r.request().method() === 'POST')
    await button(name).click()
    const response = await pending
    assert.equal(response.status(), status, await response.text())
    return response.json()
  }
  await page.goto(base + '/login')
  await page.getByLabel('Логин', { exact: true }).fill('admin')
  await page.getByLabel('Пароль', { exact: true }).fill(password)
  const ownerSignIn = page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/login')
  await button('Войти').click()
  await page.waitForURL(url => url.pathname !== '/login')
  const { token, user: owner } = await (await ownerSignIn).json()
  async function seed(path, data) {
    const response = await page.request.post(base + '/api' + path, { headers: { Authorization: `Bearer ${token}` }, data })
    assert.equal(response.status(), 201, await response.text())
    return response.json()
  }
  const company = await seed('/companies', { name: 'Учебный клиент P6 Альфа', type: 'OOO' })
  const phoneSuffix = String(Date.now()).slice(-8)
  const testContact = await seed('/contacts', { firstName: 'Тест', lastName: 'Альфа', phone: '+100' + phoneSuffix, email: `alpha-${phoneSuffix}@example.invalid`, companyIds: [company.id] })
  const dealInput = { contactId: testContact.id, companyId: company.id, assigneeId: owner.id, direction: 'PRIVATE' }
  const originalDeal = await seed('/deals', dealInput)
  const otherContact = await seed('/contacts', { firstName: 'Тест', lastName: 'Бета', phone: '+101' + phoneSuffix, email: `beta-${phoneSuffix}@example.invalid` })
  const laterDeal = await seed('/deals', { contactId: otherContact.id, assigneeId: owner.id, direction: 'PRIVATE' })
  assert.equal(originalDeal.contactId, testContact.id)
  assert.equal(originalDeal.companyId, company.id)
  assert.equal(laterDeal.contactId, otherContact.id)
  await page.goto(base + '/jv/orders/new')
  async function chooseDeal(deal) {
    await button('Выбрать сделку').click()
    await page.getByLabel('Сделка для JV-заказа').selectOption(deal.id)
    await page.getByRole('link', { name: `№${deal.number}`, exact: true }).waitFor()
  }
  await chooseDeal(originalDeal)
  await button('Загрузить проверенный заказ без стекла').click()
  await page.getByText('Конструкции (7/7)').waitFor()
  await page.getByRole('status').filter({ hasText: 'версия 1' }).waitFor()
  const preview = await post('Рассчитать', '/calculate-preview-v1', 200)
  assert.equal(preview.status, 'COMPLETE')
  const snapshot = await post('Зафиксировать расчёт', '/calculation-snapshots', 201)
  assert.equal(snapshot.result, undefined)
  const detail = await page.request.get(base + `/api/jv/orders/${snapshot.orderId}/calculation-snapshots/${snapshot.id}`,
    { headers: { Authorization: `Bearer ${token}` } })
  assert.equal(detail.status(), 200)
  const captured = await detail.json()
  assert.equal(captured.input.dealId, originalDeal.id)
  assert.deepEqual(captured.result.calculation.totalSalePrice, preview.calculation.totalSalePrice)
  const proposal = await post('Создать черновик КП', '/proposal-drafts', 201)
  assert.equal(proposal.snapshotId, snapshot.id)
  assert.equal(proposal.payload.positions.length, 7)
  assert.deepEqual(proposal.payload.totalSalePrice, preview.calculation.totalSalePrice)
  await page.getByRole('heading', { name: `Черновик коммерческого предложения №${proposal.number}` }).waitFor()
  await page.getByText('Итого: 656778,58 ₽ (округлено)', { exact: true }).waitFor()
  assert.equal(await button('Передать на согласование').isDisabled(), true)
  const terms = [
    ['Получатель', 'Тестовая компания'],
    ['Реквизиты', 'Тестовые реквизиты\nВторая строка'],
    ['Условия оплаты', 'Оплата по договору'],
    ['Сроки', 'По графику проекта'],
    ['Условия доставки', 'Самовывоз'],
  ]
  for (const [label, value] of terms) await page.getByLabel(label, { exact: true }).fill(value)
  const revised = await post('Сохранить условия новой версией', '/revise', 201)
  await page.getByRole('heading', { name: `Черновик коммерческого предложения №${revised.number}` }).waitFor()
  await page.getByLabel('Получатель', { exact: true }).fill('Изменение только в форме')
  assert.equal(await button('Передать на согласование').isDisabled(), true)
  const newPage = page.context().waitForEvent('page')
  await page.getByRole('link', { name: 'Печатная форма сохранённой версии' }).click()
  const printable = await newPage
  printable.on('pageerror', error => errors.push(error.message))
  const document = printable.getByRole('article')
  await document.getByRole('heading', { name: `Коммерческое предложение №${revised.number}` }).waitFor()
  for (const [, value] of terms) await document.getByText(value.replace('\n', ' '), { exact: true }).waitFor()
  assert.equal(await document.getByText('Изменение только в форме').count(), 0)
  assert.equal(await document.getByRole('row').count(), 8)
  await document.getByText(/Итого по заказу 656778,58 ₽/).waitFor()
  await document.getByText('Черновик · не утверждён').waitFor()

  const printButton = printable.getByRole('button', { name: 'Печать / сохранить PDF' })
  await printable.evaluate(() => { window.print = () => { document.body.dataset.printCalled = 'yes' } })
  await printButton.click()
  assert.equal(await printable.locator('body').getAttribute('data-print-called'), 'yes')
  await printable.setViewportSize({ width: 390, height: 844 })
  const overflow = await printable.evaluate(() => ({
    width: innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    overflowing: [...document.querySelectorAll('*')].filter(node=>node.getBoundingClientRect().right>innerWidth+1).slice(0,10).map(node=>[node.tagName,node.className,Math.round(node.getBoundingClientRect().right)]),
  }))
  assert.ok(overflow.scrollWidth <= overflow.width, JSON.stringify(overflow))
  await printable.emulateMedia({ media: 'print' })
  assert.equal(await printButton.isVisible(), false)
  const pdf = await printable.pdf({ path: process.env.JV_TEST_PRINT_PDF, preferCSSPageSize: true })
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-')
  const printUrl = printable.url()
  const anonymous = await browser.newPage()
  await anonymous.goto(printUrl)
  await anonymous.waitForURL(url => url.pathname === '/login')
  await anonymous.close()

  await printable.goto(`${base}/jv/orders/missing/proposal-drafts/${revised.id}/print`)
  await printable.getByRole('alert').getByText('Черновик КП не найден.').waitFor()
  assert.equal(await printButton.count(), 0)
  await printable.close()
  await page.getByLabel('Получатель', { exact: true }).fill(terms[0][1])

  const submitted = await post('Передать на согласование', '/review', 201)
  assert.equal(submitted.status, 'IN_REVIEW')
  await page.getByText('Статус КП: На согласовании', { exact: true }).waitFor()
  assert.equal(await button('Вернуть на доработку').isDisabled(), true)
  await page.getByLabel('Комментарий для возврата').fill('Уточните условия доставки')
  const returned = await post('Вернуть на доработку', '/review', 201)
  assert.equal(returned.status, 'CHANGES_REQUESTED')
  await page.getByRole('list', { name: 'История согласования' }).getByText('Уточните условия доставки', { exact: true }).waitFor()
  await page.getByLabel('Условия доставки', { exact: true }).fill('Доставка по договору')
  const corrected = await post('Сохранить условия новой версией', '/revise', 201)
  assert.deepEqual(corrected.payload.totalSalePrice, revised.payload.totalSalePrice)
  await page.getByText('Статус КП: Черновик', { exact: true }).waitFor()
  await post('Передать на согласование', '/review', 201)
  const approved = await post('Согласовать КП', '/review', 201)
  assert.equal(approved.status, 'APPROVED')
  await page.getByText('Статус КП: Согласовано', { exact: true }).waitFor()
  assert.equal(await page.getByRole('list', { name: 'История согласования' }).getByRole('listitem').count(), 2)
  const reopenedPrint = await context.newPage()
  await reopenedPrint.goto(printUrl.replace(revised.id, corrected.id))
  await reopenedPrint.getByText('Черновик · согласован внутри', { exact: true }).waitFor()
  await reopenedPrint.getByText('Доставка по договору', { exact: true }).waitFor()
  await reopenedPrint.getByText(/Итого по заказу 656778,58 ₽/).waitFor()
  assert.equal(await reopenedPrint.getByText('Уточните условия доставки', { exact: true }).count(), 0)
  await reopenedPrint.close()

  await page.getByRole('link', { name: 'К выпуску КП' }).waitFor()
  const settings = await context.newPage()
  settings.on('pageerror', error => errors.push(error.message))
  await settings.goto(base + '/settings')
  await settings.getByRole('button', { name: 'Добавить пользователя' }).click()
  const account = settings.getByRole('dialog')
  const engineerLogin = `test-engineer-${crypto.randomUUID()}`
  await account.getByLabel('Фамилия *', { exact: true }).fill('Инженеров')
  await account.getByLabel('Имя *', { exact: true }).fill('Тест')
  await account.getByLabel('Логин *', { exact: true }).fill(engineerLogin)
  await account.getByLabel('Пароль *', { exact: true }).fill(password)
  await account.getByLabel('Роль', { exact: true }).selectOption({ label: 'Инженер' })
  const accountSaved = settings.waitForResponse(r => new URL(r.url()).pathname === '/api/users' && r.request().method() === 'POST')
  await account.getByRole('button', { name: 'Сохранить' }).click()
  const accountResponse = await accountSaved
  assert.equal(accountResponse.status(), 201, await accountResponse.text())
  assert.equal((await accountResponse.json()).role, 'ENGINEER')
  await settings.getByRole('row').filter({ hasText: engineerLogin }).getByText('Инженер', { exact: true }).waitFor()
  await settings.close()

  const engineer = await browser.newContext()
  const issuance = await engineer.newPage()
  issuance.on('pageerror', error => errors.push(error.message))
  await issuance.goto(base + '/login')
  await issuance.getByLabel('Логин', { exact: true }).fill(engineerLogin)
  await issuance.getByLabel('Пароль', { exact: true }).fill(password)
  await issuance.getByRole('button', { name: 'Войти', exact: true }).click()
  await issuance.waitForURL(url => url.pathname !== '/login')
  assert.equal(await issuance.getByRole('link', { name: 'JV-заказы', exact: true }).count(), 0)
  await issuance.getByRole('link', { name: 'Выпуск КП', exact: true }).click()
  await issuance.getByRole('link', { name: new RegExp(`черновик №${corrected.number} к выпуску`) }).click()
  assert.equal(await issuance.getByRole('link', { name: 'Клиентская печатная форма' }).count(), 0)
  await issuance.getByText('Доставка по договору', { exact: true }).waitFor()
  const issueSaved = issuance.waitForResponse(r => new URL(r.url()).pathname.endsWith(`/${corrected.id}/issue`) && r.request().method() === 'POST')
  issuance.once('dialog', dialog => void dialog.accept())
  await issuance.getByRole('button', { name: 'Выпустить КП', exact: true }).click()
  const issueResponse = await issueSaved
  assert.equal(issueResponse.status(), 201, await issueResponse.text())
  const issue = await issueResponse.json()
  const clientPrintOpened = engineer.waitForEvent('page')
  await issuance.getByRole('link', { name: 'Клиентская печатная форма' }).click()
  const clientPrint = await clientPrintOpened
  clientPrint.on('pageerror', error => errors.push(error.message))
  await clientPrint.getByRole('heading', { name: `Коммерческое предложение №${issue.number}` }).waitFor()
  await clientPrint.getByText(/Дата выпуска/).waitFor()
  await clientPrint.getByText(/Итого по заказу 656778,58 ₽/).waitFor()
  assert.equal(await clientPrint.getByText(/Черновик|Уточните условия доставки/).count(), 0)
  await clientPrint.emulateMedia({ media: 'print' })
  const clientPdf = await clientPrint.pdf({ preferCSSPageSize: true })
  assert.equal(clientPdf.subarray(0, 5).toString(), '%PDF-')
  await issuance.reload()
  await issuance.getByText(new RegExp(`Выпущено КП №${issue.number} от`)).waitFor()
  assert.equal(await issuance.getByRole('button', { name: 'Выпустить КП', exact: true }).count(), 0)
  await chooseDeal(laterDeal)
  await page.getByRole('status').filter({ hasText: 'версия 2' }).waitFor()
  await issuance.getByRole('link', { name: `Сделка №${originalDeal.number}`, exact: true }).click()
  await issuance.getByText('Выпущенные КП JV', { exact: true }).click()
  assert.equal(await issuance.getByText('Информация о заявке', { exact: true }).count(), 0)
  const dealPdfOpen = engineer.waitForEvent('page')
  await issuance.getByRole('link', { name: new RegExp(`КП №${issue.number} от`) }).click()
  const dealPdf = await dealPdfOpen
  await dealPdf.getByText(/Итого по заказу 656778,58 ₽/).waitFor()
  assert.equal(dealPdf.url(), clientPrint.url())
  const invoiceCreated = issuance.waitForResponse(r => new URL(r.url()).pathname.endsWith('/invoice-draft') && r.request().method() === 'POST')
  await issuance.getByRole('button', { name: 'Подготовить счёт' }).click()
  const invoiceResponse = await invoiceCreated
  assert.equal(invoiceResponse.status(), 201, await invoiceResponse.text())
  const invoice = await invoiceResponse.json()
  await issuance.getByRole('heading', { name: `Проект счёта по КП №${issue.number}` }).waitFor()
  await issuance.getByText('Требуется заполнение реквизитов', { exact: true }).waitFor()
  const invoiceEditor = issuance.url()
  const staleEditor = await engineer.newPage()
  await staleEditor.goto(invoiceEditor)
  await staleEditor.getByLabel('Примечания', { exact: true }).fill('Изменение в устаревшей вкладке')

  await issuance.getByLabel('Продавец — Наименование / ФИО', { exact: true }).fill('Тестовый продавец')
  await issuance.getByLabel('Примечания', { exact: true }).fill('Проверить юридические реквизиты')
  await issuance.getByRole('button', { name: 'Сохранить проект', exact: true }).click()
  await issuance.getByText('Сохранено, версия 2', { exact: true }).waitFor()
  await staleEditor.getByRole('button', { name: 'Сохранить проект', exact: true }).click()
  await staleEditor.getByRole('alert').filter({ hasText: 'Проект изменился в другой вкладке' }).waitFor()
  assert.equal(await staleEditor.getByLabel('Примечания', { exact: true }).inputValue(), 'Изменение в устаревшей вкладке')
  staleEditor.once('dialog', dialog => void dialog.accept())
  await staleEditor.getByRole('button', { name: 'Загрузить сохранённую версию' }).click()
  await staleEditor.getByRole('link', { name: 'Печатная форма', exact: true }).waitFor()
  assert.equal(await staleEditor.getByLabel('Примечания', { exact: true }).inputValue(), 'Проверить юридические реквизиты')
  await staleEditor.close()
  await issuance.getByRole('link', { name: `К сделке №${originalDeal.number}`, exact: true }).click()
  await issuance.getByText('Выпущенные КП JV', { exact: true }).click()
  await issuance.getByRole('link', { name: 'Открыть проект счёта', exact: true }).click()
  await issuance.waitForURL(invoiceEditor)
  await issuance.getByText(/Итого по заказу 656778,58 ₽/).waitFor()
  assert.deepEqual(invoice.source.commercial.totalSalePrice, preview.calculation.totalSalePrice)
  assert.equal(await issuance.getByLabel('Примечания', { exact: true }).inputValue(), 'Проверить юридические реквизиты')
  const invoicePrintOpened = engineer.waitForEvent('page')
  await issuance.getByRole('link', { name: 'Печатная форма', exact: true }).click()
  const invoicePrint = await invoicePrintOpened
  await invoicePrint.getByText('ПРОЕКТ — НЕ ВЫСТАВЛЕН', { exact: true }).waitFor()
  await invoicePrint.getByText('Тестовый продавец', { exact: true }).waitFor()
  await invoicePrint.getByText(/Итого по заказу 656778,58 ₽/).waitFor()
  await invoicePrint.emulateMedia({ media: 'print' })
  const invoicePdf = await invoicePrint.pdf({ preferCSSPageSize: true })
  assert.equal(invoicePdf.subarray(0, 5).toString(), '%PDF-')
  await issuance.goto(base + `/deals?open=deal:${laterDeal.id}`)
  await issuance.getByText('Выпущенные КП JV', { exact: true }).click()
  await issuance.getByText('У сделки пока нет выпущенных КП JV.', { exact: true }).waitFor()
  await engineer.close()

  await page.getByLabel('Ширина, мм', { exact: true }).fill('4001')
  const unverified = await post('Рассчитать', '/calculate-preview-v1', 200)
  assert.equal(unverified.status, 'PARTIAL')
  assert.equal(unverified.calculation.totalSalePrice, undefined)
  await page.getByRole('status').filter({ hasText: 'версия 3' }).waitFor()
  await post('Зафиксировать расчёт', '/calculation-snapshots', 422)

  const templateName = 'Шаблон проверки ' + crypto.randomUUID()
  page.once('dialog', dialog => void dialog.accept(templateName))
  await post('Сохранить конструкцию как шаблон', '/templates', 201)
  await page.reload()
  await button('Список заказов').click()
  await page.getByRole('button', { name: new RegExp(`Заказ №${proposal.payload.orderNumber} · версия 3`) }).click()
  await page.getByText('История версий', { exact: true }).click()
  await page.getByText(/^Версия 1 ·/).waitFor()
  await button('Шаблоны').click()
  await page.getByText(templateName, { exact: true }).waitFor()
  let finalVersion = 3
  if (process.env.JV_TEST_DIRECT === '1') {
    const orderNumber = proposal.payload.orderNumber
    async function openSavedOrder(tab, version) {
      await tab.goto(base + '/jv/orders/new')
      await tab.getByRole('button', { name: 'Список заказов', exact: true }).click()
      await tab.getByRole('button', { name: new RegExp(`Заказ №${orderNumber} · версия ${version}`) }).click()
      await tab.getByRole('status').filter({ hasText: 'Заказ открыт' }).waitFor()
    }

    const stale = await context.newPage()
    stale.on('pageerror', error => errors.push(error.message))
    await openSavedOrder(stale, 3)
    const widthField = tab => tab.getByLabel('Ширина, мм', { exact: true })
    await widthField(page).fill('4002')
    await button('Сохранить заказ').click()
    await page.getByRole('status').filter({ hasText: 'версия 4' }).waitFor()
    const conflict = stale.waitForResponse(r => r.request().method() === 'PUT' && r.status() === 409)
    await widthField(stale).fill('4003')
    await stale.getByRole('button', { name: 'Сохранить заказ', exact: true }).click()
    await conflict
    await stale.getByText('Локальные изменения сохраняются на экране.', { exact: false }).waitFor()
    assert.equal(await widthField(stale).inputValue(), '4003')
    let restored = false
    stale.on('dialog', async dialog => {
      if (dialog.message().includes('Восстановить их?')) restored = true
      await dialog.accept()
    })
    await stale.reload()
    await widthField(stale).waitFor()
    assert.equal(restored, true)
    assert.equal(await widthField(stale).inputValue(), '4003')
    await stale.close()

    const saveRoute = /\/api\/jv\/orders\/[^/]+$/
    await page.route(saveRoute, route => route.request().method() === 'PUT' ? route.fulfill({ status: 500 }) : route.continue())
    await widthField(page).fill('4004')
    await button('Сохранить заказ').click()
    await page.getByText('Ошибка сохранения. Введённые данные остаются на экране.').waitFor()
    assert.equal(await widthField(page).inputValue(), '4004')
    await page.unroute(saveRoute)
    await button('Повторить сохранение').click()
    await page.getByRole('status').filter({ hasText: 'версия 5' }).waitFor()
    finalVersion = 5

    const settings = await context.newPage()
    await settings.goto(base + '/settings')
    const theme = settings.getByLabel('Тема интерфейса')
    for (const [width, height] of [[1920,1080], [1440,900], [1024,768], [390,844]]) {
      await page.setViewportSize({ width, height })
      for (const preference of ['light', 'dark', 'system']) {
        await theme.selectOption(preference)
        const colorScheme = preference === 'light' ? 'light' : 'dark'
        await page.emulateMedia({ colorScheme })
        await openSavedOrder(page, finalVersion)
        await page.getByText('Конструкции (7/7)').waitFor()
        assert.equal(await page.locator('html').evaluate(el => el.classList.contains('dark')), colorScheme === 'dark')
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      }
    }
    await settings.close()
    console.log('PASS production UI with saved order: 4 viewports and 3 themes')

    await page.setViewportSize({ width: 1440, height: 900 })
    await button('Новый заказ').click()
    await button('Шаблоны').click()
    const savedTemplate = page.locator('div').filter({ has: page.getByText(templateName, { exact: true }) })
      .filter({ has: page.getByRole('button', { name: 'Применить', exact: true }) }).last()
    await savedTemplate.getByRole('button', { name: 'Применить', exact: true }).click()
    assert.equal(await widthField(page).inputValue(), '4001')
    const fromTemplate = await post('Сохранить заказ', '/jv/orders', 201)
    assert.equal(fromTemplate.version, 1)
    assert.equal(fromTemplate.draft.positions.length, 1)
    await page.getByRole('status').filter({ hasText: 'версия 1' }).waitFor()
    await button('Новый заказ').click()
    await chooseDeal(originalDeal)
    await button('Загрузить проверенный заказ без стекла').click()
    const completeSample = await post('Рассчитать', '/calculate-preview-v1', 200)
    assert.equal(completeSample.status, 'COMPLETE')
    await page.getByRole('status').filter({ hasText: 'версия 1' }).waitFor()
    console.log('PASS applied saved template to a new order and saved a separate COMPLETE sample')
  }
  if (process.env.JV_TEST_RESTART_STATE) {
    await writeFile(process.env.JV_TEST_RESTART_STATE, JSON.stringify({
      dealId: laterDeal.id,
      number: proposal.payload.orderNumber,
      version: finalVersion,
    }))
  }
  assert.deepEqual(errors, [])
  console.log('PASS JV order persistence, proposal approval and issuance, historic deal, invoice edit/reopen/conflict/PDF and PARTIAL')
} finally {
  await browser?.close()
  await vite?.close()
}
