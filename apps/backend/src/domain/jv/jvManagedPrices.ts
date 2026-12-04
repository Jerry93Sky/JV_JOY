import { createHash } from 'node:crypto'
import {
  LINE_MATERIAL_CATALOG, type LinePriceSnapshot, type PriceProfile,
  addRational, divideRational, multiplyRational, rationalFromDecimal, rationalToDecimalExact, type ExactRational,
} from '@bms/shared'
import { stableJson } from './jvProposalPayload'

export const PRICE_FORMAT = 'JV-LINE-CATALOG-1'
export const PROFILES = ['COMPLETATION', 'RETAIL'] as const
const editable = new Set(['LN-010', 'LN-020', 'LN-030', 'LN-040'])
const metadata = new Map(LINE_MATERIAL_CATALOG.map(item => [item.sku, item]))
export const priceToken = /^JV-PRICE-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
export const versionToken = (id: string) => 'JV-PRICE-' + id

export class PriceError extends Error {
  constructor(readonly status: 400 | 404 | 409 | 422 | 503, readonly code: string, message: string) {
    super(message)
  }
}

export interface PriceEntry {
  value: string
  source: 'MANUAL' | 'EXCEL_LITERAL'
  sourceSha256?: string
  sourceCell?: string
  changedAt?: string
}
export type PriceEntries = Record<string, PriceEntry>
export interface ManagedPrice {
  id: string
  profile: PriceProfile
  contentSha256: string
  entries: PriceEntries
}

export function sha(value: string | Buffer) {
  return createHash('sha256').update(value).digest('hex')
}

export function decimalPrice(raw: unknown) {
  if (typeof raw !== 'string' || !/^\d{1,15}(?:[.,]\d{1,18})?$/.test(raw.trim())) {
    throw new PriceError(422, 'INVALID_PRICE', 'Укажите неотрицательную цену цифрами, без разделителей тысяч.')
  }
  return rationalToDecimalExact(rationalFromDecimal(raw.trim().replace(',', '.')))!
}

export function isEditableSku(sku: string) { return editable.has(sku) }

export function validateEntries(raw: unknown): PriceEntries {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new PriceError(503, 'CATALOG_INVALID', 'Прайс недоступен.')
  const entries = raw as PriceEntries
  for (const [sku, entry] of Object.entries(entries)) {
    if (!editable.has(sku) || !entry || !['MANUAL', 'EXCEL_LITERAL'].includes(entry.source)
      || decimalPrice(entry.value) !== entry.value
      || entry.source === 'EXCEL_LITERAL' && (!/^[\da-f]{64}$/.test(entry.sourceSha256 ?? '') || !entry.sourceCell)) {
      throw new PriceError(503, 'CATALOG_INVALID', 'Прайс недоступен.')
    }
  }
  return entries
}

export function priceDigest(profile: PriceProfile, baseProvider: string, entries: PriceEntries) {
  return sha(stableJson({ formatVersion: PRICE_FORMAT, profile, baseProvider, entries }))
}

export function catalogRows(snapshot: LinePriceSnapshot, entries: PriceEntries = {}) {
  return snapshot.entries.map(row => {
    const meta = metadata.get(row.sku)
    const entry = entries[row.sku]
    return {
      sku: row.sku, name: meta?.description ?? row.sku, category: meta?.category ?? 'consumable',
      unit: row.unit, currency: snapshot.currency, editable: editable.has(row.sku),
      cost: entry?.value ?? row.value, sale: null,
      source: entry?.source ?? 'EXCEL_BASELINE', sourceCell: entry?.sourceCell ?? row.sourceCell,
      changedAt: entry?.changedAt ?? null,
    }
  })
}

export function priceDifference(previous: string | ExactRational, next: string | ExactRational) {
  const before = typeof previous === 'string' ? rationalFromDecimal(previous) : previous
  const after = typeof next === 'string' ? rationalFromDecimal(next) : next
  const amount = addRational(after, multiplyRational(before, rationalFromDecimal('-1')))
  return { amount, percent: before.numerator === '0' ? null : multiplyRational(divideRational(amount, before), rationalFromDecimal('100')) }
}

export function withManagedLinePrices(snapshot: LinePriceSnapshot, price: ManagedPrice): LinePriceSnapshot {
  if (snapshot.profile !== price.profile) throw new PriceError(409, 'PRICE_PROFILE_MISMATCH', 'Прайс относится к другому профилю.')
  return {
    ...snapshot,
    version: versionToken(price.id),
    entries: snapshot.entries.map(row => {
      const entry = price.entries[row.sku]
      return entry === undefined ? row : { ...row, value: entry.value, sourceFormula: undefined,
        managedSource: { version: versionToken(price.id), contentSha256: price.contentSha256,
          origin: entry.source, sourceCell: entry.sourceCell, sourceSha256: entry.sourceSha256 } }
    }),
  }
}
