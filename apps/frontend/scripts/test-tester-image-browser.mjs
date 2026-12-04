import assert from 'node:assert/strict'
import { createHash, X509Certificate } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { connect } from 'node:tls'
import { chromium } from 'playwright'

const [origin, configPath, caPath] = process.argv.slice(2)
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
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror',error=>errors.push(error.message))
  if (privateHttps) {
    const marker=await page.goto(`${origin}/__jv_tester_acceptance`)
    assert.equal((await marker.text()).trim(),settings.PROJECT)
    assert.equal(await page.evaluate(()=>window.isSecureContext&&typeof crypto.randomUUID==='function'),true)
  }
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
