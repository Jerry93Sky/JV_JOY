import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { stableJson } from '../../src/domain/jv/jvProposalPayload'

// Keep a copy of the pre-P2 canonicalization for historical document digests.
function originalNormalize(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(originalNormalize)
  if (v === null || typeof v !== 'object') return v
  return Object.fromEntries(Object.entries(v)
    .sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key,value]) => [key,originalNormalize(value)]))
}

test('historical JV canonical bytes and digest survive linear object construction', () => {
  const numericKeys = JSON.parse('{"12":"two","2":"one","01":"leading","4294967294":5,"4294967295":6,"__proto__":{"b":1,"a":2}}')
  const value = {
    formatVersion: 'JV-CALCULATION-SNAPSHOT-1',
    orderId: 'snapshot-order',
    orderVersion: 1,
    input: { profile: 'RETAIL', positions: [{ inputs: { 'Я': 'мм', '𐐷': 'unpaired \ud800' } }] },
    result: { price: { denominator:'7', numerator:'9876543210123456789' }, nullable: null, keys: numericKeys },
  }
  const response = { ...value, result: JSON.parse(JSON.stringify(value.result)) }
  const oldBytes = JSON.stringify(originalNormalize(value))
  assert.equal(stableJson(response),oldBytes)
  assert.equal(createHash('sha256').update(stableJson(response)).digest('hex'),
    createHash('sha256').update(oldBytes).digest('hex'))
  assert.equal(stableJson({c:undefined,a:[undefined,NaN,null,-0]}),'{"a":[null,null,null,0]}')
})
