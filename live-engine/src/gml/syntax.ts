import { lex, parse, walk } from '@bscotch/gml-syntax'
import type { Statement } from '@bscotch/gml-syntax'
import { GmlFault, Source } from './values.ts'

// Preserve character offsets for diagnostics, including inside continued macros.
export function parseSource(path: string, text: string) {
  const macros = new Map<string, Statement[]>()
  const source = { path, text }
  function checked(code: string, offset = 0) {
    const result = parse(code)
    const problem = result.diagnostics.find(d => d.severity === 'error')
    if (problem) throw new GmlFault(source, offset + problem.start, problem.message)
    if (offset) walk(result.ast, node => {
      node.start += offset
      node.end += offset
    })
    return result.ast
  }
  if (!/\\[ \t]*(?:\/\/[^\n]*)?\r?\n|;\s*\)/.test(text)) return new Source(path, text, checked(text))
  const chars = text.split('')
  const tokens = lex(text).tokens
  let depth = 0, last = '', lastStart = 0
  const headers = new Map<number, number>()
  for (const t of tokens) {
    if (t.kind === '#macro') {
      const start = t.start
      let end = text.indexOf('\n', start)
      if (end < 0) break
      const header = /^#macro[ \t]+(\w+)[ \t]+/.exec(text.slice(start, end))
      if (!header) continue
      let from = start + header[0].length
      const body = from
      while (end < text.length) {
        const continuation = /\\[ \t]*(?:\/\/[^\n]*)?\r?$/.exec(text.slice(from, end))
        if (!continuation) break
        chars[from + continuation.index] = ' '
        from = end + 1
        end = text.indexOf('\n', from)
        if (end < 0) end = text.length
      }
      if (from > body) {
        macros.set(header[1], checked(chars.slice(body, end).join(''), body).body)
        for (let i = start; i < end; i++) if (chars[i] !== '\n') chars[i] = ' '
      }
    }
    if (['whitespace','newline','lineComment','blockComment'].includes(t.kind)) continue
    if (t.kind === '(') {
      depth++
      if (last === 'for') headers.set(depth, 0)
    } else if (t.kind === ';' && headers.has(depth)) {
      headers.set(depth, headers.get(depth)! + 1)
    } else if (t.kind === ')') {
      // GameMaker also accepts for (init; condition; increment;).
      if (last === ';' && headers.get(depth) === 3) chars[lastStart] = ' '
      headers.delete(depth--)
    }
    last = t.kind
    lastStart = t.start
  }
  return new Source(path, text, checked(chars.join('')), macros)
}
