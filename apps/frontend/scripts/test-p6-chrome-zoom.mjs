import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { mkdtemp, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const address = 'http://127.0.0.1:3318'
const password = process.env.JV_TEST_PASSWORD
assert.ok(password)
const output = join(tmpdir(), 'jv-p6-zoom-evidence')
await mkdir(output, { recursive: true })
for (const [width, height] of [[1440, 900], [1024, 768]]) {
  const profile = await mkdtemp(join(tmpdir(), 'jv-p6-chrome-'))
  const browser = await chromium.launchPersistentContext(profile, {
    channel: 'chrome', headless: true, viewport: null, args: [`--window-size=${width},${height}`],
  })
  try {
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.goto(address + '/login')
    await page.getByLabel('Логин', { exact: true }).fill('admin')
    await page.getByLabel('Пароль', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Войти', exact: true }).click()
    await page.waitForURL(u => u.pathname !== '/login')
    const baseline = await page.evaluate(() => ({dpr: devicePixelRatio, width: innerWidth}))
    const settings = await browser.newPage()
    await settings.goto('chrome://settings/appearance')
    const zoom = settings.locator('select#zoomLevel')
    await zoom.waitFor({state:'attached'})
    for (const [percent,factor] of [['125%',1.25],['200%',2]]) {
      await zoom.selectOption({label:percent}, {force:true})
      assert.equal((await zoom.locator('option:checked').innerText()).trim(), percent)
      await page.goto(address + '/settings')
      await page.waitForFunction(dpr => Math.abs(devicePixelRatio - dpr) < .001, baseline.dpr * factor)
      const effectiveWidth = await page.evaluate(() => innerWidth)
      assert.ok(Math.abs(effectiveWidth - baseline.width/factor) <= 2)
      for (const theme of ['light', 'dark']) {
        await page.goto(address + '/settings')
        await page.getByLabel('Тема интерфейса').selectOption(theme)
        for (const kind of ['contact','service']) {
          if (kind === 'contact') {
            await page.goto(address + '/clients')
          } else {
            await page.goto(address + '/settings')
            await page.getByRole('button',{name:'Услуги',exact:true}).click()
          }
          const opener = page.getByRole('button', {name:kind==='contact'?'Добавить контакт':'Добавить услугу',exact:true})
          const dialog = page.getByRole('dialog')
          const cancel = dialog.getByRole('button',{name:'Отмена',exact:true})
          await opener.click()
          await dialog.focus()
          await page.getByRole('button',{name:'Сохранить',exact:true}).scrollIntoViewIfNeeded()
          const dimensions = await dialog.evaluate(el => {
            const box = el.getBoundingClientRect()
            return {horizontal: Math.min(box.left, innerWidth-box.right), vertical: Math.min(box.top, innerHeight-box.bottom),
              overflow: document.documentElement.scrollWidth-innerWidth, scroll: el.scrollHeight-el.clientHeight, top: el.scrollTop}
          })
          assert.ok(dimensions.horizontal >= -1 && dimensions.vertical >= -1 && dimensions.overflow <= 0, JSON.stringify({width,percent,theme,kind,dimensions}))
          if (dimensions.scroll > 1) assert.ok(dimensions.top > 0, JSON.stringify(dimensions))
          await page.screenshot({path:join(output,`${width}-${percent}-${theme}-${kind}.png`)})
          await cancel.click()
          await dialog.waitFor({state:'hidden'})
          await page.waitForFunction(el => el===document.activeElement, await opener.elementHandle())
          await opener.click()
          await dialog.getByRole('button',{name:'Закрыть',exact:true}).click()
          await dialog.waitFor({state:'hidden'})
          await page.waitForFunction(el => el===document.activeElement, await opener.elementHandle())
          console.log(JSON.stringify({width,height,percent,theme,kind,effectiveWidth,dimensions}))
        }
      }
    }
    assert.deepEqual(errors,[])
  } finally { await browser.close() }
}
console.log('PASS native Chrome zoom through chrome://settings/appearance')
