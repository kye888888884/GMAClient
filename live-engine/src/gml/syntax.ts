import { lex, parse, walk } from '@bscotch/gml-syntax'
import type { Statement } from '@bscotch/gml-syntax'
import { GmlFault, Source } from './values.ts'

// Branch macros must be known before parsing any script or event.
export function branchAliases(scripts: {code:string}[]) {
  const names = new Set<string>()
  for (const {code} of scripts) {
    if (!/#macro[ \t]+\w+[ \t]+else[ \t]+if\b/.test(code)) continue
    for (const t of lex(code).tokens) if (t.kind === '#macro') {
      const match = /^#macro[ \t]+(\w+)[ \t]+else[ \t]+if[ \t]*(?:\/\/[^\r\n]*)?(?=\r?\n|$)/.exec(code.slice(t.start))
      if (match) names.add(match[1])
    }
  }
  return names.size ? names : undefined
}

// Preserve character offsets for diagnostics, including inside continued macros.
export function parseSource(path: string, text: string, aliases?: ReadonlySet<string>) {
  const macros = new Map<string, Statement[]>()
  const source = { path, text }
  function checked(code: string, offset = 0) {
    // A branch macro changes the grammar before expression evaluation.
    // Expand identifier tokens only, mapping diagnostics back to the file.
    const spans: {start:number; end:number; delta:number}[] = []
    if (aliases && (aliases.size>8 || [...aliases].some(name=>code.includes(name)))) {
      let from=0, expanded='', directive=false
      for (const t of lex(code).tokens) {
        if (t.kind === '#macro') directive=true
        if (t.kind === 'macroEnd') directive=false
        if (directive || t.kind!=='identifier' || !aliases.has(code.slice(t.start,t.end))) continue
        expanded+=code.slice(from,t.start)
        const start=expanded.length
        expanded+='else if'
        from=t.end
        spans.push({start,end:expanded.length,delta:expanded.length-from})
      }
      code=expanded+code.slice(from)
    }
    const position=(n:number)=>{
      let lo=0,hi=spans.length
      while (lo<hi) {
        const mid=(lo+hi)>>>1
        if (spans[mid].end<=n) lo=mid+1
        else hi=mid
      }
      return offset+Math.min(n,spans[lo]?.start??n)-(spans[lo-1]?.delta??0)
    }
    let result = parse(code)
    // A trailing comma after a var initializer can precede a call on the
    // next line. Only repair that declaration, never argument separators.
    if (result.diagnostics.length) {
      const chars=code.split('')
      let changed=false
      walk(result.ast,node=>{
        if (node.kind!=='VariableDeclaration' || node.declarators.length<2) return
        const last=node.declarators.at(-1)!, prev=node.declarators.at(-2)!
        if (!last.init && prev.init && code[last.end]==='(' && /^,\s*\n\s*$/.test(code.slice(prev.end,last.start))) {
          chars[prev.end]=';'
          changed=true
        }
      })
      if (changed) result=parse(chars.join(''))
    }
    const problem = result.diagnostics.find(d => d.severity === 'error')
    if (problem) throw new GmlFault(source, position(problem.start), problem.message)
    if (offset || spans.length) walk(result.ast, node => {
      node.start = position(node.start)
      node.end = position(node.end)
    })
    return result.ast
  }
  const statementMacro=/#macro[ \t]+\w+[ \t]+(?:if|for|while|repeat|return|var|switch)\b/
  if (!/\\[ \t]*(?:\/\/[^\n]*)?\r?\n|;\s*\)/.test(text) && !statementMacro.test(text)) return new Source(path, text, checked(text))
  const chars = text.split('')
  const tokens = lex(text).tokens
  let depth = 0, last = '', lastStart = 0
  const headers = new Map<number, number>()
  for (const t of tokens) {
    if (t.kind === '#macro') {
      const start = t.start
      let end = text.indexOf('\n', start)
      if (end < 0) end=text.length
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
      if (from > body || statementMacro.test(text.slice(start,end))) {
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
