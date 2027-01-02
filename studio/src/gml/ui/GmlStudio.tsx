import { Suspense, useContext, useEffect, useRef, useState } from 'react'
import type { PointerEvent, CSSProperties, ReactNode } from 'react'
import { ArrowUpRight, Box, Braces, ChevronDown, ChevronUp, CodeXml, Cpu, Download, FileCode2, FolderTree,
  Layers, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, RotateCcw, Settings2, Sparkles,
  Terminal, Trash2, Upload } from 'lucide-react'
import type { GmlProject } from '../../types/gml'
import { sourceFileLimit } from '../../types/gml'
import type { TimelineMarker } from '../../types/timeline'
import type { GmlStatus } from '../messages'
import type { GmlAssets } from '../resources'
import { loadBase } from '../load'
import { readPreference, writePreference } from '../../storage/preferences'
import { CodeEditor } from './CodeEditor'
import { ObjectOptions, EventBar, RoomPanel } from './Properties'
import { ObjectEventBarContext } from './objectEventBar'
import { Resources } from "../../../../avoidance/StudioExplorer"
import type { ResourceProps } from './Resources'
import { GmlAssistant } from './GmlAssistant'
import { idFromPath, initialDoc, resolveDoc } from './editorModel'
import type { DocumentId } from './editorModel'
import './GmlStudio.css'

interface StudioProps {
  projectToolbar?: ReactNode
  timelineAgent?: ReactNode
  project: GmlProject
  status: GmlStatus
  roomPanel?: {
    seed: number
    marker?: TimelineMarker
    setMarker: (name: string) => void
    setSeed: (n: number) => void
  }
  onUpdate: (project: GmlProject, typing?: string) => void
  onSave: () => void
  onRun: () => void
  onInspect: (object: string) => void
  onNotice: (message: string) => void
}
type View = 'files' | 'room' | 'ai'
type LogTab = 'vars' | 'console'
const panels = { left: 'gml-library-width', right: 'gml-editor-width' }
const fallbackWidth = (side: 'left' | 'right') => side === 'left' ? 222 : Math.min(510, Math.round(window.innerWidth * 0.33))
const widthFor = (side: 'left' | 'right') => {
  const stored = Number(readPreference(panels[side]))
  return stored >= 180 && stored <= 900 ? stored : fallbackWidth(side)
}
function usePanel(side: 'left' | 'right') {
  const [width,setWidth] = useState(() => widthFor(side))
  const [closed, setClosed] = useState(() => side === 'left' && window.innerWidth < 1150)
  useEffect(() => {
    if (side !== 'left') return
    const narrow = window.matchMedia('(max-width: 1149px)')
    const collapse = () => { if (narrow.matches) setClosed(true) }
    narrow.addEventListener('change',collapse)
    return () => narrow.removeEventListener('change',collapse)
  },[side])
  const start = useRef<{ x: number; w: number } | null>(null)
  const min = side === 'left' ? 182 : 320
  const resize = (e: PointerEvent<HTMLElement>) => {
    if (!start.current) return
    const dx = (e.clientX - start.current.x) * (side === 'left' ? 1 : -1)
    const w = Math.max(min,Math.min(side === 'left' ? 390 : Math.max(410, window.innerWidth * 0.6),start.current.w + dx))
    setWidth(w)
    writePreference(panels[side],String(w))
  }
  const style = { '--panel-width': width+'px' } as CSSProperties
  const grip = !closed && <div className={'gm-grip ' + side} role="separator" aria-label={side === 'left' ? '리소스 너비' : '코드 너비'}
    onPointerDown={e => {
      start.current = { x:e.clientX, w:width }
      e.currentTarget.setPointerCapture(e.pointerId)
      e.preventDefault()
    }} onDoubleClick={() => { const w=fallbackWidth(side); setWidth(w); writePreference(panels[side],String(w)) }}
    onPointerMove={resize} onLostPointerCapture={() => { start.current=null }} />
  return { style, closed, setClosed, grip }
}

export default function GmlStudio(props: StudioProps) {
  const [assets,setAssets] = useState<GmlAssets>()
  const [failure,setFailure] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const refresh = () => setAttempt(n => n+1)
    window.addEventListener('gma:studio-assets',refresh)
    return () => window.removeEventListener('gma:studio-assets',refresh)
  }, [])
  useEffect(() => {
    let active = true
    loadBase().then(({ assets }) => { if (active) setAssets(assets) },
      reason => { if (active) setFailure(String(reason)) })
    return () => { active = false }
  },[attempt])
  if (!assets) return <>
    {props.projectToolbar && <aside className="gm-library"><header className="gm-heading">{props.projectToolbar}</header></aside>}
    <aside className="gm-editor gm-loading">{failure || '프로젝트 불러오는 중…'}
      {failure && <button className="gm-button" onClick={() => setAttempt(n => n + 1)}>재시도</button>}</aside>
  </>
  return <Workspace {...props} assets={assets} />
}

function Workspace({ projectToolbar,timelineAgent,assets,project:p,status,onSave,onRun,onInspect,onNotice:notice,onUpdate,roomPanel }: StudioProps & { assets:GmlAssets }) {
  const [selection,setSelection] = useState<DocumentId>(() => initialDoc(p))
  const [tab,setTab] = useState<View>('files')
  const [timelineOpened,setTimelineOpened] = useState(false)
  const [agent,setAgent] = useState<'code' | 'timeline'>('code')
  const [log,setLog] = useState<LogTab | undefined>('vars')
  const [options,setOptions] = useState(false)
  const [jump,setJump] = useState(0)
  const [global,setGlobal] = useState(false)
  const left = usePanel('left'), right = usePanel('right')
  const upload = useRef<HTMLInputElement>(null)
  const doc = resolveDoc(p,assets,selection) ?? resolveDoc(p,assets,initialDoc(p))!
  const watch = global ? 'global' : doc.object?.name ?? doc.instance?.object ?? p.objects[0]?.name ?? 'global'
  const source = useRef(doc)
  useEffect(() => { source.current = doc })
  useEffect(() => { onInspect(watch) },[watch,onInspect])
  const choose = (id: DocumentId) => {
    setSelection(id)
    setOptions(false)
    right.setClosed(false)
  }
  const commit: ResourceProps['commit'] = (next, id, editing = false) => {
    try {
      onUpdate(next,editing ? doc.path : undefined)
      if (id) choose(id)
      return true
    } catch (error) {
      notice(error instanceof Error ? error.message : String(error))
      return false
    }
  }
  const ObjectEventBar = useContext(ObjectEventBarContext)
  const common: ResourceProps = { assets, project:p, doc, commit, choose, notice }
  function remove() {
    const sel = doc.id
    if (sel.kind === 'instance' || sel.kind === 'room') return
    if (!confirm(doc.base ? '프로젝트 안의 변경 사항을 취소하고 원본 코드를 복원할까요?' :
      doc.title + ' 리소스와 해당 룸 배치를 삭제할까요?')) return
    const next = {...p}
    if (sel.kind === 'object') {
      if (!doc.base && doc.objects.some(o => o.parent === sel.name || Object.hasOwn(o.events,'Collision_'+sel.name))) {
        notice('부모 또는 충돌 대상으로 사용 중입니다. 먼저 참조를 해제하세요.')
        return
      }
      next.objects = p.objects.filter(o => o.name !== sel.name)
      if (!doc.base) next.instances = p.instances.filter(i => i.object !== sel.name)
    }
    if (sel.kind === 'script') next.scripts = p.scripts.filter(o => o.name !== sel.name)
    if (sel.kind === 'shader') next.shaders = p.shaders.filter(o => o.name !== sel.name)
    commit(next,doc.base ? sel : initialDoc(next))
  }
  function goToError() {
    const id = idFromPath(status.problem?.path ?? '',p)
    if (!id || !resolveDoc(p,assets,id)) return
    choose(id)
    setJump(n => n+1)
  }
  function download() {
    const url = URL.createObjectURL(new Blob([doc.text],{type:'text/plain;charset=utf-8'}))
    const link = document.createElement('a')
    link.href = url
    link.download = doc.path.split('/').at(-1)!
    link.click()
    setTimeout(() => URL.revokeObjectURL(url),1000)
  }
  async function importFile(file: File) {
    const before = source.current
    const limit = sourceFileLimit(!!assets.native)
    if (file.size > limit * 4) { notice(`소스 파일은 ${limit / 10000}만 자까지 불러올 수 있습니다.`); return }
    try {
      const code = await file.text()
      const current = source.current
      if (before.path !== current.path || before.text !== current.text) throw new Error('읽는 동안 문서가 변경되었습니다. 다시 시도하세요.')
      if (current.text.trim() && !confirm(current.title+'의 '+current.label+' 코드를 '+file.name+' 내용으로 교체할까요?')) return
      commit(current.setText(code.replace(/\r\n?/g,'\n')))
    } catch (error) { notice(String(error)) }
  }

  const pathLabel = doc.path.split('/').at(-1)
  const error = status.problem
  const EditorIcon = doc.object ? Box : doc.shader ? Braces : doc.instance ? Layers : FileCode2
  const localCode = (doc.object ? Object.values(doc.object.events).join('\n') : '') +
    '\n' + doc.scripts.map(s => s.code.match(/\bfunction\s+\w+\s*\([^)]*\)/g)?.join('\n') ?? '').join('\n')
  const offset = status.player
  return <>
    <aside className={'gm-library ' + (left.closed ? 'gm-closed':'')} style={left.style}>
      <header className="gm-heading">
        {projectToolbar ?? (!left.closed && <><FolderTree size={16}/><strong>{tab === 'ai' ? 'AI 에이전트' : '프로젝트'}</strong></>)}
        <button className="gm-icon" title={left.closed ? '리소스 열기' : '리소스 접기'} onClick={() => left.setClosed(!left.closed)}>
          {left.closed ? <PanelLeftOpen size={16}/> : <PanelLeftClose size={16}/>}
        </button>
      </header>
      {(roomPanel || timelineAgent) && <div className="gm-views">
        {([['files','리소스',Box],['room','룸 배치',Layers],['ai','AI',Sparkles]] as const)
          .filter(([key]) => key === 'files' || (key === 'room' ? !!roomPanel : !!timelineAgent))
          .map(([key,label,Icon]) =>
          <button key={key} className={tab === key ? 'active':''} title={label}
            onClick={() => { left.setClosed(false); setTab(key) }}><Icon size={14}/>{!left.closed&&label}</button>)}
      </div>}
      <div className="gm-nav-body" hidden={left.closed}>
        <div className="gm-room-picker">
          <Layers size={14}/>
          <select aria-label="미리보기 룸" value={p.room} onChange={e => commit({ ...p,room:e.target.value })}>
            {[...assets.rooms].reverse().map(r => <option key={r.name}>{r.name}</option>)}
          </select>
        </div>
        <div className="gm-tree-panel" hidden={tab !== 'files'}><Resources {...common}/></div>
        {roomPanel && tab === 'room' && <RoomPanel key={p.room} {...common} {...roomPanel}/>}
        {timelineAgent && <div className="gm-agent" hidden={tab !== 'ai'}>
          <div className="gm-views" aria-label="AI 에이전트">
            <button className={agent === 'code' ? 'active' : ''} aria-pressed={agent === 'code'} onClick={() => setAgent('code')}>GML 코드</button>
            <button className={agent === 'timeline' ? 'active' : ''} aria-pressed={agent === 'timeline'} onClick={() => { setTimelineOpened(true); setAgent('timeline') }}>타임라인</button>
          </div>
          <div className="gm-agent-body" hidden={agent !== 'code'}><GmlAssistant {...common} status={status}/></div>
          <div className="gm-agent-body" hidden={agent !== 'timeline'}>
            {timelineOpened && <Suspense fallback={<small className="gm-help">AI 준비 중…</small>}>{timelineAgent}</Suspense>}
          </div>
        </div>}
      </div>
    </aside>
    {left.grip}
    {right.grip}
    <aside className={'gm-editor ' + (right.closed ? 'gm-closed':'')} style={right.style}>
      <header className="gm-heading">
        {!right.closed && <>
          <EditorIcon className="gm-teal" size={16}/><strong title={doc.path}>{doc.title}</strong>
          {doc.base && <span className="gm-label" title="원본 폴더는 그대로 유지하고 이 프로젝트에만 변경 사항을 저장합니다.">{doc.local ? '수정본' : '원본'}</span>}
          {doc.object && <button className={'gm-icon ' + (options?'active':'')} aria-label="오브젝트 설정" title="오브젝트 설정"
            onClick={() => setOptions(!options)}><Settings2 size={16}/></button>}
          <button className="gm-icon" title="현재 코드에 파일 불러오기" aria-label="코드 불러오기" onClick={() => upload.current?.click()}><Upload size={15}/></button>
          <input hidden type="file" ref={upload} accept=".gml,.vsh,.fsh,.glsl,.txt" onChange={e => {
            const file = e.target.files?.[0]
            if (file) void importFile(file)
            e.target.value = ''
          }}/>
          <button className="gm-icon" title="코드 사본 다운로드" onClick={download}><Download size={15}/></button>
          {doc.local && !doc.instance && doc.id.kind !== 'room' && <button className="gm-icon gm-remove" title={doc.base?'엔진 원본 복원':'리소스 삭제'} onClick={remove}>
            {doc.base ? <RotateCcw size={14}/> : <Trash2 size={14}/>}
          </button>}
        </>}
        <button className="gm-icon" aria-label={right.closed ? '편집기 열기' : '편집기 접기'} onClick={() => right.setClosed(!right.closed)}>
          {right.closed ? <PanelRightOpen size={16}/> : <PanelRightClose size={16}/>}
        </button>
      </header>
      {right.closed && <button className="gm-vertical" onClick={() => right.setClosed(false)}><CodeXml size={15}/> GML</button>}
      <div className="gm-editor-body" hidden={right.closed}>
        {options && doc.object && <ObjectOptions {...common}/>}
        {ObjectEventBar && doc.id.kind === 'object' && doc.object
          ? <Suspense fallback={<div className="gm-event-row" style={{ height: 40 }}/>}>
              <ObjectEventBar key={doc.object.name} {...common}/>
            </Suspense>
          : <EventBar {...common}/>}
        <div className="gm-file-row">
          <CodeXml size={14}/><span title={doc.path}>{pathLabel}</span>
          <button className="gm-run" title="처음부터 실행 (Ctrl+Enter)" onClick={onRun}><RotateCcw size={12}/> 다시 실행</button>
        </div>
        <CodeEditor path={doc.path} text={doc.text} problem={error} jumpToken={jump} onSave={onSave}
          symbols={status.symbols} locals={localCode} onChange={text => commit(doc.setText(text),undefined,true)} onRun={onRun}/>
        {error && <button type="button" role="alert" className="gm-error" onClick={goToError}>
          <span>{error.path ? error.path.replace(/^(?:objects|scripts|shaders)\//,'')+' · '+error.line+'행 '+error.column+'열' : '미리보기 오류'}{error.frame !== undefined && ' · '+error.frame+'f'}<ArrowUpRight size={13}/></span>
          <strong>{error.message}</strong>
        </button>}
        <div className="gm-debug-head">
          <button className={log === 'vars' ? 'active':''} onClick={() => setLog(log==='vars'?undefined:'vars')}><Cpu size={14}/> 변수</button>
          <button className={log === 'console' ? 'active':''} onClick={() => setLog(log==='console'?undefined:'console')}><Terminal size={14}/> 콘솔 {status.logs.length||''}</button>
          <span>{status.instances} 인스턴스 · {status.particles} 입자</span>
          <button className="gm-icon" aria-label="디버그 패널 열기 또는 닫기" onClick={() => setLog(log?undefined:'vars')}>
            {log ? <ChevronDown size={15}/> : <ChevronUp size={15}/>}
          </button>
        </div>
        {log && <div className="gm-debug">
          {log === 'vars' ? <>
            <div className="gm-watch">
              <button title="현재 오브젝트와 전역 변수 전환" onClick={() => setGlobal(!global)}>{watch} ⇄</button>
              {offset && <span>Player  {Math.round(offset.x)}, {Math.round(offset.y)}</span>}
            </div>
            <div className="gm-grid">
              {status.subject === watch && status.fields.map(([key,val],i) => <div key={i}><span title={key}>{key}</span><b title={val}>{val}</b></div>)}
            </div>
            {status.subject === watch && !status.fields.length && <small>현재 룸에 활성 인스턴스가 없습니다.</small>}
          </> : status.logs.length ? <pre>{status.logs.join('\n')}</pre> : <small>show_debug_message() 출력이 여기에 표시됩니다.</small>}
        </div>}
      </div>
    </aside>
  </>
}
