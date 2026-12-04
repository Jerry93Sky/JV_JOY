import { readFile, writeFile } from 'node:fs/promises'
import { calculateJVOrder } from '../../packages/shared/src/jv/unified-order.ts'
import { rationalFromDecimal } from '../../packages/shared/src/jv/rational.ts'
import { compareCapturedPrice } from './transport-3-parity.mjs'

export function compareExcel(engine, excel) {
  if (engine === undefined || !excel || excel.errorType) return 'UNVERIFIED'
  if (typeof engine === 'string') return engine === excel.value2 ? 'EXACT' : 'MISMATCH'
  return compareCapturedPrice(engine, excel)
}

export function evaluateMixedScenario(scenario, capture) {
  if (capture.scenarioId !== scenario.scenarioId || capture.profile !== scenario.profile
    || capture.sourceSha256 !== scenario.sourceSha256 || capture.excelVersion !== '16.0'
    || capture.calculationMode !== 'CalculateFullRebuild') throw new Error('Incorrect Excel capture provenance')
  for (const [inputs, actual, hasFormula] of [
    [scenario.primaryInputWrites, capture.inputs, false], [scenario.derivedInputs, capture.derived, true],
  ]) {
    if (inputs.length !== Object.keys(actual).length) throw new Error('Unexpected capture input count')
    for (const input of inputs) {
      const address = input.sheet + '!' + input.address
      const cell = actual[address]
      if (!cell || !Object.is(cell.value2, input.value) || cell.isBlank !== (input.value === null)
        || cell.errorType || Boolean(cell.formula) !== hasFormula) throw new Error('Incorrect Excel input ' + address)
    }
  }
  const result = calculateJVOrder(scenario.engineInput)
  if (result.status !== 'COMPLETE' || !result.confirmedLineZigzagOrder || !result.totalSalePrice) {
    throw new Error('Mixed order did not complete: ' + JSON.stringify(result.diagnostics))
  }
  const mix = result.confirmedLineZigzagOrder
  const observations = []
  const push = (address, engine, group) => {
    const excel = capture.outputs[address]
    if (!excel) throw new Error('Missing Excel output: ' + address)
    observations.push({ address, group, engine, status: compareExcel(engine, excel) })
  }
  const pushBlock = (sheet, block, group) => {
    for (const [address, value] of Object.entries(block)) push(sheet + '!' + address, value, group)
  }
  const line = mix.positions.find(position => position.family === 'LINE').lineCalculation
  const zigzag = mix.positions.find(position => position.family === 'ZIGZAG').zigzagCalculation
  for (const address of ['I25','I26','I27','D28','D29','D30','D31','D32']) {
    const step = line.trace.find(step => step.source?.sheet === 'L1' && step.source.cell === address)
    push('L1!' + address, typeof step?.result === 'string' ? rationalFromDecimal(step.result) : undefined, 'geometry')
  }
  pushBlock('Z2', zigzag.geometry.outputs, 'geometry')

  for (const item of [...line.materials.positions, ...line.additionalMaterials.positions]) {
    const row = item.sourceCell.match(/O(\d+)$/)[1]
    push('L1!O' + row, typeof item.quantity === 'string' ? rationalFromDecimal(item.quantity) : item.quantity, 'bom')
    push('L1!P' + row, item.unitPrice, 'material-price')
    push('L1!Q' + row, item.amount, 'material-price')
  }
  for (const item of zigzag.materialCost.positions) {
    push('Z2!K' + item.bomRow, item.sku, 'sku')
    push('Z2!N' + item.bomRow, item.quantity, 'bom')
    push('Z2!O' + item.bomRow, item.unitPrice, 'material-price')
    push('Z2!P' + item.bomRow, item.amount, 'material-price')
  }
  pushBlock('L1', {
    Q52: line.materialSubtotal.supportedSubtotal, Q53: line.paint.q53, Q54: line.glass.surcharge,
    Q55: line.work.assemblyAndMilling, Q56: line.commercial.q56, Q57: line.work.installation, Q58: line.commercial.q58,
  }, 'subtotal')
  pushBlock('Z2', zigzag.costs, 'subtotal')
  pushBlock('Клей+акт', {
    N12: mix.allocation.activatorPackages, N25: mix.allocation.adhesivePackages, ...mix.allocation.adhesiveFactors,
  }, 'allocation')
  for (const position of result.positions) {
    const row = 10 + position.slot
    const transfer = result.trace.find(trace =>
      trace.ruleId === 'JV.UNIFIED.MAIN.MIXED.PRICE-2026-11-08-v1' && trace.source.cell.endsWith(':AA' + row))
    push('Главная!AA' + row, transfer?.result.extendedPrice, 'order')
    const share = mix.allocation.systemAllocations.find(item => item.positionId === position.id)
    push('ПРМ!AB' + (24 + position.slot), share?.W, 'allocation')
  }
  push('Главная!AA18', result.totalSalePrice, 'order')
  return { result, observations }
}

if (import.meta.main) {
  const [capturePath, reportPath] = process.argv.slice(2)
  if (!capturePath || !reportPath) throw new Error('Usage: node tools/jv/line-zigzag-f28-3-parity.mjs CAPTURE REPORT')
  const { scenarios } = await import('./prepare-line-zigzag-f28-3.mjs')
  const manifest = scenarios()
  const captures = JSON.parse(await readFile(capturePath))
  if (captures.length !== manifest.length || new Set(captures.map(row => row.scenarioId)).size !== manifest.length) {
    throw new Error('Expected one capture per mixed scenario')
  }
  const summary = { EXACT: 0, NUMERICALLY_EQUIVALENT: 0, DISPLAY_MATCH: 0, MISMATCH: 0, UNVERIFIED: 0 }
  const cases = manifest.map(scenario => {
    const capture = captures.find(row => row.scenarioId === scenario.scenarioId)
    if (!capture) throw new Error('Missing capture ' + scenario.scenarioId)
    const { result, observations } = evaluateMixedScenario(scenario, capture)
    for (const row of observations) summary[row.status]++
    const comparisons = observations.map(row => ({ ...row, excel: capture.outputs[row.address] }))
    return { scenarioId: scenario.scenarioId, profile: scenario.profile, engineStatus: result.status,
      sourceSha256: capture.sourceSha256, excelVersion: capture.excelVersion, calculationMode: capture.calculationMode,
      inputs: capture.inputs, derivedInputs: capture.derived, comparisons }
  })
  await writeFile(reportPath, [JSON.stringify({ schemaVersion: '1.0', summary }).slice(0, -1) + ',"cases":[',
    cases.map(row => JSON.stringify(row)).join(',\n'), ']}\n'].join('\n'))
  console.log(JSON.stringify(summary))
}
