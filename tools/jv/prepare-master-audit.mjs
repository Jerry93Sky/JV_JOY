import { readFile, writeFile } from 'node:fs/promises'
import { prepareExpandedScenarios } from './prepare-f28-expanded.mjs'
import { scenarios as prepareMixed } from './prepare-line-zigzag-f28-3.mjs'
import { buildTransport3Manifest } from './prepare-transport-3-parity.mjs'

const allSevenBase = JSON.parse(await readFile(new URL('../../docs/jv/fixtures/unified-order-all-seven-f28-2-inputs.json', import.meta.url)))

export function auditScenarios() {
  const frontIds = ['front-slot1', 'front-slot1-inactive-front', 'front-slot7-blank-inactive-front', 'front-b26-2']
  const front = prepareExpandedScenarios().filter(row => frontIds.some(id => row.scenarioId.endsWith('-' + id)))
  const mixed = prepareMixed().filter(row => /-(base|installation)$/.test(row.scenarioId))
  const allSeven = buildTransport3Manifest(allSevenBase).scenarios.map(scenario => {
    const derivedInputs = []
    const primaryInputWrites = scenario.primaryInputWrites.flatMap(ref => {
      if (ref.sheet === 'Главная' && /^K1[12]$/.test(ref.address)) {
        derivedInputs.push(ref)
        return []
      }
      if (ref.sheet === 'Главная' && /^M1[3-6]$/.test(ref.address)) {
        derivedInputs.push(ref)
        return [{...ref,address:ref.address.replace('M','L')}]
      }
      return [ref]
    })
    return {...scenario,primaryInputWrites,derivedInputs,b26:scenario.orderSettings.frontMainSurchargeSelector}
  })
  return [...front, ...mixed, ...allSeven].map(scenario => {
    const watch = []
    const read = (sheet, ...addresses) => watch.push(...addresses.map(address => ({sheet, address})))
    for (let slot = 1; slot <= 7; slot++) {
      const row = 10 + slot
      read('Главная', ...['F','G','R','S','T','U','V','W','X','Y','Z','AA'].map(column => column + row))
      read('ПРМ', ...['L','M','N','R','U','V','W','AA','AB'].map(column => column + (24 + slot)))
      read('Клей+акт', ...['L','M','N'].flatMap(column => [column + (4 + slot), column + (17 + slot)]))
    }
    read('Главная','AA18','F28','B26')
    read('ПРМ','AA32','M32','N32','R32')
    read('Клей+акт','N12','O5','N25','O18')
    read('Настройки','D19','P4','P24','P25','P26','P27','P29','L23')
    read('F1','S36','S38')
    read('F7','S33','S34','S35','S36','S37','S38')
    if (scenario.scenarioId.startsWith('pr13e-')) {
      for (let slot = 3; slot <= 6; slot++) read(`S${slot}`,'A3','C8','C9','D5','D6','M51','M53')
    }
    if (scenario.scenarioId.includes('-line-zigzag-')) {
      read('Z2','D3','D5','D6','D13','D29','D30','D31','H4','H5','H6','H9','H13','H14','H15','H16','H17','K9','L9','M9','N9','O9','P9','P42','P44')
      read('Прайс-Line','B11','B12')
    }
    return {...scenario, watch}
  })
}

if (import.meta.main) {
  if (!process.argv[2]) throw new Error('Usage: node tools/jv/prepare-master-audit.mjs MANIFEST')
  await writeFile(process.argv[2], JSON.stringify(auditScenarios().filter(scenario =>
    process.argv[3] !== '--all-seven-only' || scenario.scenarioId.startsWith('pr13e-'))))
}
