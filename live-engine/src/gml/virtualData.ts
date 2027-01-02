import { md5 } from '@noble/hashes/legacy.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { liveHandles } from './roomResources.ts'
import { array, checkedText, int, mapKey, mapKeyValue, lengthOfArray, MAX_TEXT, Method, num, str, Struct, vars } from './values.ts'
import type { Value } from './values.ts'
import type { Registry } from './builtins.ts'
import type { GmlVM } from './vm.ts'
import { bufferBuiltins, ModelRequired, type MemoryBuffer } from './modelBuffers.ts'
import type { GmlAssets } from './resources.ts'
import type { DrawSystem } from '../render/drawing.ts'

export type SavedImage = { w:number; h:number; pixels:Uint8Array }
export type SaveEntry = { path:string } & (
  | { kind:'text'; value:string|null }
  | { kind:'buffer'; value:Uint8Array|null }
  | { kind:'setting'; value:string|number|null }
  | { kind:'image'; value:SavedImage|null }
)

// Each playback owns an isolated, bounded save directory. Never interpret its names
// as host paths. The preview's map serialization is internal, not a GM save format.
export class VirtualData {
  private serial = 1
  private buffers = new Map<number, MemoryBuffer>()
  private bufferSerial = liveHandles.buffer
  resourceRoots() { return [this.settings, this.completions] }
  resourceReference(id: number) { return this.data.get(id) }
  releaseUnused(keep: ReadonlySet<number>) {
    for (const id of this.buffers.keys()) if (!keep.has(id)) this.buffers.delete(id)
    for (const id of this.data.keys()) if (!keep.has(id)) this.data.delete(id)
  }
  private data = new Map<number, Struct | Value[]>()
  private files = new Map<string, string>()
  private clipboard = ''
  private matches:string[]=[]
  private savedBuffers = new Map<string,Uint8Array>()
  private completions: {id:number;status:number;size:number}[]=[]
  dispatchLoads(handle:(id:number)=>void) {
    // Requests enqueued by a callback complete on a later Step.
    for (const item of this.completions.splice(0)) {
      const result=new Struct()
      Object.assign(result.fields,item)
      const id=this.add(result)
      try { handle(id) } finally { this.data.delete(id) }
    }
  }
  private open = new Map<number, string>()
  private settings = new Map<string, string|number>()
  private ini = ''
  private changes?: Map<string, SaveEntry>

  // Only interactive workspace runs opt in. Seed before global GML and Create.
  restore(entries: SaveEntry[], draw: DrawSystem) {
    this.changes = new Map()
    for (const entry of entries) {
      if (entry.value === null) continue
      const path = entry.path
      switch (entry.kind) {
        case 'text': this.files.set(path,entry.value); break
        case 'buffer': this.savedBuffers.set(path,entry.value); break
        case 'setting': this.settings.set(path,entry.value); break
        case 'image': draw.state.snapshots.set(path,entry.value); break
      }
    }
  }
  private changed(entry:SaveEntry) {
    this.changes?.set(entry.kind + ':' + entry.path,entry)
  }
  imageChanged(path:string) {
    this.changed({kind:'image',path,value:null})
  }
  // Defer GPU readback until streamed draws have settled. Coalesce repeated
  // writes to the same virtual file and never send unchanged pixels.
  takeChanges(draw:DrawSystem, replay=false) {
    if (!this.changes?.size) return
    if (replay) {
      this.changes.clear()
      return
    }
    const entries = [...this.changes.values()]
    for (const entry of entries) {
      if (entry.kind === 'image') entry.value = draw.savedImage(entry.path)
    }
    this.changes.clear()
    return entries
  }
  private setSetting(path:string,value:string|number):undefined {
    if (this.settings.get(path) === value) return
    this.settings.set(path,value)
    this.changed({kind:'setting',path,value})
  }
  private setText(path:string,value:string) {
    this.files.set(path,value)
    this.changed({kind:'text',path,value})
  }

  private add(value: Struct | Value[]) {
    if (this.data.size >= 2048) throw new Error('데이터 구조가 너무 많습니다. 사용하지 않는 목록·맵을 해제하세요.')
    this.data.set(++this.serial, value)
    return this.serial
  }
  private map(id: Value) {
    const obj = this.data.get(int(id))
    if (!(obj instanceof Struct)) throw new Error('유효한 DS 맵이 필요합니다.')
    return obj
  }
  access(id: Value, kind: 'map' | 'list' | 'grid'): Value {
    return kind === 'map' ? this.map(id) : array(this.data.get(int(id)))
  }
  private file(id: Value) {
    const path = this.open.get(int(id))
    if (!path) throw new Error('열려 있는 미리보기 파일이 아닙니다.')
    return path
  }
  private handle(path: string, write: boolean) {
    if (this.open.size >= 64 || this.files.size >= 128 && !this.files.has(path)) throw new Error('가상 세이브 파일 한도를 넘었습니다.')
    if (write) this.setText(path, '')
    if (!this.files.has(path)) return -1
    this.open.set(++this.serial, path)
    return this.serial
  }
  buffer(id:Value) {
    const b=this.buffers.get(int(id))
    if (!b) throw new Error('해제되었거나 존재하지 않는 버퍼입니다.')
    return b
  }
  builtins(vm:GmlVM,assets?:GmlAssets,draw?:import('../render/drawing.ts').DrawSystem):Registry {
    if (assets?.streamed && this.serial === 1) this.serial = liveHandles.data
    const models=assets?.modelFiles
    const addBuffer = (buffer: MemoryBuffer) => {
      const id = assets?.streamed ? ++this.bufferSerial : ++this.serial
      this.buffers.set(id, buffer)
      return id
    }
    const registered=new Map((assets?.modelNames??[]).map(name=>['gma_3d/'+name+'.gmvb',name]))
    const included=new Map((assets?.includedModels??[]).map(file=>[file.toLowerCase(),file]))
    for (const file of included.values()) registered.set(file,file)
    const modelPath=(path:string)=>included.get(path.replaceAll('\\','/').toLowerCase())??path
    const fileName=(path:string)=>path.slice(1+Math.max(path.lastIndexOf('/'),path.lastIndexOf('\\')))
    const key = (a: Value[]) => checkedText(this.ini + '\0' + str(a[0]) + '\0' + str(a[1]))
    const destroy = (a: Value[]) => { this.data.delete(int(a[0])); return undefined }
    const mapEntry=(a:Value[],direction:number)=>{
      const keys=Object.keys(this.map(a[0]).fields)
      vm.spend(keys.length)
      const index=a.length>1?keys.indexOf(mapKey(a[1])):direction>0?-1:keys.length
      if (index<0 && a.length>1) return undefined
      const key=keys[index+direction]
      return key===undefined?undefined:mapKeyValue(key)
    }
    const list = (a: Value[]) => array(this.data.get(int(a[0])))
    const region=(mode:'add'|'multiply'|'min'|'max')=>(a:Value[])=>{
      const grid=list(a), [x1,y1,x2,y2]=a.slice(1,5).map(int)
      let result=mode==='min'?Infinity:-Infinity
      for (let x=Math.max(0,Math.min(x1,x2));x<grid.length && x<=Math.max(x1,x2);x++) {
        const col=array(grid[x])
        const start=Math.max(0,Math.min(y1,y2)), end=Math.min(col.length,Math.max(y1,y2)+1)
        vm.spend(1+Math.max(0,end-start))
        for (let y=start;y<end;y++) {
          if (mode==='min') result=Math.min(result,num(col[y]))
          else if (mode==='max') result=Math.max(result,num(col[y]))
          else if (mode==='add' && typeof col[y]==='string' && typeof a[5]==='string') col[y]=checkedText(str(col[y])+a[5])
          else if (typeof col[y]==='number') col[y]=mode==='add'?num(col[y])+num(a[5]):num(col[y])*num(a[5])
        }
      }
      return mode==='min'||mode==='max'?result:undefined
    }
    const gridRegion=(add:boolean)=>(a:Value[])=>{
      const dst=list(a), src=list(a.slice(1))
      const [x1,y1,x2,y2,dx,dy]=a.slice(2,8).map(int)
      const x0=Math.min(x1,x2),y0=Math.min(y1,y2)
      // Copy backwards for overlapping moves within a grid.
      const left=Math.max(x0,0,x0-dx),right=Math.min(Math.max(x1,x2),src.length-1,x0+dst.length-dx-1)
      for (let index=left;index<=right;index++) {
        const x=src===dst && dx>x0?right-(index-left):index
        const from=array(src[x]),to=array(dst[dx+x-x0])
        const start=Math.max(0,y0,y0-dy),end=Math.min(Math.max(y1,y2)+1,from.length,y0+to.length-dy)
        vm.spend(1+Math.max(0,end-start))
        const values=from===to ? from.slice(start,end) : from
        for (let y=start;y<end;y++) {
          const value=values[from===to?y-start:y], ty=dy+y-y0
          if (!add) to[ty]=value
          else if (typeof value==='number' && typeof to[ty]==='number') to[ty]=num(to[ty])+value
        }
      }
      return undefined
    }
    const checkBufferSize = (size:number, replaced?:MemoryBuffer) => {
      let total=size
      for (const b of this.buffers.values()) if (!b.readonly && b!==replaced) total+=b.bytes.length
      if (!Number.isSafeInteger(size) || size<0 || total>(included.size?64:16)*1024*1024 || (!replaced && this.buffers.size>=2048))
        throw new Error('버퍼 크기 또는 개수 제한을 초과했습니다.')
      vm.spend(this.buffers.size+Math.ceil(size/64))
    }
    const append = (a: Value[]) => {
      const arr=list(a)
      lengthOfArray(arr.length+a.length-1)
      arr.push(...a.slice(1))
      return undefined
    }
    const stringify = (value:Value) => {
      let left=MAX_TEXT
      const text=JSON.stringify(value,(key,item)=>{
        left-=key.length+1+(typeof item==='string'?item.length:0)
        if (left<0) throw new Error('가상 세이브 크기를 넘었습니다.')
        if (item instanceof Method) return undefined
        return item instanceof Struct ? item.fields : item
      }) ?? 'null'
      vm.reserve(text.length)
      return checkedText(text)
    }
    const parse = (text:string):Value => {
      vm.reserve(checkedText(text).length)
      return JSON.parse(text,(_key,item)=>{
        if (item===null) return undefined
        if (typeof item==='boolean') return Number(item)
        if (Array.isArray(item)) { lengthOfArray(item.length); return item }
        if (typeof item!=='object') return item
        const obj=new Struct()
        Object.assign(obj.fields,item)
        return obj
      })
    }
    const encode = (value: string) => {
      vm.spend(value.length)
      const bytes = new TextEncoder().encode(value)
      if (bytes.length > MAX_TEXT) throw new Error('가상 세이브 데이터 크기를 초과했습니다.')
      let s = ''
      for (let i = 0; i < bytes.length; i += 4096) s += String.fromCharCode(...bytes.subarray(i, i + 4096))
      return checkedText(btoa(s))
    }
    return {
      ...assets?.streamed && bufferBuiltins(vm,id=>this.buffer(id),path=>{
        path=modelPath(path)
        const saved=this.savedBuffers.get(path)
        if (saved) {
          checkBufferSize(saved.length)
          return addBuffer({bytes:saved.slice(),alignment:1,pos:0})
        }
        const bytes=models?.get(path)
        if (!bytes && registered.has(path)) throw new ModelRequired(registered.get(path)!)
        if (!bytes) return -1
        let size=bytes.length
        vm.spend(this.buffers.size)
        for (const b of this.buffers.values()) if (b.readonly) size+=b.bytes.length
        if (size>64*1024*1024 || this.buffers.size>=2048) throw new Error('열려 있는 모델 버퍼 한도를 초과했습니다.')
        return addBuffer({bytes,alignment:1,pos:0,readonly:true})
      },checkBufferSize,(path)=>{
        const key=modelPath(path)
        const bytes=this.savedBuffers.get(key)??models?.get(key)
        if (!bytes && registered.has(key)) throw new ModelRequired(registered.get(key)!)
        return bytes
      },(status,size)=>{
        if (this.completions.length>=128) throw new Error('비동기 버퍼 요청이 너무 많습니다.')
        this.completions.push({id:++this.serial,status,size})
        return this.serial
      }),
      buffer_create: a => {
        const size = int(a[0]), type = int(a[1]), alignment = int(a[2])
        checkBufferSize(size)
        if (![1,2,3].includes(type) || ![1,2,4,8,16,32,64,128,256,512,1024].includes(alignment)) throw new Error('지원하지 않는 버퍼 종류 또는 정렬입니다.')
        return addBuffer({ bytes: new Uint8Array(size), pos:0, alignment, grow:type===2 })
      },
      buffer_get_size: a => this.buffers.get(int(a[0]))?.bytes.length ?? -1,
      buffer_save: a => {
        const path=checkedText(str(a[1])), bytes=this.buffer(a[0]).bytes
        if (registered.has(modelPath(path)) || models?.has(path)) throw new Error('포함된 모델 버퍼는 읽기 전용입니다.')
        let total=bytes.length
        for (const [key,data] of this.savedBuffers) if (key!==path) total+=data.length
        if (total>16*1024*1024 || this.savedBuffers.size>=128 && !this.savedBuffers.has(path))
          throw new Error('가상 세이브 파일 한도를 넘었습니다.')
        vm.spend(this.savedBuffers.size+Math.ceil(bytes.length/64))
        const value=bytes.slice()
        this.savedBuffers.set(path,value)
        this.changed({kind:'buffer',path,value})
        return undefined
      },
      buffer_exists: a => +this.buffers.has(int(a[0])),
      buffer_delete: a => { this.buffers.delete(int(a[0])); return undefined },
      ds_map_create: () => this.add(new Struct()),
      os_get_info: () => {
        const info=new Struct()
        info.fields.udid='local-preview'
        return this.add(info)
      },
      json_stringify: a => stringify(a[0]),
      json_parse: a => parse(str(a[0])),
      json_encode: a => stringify(this.map(a[0])),
      json_decode: a => {
        const result=parse(str(a[0]))
        if (!(result instanceof Struct)) throw new Error('JSON 맵이 필요합니다.')
        return this.add(result)
      },
      ds_map_destroy: destroy,
      ds_map_add: a => {
        const map = this.map(a[0]).fields, k = mapKey(a[1])
        if (Object.hasOwn(map, k)) return 0
        map[k] = a[2]
        return 1
      },
      ds_map_set: a => { this.map(a[0]).fields[mapKey(a[1])] = a[2]; return undefined },
      ds_map_find_value: a => this.map(a[0]).fields[mapKey(a[1])],
      ds_map_find_first:a=>mapEntry(a,1),
      ds_map_find_next:a=>mapEntry(a,1),
      ds_map_find_last:a=>mapEntry(a,-1),
      ds_map_find_previous:a=>mapEntry(a,-1),
      ds_map_exists: a => Number(Object.hasOwn(this.map(a[0]).fields, mapKey(a[1]))),
      ds_map_delete: a => { delete this.map(a[0]).fields[mapKey(a[1])]; return undefined },
      ds_map_keys_to_array: a => {
        const keys = Object.keys(this.map(a[0]).fields)
        vm.reserve(lengthOfArray(keys.length))
        return keys.map(mapKeyValue)
      },
      ds_map_size: a => Object.keys(this.map(a[0]).fields).length,
      ds_map_write: a => {
        let left = MAX_TEXT
        const output = JSON.stringify(this.map(a[0]).fields, (k, v) => {
          left -= k.length + 1 + (typeof v === 'string' ? v.length : 0)
          if (left < 0) throw new Error('가상 세이브 크기를 넘었습니다.')
          return v
        })
        vm.reserve(output.length)
        return checkedText(output)
      },
      ds_map_read: a => {
        const parsed = parse(str(a[1]))
        if (!(parsed instanceof Struct)) throw new Error('가상 세이브 형식이 올바르지 않습니다.')
        this.map(a[0]).fields = parsed.fields
        return undefined
      },
      ds_map_clear: a => { this.map(a[0]).fields = vars(); return undefined },
      ds_map_copy: a => {
        const fields=this.map(a[1]).fields
        vm.reserve(Object.keys(fields).length)
        this.map(a[0]).fields=Object.assign(vars(),fields)
        return undefined
      },
      ds_list_create: () => this.add([]), ds_list_destroy: destroy,
      ds_list_size: a => list(a).length,
      ds_list_empty: a=>+!list(a).length,
      ds_list_find_index:a=>{const items=list(a);vm.spend(items.length);return items.indexOf(a[1])},
      ds_list_copy:a=>{
        const dst=list(a),src=list(a.slice(1))
        vm.reserve(src.length)
        if (dst!==src) {dst.length=0;for (const value of src) dst.push(value)}
        return undefined
      },
      ds_list_insert:a=>{
        const items=list(a);lengthOfArray(items.length+1);vm.spend(items.length)
        items.splice(int(a[1]),0,a[2]);return undefined
      },
      ds_list_set:a=>{
        const items=list(a),i=lengthOfArray(a[1],65535)
        if (i>=items.length) vm.reserve(i+1-items.length)
        items[i]=a[2];return undefined
      },
      ds_list_sort:(a,self)=>vm.call('array_sort',self,[list(a),a[1]]),
      ds_list_shuffle:(a,self)=>{
        const items=list(a),shuffled=array(vm.call('array_shuffle',self,[items]))
        for (let i=0;i<items.length;i++) items[i]=shuffled[i]
        return undefined
      },
      ds_list_add: append,
      ds_queue_create: () => this.add([]), ds_queue_destroy: destroy,
      ds_queue_enqueue: append,
      ds_queue_dequeue: a => { const q=list(a); vm.spend(q.length); return q.shift() },
      ds_queue_empty: a => Number(!list(a).length),
      ds_queue_size: a => list(a).length,
      ds_queue_head: a => list(a)[0],
      ds_queue_tail: a => list(a).at(-1),
      ds_queue_clear: a => { list(a).length=0; return undefined },
      ds_list_delete: a => { const arr = list(a); vm.spend(arr.length); arr.splice(int(a[1]), 1); return undefined },
      ds_list_find_value: a => list(a)[int(a[1])],
      ds_list_clear: a => { list(a).length = 0; return undefined },
      ds_grid_create: a => {
        const w = lengthOfArray(a[0]), h = lengthOfArray(a[1])
        vm.reserve(w * h + w)
        return this.add(Array.from({ length: w }, () => Array<Value>(h).fill(0)))
      },
      ds_grid_width: a=>list(a).length,
      ds_grid_height: a=>list(a).length?array(list(a)[0]).length:0,
      ds_grid_resize: a=>{
        const grid=list(a),w=lengthOfArray(a[1]),h=lengthOfArray(a[2])
        vm.reserve(w*h+w)
        grid.length=w
        for (let x=0;x<w;x++) {
          const col=array(grid[x]??=[]),old=col.length
          col.length=h
          if (h>old) col.fill(0,old)
        }
        return undefined
      },
      ds_grid_clear: a=>{
        for (const col of list(a)) { const c=array(col);vm.spend(1+c.length);c.fill(a[1]) }
        return undefined
      },
      ds_grid_copy: a=>{
        const src=list(a.slice(1))
        this.data.set(int(a[0]),src.map(value=>{
          const col=array(value);vm.reserve(col.length+1);return col.slice()
        }))
        return undefined
      },
      ds_grid_get_min:region('min'),ds_grid_get_max:region('max'),
      ds_grid_add_region:region('add'),ds_grid_multiply_region:region('multiply'),
      ds_grid_set_grid_region:gridRegion(false),ds_grid_add_grid_region:gridRegion(true),
      ds_grid_set_region: a => {
        const grid = list(a), x1 = int(a[1]), y1 = int(a[2]), x2 = int(a[3]), y2 = int(a[4])
        const start = Math.max(0, Math.min(y1,y2)), end = Math.max(0, Math.max(y1,y2) + 1)
        for (let x = Math.max(0, Math.min(x1,x2)); x <= Math.max(x1,x2) && x < grid.length; x++) {
          const column = array(grid[x])
          vm.spend(1 + Math.max(0, Math.min(end,column.length) - start))
          column.fill(a[5], start, end)
        }
        return undefined
      },
      ds_grid_destroy: destroy,
      ini_open: a => { this.ini = str(a[0]); return undefined },
      ini_close: () => { this.ini = ''; return '' },
      ini_read_real: a => num(this.settings.get(key(a)) ?? a[2]),
      ini_read_string: a => str(this.settings.get(key(a)) ?? a[2]),
      ini_write_real: a => this.setSetting(key(a), num(a[2])),
      ini_write_string: a => this.setSetting(key(a), str(a[2])),
      filename_ext: a => fileName(str(a[0])).match(/\.[^.]*$/)?.[0]??'',
      filename_name: a => fileName(str(a[0])),
      filename_path: a => str(a[0]).slice(0,str(a[0]).length-fileName(str(a[0])).length),
      filename_change_ext: a => checkedText(str(a[0]).replace(/\.[^./\\]*$/,'')+str(a[1])),
      file_find_first:a=>{
        // Only enumerate the in-memory save directory and registered models.
        const query=str(a[0]).replaceAll('\\','/').toLowerCase()
        const mask=fileName(query),folder=query.slice(0,query.length-mask.length)
        const files=new Set([...this.files.keys(),...this.savedBuffers.keys(),...registered.keys(),...draw?.state.snapshots.keys()??[]])
        this.matches=[]
        for (const path of files) {
          vm.spend(1+path.length)
          const name=fileName(path)
          if (path.slice(0,path.length-name.length).replaceAll('\\','/').toLowerCase()!==folder) continue
          const text=name.toLowerCase()
          let i=0,j=0,star=-1,start=0
          while (i<text.length) {
            vm.spend()
            if (mask[j]==='*') {star=j++;start=i}
            else if (mask[j]==='?' || mask[j]===text[i]) {i++;j++}
            else if (star>=0) {j=star+1;i=++start}
            else break
          }
          while (mask[j]==='*') {vm.spend();j++}
          if (i===text.length && j===mask.length) this.matches.push(name)
        }
        return this.matches.shift()??''
      },
      file_find_next:()=>this.matches.shift()??'',
      file_find_close:()=>{this.matches=[];return undefined},
      file_exists: a => Number(this.files.has(str(a[0])) || this.savedBuffers.has(str(a[0])) || registered.has(modelPath(str(a[0]))) || draw?.state.snapshots.has(str(a[0])) || !!models?.has(str(a[0]))),
      file_delete: a => {
        const path=str(a[0])
        if (this.files.delete(path)) this.changed({kind:'text',path,value:null})
        else if (this.savedBuffers.delete(path)) this.changed({kind:'buffer',path,value:null})
        else return Number(!!draw?.deleteSnapshot(path))
        return 1
      },
      file_text_open_write: a => this.handle(str(a[0]), true),
      file_text_open_append: a => {
        const path=str(a[0])
        return this.handle(path,!this.files.has(path))
      },
      file_text_open_read: a => this.handle(str(a[0]), false),
      file_text_read_string: a => this.files.get(this.file(a[0])),
      file_text_write_string: a => {
        const path = this.file(a[0])
        this.setText(path, checkedText((this.files.get(path) ?? '') + str(a[1])))
        return undefined
      },
      file_text_writeln: a => {
        const path=this.file(a[0])
        this.setText(path,checkedText((this.files.get(path)??'')+'\r\n'))
        return undefined
      },
      file_text_close: a => { this.open.delete(int(a[0])); return undefined },
      // Do not expose the host clipboard to scripts in a project.
      clipboard_get_text: () => this.clipboard,
      clipboard_has_text: () => Number(!!this.clipboard),
      clipboard_set_text: a => { this.clipboard=checkedText(str(a[0])); return undefined },
      base64_encode: a => encode(str(a[0])),
      base64_decode: a => {
        const text = str(a[0])
        vm.spend(text.length)
        return new TextDecoder().decode(Uint8Array.from(atob(text), c => c.charCodeAt(0)))
      },
      md5_string_unicode: a => {
        const text = str(a[0])
        vm.spend(text.length)
        return bytesToHex(md5(new TextEncoder().encode(text)))
      },
    }
  }
}
