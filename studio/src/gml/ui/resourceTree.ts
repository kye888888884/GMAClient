import type { GmlProject } from '../../types/gml'
import type { GmlAssets } from '../resources'

export type ResourceKind = 'object' | 'script' | 'shader'
export interface ResourceEntry {
  kind: ResourceKind
  name: string
  builtin: boolean
  folder: string
}
export interface ResourceFolder {
  name: string
  path: string
  count: number
  children: ResourceFolder[]
  entries: ResourceEntry[]
}

const defaults = { object: 'Objects', script: 'Scripts', shader: 'Shaders' }
const collator = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' })
const byName = (a: {name: string}, b: {name: string}) => collator.compare(a.name,b.name)

export function resourceTree(assets: GmlAssets, project: GmlProject, filter = '') {
  const folders = new Map<string, ResourceFolder>()
  const entries = new Map<string, ResourceEntry>()
  const root: ResourceFolder = { name: '', path: '', count: 0, children: [], entries: [] }
  function add(kind: ResourceKind, name: string, builtin: boolean) {
    let folder = assets.resourceFolders?.[name] ?? defaults[kind]
    if (!assets.native && kind === 'object' && builtin) {
      folder = ['기본 오브젝트', ...folder.split('/').filter((s,i) => i || s !== 'Objects')].join('/')
    }
    if (filter && !(folder + '/' + name).toLowerCase().includes(filter)) return
    let parent = root
    parent.count++
    for (const part of folder ? folder.split('/') : []) {
      const path = parent.path ? parent.path + '/' + part : part
      let node = folders.get(path)
      if (!node) {
        node = { name: part, path, count: 0, children: [], entries: [] }
        folders.set(path,node)
        parent.children.push(node)
      }
      node.count++
      parent = node
    }
    const entry = { kind, name, builtin, folder }
    entries.set(name,entry)
    parent.entries.push(entry)
  }
  for (const kind of ['object','script','shader'] as const) {
    const key = (kind + 's') as 'objects' | 'scripts' | 'shaders'
    const edited = new Set(project[key].map(r => r.name))
    for (const name of edited) add(kind,name,false)
    for (const {name} of assets[key]) if (!edited.has(name)) add(kind,name,true)
  }
  for (const node of [root,...folders.values()]) {
    node.children.sort(byName)
    node.entries.sort(byName)
  }
  return { root, folders, entries }
}

export function revealFolder(open: Set<string>, folder: string) {
  const next = new Set(open)
  while (folder) {
    next.add(folder)
    const split = folder.lastIndexOf('/')
    if (split < 0) break
    folder = folder.slice(0,split)
  }
  return next
}
