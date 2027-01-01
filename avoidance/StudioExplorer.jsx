import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, ChevronsDownUp, ChevronsUpDown, Copy, Folder, FolderOpen, History, Plus, Search, Star, X } from 'lucide-react'
import { newShader } from '../studio/src/gml/defaults'
import { validAssetName } from '../studio/src/types/gml'
import { defaultLayer, objectDoc, uniqueName } from '../studio/src/gml/ui/editorModel'
import { revealFolder } from '../studio/src/gml/ui/resourceTree'
import ResourceQuickOpen from '../src/editor-shell/ResourceQuickOpen'
import { resourceIcons as icons } from '../src/editor-shell/resourceIcons'
import { clearRecent, useResourceHistory } from '../src/editor-shell/resourceHistory'
import { placementCenter } from './nativeProject'
import { buildStudioTree, colors, StudioResourceRow, useStudioResources } from './StudioResources'
import { menuTrigger, StudioExplorerMenu } from './StudioExplorerMenu'

const nouns = { object: '오브젝트', script: '스크립트', shader: '셰이더' }
const prefixes = { object: 'objBulletPattern', script: 'scrPattern', shader: 'shdEffect' }
const views = [['all', Folder, '전체'], ['favorites', Star, '즐겨찾기'], ['recent', History, '최근 수정']]

export function Resources({ assets: a, project: p, doc, choose, commit, notice }) {
  const { open, entries } = useStudioResources(a, p.timelines, notice)
  const history = useResourceHistory()
  const [view, setView] = useState('all')
  const [menu, setMenu] = useState(null)
  const layer = defaultLayer(p,a)
  const [search, setSearch] = useState('')
  const [kind, setKind] = useState()
  const [name, setName] = useState('')
  const [place, setPlace] = useState(true)
  const [message, setMessage] = useState('')
  function start(type) {
    setKind(type)
    setMessage('')
    setName(uniqueName(p,a,prefixes[type]))
  }
  function create() {
    if (!kind) return
    const n = name.trim()
    if (!validAssetName(n)) { setMessage('영문자 또는 _로 시작하는 영문, 숫자, _ 이름을 사용하세요.'); return }
    if (uniqueName(p,a,n) !== n) { setMessage('이미 사용 중인 리소스 이름입니다.'); return }
    let ok
    if (kind === 'object') {
      const item = { name: n, events: { Create_0: 't = 0;', Step_0: 't += 1;\n' } }
      const instances = place && layer ? [...p.instances, { room: p.room, object: n, layer, ...placementCenter(p,a) }] : p.instances
      ok = commit({ ...p, objects: [...p.objects, item], instances }, objectDoc(item))
    } else if (kind === 'script') {
      const script = { name: n, code: 'function ' + n + '(_angle, _radius) {\n    return lengthdir_x(_radius, _angle);\n}\n' }
      ok = commit({ ...p, scripts: [...p.scripts, script] }, { kind, name: n })
    } else ok = commit({ ...p, shaders: [...p.shaders, newShader(n)] }, { kind, name: n, stage: 'fragment' })
    if (ok) { setKind(undefined); changeSearch(''); setView('all') }
  }
  const filter = search.trim().toLowerCase()
  const tree = useMemo(() => buildStudioTree(a,p,entries,filter), [a,p,entries,filter])
  const quickEntries = useCallback(() => {
    // The explorer's current filter must not limit a project-wide search.
    const all = filter ? buildStudioTree(a,p,entries,'') : tree
    return Array.from(all.entries.values(), ({ kind, name, folder }) => ({ type: kind, name, folder }))
  }, [a, p, entries, tree, filter])
  const shortcuts = view === 'all' ? null : history[view].flatMap(({ type, name }) => {
    const entry = tree.entries.get(name)
    return entry?.kind === type ? [entry] : []
  })
  const favorites = useMemo(() => new Set(history.favorites.map(ref => ref.type + '/' + ref.name)), [history.favorites])
  useLayoutEffect(() => { setMenu(null) }, [tree, history, view])
  const selected = doc.id.kind === 'instance' || doc.id.kind === 'room' ? undefined : doc.id.name
  const currentFolder = selected ? tree.entries.get(selected)?.folder : undefined
  const [opened, setOpened] = useState(() => {
    const open = new Set(tree.root.children
      .filter(f => f.children.length && f.entries.length < 10)
      .map(f => f.path))
    return revealFolder(open,currentFolder ?? '')
  })
  const [revealed,setRevealed] = useState(selected)
  const [hiddenMatches,setHiddenMatches] = useState(new Set())
  const list = useRef(null)
  const objects = new Map(doc.objects.map(obj => [obj.name,obj]))
  const placed = new Set(p.instances.filter(i => i.room === p.room).map(i => i.object))
  const isOpen = (path) => filter ? !hiddenMatches.has(path) : opened.has(path)
  const expanded = tree.root.children.some(f => isOpen(f.path))
  const foldLabel = expanded ? '모두 접기' : '모두 펼치기'
  function toggle(path) {
    const update = filter ? setHiddenMatches : setOpened
    update(prev => {
      const next = new Set(prev)
      if (!next.delete(path)) next.add(path)
      return next
    })
  }
  function foldAll() {
    if (filter) setHiddenMatches(expanded ? new Set(tree.folders.keys()) : new Set())
    else setOpened(expanded ? new Set() : new Set(tree.folders.keys()))
  }
  function changeSearch(value) {
    setSearch(value)
    setHiddenMatches(new Set())
    if (list.current) list.current.scrollTop = 0
  }
  // A jump from a diagnostic or the room panel can select a hidden leaf.
  // Only reveal on a selection change so a manual collapse stays collapsed.
  if (!filter && selected !== revealed) {
    setRevealed(selected)
    if (currentFolder) setOpened(revealFolder(opened,currentFolder))
  }
  useLayoutEffect(() => {
    if (!filter) list.current?.querySelector('.selected')?.scrollIntoView({block:'nearest'})
  },[selected,filter])
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); notice('복사했습니다. ' + text) }
    catch { notice('클립보드에 복사할 수 없습니다.') }
  }
  function foldBranch(path, expand) {
    const update = filter ? setHiddenMatches : setOpened
    update(previous => {
      const next = new Set(previous)
      for (const key of tree.folders.keys()) {
        if (key !== path && !key.startsWith(path + '/')) continue
        if (filter ? !expand : expand) next.add(key)
        else next.delete(key)
      }
      return next
    })
  }
  const [jump, setJump] = useState(null)
  useLayoutEffect(() => {
    if (!jump) return
    const button = list.current.querySelector('.gm-resource[title="' + CSS.escape(jump) + '"]')
    button?.focus({ preventScroll: true })
    button?.scrollIntoView({ block: 'nearest' })
    setJump(null)
  }, [jump])
  function row({ kind, name, folder }) {
    return <StudioResourceRow key={kind + '/' + name} kind={kind} name={name}
      selected={doc.id} placed={kind === 'object' && placed.has(name)} object={objects.get(name)}
      choose={choose} open={open} favorite={favorites.has(kind + '/' + name)} setMenu={setMenu} copy={copy}
      reveal={shortcuts && (() => {
        setView('all')
        changeSearch('')
        setOpened(prev => revealFolder(prev, folder))
        setJump(name)
      })}/>
  }
  function branch(node) {
    return <ul className="gm-tree-branch">
      {node.children.map(child => {
        const open = isOpen(child.path)
        const Icon = open ? FolderOpen : Folder
        const trigger = menuTrigger(setMenu, [
          [ChevronsUpDown, '하위 폴더 모두 펼치기', () => foldBranch(child.path, true)],
          [ChevronsDownUp, '하위 폴더 모두 접기', () => foldBranch(child.path, false)],
          [Copy, '폴더 경로 복사', () => copy(child.path)]
        ])
        return <li key={'folder/' + child.path}>
          <button type="button" className="gm-folder" aria-expanded={open} title={child.path} {...trigger}
            onClick={() => toggle(child.path)} onKeyDown={e => {
              trigger.onKeyDown(e)
              if ((e.key === 'ArrowRight' && !open) || (e.key === 'ArrowLeft' && open)) {
                e.preventDefault()
                toggle(child.path)
              }
            }}>
            <ChevronRight className="gm-caret" size={13}/><Icon size={15}/>
            <span>{child.name}</span><small>{child.count}</small>
          </button>
          {open && branch(child)}
        </li>
      })}
      {node.entries.map(row)}
    </ul>
  }
  return <>
    <div className="gm-search"><Search size={14}/><input aria-label="리소스 검색" placeholder="리소스 검색" value={search}
      onChange={e => changeSearch(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') changeSearch('') }} />{search && <button className="gm-icon" aria-label="검색 지우기" onClick={() => changeSearch('')}><X size={13}/></button>}
      <ResourceQuickOpen getEntries={quickEntries} onOpen={open} className="gm-icon"/>
    </div>
    <div className="studio-explorer-views" role="group" aria-label="리소스 보기">
      {views.map(([key, Icon, label]) => <button key={key} type="button" aria-pressed={view === key}
        onClick={() => { setView(key); list.current.scrollTop = 0 }}><Icon size={12}/>{label}</button>)}
    </div>
    {kind && <form className="gm-create" onSubmit={e => { e.preventDefault(); create() }}>
      <div className="gm-line"><strong>새 {nouns[kind]}</strong>
        <button type="button" className="gm-icon" aria-label="취소" onClick={() => setKind(undefined)}><X size={14}/></button></div>
      <input className="gm-control" aria-label="리소스 이름" autoFocus onFocus={e => e.target.select()} maxLength={96}
        value={name} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setKind(undefined) }} />
      {kind === 'object' && <label><input type="checkbox" disabled={!layer} checked={!!layer && place} onChange={e => setPlace(e.target.checked)}/> 현재 룸에 배치</label>}
      {message && <div role="alert" className="gm-warn">{message}</div>}
      <button className="gm-button primary" type="submit">만들기</button>
    </form>}
    <div className="gm-tree-tools">
      <span>{filter ? '검색 결과' : '리소스'} {shortcuts?.length ?? tree.root.count}</span>
      {view === 'recent' && history.recent.length > 0 &&
        <button className="gm-icon" type="button" aria-label="최근 수정 목록 지우기" title="최근 수정 목록 지우기" onClick={clearRecent}><X size={14}/></button>}
      {(['object','script','shader']).map(type => {
        const Icon = icons[type]
        const label = nouns[type] + ' 추가'
        return <button key={type} type="button" className="gm-icon gm-tree-add" onClick={() => start(type)}
          aria-label={label} title={label}><Icon size={14} className={colors[type]}/><Plus size={9}/></button>
      })}
      {!shortcuts && <button type="button" className="gm-icon" onClick={foldAll} disabled={!tree.folders.size} aria-label={foldLabel} title={foldLabel}>
        {expanded ? <ChevronsDownUp size={15}/> : <ChevronsUpDown size={15}/>}
      </button>}
    </div>
    <div className="gm-resource-list" ref={list}>
      {shortcuts ? <ul className="gm-tree-branch">{shortcuts.map(row)}</ul> : branch(tree.root)}
      {!(shortcuts?.length ?? tree.root.count) && <div className="gm-empty">
        {filter ? '일치하는 리소스가 없습니다.' : view === 'favorites' ? '리소스를 우클릭해 즐겨찾기에 추가하세요.'
          : view === 'recent' ? '최근 수정한 리소스가 없습니다.' : '위 버튼으로 리소스를 추가하세요.'}
      </div>}
    </div>
    {menu && <StudioExplorerMenu menu={menu} setMenu={setMenu}/>}
  </>
}
