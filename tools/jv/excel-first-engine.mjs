import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { calculateZigzagGeometry } from '../../packages/shared/src/jv/zigzag/geometry.ts'
import { calculateZigzagBaseMaterialQuantities } from '../../packages/shared/src/jv/zigzag/material-quantities.ts'
import { calculateZigzagP40 } from '../../packages/shared/src/jv/zigzag/commercial-cost.ts'
import { calculateZigzagOrderAdhesiveAllocation } from '../../packages/shared/src/jv/zigzag/order-allocation.ts'
import { rationalFromDecimal } from '../../packages/shared/src/jv/rational.ts'
import { excelFirstScenarios } from './prepare-excel-first.mjs'

const [capturePath, privateOutput] = process.argv.slice(2)
assert.ok(capturePath && privateOutput)
const captures = JSON.parse(await readFile(capturePath,'utf8'))
const prices = JSON.parse(await readFile(new URL('../../docs/jv/fixtures/zigzag-price-snapshots.json', import.meta.url))).sources
const manifest = new Map(excelFirstScenarios().map(row => [row.scenarioId,row]))
const choices = { D14:['I4','C14','G3','G4'], D15:['I6','C15','F7','F8'],
  D16:['I8','C16','G7','G8'], D17:['I10','C17','F11','F12'] }
const numbers = ['P4','P24','P25','P26','P27','P28','P29','L23','D8','P3','D6','L4','L5','L7','L8','P12','P13','P16','P17','P21']
const exact = r => r ? r.numerator+'/'+r.denominator : null
const reports = captures.map(record => {
  const {probe, sourceSha256} = manifest.get(record.scenarioId)
  assert.equal(record.sourceSha256,sourceSha256)
  const slot = probe.slot, row = slot+10, sheet = 'Z'+slot
  const raw = address => record.outputs[address]?.value2 ?? record.inputs[address]?.value2
  const settings = Object.fromEntries(numbers.map(address => [address,String(raw('Настройки!'+address))]))
  settings.L6 = Boolean(raw('Настройки!L6'))
  const switches = Object.fromEntries(Object.entries(choices).map(([key,[setting,override,left,right]]) =>
    [key,{settingIndex:raw('Настройки!'+setting),overrideIndex:raw(sheet+'!'+override),choices:[raw('#1!'+left),raw('#1!'+right)]}]))
  const geometry = calculateZigzagGeometry({widthMm:String(raw('Главная!C'+row)),heightMm:String(raw('Главная!D'+row)),
    leafSelector:String(raw('Главная!L'+row)),openingSelector:raw('Главная!J'+row),
    frameSettingIndex:raw('Настройки!I2'),frameOverrideIndex:raw(sheet+'!C13'),frameChoices:[raw('#1!F3'),raw('#1!F4')],
    settings,switches})
  const bom = calculateZigzagBaseMaterialQuantities(geometry)
  const snapshot = prices.find(s => s.profile===record.profile && s.workbookSha256===sourceSha256)
  assert.ok(snapshot)
  const slotId=sheet
  const allocation = calculateZigzagOrderAdhesiveAllocation({orderId:record.scenarioId,workbook:snapshot.workbook,
    positions:[{id:slotId,family:'ZIGZAG',quantity:rationalFromDecimal('1'),widthMm:rationalFromDecimal(geometry.inputs.widthMm),
      heightMm:rationalFromDecimal(geometry.inputs.heightMm),activatorPerConstruction:bom.exactQuantities[34],
      adhesivePerConstruction:bom.exactQuantities[35]}]})
  const selector=raw('Главная!I'+row)
  const p40=calculateZigzagP40({workbook:snapshot.workbook,enabled:true,geometry,snapshot,allocation,slotId,glassTypeSelector:selector})
  return {id:record.scenarioId,sourceSha256,geometry:Object.fromEntries(Object.entries(geometry.outputs).map(([k,v])=>[k,exact(v)])),
    material:{N6:exact(bom.exactQuantities[6]),N20:exact(bom.exactQuantities[20]),N21:exact(bom.exactQuantities[21])},
    accessoryKey:exact(bom.intermediates.G39),glassSelector:selector,glassPrice:exact(p40.value),
    glassRate:snapshot.glassRates.find(r=>r.selector===selector).price}
})
await writeFile(privateOutput,JSON.stringify(reports))
