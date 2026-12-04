import { createServer } from 'node:http'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve, extname, sep } from 'node:path'
import { chromium } from 'playwright'

const [baseline, candidate, output] = process.argv.slice(2)
if (!baseline || !candidate || !output) throw new Error('Usage: benchmark-tester-startup.mjs BASELINE_DIST CANDIDATE_DIST OUTPUT')
const variants = {baseline:resolve(baseline),candidate:resolve(candidate)}
const types = {'.js':'text/javascript','.css':'text/css','.html':'text/html; charset=utf-8'}
const servers = Object.fromEntries(Object.entries(variants).map(([label,root])=>[label,createServer(async (req,res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const file = resolve(root,url.pathname.startsWith('/assets/') ? '.'+url.pathname : 'index.html')
    if (!file.startsWith(root+sep)) { res.writeHead(404).end(); return }
    const bytes = await readFile(file)
    res.writeHead(200,{'Content-Type':types[extname(file)] ?? 'application/octet-stream','Cache-Control':'no-store'}).end(bytes)
  } catch { res.writeHead(404).end() }
})]))
await Promise.all(Object.values(servers).map(server=>new Promise(resolveListening=>server.listen(0,'127.0.0.1',resolveListening))))
let browser
try {
  browser = await chromium.launch({channel:'chrome',headless:true})
  const samples = []
  for (const profile of ['native','office-emulated']) {
    for (let i=0;i<8;i++) {
      for (const variant of i%2 ? ['candidate','baseline'] : ['baseline','candidate']) {
        const context = await browser.newContext()
        try {
          const page = await context.newPage()
          const cdp = await context.newCDPSession(page)
          const failed = []
          page.on('pageerror',error=>failed.push(error.message))
          page.on('response',response=>{if(response.status()>=400)failed.push(`${response.status()} ${response.url()}`)})
          await page.addInitScript(() => {
            window.__startupLcp = 0
            new PerformanceObserver(e=>{for(const r of e.getEntries())window.__startupLcp=r.startTime})
              .observe({type:'largest-contentful-paint',buffered:true})
          })
          if (profile === 'office-emulated') {
            await cdp.send('Emulation.setCPUThrottlingRate',{rate:4})
            await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:60,downloadThroughput:750000,uploadThroughput:200000})
          }
          await page.goto(`http://127.0.0.1:${servers[variant].address().port}/login`,{waitUntil:'load'})
          await page.locator('#login').waitFor({state:'visible'})
          const readyMs = await page.evaluate(()=>performance.now())
          await page.waitForFunction(()=>performance.getEntriesByName('first-contentful-paint').length>0 && window.__startupLcp>0)
          const result = await page.evaluate(() => {
            const resources = performance.getEntriesByType('resource')
            return {fcp:performance.getEntriesByName('first-contentful-paint')[0].startTime,lcp:window.__startupLcp,
              resources:resources.length,jsBytes:resources.filter(r=>r.name.endsWith('.js')).reduce((n,r)=>n+r.decodedBodySize,0),
              cssBytes:resources.filter(r=>r.name.endsWith('.css')).reduce((n,r)=>n+r.decodedBodySize,0),
              transferredBytes:resources.reduce((n,r)=>n+r.transferSize,0),heapBytes:performance.memory?.usedJSHeapSize ?? null}
          })
          if (failed.length) throw new Error(failed.join('\n'))
          if (i) samples.push({profile,variant,readyMs,...result})
        } finally { await context.close() }
      }
    }
  }
  const med = a=>a.slice().sort((x,y)=>x-y)[Math.floor(a.length/2)]
  const summary = []
  for (const profile of ['native','office-emulated']) for (const variant of Object.keys(variants)) {
    const matched = samples.filter(row=>row.profile===profile&&row.variant===variant)
    const fields = ['readyMs','fcp','lcp','resources','jsBytes','cssBytes','transferredBytes','heapBytes']
    summary.push({profile,variant,medians:Object.fromEntries(fields.map(key=>[key,med(matched.map(row=>row[key]))]))})
  }
  await writeFile(output,JSON.stringify({chrome:browser.version(),samples,summary},null,2)+'\n')
  console.log(JSON.stringify(summary,null,2))
} finally {
  await browser?.close()
  await Promise.all(Object.values(servers).map(server=>new Promise(resolveClose=>server.close(resolveClose))))
}
