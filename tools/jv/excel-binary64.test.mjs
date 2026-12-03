import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rationalFromExcelBinary64 } from './excel-binary64.mjs'

test('Line capture uses the Excel glue binary64 as an exact rational', () => {
  const factor = rationalFromExcelBinary64('3FF1F514F964461A')
  assert.equal(BigInt(factor.numerator) * (1n << 52n), BigInt(factor.denominator) * 0x11f514f964461an)
  assert.deepEqual(rationalFromExcelBinary64('8000000000000000'), { numerator: '0', denominator: '1' })
  assert.equal(rationalFromExcelBinary64('1.1223344556677888'), undefined)
  assert.equal(rationalFromExcelBinary64('7FF0000000000000'), undefined)
})
