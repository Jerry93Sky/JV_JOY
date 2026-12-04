import { DOMParser, type Document, type Element } from '@xmldom/xmldom'
import { fromBufferPromise } from 'yauzl'
import { posix } from 'node:path'
import type { PriceProfile } from '@bms/shared'
import { getBaselineLinePrices } from './jvCalculationService'
import { catalogRows, decimalPrice, PriceError, sha, type PriceEntries } from './jvManagedPrices'
import { stableJson } from './jvProposalPayload'

export const MAX_PRICE_UPLOAD = 4 * 1024 * 1024
const MAX_XML_BYTES = 12 * 1024 * 1024
const MAX_ROWS = 5_000
export type ColumnMapping = { sku: string; cost: string; name?: string; unit?: string; currency?: string; category?: string; sale?: string }
type Cell = { value: string; formula: boolean }
type Row = { number: number; cells: Map<string, Cell> }

const invalidWorkbook = () => new PriceError(422, 'INVALID_WORKBOOK', 'Не удалось прочитать лист XLSX или XLSM.')
const workloadLimit = () => new PriceError(422, 'WORKBOOK_TOO_LARGE', 'Таблица превышает лимит объёма или строк.')

function elements(el: Element | Document, name: string) {
  const nodes = el.getElementsByTagNameNS('*', name)
  return Array.from({ length: nodes.length }, (_, i) => nodes.item(i)!)
}

async function openWorkbook(buffer: Buffer) {
  if (!buffer.length || buffer.length > MAX_PRICE_UPLOAD) throw workloadLimit()
  const documents = new Map<string, Document>()
  let total = 0
  const zip = await fromBufferPromise(buffer, { strictFileNames: true, validateEntrySizes: true })
  try {
    if (zip.entryCount > 300) throw workloadLimit()
    for await (const entry of zip.eachEntry()) {
      if (!/^(?:\[Content_Types\]\.xml|xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[\w.-]+\.xml))$/.test(entry.fileName)) continue
      total += entry.uncompressedSize
      if (total > MAX_XML_BYTES) throw workloadLimit()
      if (documents.has(entry.fileName)) throw invalidWorkbook()
      const stream = await zip.openReadStreamPromise(entry)
      const buffers: Buffer[] = []
      for await (const chunk of stream) buffers.push(chunk)
      const source = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(buffers))
      if (/<!DOCTYPE/i.test(source)) throw invalidWorkbook()
      const xml = new DOMParser({ onError: (level) => { if (level !== 'warning') throw invalidWorkbook() } }).parseFromString(source, 'application/xml')
      documents.set(entry.fileName, xml)
    }
  } finally { zip.close() }
  const types = documents.get('[Content_Types].xml')
  if (!types || !elements(types, 'Override').some(node => node.getAttribute('PartName') === '/xl/workbook.xml' &&
    ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
      'application/vnd.ms-excel.sheet.macroEnabled.main+xml'].includes(node.getAttribute('ContentType') ?? ''))) throw invalidWorkbook()
  const workbook = documents.get('xl/workbook.xml'), relations = documents.get('xl/_rels/workbook.xml.rels')
  if (!workbook || !relations) throw invalidWorkbook()
  const links = new Map(elements(relations, 'Relationship').filter(node =>
    node.getAttribute('Type')?.endsWith('/worksheet') && node.getAttribute('TargetMode') !== 'External'
  ).map(node => [node.getAttribute('Id'), node.getAttribute('Target')]))
  const shared = documents.get('xl/sharedStrings.xml')
  const strings = shared ? elements(shared, 'si').map(cell => elements(cell, 't').map(t => t.textContent).join('')) : []
  const sheets = new Map<string, Document>()
  for (const sheet of elements(workbook, 'sheet')) {
    const target = links.get(sheet.getAttribute('r:id')), name = sheet.getAttribute('name')
    if (!target || !name) continue
    const xml = documents.get(target.startsWith('/') ? target.slice(1) : posix.join('xl', target))
    if (!xml || sheets.has(name)) throw invalidWorkbook()
    sheets.set(name, xml)
  }
  if (!sheets.size) throw invalidWorkbook()
  return { sheets, strings }
}

function sheetRows(xml: Document, strings: string[]): Row[] {
  const rows = elements(xml, 'row')
  if (rows.length > MAX_ROWS + 1) throw workloadLimit()
  return rows.map((row, i) => {
    const number = Number(row.getAttribute('r') || i + 1)
    const cells = new Map<string, Cell>()
    for (const cell of elements(row, 'c')) {
      const column = /^([A-Z]{1,3})[1-9]\d{0,6}$/.exec(cell.getAttribute('r') ?? '')?.[1]
      if (!column || cells.has(column)) throw invalidWorkbook()
      const type = cell.getAttribute('t')
      const raw = elements(cell, 'v')[0]?.textContent ?? ''
      const value = type === 's' ? strings[Number(raw)] : type === 'inlineStr'
        ? elements(cell, 't').map(t => t.textContent).join('') : raw
      if (value === undefined || value.length > 2000) throw invalidWorkbook()
      cells.set(column, { value: value.trim(), formula: elements(cell, 'f').length > 0 || ['b', 'e', 'd'].includes(type ?? '') })
    }
    return { number, cells }
  })
}

const headers: Record<keyof ColumnMapping, string[]> = {
  sku: ['артикул', 'sku'], name: ['наименование', 'название', 'name'],
  cost: ['сс', 'закупочная цена', 'себестоимость', 'cost'],
  sale: ['продажная цена', 'sale'], unit: ['единица', 'ед. изм.', 'unit'],
  currency: ['валюта', 'currency'], category: ['категория', 'category'],
}

export async function inspectPriceWorkbook(buffer: Buffer, sheet?: string) {
  try {
    const book = await openWorkbook(buffer)
    const name = sheet ?? book.sheets.keys().next().value!
    const xml = book.sheets.get(name)
    if (!xml) throw invalidWorkbook()
    const rows = sheetRows(xml, book.strings)
    const heading = rows.find(row => [...row.cells.values()].some(cell => headers.sku.includes(cell.value.toLowerCase()))) ?? rows[0]
    const suggestedColumns = Object.fromEntries(Object.entries(headers).flatMap(([key, names]) => {
      const match = [...(heading?.cells ?? [])].find(([, cell]) => names.includes(cell.value.toLowerCase()))
      return match ? [[key, match[0]]] : []
    }))
    const columns = [...new Set(rows.flatMap(row => [...row.cells.keys()]))].slice(0, 100)
    return { sheets: [...book.sheets.keys()], sheet: name, rows, columns, suggestedColumns,
      headerRow: heading?.number ?? 1, sourceSha256: sha(buffer) }
  } catch (error) {
    if (error instanceof PriceError) throw error
    throw invalidWorkbook()
  }
}

export async function previewPriceImport(buffer: Buffer, profile: PriceProfile, entries: PriceEntries,
  sheet: string, headerRow: number, mapping: ColumnMapping) {
  const book = await inspectPriceWorkbook(buffer, sheet)
  const rows = catalogRows(getBaselineLinePrices(profile), entries)
  const existing = new Map(rows.map(row => [row.sku, row]))
  const source = book.rows.filter(row => row.number > headerRow && Object.values(mapping).some(col => row.cells.get(col)?.value || row.cells.get(col)?.formula))
  const seen = new Map<string, number>()
  for (const row of source) {
    const sku = row.cells.get(mapping.sku)?.value ?? ''
    seen.set(sku, (seen.get(sku) ?? 0) + 1)
  }
  const patch: PriceEntries = {}
  const matches = source.map(row => {
    const read = (key: keyof ColumnMapping) => row.cells.get(mapping[key] ?? '')?.value ?? ''
    const sku = read('sku'), prior = existing.get(sku)
    const failure = (message: string, status = 'ERROR') => ({ row: row.number, sku, status, message })
    if (Object.values(mapping).some(col => row.cells.get(col)?.formula)) return failure('Формула или тип ячейки не разрешены.')
    if (!/^[A-Z\d][A-Z\d-]{1,31}$/.test(sku)) return failure('Укажите точный артикул.')
    if (seen.get(sku)! > 1) return failure('Артикул повторяется.', 'AMBIGUOUS')
    if (!prior) return failure('Новая позиция без подтверждённого правила JV.', 'NEW_UNMAPPED')
    if (mapping.name && read('name') !== prior.name) return failure('Наименование отличается.', 'AMBIGUOUS')
    if (mapping.unit && read('unit') !== prior.unit) return failure('Единица отличается.', 'AMBIGUOUS')
    if (mapping.currency && read('currency') !== 'RUB') return failure('Поддерживается валюта RUB.')
    if (mapping.category && ![prior.category, ({material:'Материал',component:'Комплектующее',consumable:'Расходник'})[prior.category]].includes(read('category'))) return failure('Категория отличается.', 'AMBIGUOUS')
    if (read('sale')) return failure('Продажная цена выводится расчётом JV.')
    let value: string
    try { value = decimalPrice(read('cost')) } catch { return failure('Цена отсутствует или некорректна.') }
    if (value === prior.cost) return { row: row.number, sku, status: 'UNCHANGED', value }
    if (!prior.editable) return failure('Позиция доступна для просмотра.')
    patch[sku] = { value, source: 'EXCEL_LITERAL', sourceSha256: book.sourceSha256, sourceCell: sheet + '!' + mapping.cost + row.number }
    return { row: row.number, sku, status: 'CHANGED', previousCost: prior.cost, value }
  })
  const totals = Object.fromEntries(['CHANGED', 'UNCHANGED', 'ERROR', 'AMBIGUOUS', 'NEW_UNMAPPED'].map(status =>
    [status, matches.filter(row => row.status === status).length]))
  return { patch, importKey: sha(stableJson({ file: book.sourceSha256, sheet, headerRow, mapping })),
    sourceSha256: book.sourceSha256, rows: matches.slice(0, 100), totals, missing: rows.filter(row => !seen.has(row.sku)).map(row => row.sku),
    valid: source.length > 0 && totals.ERROR === 0 && totals.AMBIGUOUS === 0 && totals.NEW_UNMAPPED === 0 }
}
