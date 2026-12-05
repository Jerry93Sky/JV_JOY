import { createHash } from 'node:crypto'

export function stableJson(value: unknown): string {
  const normalize = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(normalize)
    if (v === null || typeof v !== 'object') return v
    const source = v as Record<string, unknown>
    const normalized: Record<string, unknown> = {}
    for (const key of Object.keys(source).sort()) {
      const item = normalize(source[key])
      // Preserve an own JSON property without invoking Object.prototype's setter.
      if (key === '__proto__') {
        Object.defineProperty(normalized,key,{value:item,writable:true,enumerable:true,configurable:true})
      } else {
        normalized[key] = item
      }
    }
    return normalized
  }
  return JSON.stringify(normalize(value))
}

export const contentDigest = (value: unknown) => createHash('sha256').update(stableJson(value)).digest('hex')

export function parseProposalTerms(terms: unknown) {
  if (!terms || typeof terms !== 'object' || Array.isArray(terms)) return null
  const raw = terms as Record<string, unknown>
  const keys = ['recipient', 'requisites', 'payment', 'timeframe', 'delivery']
  if (Object.keys(raw).some(key => !keys.includes(key))) return null
  const clean: Record<string, string> = {}
  for (const key of keys) {
    const value = raw[key]
    if (typeof value !== 'string' || !value.trim() || value.length > 2000) return null
    clean[key] = value.trim()
  }
  return clean
}
