import { getNodeValue, parseTree } from 'jsonc-parser'
import type { Node as JsonNode, ParseError } from 'jsonc-parser'
import { parseYY } from '../src/gml/resources.ts'
import { decoder } from './disk.ts'
import type { Changes, ProjectDisk } from './disk.ts'

// A .yy may have trailing commas, large numbers, compact arrays and fields
// unknown to Studio. Keep the original spans of all unmodified values, even
// when the owning instance moves to a different layer.
function document<T>(source: string) {
  const errors: ParseError[] = []
  const tree = parseTree(source, errors, { allowTrailingComma: true })
  if (!tree || errors.length) throw new Error('GameMaker 메타데이터 형식을 확인해 주세요.')
  const nodes = new WeakMap<object, JsonNode>()
  function decode(node: JsonNode): unknown {
    if (node.type !== 'object' && node.type !== 'array') return getNodeValue(node)
    const children = node.children ?? []
    const value = node.type === 'array' ? children.map(decode) :
      Object.fromEntries(children.map(p => [p.children![0].value, decode(p.children![1])]))
    nodes.set(value, node)
    return value
  }
  function render(value: unknown, previous: JsonNode | undefined, level: number): string {
    if (value === null || typeof value !== 'object') {
      if (previous && Object.is(previous.value, value)) return source.slice(previous.offset, previous.offset + previous.length)
      return JSON.stringify(value)
    }
    const node = nodes.get(value)
    if (!node) return JSON.stringify(value)
    const children = node.children ?? []
    const keys = Object.keys(value)
    const array = Array.isArray(value)
    const entries = children.map((p,i) => ({
      key: array ? String(i) : String(p.children![0].value),
      child: array ? p : p.children![1],
    }))
    if (keys.length === entries.length && entries.every((e,i) => e.key === keys[i])) {
      let cursor = node.offset, result = ''
      for (const {key, child} of entries) {
        result += source.slice(cursor, child.offset) + render(Reflect.get(value, key), child, level+1)
        cursor = child.offset + child.length
      }
      return result + source.slice(cursor, node.offset + node.length)
    }
    const indent = '  '.repeat(level)
    const byName = new Map(entries.map(e => [e.key, e.child]))
    const lines = keys.map(key => indent + '  ' + (array ? '' : JSON.stringify(key) + ': ') +
      render(Reflect.get(value,key), byName.get(key), level+1))
    return (array ? '[' : '{') + '\n' + lines.join(',\n') + '\n' + indent + (array ? ']' : '}')
  }
  const value = decode(tree) as T
  return { value, serialize: () => source.slice(0,tree.offset) + render(value,tree,0) + source.slice(tree.offset+tree.length) }
}

export function metadata<T>(disk: ProjectDisk, changes: Changes, path: string, initial?: T) {
  const original = disk.sources.get(path)
  const doc = original && document<T>(decoder.decode(original))
  const value = doc?.value ?? initial
  if (!value) throw new Error('메타데이터를 찾을 수 없습니다. ' + path)
  const save = () => {
    const source = doc ? doc.serialize() : JSON.stringify(value, null, 2) + '\n'
    if (JSON.stringify(parseYY(source)) !== JSON.stringify(value)) throw new Error('저장 전 메타데이터 검증 실패. ' + path)
    const data = disk.encode(path, source)
    if (!original?.equals(data)) changes.set(path, data)
  }
  return { value, save }
}
