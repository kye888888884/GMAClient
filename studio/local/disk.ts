import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { createHash } from 'node:crypto'

export class Conflict extends Error {}
export const digest = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')
export const decoder = new TextDecoder('utf-8', { fatal: true })
const leaf = (name: string) => !!name && !/[<>:"/\\|?*\p{Cc}]/u.test(name) && !/[. ]$/.test(name) &&
  !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name)
export const clash = (path: string) => new Conflict(`다른 프로그램이 파일을 변경했습니다. 다시 읽은 다음 저장해 주세요. ${path}`)

export function safePath(root: string, path: string, checked?: Set<string>) {
  const parts = path.split('/')
  if (!parts.every(leaf)) throw new Error('허용되지 않는 파일 이름입니다. ' + path)
  if (!checked?.has(root)) {
    const base = lstatSync(root)
    if (!base.isDirectory() || realpathSync.native(root) !== root) throw new Error('프로젝트 폴더 위치가 변경됐습니다.')
    checked?.add(root)
  }
  let file = root
  for (const [i, part] of parts.entries()) {
    file = join(file, part)
    if (i < parts.length - 1 && checked?.has(file)) continue
    const st = lstatSync(file, { throwIfNoEntry: false })
    if (st && (st.isSymbolicLink() || (i < parts.length - 1 ? !st.isDirectory() : !st.isFile() || st.nlink > 1))) {
      throw new Error('리소스의 링크 또는 파일 형식을 확인해 주세요. ' + path)
    }
    if (st?.isDirectory()) checked?.add(file)
  }
  return file
}

function statKey(file: string) {
  const st = lstatSync(file, { throwIfNoEntry: false })
  return st ? [st.size, st.mtimeMs, st.ctimeMs, st.ino].join('/') : ''
}
export type Changes = Map<string, Buffer | null>
export class ProjectDisk {
  readonly root: string
  readonly index: string
  readonly order: string
  readonly stamps = new Map<string, { key: string; hash?: string }>()
  readonly sources = new Map<string, Buffer>()
  // Cached only for a single synchronous project scan. Writes always recheck all ancestors.
  private readonly directories = new Set<string>()
  private total = 0

  constructor(file: string) {
    this.root = dirname(file)
    this.index = basename(file)
    this.order = this.index.slice(0,-4) + '.resource_order'
  }
  read(path: string, optional = false, binary = false) {
    const file = safePath(this.root, path, this.directories)
    const key = statKey(file)
    if (!key) {
      if (!optional) throw new Error('등록된 파일을 찾을 수 없습니다. ' + path)
      this.stamps.set(path, { key })
      return
    }
    const size = lstatSync(file).size
    if (size > (binary ? 32 : 16) * 1024 ** 2 || (this.total += size) > 256 * 1024 ** 2) {
      throw new Error('로컬 프로젝트 읽기 한도를 초과했습니다. ' + path)
    }
    const data = readFileSync(file)
    if (statKey(file) !== key) throw clash(path)
    this.stamps.set(path, { key, hash: binary ? undefined : digest(data) })
    if (!binary) this.sources.set(path, data)
    return data
  }
  text(path: string, optional = false) {
    const data = this.read(path, optional)
    if (!data) return undefined
    const source = decoder.decode(data)
    return /\.(gml|vsh|fsh)$/i.test(path) ? source.replace(/\r\n?/g,'\n') : source
  }
  encode(path: string, value: string) {
    const old = this.sources.get(path)
    const bom = old?.subarray(0,3).equals(Buffer.from([239,187,191])) ? '\uFEFF' : ''
    const eol = old?.includes('\r\n') ? '\r\n' : '\n'
    return Buffer.from(bom + value.replace(/\r\n|\n/g, eol))
  }
  finishScan() {
    for (const path of this.directories) {
      if (!lstatSync(path).isDirectory()) throw clash(path)
    }
    this.directories.clear()
    const external = this.changed()
    if (external) throw clash(external)
  }
  changed() {
    for (const [path, stamp] of this.stamps) {
      if (statKey(join(this.root, path)) !== stamp.key) return path
    }
  }
  checkWrite(path: string) {
    const file = safePath(this.root, path)
    const expected = this.stamps.get(path)
    if (!expected?.hash) {
      if (existsSync(file)) throw new Conflict('등록되지 않은 기존 파일을 덮어쓸 수 없습니다. ' + path)
    } else if (statKey(file) !== expected.key || digest(readFileSync(file)) !== expected.hash) throw clash(path)
    return file
  }
}
