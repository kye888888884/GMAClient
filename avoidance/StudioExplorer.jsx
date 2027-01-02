import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, ChevronsDownUp, ChevronsUpDown, Copy, Folder, FolderOpen, FolderPlus, Trash2, History, Plus, Search, Star, X } from 'lucide-react'
import { objectDoc } from '../studio/src/gml/ui/editorModel'
import { registry } from '../src/editor-shell/registry'
import { matches, folderItem, useAssetActions } from './StudioAssetActions'
import { revealFolder } from '../studio/src/gml/ui/resourceTree'
import ResourceQuickOpen from '../src/editor-shell/ResourceQuickOpen'
import { resourceIcons as icons } from '../src/editor-shell/resourceIcons'
import { clearRecent, useResourceHistory } from '../src/editor-shell/resourceHistory'
import { buildStudioTree, colors, StudioResourceContext, StudioResourceRow, useStudioResources } from './StudioResources'
import { menuTrigger, ActionMenu } from '../src/components/ActionMenu'

const views = [['all', Folder, '전체'], ['favorites', Star, '즐겨찾기'], ['recent', History, '최근 수정']]

export function Resources({ assets: a, project: p, doc, choose, notice }) {
  const { open, entries } = useStudioResources(a, p.timelines, notice)
  const history = useResourceHistory()
  const [view, setView] = useState('all')
  const [menu, setMenu] = useState(null)
  const [search, setSearch] = useState('')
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
  useLayoutEffect(() => {
    if (menu && !menu.anchor.isConnected) setMenu(null)
  }, [menu, tree, history, view])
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
  const actions = useAssetActions({
    all: () => filter ? buildStudioTree(a,p,entries,'') : tree, folders: a.virtualFolders ?? [], notice, doc, choose, list,
    reveal(folder, oldPath, newPath) {
      changeSearch('')
      setView('all')
      setOpened(prev => {
        if (!oldPath) return revealFolder(prev, folder)
        const paths = [...prev].map(key => key === oldPath || key.startsWith(oldPath + '/') ? newPath + key.slice(oldPath.length) : key)
        return revealFolder(new Set(paths), folder)
      })
    }
  })
  const objects = new Map(doc.objects.map(obj => [obj.name,obj]))
  function openObject(name) {
    const object = objects.get(name)
    if (!object) return
    // Reopening a collapsed panel should keep the event the user was editing.
    choose(doc.id.kind === 'object' && doc.id.name === name ? doc.id : objectDoc(object))
  }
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
  function row(item) {
    const { kind, name, folder } = item
    return actions.input(item) || <StudioResourceRow focused={matches(actions.focused,item)} focus={() => actions.focus(item)}
      rename={() => actions.rename(item)} duplicate={() => actions.create(kind, item)} remove={() => actions.requestRemoval(item)} key={kind + '/' + name} kind={kind} name={name}
      selected={doc.id} placed={kind === 'object' && placed.has(name)} openObject={openObject}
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
        const item = folderItem(child)
        const input = actions.input(item)
        if (input) return input
        const open = isOpen(child.path)
        const Icon = open ? FolderOpen : Folder
        const trigger = menuTrigger(setMenu, [
          [ChevronsUpDown, '하위 폴더 모두 펼치기', () => foldBranch(child.path, true)],
          [ChevronsDownUp, '하위 폴더 모두 접기', () => foldBranch(child.path, false)],
          [Copy, '폴더 경로 복사', () => copy(child.path)],
          [Trash2, '폴더 제거', () => actions.requestRemoval(item)]
        ])
        return <li key={'folder/' + child.path}>
          <button type="button" className={'gm-folder' + (matches(actions.focused,item) ? ' selected' : '')}
            onFocus={() => actions.focus(item)} onContextMenuCapture={() => actions.focus(item)} aria-expanded={open} title={child.path} {...trigger}
            onClick={() => { actions.focus(item); toggle(child.path) }} onKeyDown={e => {
              trigger.onKeyDown(e)
              if (e.key === 'F2') { e.preventDefault(); actions.rename(item) }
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
      <ResourceQuickOpen getEntries={quickEntries} onOpen={open} onOpenObject={openObject} className="gm-icon"/>
    </div>
    <div className="studio-explorer-views" role="group" aria-label="리소스 보기">
      {views.map(([key, Icon, label]) => <button key={key} type="button" aria-pressed={view === key}
        onClick={() => { setView(key); list.current.scrollTop = 0 }}><Icon size={12}/>{label}</button>)}
    </div>
    {actions.dialog}
    <div className="gm-tree-tools">
      <span>{filter ? '검색 결과' : '리소스'} {shortcuts?.length ?? tree.root.count}</span>
      {view === 'recent' && history.recent.length > 0 &&
        <button className="gm-icon" type="button" aria-label="최근 수정 목록 지우기" title="최근 수정 목록 지우기" onClick={clearRecent}><X size={14}/></button>}
      <button type="button" className="gm-icon gm-tree-add" aria-label="리소스 추가" title="리소스 추가"
        aria-haspopup="menu" disabled={actions.busy} onClick={e => {
          const anchor = e.currentTarget
          const rect = anchor.getBoundingClientRect()
          setMenu({ anchor, x: rect.left, y: rect.bottom + 4, actions: Object.values(registry).map(({type, label}) =>
            [icons[type], label, () => actions.create(type)]) })
        }}><icons.object size={14} className={colors.object}/><Plus size={9}/></button>
      <button type="button" className="gm-icon" aria-label="폴더 추가" title="폴더 추가" disabled={actions.busy}
        onClick={() => actions.create('folder')}><FolderPlus size={15}/></button>
      {!shortcuts && <button type="button" className="gm-icon" onClick={foldAll} disabled={!tree.folders.size} aria-label={foldLabel} title={foldLabel}>
        {expanded ? <ChevronsDownUp size={15}/> : <ChevronsUpDown size={15}/>}
      </button>}
    </div>
    <div className="gm-resource-list" ref={list} onKeyDown={e => {
      if (e.key === 'Escape') { actions.focus(null); e.target.blur() }
    }} onClick={e => {
      if (!e.target.closest('button,input')) actions.focus(null)
    }}>
      {shortcuts ? <ul className="gm-tree-branch">{shortcuts.map(row)}</ul> : branch(tree.root)}
      {!(shortcuts?.length ?? (tree.root.count + tree.folders.size)) && <div className="gm-empty">
        {filter ? '일치하는 리소스가 없습니다.' : view === 'favorites' ? '리소스를 우클릭해 즐겨찾기에 추가하세요.'
          : view === 'recent' ? '최근 수정한 리소스가 없습니다.' : '위 버튼으로 리소스를 추가하세요.'}
      </div>}
    </div>
    {menu && <ActionMenu menu={menu} setMenu={setMenu} className="studio-explorer-menu" label="탐색기 작업"/>}
  </>
}
