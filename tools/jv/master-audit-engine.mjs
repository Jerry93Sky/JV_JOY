import { writeFile } from 'node:fs/promises'
import { calculateJVOrder } from '../../packages/shared/src/jv/unified-order.ts'
import { auditScenarios } from './prepare-master-audit.mjs'

if (!process.argv[2]) throw new Error('Usage: node tools/jv/master-audit-engine.mjs OUTPUT')
const cases = auditScenarios().map(scenario => {
  const input = {...scenario.engineInput}
  if (input.positions.some(position => position.family === 'FRONT' && position.slot === 7)) {
    input.frontSlot7B26 = {
      schemaVersion:'1.0', sourceCell:'Главная!B26', workbook:scenario.workbook, workbookSha256:scenario.sourceSha256,
      value:scenario.b26, version:'JV-EMA-COM-1', sourceScenarioId:scenario.scenarioId,
    }
  }
  const result = calculateJVOrder(input)
  const mixed = result.confirmedLineZigzagOrder
  const resources = result.sharedResources
  const zigzag = mixed?.positions.find(position => position.family === 'ZIGZAG')?.zigzagCalculation
  const front = result.positions.find(position => position.family === 'FRONT')?.calculation
  return {scenarioId:scenario.scenarioId, status:result.status, amount:result.totalSalePrice,
    geometry:zigzag?.geometry.outputs, sku:zigzag?.materialCost.positions.find(item => item.bomRow===9)?.sku,
    packageCounts:resources ? {activator:resources.activatorPackages, adhesive:resources.adhesivePackages} : null,
    frontS36:front?.s36}
})
await writeFile(process.argv[2], JSON.stringify({cases}))
