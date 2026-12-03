export function rationalFromExcelBinary64(hex) {
  if (typeof hex !== 'string' || !/^[0-9a-f]{16}$/i.test(hex)) return undefined

  const bits = BigInt('0x' + hex)
  const sign = bits >> 63n ? -1n : 1n
  const exponent = Number((bits >> 52n) & 0x7ffn)
  const fraction = bits & ((1n << 52n) - 1n)
  if (exponent === 0x7ff) return undefined
  if (exponent === 0 && fraction === 0n) return { numerator: '0', denominator: '1' }

  const mantissa = exponent === 0 ? fraction : (1n << 52n) + fraction
  const power = exponent === 0 ? -1074 : exponent - 1023 - 52
  return power >= 0
    ? { numerator: String(sign * (mantissa << BigInt(power))), denominator: '1' }
    : { numerator: String(sign * mantissa), denominator: String(1n << BigInt(-power)) }
}
