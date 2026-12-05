import assert from 'node:assert/strict'
import { createHash, X509Certificate } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { connect } from 'node:tls'
import { performance } from 'node:perf_hooks'
import { chromium } from 'playwright'

const [origin, configPath, ...options] = process.argv.slice(2)
const caPath = options.find(value => !value.startsWith('--'))
const full = options.includes('--orders')
const throttled = options.includes('--throttle')
const url = new URL(origin)
const privateHttps = /^https:\/\/(192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}):\d+$/.test(origin)
if (!(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || privateHttps && caPath) || !configPath) throw new Error('Use an isolated local tester installation')
const settings = Object.fromEntries((await readFile(configPath,'utf8')).trim().split(/\r?\n/).map(line=>line.split('=')))
assert.match(settings.PROJECT,/^jv-tester-[0-9a-f]{16}$/)
const args = []
if (privateHttps) {
  const ca = await readFile(caPath)
  const pin = await new Promise((resolve,reject)=>{
    const socket=connect({host:url.hostname,port:Number(url.port),ca},()=>{
      try {
        assert.ok(socket.authorized)
        const key = new X509Certificate(socket.getPeerCertificate().raw).publicKey.export({type:'spki',format:'der'})
        resolve(createHash('sha256').update(key).digest('base64'))
      } catch(error) { reject(error) }
      finally { socket.end() }
    })
    socket.setTimeout(10000,()=>socket.destroy(new Error('TLS verification timed out')))
    socket.once('error',reject)
  })
  // Trust only the leaf key validated above in the disposable Chrome process.
  args.push(`--ignore-certificate-errors-spki-list=${pin}`)
} else assert.equal(Number(settings.JV_TESTER_PORT),Number(url.port))
const browser = await chromium.launch({channel:'chrome',headless:true,args})
try {
  const errors = []
  const measurements = {}
  async function createPage() {
    const page = await browser.newPage({viewport:{width:1440,height:900}})
    page.on('pageerror',error=>errors.push(error.message))
    if (throttled) {
      const session = await page.context().newCDPSession(page)
      await session.send('Emulation.setCPUThrottlingRate',{rate:4})
      await session.send('Network.emulateNetworkConditions',{
        offline:false,latency:80,downloadThroughput:2_000_000/8,uploadThroughput:750_000/8,
      })
    }
    return page
  }
  async function login(page) {
    await page.goto(`${origin}/login`)
    await page.locator('#login').fill('admin')
    await page.locator('#password').fill(settings.JV_TESTER_ADMIN_PASSWORD)
    const start = performance.now()
    await Promise.all([page.waitForURL('**/leads'),page.getByRole('button',{name:'Войти'}).click()])
    return performance.now() - start
  }
  const page = await createPage()
  if (privateHttps) {
    const marker=await page.goto(`${origin}/__jv_tester_acceptance`)
    assert.equal((await marker.text()).trim(),settings.PROJECT)
    assert.equal(await page.evaluate(()=>window.isSecureContext&&typeof crypto.randomUUID==='function'),true)
  }
  measurements.loginMs = await login(page)
  for (const [route, heading] of [['clients','Клиентская база'],['deals','Сделки'],['warehouse','Склад'],['settings','Настройки']]) {
    const start = performance.now()
    await page.goto(`${origin}/${route}`)
    await page.getByRole('heading',{name:heading,exact:true}).first().waitFor()
    measurements[route+'Ms'] = performance.now()-start
  }
  const workspace = performance.now()
  const config = page.waitForResponse(response=>response.url().includes('/api/jv/orders/form-config')&&response.ok())
  await page.goto(`${origin}/jv/orders/new`)
  await config
  await page.getByRole('heading',{name:'JV Workspace',exact:false}).or(page.getByRole('heading',{name:'JV-заказ',exact:false})).first().waitFor()
  measurements.workspaceMs = performance.now()-workspace
  if (full) {
    const button = name => page.getByRole('button',{name,exact:true})
    async function post(name, path) {
      const start = performance.now()
      const pending = page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname.endsWith(path))
      await button(name).click()
      const response = await pending
      assert.equal(response.status(),path.endsWith('calculate-preview-v1')?200:201)
      const body = await response.text()
      return { data:JSON.parse(body), durationMs:performance.now()-start, bytes:Buffer.byteLength(body) }
    }
    const created = await post('Загрузить проверенный заказ без стекла','/api/jv/orders')
    const preview = await post('Рассчитать','/calculate-preview-v1')
    assert.equal(preview.data.status,'COMPLETE')
    measurements.calculateMs = preview.durationMs
    const bom = performance.now()
    await page.getByText('Общая спецификация заказа',{exact:true}).click()
    await page.getByText('Количество заказа',{exact:true}).waitFor()
    measurements.bomMs = performance.now()-bom
    const snapshot = await post('Зафиксировать расчёт','/calculation-snapshots')
    assert.match(snapshot.data.contentSha256,/^[a-f0-9]{64}$/)
    assert.ok(snapshot.bytes < 1024)
    assert.equal(snapshot.data.result,undefined)
    const draft = await post('Создать черновик КП','/proposal-drafts')
    assert.deepEqual(draft.data.payload.totalSalePrice,preview.data.calculation.totalSalePrice)
    measurements.snapshotMs = snapshot.durationMs
    measurements.snapshotBytes = snapshot.bytes
    measurements.proposalMs = draft.durationMs
    await page.context().close()

    const reopened = await createPage()
    measurements.secondLoginMs = await login(reopened)
    await reopened.goto(`${origin}/jv/orders/new`)
    await reopened.getByRole('button',{name:'Список заказов',exact:true}).click()
    const open = reopened.waitForResponse(r=>r.request().method()==='GET'&&new URL(r.url()).pathname===`/api/jv/orders/${created.data.id}`)
    await reopened.getByRole('button',{name:new RegExp(`Заказ №${created.data.number} · версия 1`)}).click()
    assert.deepEqual((await (await open).json()).draft,created.data.draft)
    await reopened.getByRole('status').filter({hasText:'Заказ открыт'}).waitFor()
  }
  assert.deepEqual(errors,[])
  if (process.env.JV_TESTER_BROWSER_REPORT) {
    await writeFile(process.env.JV_TESTER_BROWSER_REPORT,JSON.stringify({chrome:browser.version(),throttled,full,measurements},null,2)+'\n')
  }
  console.log(full?'Production image Chrome smoke: save, new context login, reopen, exact result, BOM, snapshot and proposal passed.':'Production image Chrome smoke: login, CRM, warehouse, settings and JV routes passed.')
} finally { await browser.close() }
