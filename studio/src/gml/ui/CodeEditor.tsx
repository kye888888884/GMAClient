import { createCodeEditorPreferences } from "/src/utils/codeEditorPreferences.ts";
import { useLayoutEffect, useRef, useState } from 'react'
import { Annotation, EditorState } from '@codemirror/state'
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers,
  drawSelection, highlightSpecialChars, rectangularSelection } from '@codemirror/view'
import { bracketMatching, indentUnit, foldGutter, foldKeymap } from '@codemirror/language'
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, acceptCompletion } from '@codemirror/autocomplete'
import type { Completion, CompletionContext } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search'
import { lintGutter, lintKeymap, setDiagnostics } from '@codemirror/lint'
import { builtinVariables, gmlFunctionSignatures, gmGmlHighlightExtension, gmGmlLanguage, keywords } from './language'
import type { GmlStatus } from '../messages'
import type { Diagnostic } from '../values'

export interface EditorProps {
  path: string
  text: string
  readOnly?: boolean
  problem?: Diagnostic
  symbols?: GmlStatus['symbols']
  locals: string
  jumpToken: number
  onChange: (value: string) => boolean
  onSave: () => void
  onRun: () => void
}
const external = Annotation.define<boolean>()
const glslWords = 'attribute varying uniform in out const void int float vec2 vec3 vec4 mat2 mat3 mat4 sampler2D texture2D gl_Position gl_FragColor gm_BaseTexture gm_Matrices MATRIX_WORLD_VIEW_PROJECTION in_Position in_TextureCoord in_Colour v_vTexcoord v_vColour sin cos tan fract floor ceil length normalize abs clamp mix step smoothstep max min mod dot cross radians pow main return if else for'.split(' ')

function complete(context: CompletionContext, props: EditorProps) {
  const word = context.matchBefore(/[\w]*/)
  if (!word || !context.explicit && word.from === word.to) return null
  const words = new Map<string, Completion>()
  const add = (label: string, type: string, detail?: string, boost = 0) => {
    const sig = type === 'function' && Object.hasOwn(gmlFunctionSignatures, label) ? gmlFunctionSignatures[label] : undefined
    words.set(label, { label, type, detail: sig?.detail ?? detail, info: sig?.info, boost })
  }
  const doc = context.state.doc.toString()
  if (props.path.endsWith('.gml')) {
    for (const key of keywords) add(key, 'keyword')
    for (const key of ['global','self','other','true','false','undefined','all','noone']) add(key,'constant')
    for (const name of builtinVariables) add(name, 'variable')
    for (const name of props.symbols?.names ?? []) add(name, /^(scr|fn)/.test(name) ? 'function' : 'constant')
    for (const name of props.symbols?.functions ?? []) add(name, 'function')
    const source = props.locals + '\n' + doc
    for (const match of source.matchAll(/\bfunction\s+(\w+)\s*\(([^)]*)\)/g)) add(match[1],'function','('+match[2]+')',5)
    for (const match of source.matchAll(/\b([A-Za-z_]\w*)\s*(?:[+\-*/]?=(?!=)|\+\+|--)/g)) {
      if (!words.has(match[1])) add(match[1], 'variable', '프로젝트', 8)
    }
  } else for (const word of glslWords) add(word, 'keyword')
  for (const match of doc.matchAll(/\b[A-Za-z_]\w{2,}\b/g)) {
    if (match.index !== word.from && !words.has(match[0])) add(match[0], 'text')
  }
  return { from: word.from, options: [...words.values()], validFor: /^[\w]*$/ }
}

const theme = EditorView.theme({
  '&': { height: '100%', background: 'var(--ui-workspace, #11151f)', color: 'var(--ui-text, #dbe5f1)', fontSize: '13px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'Consolas, "D2Coding", "Malgun Gothic", monospace', lineHeight: '1.65', overflow: 'auto' },
  '.cm-content': { padding: '14px 0 60px', caretColor: 'var(--ui-accent, #71e9ce)' },
  '.cm-line': { padding: '0 12px 0 10px' },
  '.cm-gutters': { background: 'var(--ui-workspace, #11151f)', color: 'var(--ui-muted, #606e84)', borderRight: '1px solid var(--ui-border, #252b39)' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 5px', minWidth: '28px' },
  '.cm-activeLine': { background: 'var(--ui-active, #20293b99)' },
  '.cm-activeLineGutter': { background: 'var(--ui-active, #1e293a)', color: 'var(--ui-muted, #a5b8d9)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--ui-accent, #98ffe3)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { background: 'var(--ui-selection, #265670) !important' },
  '.cm-tooltip': { border: '1px solid var(--ui-border, #404b61)', background: 'var(--ui-panel, #202736)', color: 'var(--ui-text, #dce7f8)' },
  '.cm-tooltip-autocomplete > ul > li': { padding: '3px 6px' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { background: 'var(--ui-selected, #274d54)', color: 'var(--ui-accent, #b5ffeb)' },
  '.cm-completionDetail': { fontSize: '11px', color: 'var(--ui-muted, #a6b4c9)' },
  '.cm-panels': { background: 'var(--ui-panel, #19212f)', color: 'var(--ui-text, #d6e2f1)' },
  '.cm-panel.cm-search input': { color: 'var(--ui-text, #fff)', background: 'var(--ui-workspace, #10141d)', border: '1px solid var(--ui-border, #40516a)' },
  '.cm-matchingBracket': { background: 'var(--ui-selected, #31504e)', outline: '1px solid var(--ui-accent, #64c9ac)' },
}, { dark: true })

export function CodeEditor(props: EditorProps) {
  const host = useRef<HTMLDivElement>(null)
  const current = useRef(props)
  const view = useRef<EditorView | null>(null)
  const saved = useRef(new Map<string, EditorState>())
  const [position, setPosition] = useState('1 : 1')
  const { path, text, problem, jumpToken, readOnly } = props

  useLayoutEffect(() => { current.current = props })
  useLayoutEffect(() => {
    if (!host.current) return
    const cacheKey = (readOnly ? 'ro:' : 'rw:') + path
    const cache = saved.current
    const cached = cache.get(cacheKey)
    const state = cached?.doc.toString() === current.current.text ? cached : EditorState.create({
      doc: current.current.text,
      extensions: [
        createCodeEditorPreferences(),
        lineNumbers(), highlightActiveLineGutter(), highlightSpecialChars(), history(), foldGutter(),
        drawSelection(), rectangularSelection(), bracketMatching(), closeBrackets(),
        gmGmlLanguage, gmGmlHighlightExtension, highlightActiveLine(), highlightSelectionMatches(),
         EditorState.readOnly.of(!!readOnly), EditorView.editable.of(!readOnly),
        EditorView.contentAttributes.of({ 'aria-label': path, spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' }),
        autocompletion({ override: [ctx => complete(ctx, current.current)], activateOnTypingDelay: 120, maxRenderedOptions: 35 }),
        lintGutter(), theme,
        keymap.of([
          { key: 'Mod-s', run: () => { current.current.onSave(); return true } },
          { key: 'Mod-Enter', run: () => { current.current.onRun(); return true } },
          { key: 'Tab', run: acceptCompletion },
          ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap,
          ...completionKeymap, ...lintKeymap, indentWithTab,
        ]),
        EditorView.updateListener.of(update => {
          if (update.docChanged && !update.transactions.some(tr => tr.annotation(external))) {
            if (!current.current.onChange(update.state.doc.toString())) {
              // File/project limits reject the edit before autosave. Do not
              // leave unsaved text in the editor with a “saved” indicator.
              queueMicrotask(() => {
                const editor = view.current
                if (!editor || editor.state.doc !== update.state.doc) return
                editor.dispatch({
                  changes: { from: 0, to: editor.state.doc.length, insert: update.startState.doc },
                  selection: update.startState.selection, annotations: external.of(true),
                })
              })
            }
          }
          if (update.selectionSet || update.docChanged) {
            const offset = update.state.selection.main.head, line = update.state.doc.lineAt(offset)
            setPosition(line.number + ' : ' + (offset - line.from + 1))
          }
        }),
      ],
    })
    const editor = new EditorView({ state, parent: host.current })
    view.current = editor
    const line = state.doc.lineAt(state.selection.main.head)
    setPosition(line.number + ' : ' + (state.selection.main.head - line.from + 1))
    return () => {
      if (cache.size >= 18) cache.delete(cache.keys().next().value!)
      cache.set(cacheKey, editor.state)
      view.current = null
      editor.destroy()
    }
  }, [path, readOnly])

  useLayoutEffect(() => {
    const v = view.current
    if (v && v.state.doc.toString() !== text) v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: text }, annotations: external.of(true),
    })
  }, [text, path])
  useLayoutEffect(() => {
    const v = view.current
    if (!v) return
    if (problem?.path === path) {
      const line = v.state.doc.line(Math.min(v.state.doc.lines, Math.max(1,problem.line)))
      const from = Math.min(line.to, line.from + Math.max(0,problem.column - 1))
      v.dispatch(setDiagnostics(v.state, [{ from, to: line.to, severity: 'error', message: problem.message }]))
    } else v.dispatch(setDiagnostics(v.state, []))
  }, [problem, path, readOnly])
  useLayoutEffect(() => {
    const v = view.current
    if (!jumpToken || !v || current.current.problem?.path !== current.current.path) return
    const loc = current.current.problem
    const line = v.state.doc.line(Math.max(1, Math.min(loc.line, v.state.doc.lines)))
    v.dispatch({ selection: { anchor: Math.min(line.to, line.from + loc.column - 1) }, scrollIntoView: true })
    v.focus()
  }, [jumpToken])

  return <>
    <div ref={host} className="gm-code" onKeyDown={e => e.stopPropagation()} />
    <div className="gm-code-foot"><span>{path.endsWith('.gml') ? 'GML' : 'GLSL ES'} · UTF-8</span>
      <span>Ctrl + Space 자동완성</span><span>Ln {position}</span></div>
  </>
}
