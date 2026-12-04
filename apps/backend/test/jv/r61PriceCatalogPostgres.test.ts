import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import Fastify, { type HTTPMethods } from 'fastify'
import { addRational, divideRational, multiplyRational, rationalFromDecimal, type PriceProfile } from '@bms/shared'
import { registerPlugins } from '../../src/plugins'
import { registerOperations } from '../../src/lib/operations'
import { prisma } from '../../src/lib/prisma'
import { registerRoutes } from '../../src/routes'
import { getBaselineLinePrices, getJvUiFormConfig } from '../../src/domain/jv/jvCalculationService'
import { decimalPrice, priceDifference } from '../../src/domain/jv/jvManagedPrices'
import { inspectPriceWorkbook, previewPriceImport } from '../../src/domain/jv/jvPriceImport'

test('price decimals distinguish zero, missing and invalid and produce exact differences', () => {
  assert.equal(decimalPrice('0'), '0')
  assert.equal(decimalPrice('1,00100'), '1.001')
  for (const invalid of ['', null, 0, '-0.1', '1,234.50', 'Infinity', '1e10']) assert.throws(() => decimalPrice(invalid))
  assert.equal(priceDifference('0', '2').percent, null)
  assert.deepEqual(priceDifference('3', '4').percent, { numerator:'100', denominator:'3' })
})

test('Excel reads literal columns, rejects ambiguous, invalid and formula prices and bounds large input', async () => {
  const { makePriceWorkbook } = await import('../../../../tools/r6/price-workbook-fixture.mjs')
  const path = await makePriceWorkbook([['LN-010', '4900,50', 'п.м', 'RUB'], ['LN-020', '0', 'п.м', 'RUB']])
  const meta = await inspectPriceWorkbook(path)
  assert.deepEqual(meta.sheets, ['Прайс'])
  assert.equal(meta.suggestedColumns.cost, 'B')
  const columns = { sku:'A', cost:'B', unit:'C', currency:'D' }
  const preview = await previewPriceImport(path, 'COMPLETATION', {}, 'Прайс', 1, columns)
  assert.equal(preview.valid, true)
  assert.equal(preview.patch['LN-010'].value, '4900.5')
  assert.equal(preview.patch['LN-020'].value, '0')
  assert.equal(preview.missing.length, 44)
  const invalid = await makePriceWorkbook([['LN-010', {}], ['LN-020', '-1'], ['LN-030', '8'], ['LN-030', '9'], ['NEW-1','1']])
  const failed = await previewPriceImport(invalid, 'COMPLETATION', {}, 'Прайс', 1, { sku:'A', cost:'B' })
  assert.equal(failed.valid, false)
  assert.deepEqual(failed.rows.map(row => row.status), ['ERROR','ERROR','AMBIGUOUS','AMBIGUOUS','NEW_UNMAPPED'])
  await assert.rejects(inspectPriceWorkbook(Buffer.from('invalid')), { code:'INVALID_WORKBOOK' })
  const large = await makePriceWorkbook(Array.from({ length: 5_000 }, () => ['LN-010','4900.50']))
  const begin = performance.now()
  const largeResult = await previewPriceImport(large, 'COMPLETATION', {}, 'Прайс', 1, { sku:'A', cost:'B' })
  assert.equal(largeResult.totals.AMBIGUOUS, 5_000)
  assert.equal(largeResult.rows.length, 100)
  console.log('R61 workbook validation, 5000 rows, ms:', Math.round(performance.now() - begin))
  const over = await makePriceWorkbook(Array.from({ length: 5_001 }, () => ['LN-010','1']))
  await assert.rejects(inspectPriceWorkbook(over), { code:'WORKBOOK_TOO_LARGE' })
})

test('PostgreSQL: roles, exact engine delta, history, atomic activation and reversion', async () => {
  const url = new URL(process.env.DATABASE_URL ?? 'http://none')
  assert.ok(url.hostname === '127.0.0.1' && (url.pathname === '/jvtest' ||
    (url.pathname === '/jv_r61_lab' && url.username === 'r61lab' && url.port === '55480')))
  const app = Fastify()
  process.env.JWT_SECRET = randomUUID()
  await registerPlugins(app, async identity => identity)
  registerOperations(app, async () => prisma.$queryRaw`SELECT 1`)
  await registerRoutes(app, { useManagedPrices: true })
  const roles = ['OWNER', 'ADMIN', 'USER', 'ENGINEER', 'GUEST'] as const
  const actor = Object.fromEntries(roles.map(role => [role, { authorization: 'Bearer ' + app.jwt.sign({ id:role, role }) }]))
  async function send(method: HTTPMethods, route: string, payload?: object, status = 200, role: typeof roles[number] = 'OWNER') {
    const response = await app.inject({ method, url: '/api/jv' + route, headers: actor[role], payload })
    assert.equal(response.statusCode, status, route + ' ' + response.body.slice(0, 300))
    return response.json()
  }
  const catalog = '/price-catalogs/COMPLETATION', base = catalog + '/versions'
  const reason = 'R6.1 synthetic'
  const config = (profile: PriceProfile) => getJvUiFormConfig(profile)
  function calculation(profile: PriceProfile, priceSnapshotVersion?: string) {
    const form = config(profile)
    return { profile, uiSchemaVersion:form.schemaVersion, rulesVersion:form.rulesVersion,
      ...(priceSnapshotVersion ? { priceSnapshotVersion } : {}),
      positions:[{id:'one',family:'LINE',slot:1,quantity:'1',calculation:form.families.LINE}] }
  }
  function draft(profile: PriceProfile) {
    const { positions, ...rest } = calculation(profile)
    return { ...rest, positions: positions.map(({ calculation: inputs, ...position }) => ({ ...position, inputs })) }
  }
  const preview = (profile: PriceProfile, token?: string) =>
    send('POST','/orders/calculate-preview-v1',calculation(profile,token))
  const active = await prisma.jvPriceCatalog.findUniqueOrThrow({ where:{profile:'COMPLETATION'} })
  const activeRetail = await prisma.jvPriceCatalog.findUniqueOrThrow({ where:{profile:'RETAIL'} })
  try {
    if (active.activeVersionId) await send('POST',base + '/baseline/activate',{ expected:active.activeVersionId,reason })
    const retailBase = '/price-catalogs/RETAIL/versions'
    if (activeRetail.activeVersionId) await send('POST',retailBase + '/baseline/activate',{expected:activeRetail.activeVersionId,reason})
    for (const role of ['USER','ENGINEER','GUEST'] as const) {
      await send('GET','/price-catalogs/',undefined,403,role)
      await send('POST',base,{comment:reason,requestId:randomUUID()},403,role)
    }
    const before = await preview('COMPLETATION'), retailBefore = await preview('RETAIL')
    assert.equal(before.status, 'COMPLETE')
    const oldOrder = await send('POST','/orders',draft('COMPLETATION'),201)
    const snapshotRoute = '/orders/' + oldOrder.id + '/calculation-snapshots'
    const historical = await send('POST',snapshotRoute,{version:1},201)
    const requestId = randomUUID()
    const created = await send('POST',base,{comment:reason,requestId},201,'ADMIN')
    assert.equal((await send('POST',base,{comment:reason,requestId},201,'ADMIN')).id,created.id)
    const route = base + '/' + created.id
    const sku = 'LN-010'
    const old = getBaselineLinePrices('COMPLETATION').entries.find(row => row.sku === sku)!
    // Both write requests carry revision 1. Exactly one is committed.
    const change = {revision:1,sku,value:'5000.25',reason}
    const raced = await Promise.all([1, 2].map(() => app.inject({method:'PATCH',
      url:'/api/jv'+route+'/rows',headers:actor.ADMIN,payload:change})))
    assert.deepEqual(raced.map(r=>r.statusCode).sort(),[200,409])
    await send('POST',route+'/activate',{expected:null,reason},409)
    await send('POST',route+'/approve',{revision:2,reason},403,'ADMIN')
    await send('GET','/price-catalogs/RETAIL/versions/'+created.id+'/rows',undefined,404)
    assert.deepEqual((await preview('COMPLETATION')).calculation.totalSalePrice,before.calculation.totalSalePrice)
    const impact = await send('GET',route+'/impact')
    assert.equal(impact.status,'VERIFIED_ENGINE')
    await send('POST',route+'/submit',{revision:2,reason},200,'ADMIN')
    const approval = await Promise.all([1, 2].map(() => app.inject({method:'POST',
      url:'/api/jv'+route+'/approve',headers:actor.OWNER,payload:{revision:3,reason}})))
    assert.deepEqual(approval.map(r=>r.statusCode).sort(),[200,409])
    await send('PATCH',route+'/rows',{...change,revision:4},409)
    await assert.rejects(prisma.jvPriceVersion.update({where:{id:created.id},data:{comment:'forbidden'}}))
    await assert.rejects(prisma.jvPriceVersion.delete({where:{id:created.id}}))
    await send('POST',route+'/activate',{expected:null,reason},403,'ADMIN')
    const activation = await Promise.all([1, 2].map(() => send('POST',route+'/activate',{expected:null,reason})))
    assert.deepEqual(activation.map(x=>x.unchanged).sort(),[false,true])
    const updated = await preview('COMPLETATION')
    assert.equal(updated.status,'COMPLETE')
    assert.equal(updated.versions.priceCatalog.version,created.token)
    assert.deepEqual(updated.calculation.bom.map((row: any)=>[row.sku,row.quantity]),
      before.calculation.bom.map((row: any)=>[row.sku,row.quantity]))
    const row = updated.calculation.bom.find((row: any)=>row.sku===sku)
    assert.deepEqual(row.unitPrice,divideRational(rationalFromDecimal('5000.25'),rationalFromDecimal('0.9')))
    const delta = addRational(rationalFromDecimal('5000.25'),rationalFromDecimal('-'+old.value))
    const resultDelta = multiplyRational(divideRational(delta,rationalFromDecimal('0.9')),row.quantity)
    assert.deepEqual(updated.calculation.totalSalePrice,addRational(before.calculation.totalSalePrice,resultDelta))
    assert.deepEqual(updated.calculation.totalSalePrice,impact.proposed.sale)
    assert.deepEqual((await preview('RETAIL')).calculation.totalSalePrice,retailBefore.calculation.totalSalePrice)
    await send('POST','/orders/calculate-preview-v1',calculation('RETAIL',created.token),404)
    const newOrder = await send('POST','/orders',draft('COMPLETATION'),201)
    assert.equal(newOrder.draft.priceSnapshotVersion,created.token)
    const newCapture = await send('POST','/orders/'+newOrder.id+'/calculation-snapshots',{version:1},201)
    assert.equal(newCapture.priceCatalogVersionId,created.id)
    assert.deepEqual(newCapture.result.calculation.totalSalePrice,updated.calculation.totalSalePrice)
    assert.deepEqual(await send('GET',snapshotRoute+'/'+historical.id),historical)
    const historicalReprice = await send('POST',snapshotRoute,{version:1},201)
    assert.deepEqual(historicalReprice.result.calculation.totalSalePrice,historical.result.calculation.totalSalePrice)
    const itemHistory = await send('GET',catalog+'/items/'+sku+'/history')
    assert.ok(itemHistory.rows.some((event: any)=>event.previousValue===old.value && event.value==='5000.25'))
    await send('POST',base+'/baseline/activate',{expected:created.id,reason})
    assert.deepEqual((await preview('COMPLETATION')).calculation.totalSalePrice,before.calculation.totalSalePrice)
    assert.deepEqual((await preview('COMPLETATION',created.token)).calculation.totalSalePrice,updated.calculation.totalSalePrice)
    await send('POST',route+'/activate',{expected:null,reason})
    assert.deepEqual((await preview('COMPLETATION')).calculation.totalSalePrice,updated.calculation.totalSalePrice)
    const retail = await send('POST',retailBase,{comment:reason,requestId:randomUUID()},201)
    const retailRoute = retailBase + '/' + retail.id
    await send('PATCH',retailRoute+'/rows',{sku,value:'1200',revision:1,reason})
    await send('POST',retailRoute+'/submit',{revision:2,reason})
    await send('POST',retailRoute+'/approve',{revision:3,reason})
    const start = performance.now()
    await send('POST',retailRoute+'/activate',{expected:null,reason})
    console.log('R61 activation ms:', Math.round(performance.now()-start))
    const [retailAfter, compAfter] = await Promise.all([preview('RETAIL'),preview('COMPLETATION')])
    assert.equal(retailAfter.versions.priceCatalog.version,retail.token)
    const retailRow = retailAfter.calculation.bom.find((row: any)=>row.sku===sku)
    assert.deepEqual(retailRow.unitPrice,divideRational(rationalFromDecimal('1200'),rationalFromDecimal('0.9')))
    const retailQ52Delta = multiplyRational(divideRational(rationalFromDecimal('53.63'),rationalFromDecimal('0.9')),retailRow.quantity)
    const retailDelta = divideRational(retailQ52Delta,rationalFromDecimal('0.3'))
    assert.deepEqual(retailAfter.calculation.totalSalePrice,addRational(retailBefore.calculation.totalSalePrice,retailDelta))
    assert.deepEqual(compAfter.calculation.totalSalePrice,updated.calculation.totalSalePrice)
  } finally {
    await prisma.jvPriceCatalog.update({where:{profile:'COMPLETATION'},data:{activeVersionId:active.activeVersionId}})
    await prisma.jvPriceCatalog.update({where:{profile:'RETAIL'},data:{activeVersionId:activeRetail.activeVersionId}})
    await app.close();await prisma.$disconnect()
  }
})
