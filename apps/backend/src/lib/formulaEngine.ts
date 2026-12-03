import { parseExpression } from '@babel/parser'

type Value = number | string | boolean
type Context = Record<string, Value>
type Node = Extract<ReturnType<typeof parseExpression>, { type: 'ConditionalExpression' }>['test']
type Evaluate = (context: Context) => Value

const conditional = '__bms_conditional'
const functions = {
  round: (x: number, precision = 0) => Math.round(x * 10 ** precision) / 10 ** precision,
  floor: Math.floor, ceil: Math.ceil, min: Math.min, max: Math.max, abs: Math.abs, sqrt: Math.sqrt,
}

class UnsupportedFormula extends Error {
  constructor(readonly reason: string) {
    super('Формула BMS содержит неподдерживаемое выражение')
  }
}

function invalidFormula(reason = 'EXPRESSION'): never {
  throw new UnsupportedFormula(reason)
}

function normalize(formula: string): string {
  return formula
    .replace(/[\u201C\u201D\u201E\u201F\u2033\u2036]/g, '"')
    .replace(/[\u2018\u2019\u201A\u201B\u2032\u2035]/g, "'")
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '')
    .replace(/[\u2212\u2013\u2014]/g, '-')
    // Keep literal strings intact when rewriting the documented if(...) syntax.
    .replace(/"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|\bif(?=\s*\()/g,
      token => token === 'if' ? conditional : token)
}

function compile(node: Node, depth: number): Evaluate {
  if (depth > 64) return invalidFormula('DEPTH_LIMIT')
  const child = (value: Node) => compile(value, depth + 1)
  switch (node.type) {
    case 'BooleanLiteral':
    case 'StringLiteral':
    case 'NumericLiteral': {
      const value = node.value
      return () => value
    }
    case 'Identifier': {
      const name = node.name
      return context => {
        if (!Object.hasOwn(context, name)) return invalidFormula()
        const value = context[name]
        if (typeof value !== 'number' && typeof value !== 'boolean' && typeof value !== 'string') return invalidFormula()
        return value
      }
    }
    case 'ConditionalExpression': {
      const test = child(node.test)
      const yes = child(node.consequent)
      const no = child(node.alternate)
      return context => test(context) ? yes(context) : no(context)
    }
    case 'LogicalExpression': {
      const left = child(node.left)
      const right = child(node.right)
      if (node.operator === '&&') return context => left(context) && right(context)
      if (node.operator === '||') return context => left(context) || right(context)
      if (node.operator === '??') return context => left(context) ?? right(context)
      return invalidFormula('LOGICAL_OPERATOR')
    }
    case 'UnaryExpression': {
      const argument = child(node.argument)
      if (node.operator === '!') return context => !argument(context)
      if (node.operator === '+') return context => Number(argument(context))
      if (node.operator === '-') return context => -Number(argument(context))
      return invalidFormula('UNARY_OPERATOR')
    }
    case 'BinaryExpression': {
      if (node.left.type === 'PrivateName') return invalidFormula()
      const left = child(node.left)
      const right = child(node.right)
      const operation = operators[node.operator as keyof typeof operators]
      if (!Object.hasOwn(operators, node.operator)) return invalidFormula('BINARY_OPERATOR')
      return context => operation(left(context), right(context))
    }
    case 'CallExpression': {
      const callee = node.callee
      const name = callee.type === 'Identifier' ? callee.name
        : callee.type === 'MemberExpression' && !callee.computed
          && callee.object.type === 'Identifier' && callee.object.name === 'Math'
          && callee.property.type === 'Identifier'
          ? callee.property.name : ''
      const args = node.arguments.map(arg => {
        if (arg.type === 'SpreadElement' || arg.type === 'ArgumentPlaceholder') return invalidFormula(arg.type)
        return child(arg)
      })
      if (callee.type === 'Identifier' && name === conditional) {
        if (args.length !== 3) return invalidFormula('IF_ARITY')
        return context => args[0](context) ? args[1](context) : args[2](context)
      }
      if (!Object.hasOwn(functions, name)) return invalidFormula('UNSUPPORTED_FUNCTION')
      const fn = (callee.type === 'MemberExpression' && name === 'round'
        ? Math.round : functions[name as keyof typeof functions]) as (...args: number[]) => number
      return context => fn(...args.map(arg => Number(arg(context))))
    }
    default:
      return invalidFormula(node.type)
  }
}

function compare(a: Value, b: Value, operation: '<' | '<=' | '>' | '>='): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') {
    a = Number(a)
    b = Number(b)
  }
  switch (operation) {
    case '<': return a < b
    case '<=': return a <= b
    case '>': return a > b
    case '>=': return a >= b
  }
}

const operators = {
  '+': (a: Value, b: Value) => typeof a === 'string' || typeof b === 'string' ? String(a) + String(b) : Number(a) + Number(b),
  '-': (a: Value, b: Value) => Number(a) - Number(b),
  '*': (a: Value, b: Value) => Number(a) * Number(b),
  '/': (a: Value, b: Value) => Number(a) / Number(b),
  '%': (a: Value, b: Value) => Number(a) % Number(b),
  '**': (a: Value, b: Value) => Number(a) ** Number(b),
  '<': (a: Value, b: Value) => compare(a, b, '<'),
  '<=': (a: Value, b: Value) => compare(a, b, '<='),
  '>': (a: Value, b: Value) => compare(a, b, '>'),
  '>=': (a: Value, b: Value) => compare(a, b, '>='),
  '==': (a: Value, b: Value) => a == b,
  '!=': (a: Value, b: Value) => a != b,
  '===': (a: Value, b: Value) => a === b,
  '!==': (a: Value, b: Value) => a !== b,
}

export function evaluateFormula(formula: string, context: Context): Value {
  if (typeof formula !== 'string' || formula.length > 4096) return invalidFormula()
  try {
    return compile(parseExpression(normalize(formula)), 0)(context)
  } catch {
    return invalidFormula()
  }
}

export function inspectFormula(formula: string): { compatible: true } | { compatible: false; reason: string } {
  if (formula.length > 4096) return { compatible: false, reason: 'LENGTH_LIMIT' }
  try {
    compile(parseExpression(normalize(formula)), 0)
    return { compatible: true }
  } catch (error) {
    return { compatible: false, reason: error instanceof UnsupportedFormula ? error.reason
      : error instanceof SyntaxError ? 'SYNTAX' : error instanceof RangeError ? 'PARSER_LIMIT' : 'PARSER_FAILURE' }
  }
}
