import type { FunctionDeclaration, FunctionExpression, Program, Statement } from '@bscotch/gml-syntax'

// Only these values cross the interpreter boundary. No JavaScript objects,
// callbacks, prototype lookups or browser globals are available to a GML program.
export type Value = number | string | undefined | Value[] | Struct | Method
export type Vars = { [name: string]: Value }
export const vars = (): Vars => Object.create(null)
export const MAX_ARRAY = 65536
export const MAX_TEXT = 131072
export const ALL = -3, NOONE = -4, GLOBAL = -5
// DS maps distinguish the number 1 from the string "1".
export function mapKey(value: Value) {
  if (typeof value === 'number') return '\0n' + value
  const key = str(value)
  return key.startsWith('\0') ? '\0' + key : key
}
export function mapKeyValue(key: string) {
  return key.startsWith('\0n') ? Number(key.slice(2)) : key.startsWith('\0') ? key.slice(1) : key
}
export class Struct {
  fields: Vars = vars()
  staticFields?: Vars[]
  id?: number
}
export class Source {
  path: string
  text: string
  ast: Program
  macros?: Map<string, Statement[]>
  constructor(path: string, text: string, ast: Program, macros?: Map<string, Statement[]>) {
    this.macros = macros
    this.path = path
    this.text = text
    this.ast = ast
  }
}
export class Method {
  source: Source
  node: FunctionDeclaration | FunctionExpression
  bound?: Struct
  constructor(source: Source, node: Method['node'], bound?: Struct) {
    this.source = source
    this.node = node
    this.bound = bound
  }
}
export interface Diagnostic {
  path: string
  line: number
  column: number
  message: string
  frame?: number
}
export class MissingSymbol extends Error {}
export class GmlFault extends Error {
  diagnostic: Diagnostic
  missingPersistent?: string
  constructor(source: Pick<Source, 'path' | 'text'>, offset: number, message: string) {
    super(message)
    const prefix = source.text.slice(0, offset)
    this.diagnostic = {
      path: source.path, line: prefix.split('\n').length,
      column: prefix.length - prefix.lastIndexOf('\n'), message,
    }
  }
}
export function diagnostic(error: unknown, frame?: number): Diagnostic {
  return {
    ...(error instanceof GmlFault ? error.diagnostic : {
      path: '', line: 1, column: 1, message: error instanceof Error ? error.message : String(error),
    }),
    frame,
  }
}
export function num(value: Value): number {
  if (typeof value === 'number') return value
  if (typeof value === 'string' && Number.isFinite(Number(value))) return Number(value)
  throw new Error(`숫자가 필요합니다. 받은 값은 ${str(value).slice(0, 80)}입니다.`)
}
export const int = (value: Value) => Math.trunc(num(value))
export function truth(v: Value): boolean {
  return typeof v === 'number' ? v >= 0.5 : !!v
}
export function str(v: Value, depth = 0): string {
  if (v instanceof Method) return v.node.name?.name || '<function>'
  if (v instanceof Struct) return '<struct>'
  if (Array.isArray(v)) {
    if (depth > 3) return '[…]'
    let s = '['
    for (const val of v) {
      s += (s.length === 1 ? '' : ', ') + str(val, depth + 1)
      if (s.length > 4000) return s.slice(0, 4000) + '…]'
    }
    return s + ']'
  }
  if (typeof v === 'number' && !Number.isInteger(v)) return v.toFixed(2)
  return String(v)
}
export function checkedText(text: string): string {
  if (text.length > MAX_TEXT) throw new Error('문자열 길이 한도를 초과했습니다.')
  return text
}
export function lengthOfArray(v: Value, max = MAX_ARRAY) {
  const n = int(v)
  if (!(n >= 0 && n <= max)) throw new Error(`배열 범위는 0에서 ${max}까지입니다.`)
  return n
}
export function array(v: Value): Value[] {
  if (Array.isArray(v)) return v
  throw new Error('배열이 필요합니다.')
}
export const DEG = Math.PI / 180
export const angleTo = (x: number, y: number) => (Math.atan2(-y, x) / DEG + 360) % 360
export const normalizeAngle = (v: number) => (v % 360 + 360) % 360
export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))
export const rgb = (r: number, g: number, b: number) => (clamp(r, 0, 255) | 0) + (clamp(g, 0, 255) << 8) + (clamp(b, 0, 255) << 16)
export function mergeColour(a: number, b: number, amount: number) {
  const t = clamp(amount, 0, 1)
  const channel = (s: number) => Math.round((a >> s & 255) * (1 - t) + (b >> s & 255) * t)
  return rgb(channel(0), channel(8), channel(16))
}
export function hsv(h: number, s: number, v: number): number {
  const k = (n: number) => (n + ((h % 256 + 256) % 256) / 255 * 6) % 6
  const c = (n: number) => Math.round(v * (1 - s / 255 * clamp(Math.min(k(n), 4 - k(n)), 0, 1)))
  return rgb(c(5), c(3), c(1))
}
