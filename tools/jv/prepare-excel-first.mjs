import { readFile, writeFile } from 'node:fs/promises'

const source = JSON.parse(await readFile(new URL('../../docs/jv/full-parity/WORKBOOK_INVENTORY.json', import.meta.url))).workbooks
const templates = JSON.parse(await readFile(new URL('../../docs/jv/fixtures/unified-order-all-seven-f28-2-inputs.json', import.meta.url))).scenarios

// Each pair changes one selector. Slot 6 has zero order quantity even when its selectors change.
export const probes = [
  { id: 'slot7-baseline', slot: 7, ownGlass: 1, otherGlass: 1, opening: 2, otherOpening: 2 },
  { id: 'slot7-own-glass', slot: 7, ownGlass: 2, otherGlass: 1, opening: 2, otherOpening: 2 },
  { id: 'slot7-neighbor-glass', slot: 7, ownGlass: 1, otherGlass: 2, opening: 2, otherOpening: 2 },
  { id: 'slot7-own-opening', slot: 7, ownGlass: 1, otherGlass: 1, opening: 3, otherOpening: 2 },
  { id: 'slot7-neighbor-opening', slot: 7, ownGlass: 1, otherGlass: 1, opening: 2, otherOpening: 3 },
  { id: 'slot7-odd-own-opening', slot: 7, leaves: 5, opening: 3, otherOpening: 2 },
  { id: 'slot7-odd-neighbor-opening', slot: 7, leaves: 5, opening: 3, otherOpening: 3 },
  { id: 'slot7-prm-sentinel', slot: 7, ownGlass: 1, otherGlass: 1, opening: 2, otherOpening: 2, sentinel: true },
  { id: 'slot1-two-sides', slot: 1, opening: 3, leaves: 5, sealing: 1 },
  { id: 'slot1-two-sides-no-seal', slot: 1, opening: 3, leaves: 5, sealing: 2 },
  { id: 'slot1-two-leaves', slot: 1, opening: 3, leaves: 2, sealing: 1 },
]

export function excelFirstScenarios() {
  return templates.filter(row => row.scenarioId.endsWith('-base-f28-2')).flatMap(template => probes.map(probe => {
    const row = 10 + probe.slot
    const sheet = 'Z' + probe.slot
    const entries = new Map()
    const set = (sheet, address, value) => entries.set(`${sheet}!${address}`, {sheet, address, value})
    for (const write of template.primaryInputWrites) {
      if (write.sheet === 'Главная' && /^([KM])1[1-7]$/.test(write.address)) continue
      set(write.sheet, write.address, write.value)
    }
    for (let n = 11; n <= 17; n++) {
      set('Главная', 'Z' + n, n === row ? 1 : 0)
    }
    set('Главная', 'F' + row, 2)
    set('Главная', 'C' + row, 4200)
    set('Главная', 'D' + row, 1800)
    set('Главная', 'L' + row, probe.leaves ?? 4)
    set('Главная', 'J' + row, probe.opening)
    set('Главная', 'I' + row, probe.ownGlass ?? 1)
    set('Главная', 'I16', probe.otherGlass ?? 1)
    set('Главная', 'J16', probe.otherOpening ?? 2)
    set('Настройки', 'H2', probe.sealing ?? 1)
    set('Настройки', 'D32', true)
    const watch = []
    const read = (sheet, ...addresses) => watch.push(...addresses.map(address => ({sheet,address})))
    read('Главная','AA18','F36','I16','I17','J16','J17','Z16','Z17','K'+row,'M'+row,'G'+row,'S'+row,'AA'+row)
    read(sheet,'C9','C13','C14','C15','C16','C17','C22','C23','C29','C30','C31','D3','D4','D5','D6','D13','D22','D23','D28','D29','D30','D31',
      'G37','G38','G39','G40','G41','H4','H5','H6','H7','H8','H9','H13','H14','H15','H16','H17','H18','H23',
      'H26','H27','H28','H29','H33','H39','N6','N9','N20','N21','N25','N26','P40','P44')
    read('Настройки','I2','I4','I6','I8','I10','L23','P4','P12','P13','P16','P17','P24','P25','P26','P27','P28','P29',
      'D6','D8','P3','P19','P21','L4','L5','L6','L7','L8','L17','L21','L26')
    read('ПРМ','L31','M31','N31','R31','M32','N32','R32','R33','R34','AA32','AB25','AB31')
    read('#1','F3','F4','G3','G4','F7','F8','G7','G8','F11','F12')
    read('#3', ...[5,6,7,8,9,10].flatMap(n => ['N'+n,'O'+n,'P'+n]))
    read('Прайс-Стекло','D5','D6')
    read('Прайс-сб+монт','C23','C28')
    read('CC','N12','X12','N24','X24','N36','X36','X38','X39','X40','X41','AC5','AC9','AC10',
      ...[29,30,31,32,33,34,35].map(n => 'X'+n))
    for (const n of [4+probe.slot,16+probe.slot,28+probe.slot]) {
      read('CC', ...['C','D','G','M','N','Q','W','X'].map(col => col+n))
    }
    return {
      scenarioId:`ef1-${template.profile.toLowerCase()}-${probe.id}`, profile:template.profile,
      sourceSha256:source[template.profile].sha256, workbook:template.workbook,
      primaryInputWrites:[...entries.values()], derivedInputs:[], watch, probe,
      researchOverrides:probe.sentinel ? [
        {sheet:'ПРМ',address:'M31',value:101},{sheet:'ПРМ',address:'N31',value:102},{sheet:'ПРМ',address:'R31',value:103},
      ] : [],
    }
  }))
}

function accessoryScenarios() {
  const baseline = excelFirstScenarios().filter(row => row.probe.id === 'slot7-baseline')
  const probes = [1,3,8,87,88,98].map(index => ({index, distinctMountRates:false}))
  probes.push({index:8, distinctMountRates:true})
  return baseline.flatMap(template => probes.map(({index, distinctMountRates}) => {
    const catalogRow = index + 5
    const watch = [
      ...['G21','J21','AA18','F32','F36'].map(address => ({sheet:'Главная', address})),
      ...['C'+(catalogRow-1), 'B'+catalogRow, ...['C','D','E','F'].map(col => col+catalogRow)]
        .map(address => ({sheet:'Прайс-Аксессуары', address})),
      ...['D15','L14','L15'].map(address => ({sheet:'Настройки', address})),
    ]
    return {
      ...template,
      scenarioId:`ef1-${template.profile.toLowerCase()}-accessory-${index}${distinctMountRates ? '-mount' : ''}`,
      probe:{index,distinctMountRates},
      primaryInputWrites:[
        ...template.primaryInputWrites.filter(ref => !(ref.sheet === 'Главная' && ['B21','H21','I21'].includes(ref.address))),
        ...[['B21',index],['H21',1800],['I21',2]].map(([address,value]) => ({sheet:'Главная',address,value})),
        ...(distinctMountRates ? [
          {sheet:'Настройки',address:'L14',value:5}, {sheet:'Настройки',address:'L15',value:15},
        ] : []),
      ],
      watch,
    }
  }))
}

if (import.meta.main) {
  if (!process.argv[2]) throw new Error('Provide a manifest output path')
  await writeFile(process.argv[2], JSON.stringify(process.argv[3] === '--accessories'
    ? accessoryScenarios() : excelFirstScenarios()))
}
