import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'

const [origin, configPath] = process.argv.slice(2)
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? '') || !configPath) throw new Error('Use an isolated local tester installation')
const settings = Object.fromEntries((await readFile(configPath,'utf8')).trim().split(/\r?\n/).map(line=>line.split('=')))
assert.match(settings.PROJECT,/^jv-tester-[0-9a-f]{16}$/)
assert.equal(Number(settings.JV_TESTER_PORT),Number(new URL(origin).port))
const browser = await chromium.launch({channel:'chrome',headless:true})
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror',error=>errors.push(error.message))
  await page.goto(`${origin}/login`)
  await page.locator('#login').fill('admin')
  await page.locator('#password').fill(settings.JV_TESTER_ADMIN_PASSWORD)
  await Promise.all([page.waitForURL('**/leads'),page.getByRole('button',{name:'Войти'}).click()])
  for (const [route, heading] of [['clients','Клиентская база'],['deals','Сделки'],['warehouse','Склад'],['settings','Настройки']]) {
    await page.goto(`${origin}/${route}`)
    await page.getByRole('heading',{name:heading,exact:true}).first().waitFor()
  }
  const config = page.waitForResponse(response=>response.url().includes('/api/jv/orders/form-config')&&response.ok())
  await page.goto(`${origin}/jv/orders/new`)
  await config
  await page.getByRole('heading',{name:'JV Workspace',exact:false}).or(page.getByRole('heading',{name:'JV-заказ',exact:false})).first().waitFor()
  assert.deepEqual(errors,[])
  console.log('Production image Chrome smoke: login, CRM, warehouse, settings and JV routes passed.')
} finally { await browser.close() }
