import type { GmlPack, GmRoom, RoomPage, SourceFiles, SpriteAsset } from '../gml/resources.ts'
import { isGmliveScript, unpackRoom } from '../gml/resources.ts'
import { GmlFault } from '../gml/values.ts'
import type { GmlRuntime } from '../gml/runtime.ts'
import type { GmlProject, GmlShader } from '../types/gml.ts'
import type { PreviewRenderer } from '../render/renderer.ts'
import type { Pipeline, Texture } from '../render/drawing.ts'
import type { AssetQuery, AssetResult } from './messages.ts'
import type { LiveEdit } from './messages.ts'

type Read = (query:AssetQuery) => Promise<AssetResult>
type Picture = ImageBitmap | OffscreenCanvas
const MiB = 1024 * 1024
function* createdObjects(text:string) {
  if (!text.includes('instance_create')) return
  for (const match of text.matchAll(/\binstance_create_(?:layer|depth)\s*\((?:[^,();\n]*,){3}\s*(\w+)\s*[,)]/g)) yield match[1]
}

// Only used by streamed workspaces. Ordinary Studio draws bypass the wrapper.
// On a cache miss retain the remaining draw commands, not the GML events.
// Replay those commands in order once the required immutable textures exist.
export class ProjectStream implements PreviewRenderer {
  readonly backend:string
  readonly canvas:OffscreenCanvas
  readonly supportsShaders?:boolean
  private readonly disk: Read
  private readonly pack: GmlPack
  private readonly renderer: PreviewRenderer
  private readonly images: Map<string,Picture>
  private readonly sizes = new Map<string,{w:number;h:number}>()
  private readonly used = new Set<string>()
  private readonly needed = new Set<string>()
  private readonly retained = new Map<string,number>()
  private readonly pages = new Map<string,number>()
  private readonly rooms = new Map<string,number>()
  private readonly models = new Set<string>()
  private readonly included = new Map<string,string>()
  private readonly dynamicModels = new Set<string>()
  private readonly masks = new Map<string,SpriteAsset>()
  private readonly precise = new Map<string,SpriteAsset>()
  private readonly sequences = new Map<string,import('../gml/sequences.ts').SequenceAsset>()
  private maskBytes = 0
  private bytes = 0
  private queued: Array<()=>void> = []
  private disposed = false
  private lastPipeline?: Pipeline

  constructor(pack:GmlPack,renderer:PreviewRenderer,images:Map<string,Picture>,read:Read) {
    this.pack = pack
    this.renderer = renderer
    this.images = images
    this.disk = read
    this.backend = renderer.backend
    this.canvas = renderer.canvas
    this.supportsShaders = renderer.supportsShaders
    pack.assets.rooms.forEach((room,i)=>this.rooms.set(room.name,i))
    for (const name of pack.assets.modelNames??[]) this.models.add(name)
    for (const file of pack.assets.includedModels??[]) {
      this.models.add(file)
      this.included.set(file.toLowerCase(),file)
    }
    if (this.models.size) pack.assets.modelFiles=new Map()
    for (const seq of pack.assets.sequences??[]) this.sequences.set(seq.name,seq)
    for (const sprite of pack.assets.sprites) {
      if ((sprite.kind===0 || sprite.kind===4) && sprite.frames.length) this.precise.set(sprite.name,sprite)
      const size={w:sprite.width,h:sprite.height}
      for (const file of sprite.frames) this.sizes.set(file,size)
    }
    for (const font of pack.assets.fontInfo??[]) if (font.bitmap) this.sizes.set(font.bitmap.path,font.bitmap)
    this.decode(pack.stream!.first)
  }
  private unpack(page:RoomPage,tilesets=this.pack.stream!.tilesets) {
    const encoder = new TextEncoder()
    const files:SourceFiles = Object.create(null)
    for (const [name,text] of Object.entries(page.files)) files[name] = encoder.encode(text)
    return unpackRoom(page.room,files,tilesets)
  }
  private decode(page:RoomPage) {
    const index=this.rooms.get(page.room.name)
    if (index===undefined) throw new Error('등록되지 않은 룸입니다.')
    const room = this.unpack(page)
    this.pack.assets.rooms[index] = room
    return room
  }
  async planRooms(rt:GmlRuntime,stream:NonNullable<LiveEdit['rooms']>) {
    const {first,tilesets}=stream
    const page=rt.room.name===first.room.name ? first : (await this.disk({room:rt.room.name})).room
    if (!page || page.room.name!==rt.room.name) throw new Error('현재 룸을 불러오지 못했습니다.')
    const next=this.unpack(page,tilesets)
    const entry=first===page ? next : this.unpack(first,tilesets)
    const plan=rt.planRoomEdit(next)
    return {sources:plan.sources,apply:()=>{
      // Other visited pages may also have changed. Let them page back in on
      // the next visit rather than re-entering any room during the save.
      this.pack.stream=stream
      const rooms=this.pack.assets.rooms
      for (const [name,i] of this.rooms) {
        const old=rooms[i]
        if (name===next.name) rooms[i]=next
        else if (name===entry.name) rooms[i]=entry
        else if (!old.deferred && !this.pack.assets.startupRooms?.includes(name)) {
          rt.releaseRoomSources(old)
          rooms[i]={name,width:old.width,height:old.height,colour:old.colour,
            deferred:true,instances:[],layers:[],tiles:[],tileDepths:[]}
        }
      }
      this.pages.clear()
      this.touchRoom(next,rt)
      plan.apply()
    }}
  }
  private touchRoom(room:GmRoom,rt:GmlRuntime) {
    if (room.name===this.pack.stream!.first.room.name || this.pack.assets.startupRooms?.includes(room.name)) return
    this.pages.delete(room.name)
    const codeSize = (room.code?.length ?? 0) + room.instances.reduce((n,i)=>n+(i.code?.length ?? 0),0)
    const layers = room.scene?.reduce((n,l)=>n+256+(l.map?.data.byteLength??0)+(l.assets?.length??0)*384,0)??0
    this.pages.set(room.name,layers+room.tiles.length*64+room.instances.length*384+codeSize*2)
    // Pin the starting room for restarts. Keep up to three additional rooms.
    let bytes=0
    for (const size of this.pages.values()) bytes+=size
    while (this.pages.size>1 && (this.pages.size>3 || bytes>32*MiB)) {
      const [name,size]=this.pages.entries().next().value!
      const i=this.rooms.get(name)!
      const old=this.pack.assets.rooms[i]
      this.pages.delete(name)
      bytes-=size
      rt.releaseRoomSources(old)
      this.pack.assets.rooms[i]={name,width:old.width,height:old.height,colour:old.colour,
        deferred:true,instances:[],layers:rt.project.roomCodes ? old.layers : [],tiles:[],tileDepths:[]}
    }
  }
  // Some games dedicate the first room to persistent controllers and leave
  // it immediately in Game Start. Direct room selection still needs that
  // initialization. Never guess based on a room, object or script name.
  private async prepareInitializer(project:GmlProject) {
    const assets=this.pack.assets, first=assets.rooms[0]
    if (assets.startupRooms || project.roomCodes || !first || first.name===project.room) return
    const controllers=new Set(project.objects.filter(obj=>obj.persistent &&
      /\broom_goto(?:_next)?\s*\(/.test(obj.events.Other_2??'')).map(o=>o.name))
    if (!controllers.size) return
    const page=(await this.disk({room:first.name})).room
    if (!page || page.room.name!==first.name) return
    const setup=this.unpack(page)
    const placed=setup.instances.filter(i=>!i.ignore)
    if (!placed.some(i=>controllers.has(i.objectId.name))) return
    const persistent=new Set(project.objects.filter(o=>o.persistent).map(o=>o.name))
    if (!placed.every(i=>persistent.has(i.objectId.name))) return
    assets.rooms[0]=setup
    assets.startupRooms=[first.name]
  }
  // A late room may read a persistent actor before placing one of its own.
  // Retry a failed direct launch only if an earlier room explicitly creates
  // the missing object at Room Start. Use its actual events and coordinates.
  async recoverStart(project:GmlProject, error:unknown, start:()=>void, current:()=>boolean) {
    const assets=this.pack.assets, setup=assets.startupRooms
    if (!(error instanceof GmlFault) || !error.missingPersistent || setup?.length!==1) throw error
    const name=error.missingPersistent
    const creators=new Set(project.objects.filter(o=>{
      const body=o.events.Other_4?.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,'')
      return body && Array.from(createdObjects(body)).includes(name)
    }).map(o=>o.name))
    if (!creators.size) throw error
    const entry=this.rooms.get(project.room)!
    let attempts=0
    for (let j=entry-1;j>=Math.max(1,entry-24) && current();j--) {
      const old=assets.rooms[j]
      const page=(await this.disk({room:old.name})).room
      if (!page || page.room.name!==old.name) break
      const room=this.unpack(page)
      if (!room.instances.some(i=>!i.ignore && creators.has(i.objectId.name))) continue
      if (!current()) return
      await this.prime(project,room)
      if (!current()) return
      assets.rooms[j]=room
      setup.push(room.name)
      try {
        start()
        return
      } catch (retry) {
        setup.pop()
        assets.rooms[j]=old
        if (!(retry instanceof GmlFault) || retry.missingPersistent!==name || ++attempts>=2) throw error
      }
    }
    throw error
  }
  // Collision tests are synchronous. Precompute precise masks for placements,
  // their parents and sprite / object references reachable from scripts.
  async prepareStart(project:GmlProject,rt?:GmlRuntime,hot=false) {
    const room=this.pack.assets.rooms[this.rooms.get(project.room)!]
    if (!room || room.deferred) throw new Error('시작 룸이 준비되지 않았습니다.')
    if (!hot) await this.prepareInitializer(project)
    // A live edit can target a later room. Retain that room's active
    // sequence and runtime-created instance masks while checking the entry.
    const active=new Set<string>()
    if (hot && rt) {
      for (const file of this.pack.assets.modelFiles?.keys()??[]) active.add(this.models.has(file)?file:file.slice(7,-5))
      for (const i of rt.state.instances.values()) {
        for (const id of [i.fields.object_index,i.fields.sprite_index,i.fields.mask_index]) {
          const name=rt.assetNames.get(id)
          if (name) active.add(name)
        }
      }
      for (const layer of rt.room.scene??[]) {
        for (const item of layer.assets??[]) if (item.sequenceId) active.add(item.sequenceId.name)
      }
    }
    await this.prime(project,room,[...active])
  }
  async prime(project:GmlProject, room:GmRoom, persist:string[] = []) {
    const sprites=this.precise, sequences=this.sequences
    const readback=new Set<string>()
    const objects = new Map(project.objects.map(o=>[o.name,o]))
    const refs = new Set<string>(persist)
    // A mere reference (e.g. instance_exists in a macro) should not load
    // the entirety of an unrelated controller's model collection.
    const active = new Set<string>()
    const activate = (name:string) => {
      let obj = objects.get(name)
      while (obj && !active.has(obj.name)) {
        active.add(obj.name)
        obj = obj.parent ? objects.get(obj.parent) : undefined
      }
    }
    for (const name of persist) activate(name)
    const models = new Set(this.dynamicModels)
    const collections = new Map<string,Set<string>>()
    const include=(value:string)=>{
      if (this.models.has(value)) models.add(value)
    }
    const scan = (text?:string, owner?:string) => {
      if (!text) return
      // A synchronous palette read cannot wait for the frame-end draw queue.
      // Prime sprite arguments in those events before executing Create.
      if (/\bsurface_getpixel(?:_ext)?\s*\(/.test(text)) {
        for (const m of text.matchAll(/\bdraw_sprite\w*\s*\(\s*(\w+)/g)) readback.add(m[1])
      }
      if (this.models.size) for (const m of text.matchAll(/["'](?:gma_3d\/)?([\p{L}\d_ -]{1,80})(?:\.gmvb)?["']/giu)) include(m[1])
      if (this.included.size) for (const name of createdObjects(text)) activate(name)
      if (this.included.size && /\.(?:smf|obj)\b/i.test(text)) {
        text=text.replace(/^[ \t]*\/\/[^\r\n]*/gm,'')
        // Direct paths and the common folder + list of stems + extension
        // pattern are both knowable before the room's synchronous Create.
        const folders=[...new Set(Array.from(text.matchAll(/["']([\p{L}\d_-]{1,64})[\\/]+["']/gu),m=>m[1].toLowerCase()))]
        const exts=[...new Set(Array.from(text.matchAll(/["'](\.(?:smf|obj))["']/gi),m=>m[1].toLowerCase()))]
        for (const m of text.matchAll(/["']([\p{L}\d_-]{1,64})[\\/]+([\p{L}\d_ -]{1,80}\.(?:smf|obj))["']/giu)) {
          const file=this.included.get((m[1]+'/'+m[2]).toLowerCase())
          if (file) models.add(file)
        }
        if (folders.length===1 && exts.length===1) {
          for (const m of text.matchAll(/["']([\p{L}\d_ -]{1,80})["']/gu)) {
            const file=this.included.get(folders[0]+'/'+m[1].toLowerCase()+exts[0])
            if (file && owner) {
              if (!collections.has(owner)) collections.set(owner,new Set())
              collections.get(owner)!.add(file)
            } else if (file) models.add(file)
          }
        }
      }
      for (const name of text.match(/[A-Za-z_]\w*/g)??[]) {
        if (objects.has(name)||sprites.has(name)||sequences.has(name)) refs.add(name)
      }
    }
    const placements=(items:GmRoom['instances'])=>{
      for (const item of items) {
        refs.add(item.objectId.name)
        activate(item.objectId.name)
        scan(item.code)
        if (this.models.size) for (const prop of item.properties??[]) include(prop.value)
      }
    }
    placements(room.instances)
    if (room.name===project.room) for (const name of this.pack.assets.startupRooms??[]) {
      const setup=this.pack.assets.rooms[this.rooms.get(name)!]
      placements(setup.instances)
      scan(setup.code)
    }
    if (project.roomCodes) {
      scan(project.roomCodes[room.name])
      for (const item of project.instances) if (item.room===room.name) {
        refs.add(item.object)
        activate(item.object)
        scan(item.code)
      }
    }
    for (const name of persist) if (this.models.has(name)) models.add(name)
    scan(room.code)
    for (const timeline of project.timelines??[]) for (const source of Object.values(timeline.moments)) scan(source)
    for (const layer of room.scene??[]) {
      for (const item of layer.assets??[]) if (item.sequenceId) refs.add(item.sequenceId.name)
    }
    for (const script of project.scripts) if (!isGmliveScript(script.name)) scan(script.code)
    for (const name of refs) {
      const seq=sequences.get(name)
      if (seq) {
        const pending=seq.tracks.slice()
        while (pending.length) {
          const track=pending.pop()!
          if (track.type==='GMGroupTrack') for (const child of track.children) pending.push(child)
          if (track.type!=='GMInstanceTrack' && track.type!=='GMSequenceTrack') continue
          for (const key of track.keys) {
            const channel=key.channels[0]
            if (typeof channel==='object' && channel?.Id) {
              refs.add(channel.Id.name)
              activate(channel.Id.name)
            }
          }
        }
      }
      const obj=objects.get(name)
      if (!obj) continue
      if (obj.parent) refs.add(obj.parent)
      if (obj.sprite) refs.add(obj.sprite)
      if (obj.mask) refs.add(obj.mask)
      if (this.models.size) {
        for (const prop of obj.properties??[]) if (prop.varType===2) include(prop.value)
        for (const prop of obj.overriddenProperties??[]) include(prop.value)
      }
      for (const text of Object.values(obj.events)) scan(text,obj.name)
    }
    for (const [name,files] of collections) if (active.has(name)) for (const file of files) models.add(file)
    if (this.models.size) await this.primeModels(models)
    if (readback.size) {
      const paths=this.pack.assets.sprites.filter(sp=>readback.has(sp.name)).flatMap(sp=>sp.frames)
      let pixels=0
      for (const file of paths) {
        const size=this.sizes.get(file)!
        pixels+=size.w*size.h
      }
      if (pixels>16*MiB) throw new Error('동기 픽셀 읽기용 이미지 용량을 초과했습니다.')
      await this.load(paths)
    }
    for (const [name,sprite] of this.masks) if (!refs.has(name)) {
      this.maskBytes-=sprite.width*sprite.height*sprite.masks!.length
      delete sprite.masks
      this.masks.delete(name)
    }
    const missing:string[]=[]
    const slots=new Map<string,{sprite:SpriteAsset;slot:number}>()
    for (const name of refs) {
      const sprite=sprites.get(name)
      if (!sprite || this.masks.has(name)) continue
      const frames=sprite.frames
      for (const [slot,file] of frames.entries()) { slots.set(file,{sprite,slot}); missing.push(file) }
    }
    if (!missing.length) return
    const working=new Map<SpriteAsset,Uint8Array[]>()
    const canvas=new OffscreenCanvas(1,1)
    const ctx=canvas.getContext('2d',{willReadFrequently:true})!
    let total=this.maskBytes
    await this.load(missing,(file,picture)=>{
      const {sprite,slot}=slots.get(file)!
      const {width:w,height:h}=picture
      const n=w*h
      if (sprite.kind!==0 || !working.has(sprite)) total+=n
      if (total>64*MiB) throw new Error('현재 룸의 정밀 충돌 마스크 용량을 초과했습니다.')
      canvas.width=w
      canvas.height=h
      ctx.drawImage(picture,0,0)
      const alpha=ctx.getImageData(0,0,w,h).data
      const masks=working.get(sprite)??[]
      const mask=(sprite.kind===0 ? masks[0] : undefined) ?? new Uint8Array(n)
      for (let i=0;i<n;i++) if (alpha[4*i+3]>sprite.tolerance) mask[i]=1
      masks[sprite.kind===0 ? 0 : slot]=mask
      working.set(sprite,masks)
    })
    for (const [sprite,masks] of working) {
      sprite.masks=masks
      this.masks.set(sprite.name,sprite)
    }
    this.maskBytes=total
  }
  requireModel(name:string) {
    if (!this.models.has(name) || this.dynamicModels.has(name) || this.dynamicModels.size>=32) return false
    this.dynamicModels.add(name)
    return true
  }
  // buffer_load runs synchronously inside Create. Resolve only reachable names
  // at the room barrier, keeping the previous set intact if any read fails.
  private async primeModels(names:Set<string>) {
    const files=this.pack.assets.modelFiles!
    const next=new Map<string,Uint8Array>()
    if (names.size>1024) throw new Error('현재 룸의 모델 개수를 초과했습니다.')
    let size=0,stopped=false
    const pending=names.values()
    const load=async()=>{
      try {
        while (!stopped) {
          const name=pending.next().value
          if (name===undefined) return
          const path=name.includes('/')?name:'gma_3d/'+name+'.gmvb'
          let bytes=files.get(path)
          if (!bytes) {
            const data=(await this.disk({model:name})).model
            if (this.disposed || !data) throw new Error('모델 요청이 취소되었습니다. '+name)
            bytes=new Uint8Array(data)
          }
          size+=bytes.byteLength
          if (size>(this.included.size?128:64)*MiB) throw new Error('현재 룸의 모델 용량을 초과했습니다.')
          next.set(path,bytes)
        }
      } catch (error) { stopped=true; throw error }
    }
    await Promise.all(Array.from({length:Math.min(3,names.size)},load))
    files.clear()
    for (const [path,bytes] of next) files.set(path,bytes)
  }
  async refreshSprites(rt:GmlRuntime,edit:LiveEdit) {
    const changed=new Set(edit.images)
    const sprites=this.pack.assets.sprites
    for (let i=0;i<sprites.length;i++) {
      const old=sprites[i], next=edit.sprites?.[i]
      const metadata=next && JSON.stringify({...old,masks:undefined})!==JSON.stringify(next)
      if (!metadata && !old.frames.some(p=>changed.has(p))) continue
      if (this.masks.delete(old.name)) this.maskBytes-=old.width*old.height*old.masks!.length
      delete old.masks
      if (metadata) {
        this.precise.delete(old.name)
        for (const p of old.frames) {
          this.sizes.delete(p)
          if (next.width===old.width && next.height===old.height && next.frames.includes(p)) continue
          const image=this.images.get(p)
          if (image) {
            this.renderer.forgetImage?.(p)
            if ('close' in image) image.close()
            this.images.delete(p)
            this.bytes-=this.retained.get(p)??0
            this.retained.delete(p)
          }
        }
        sprites[i]=next
        for (const p of next.frames) this.sizes.set(p,{w:next.width,h:next.height})
        if ((next.kind===0 || next.kind===4) && next.frames.length) this.precise.set(next.name,next)
      }
    }
    for (const i of rt.state.instances.values()) i.box=undefined
    if (changed.size) await this.replaceImages([...changed])
  }
  async replaceImages(paths:string[]) {
    // Stage all decoded bitmaps before invalidating one visible texture. Unused
    // frames pick up their new bytes on first draw through the provider.
    const staged=new Map<string,ImageBitmap>()
    try {
      await this.load(paths.filter(p=>this.retained.has(p)),undefined,staged)
      for (const [path,next] of staged) {
        this.renderer.forgetImage?.(path)
        const previous=this.images.get(path)
        if (previous && 'close' in previous) previous.close()
        this.images.set(path,next)
      }
    } catch (error) {
      for (const picture of staged.values()) picture.close()
      throw error
    }
  }
  private async load(paths:string[],observe?:(file:string,bitmap:Picture)=>void,staged?:Map<string,ImageBitmap>) {
    let index=0
    while (index<paths.length) {
      const batch:string[]=[]
      let pixels=0
      while (index<paths.length && batch.length<24 && pixels<4*MiB) {
        const file=paths[index++]
        const image=this.images.get(file)
        if (image && !staged) { observe?.(file,image); continue }
        const size=this.sizes.get(file)!
        pixels+=size.w*size.h
        batch.push(file)
      }
      if (!batch.length) continue
      const response=await this.disk({images:batch})
      const files=response.files
      if (this.disposed || !files) throw new Error('이미지 요청이 취소되었습니다.')
      const result=await Promise.allSettled(batch.map(async file=>{
        const bytes=files[file]
        if (!bytes) throw new Error('이미지가 없습니다. '+file)
        const bitmap=await createImageBitmap(new Blob([bytes.slice()],{type:'image/png'}),{premultiplyAlpha:'none',colorSpaceConversion:'none'})
        const {w,h}=this.sizes.get(file)!
        if (this.disposed || bitmap.width!==w || bitmap.height!==h) {
          bitmap.close()
          throw new Error('이미지와 리소스의 크기를 확인하세요. '+file)
        }
        if (staged) { staged.set(file,bitmap); return }
        this.images.set(file,bitmap)
        this.retained.set(file,w*h*4)
        this.bytes+=w*h*4
        observe?.(file,bitmap)
      }))
      const failure=result.find(r=>r.status==='rejected')
      if (failure) throw failure.reason
      if (observe) this.trim()
    }
  }
  private trim() {
    for (const file of this.used) {
      const size=this.retained.get(file)
      if (size) { this.retained.delete(file); this.retained.set(file,size) }
    }
    this.used.clear()
    while (this.bytes>64*MiB && this.retained.size>1) {
      const [file,size]=this.retained.entries().next().value!
      this.retained.delete(file)
      this.renderer.forgetImage?.(file)
      const picture=this.images.get(file)
      if (picture && 'close' in picture) picture.close()
      this.images.delete(file)
      this.bytes-=size
    }
  }
  private check(texture:Texture) {
    if (typeof texture!=='string' || !this.sizes.has(texture)) return
    this.used.add(texture)
    if (!this.images.has(texture)) this.needed.add(texture)
  }
  private wait(texture:Texture,p:Pipeline) {
    this.check(texture)
    if (p.shader>=0) for (const value of p.samplers.get(p.shader)?.values()??[]) this.check(value)
    return this.needed.size>0
  }
  private snapshot(p:Pipeline) {
    const prev=this.lastPipeline
    if (prev && prev.version===p.version && prev.target===p.target && prev.blend===p.blend &&
      prev.smooth===p.smooth && prev.shader===p.shader && prev.view===p.view) return prev
    return this.lastPipeline={...p,uniforms:structuredClone(p.uniforms),samplers:structuredClone(p.samplers)}
  }
  get waiting() { return this.needed.size>0 }
  async settle(rt:GmlRuntime) {
    try {
      while (rt.pendingRoom) {
        await this.drain()
        const name=rt.pendingRoom
        let room=rt.assets.rooms[this.rooms.get(name)!]
        if (room.deferred) {
          const page=(await this.disk({room:name})).room
          if (!page || page.room.name!==name) throw new Error('룸을 불러오지 못했습니다. '+name)
          room=this.decode(page)
        }
        this.touchRoom(room,rt)
        const persistent:string[]=[]
        for (const inst of rt.state.instances.values()) if (inst.fields.persistent) {
          const f=inst.fields
          for (const id of [f.object_index,f.sprite_index,f.mask_index]) {
            const key=rt.assetNames.get(id)
            if (key) persistent.push(key)
          }
        }
        await this.prime(rt.project,room,persistent)
        if (this.disposed) return
        rt.resumeRoom(room)
      }
      await this.drain()
    } catch (e) {
      this.discard()
      throw e
    }
  }
  private async drain() {
    if (!this.waiting) return
    let pixels=0
    for (const key of this.needed) {
      const size=this.sizes.get(key)!
      pixels+=size.w*size.h
      if (pixels>48*MiB) throw new Error('한 프레임에서 사용하는 이미지 용량을 초과했습니다.')
    }
    await this.load([...this.needed])
    if (this.disposed) return
    for (const action of this.queued) action()
    this.discard()
    this.trim()
  }
  private discard() {
    this.needed.clear()
    this.queued.length=0
    this.lastPipeline=undefined
  }
  prepare(shaders:GmlShader[],preserveSurfaces=false) { this.discard(); this.renderer.prepare(shaders,preserveSurfaces) }
  measure(value:string,size:number) { return this.renderer.measure(value,size) }
  text(value:string,size:number) { return this.renderer.text(value,size) }
  effect(fx:import('../render/effects.ts').RoomEffect) {
    if (this.waiting) this.queued.push(()=>this.renderer.effect?.(fx))
    else this.renderer.effect?.(fx)
  }
  clear(target:number,colour:number,alpha:number) {
    if (this.waiting) this.queued.push(()=>this.renderer.clear(target,colour,alpha))
    else this.renderer.clear(target,colour,alpha)
  }
  supportsFormat(format:number) { return format===0 || !!this.renderer.supportsFormat?.(format) }
  surface(id:number,w:number,h:number,format=0) {
    if (this.waiting) this.queued.push(()=>this.renderer.surface(id,w,h,format))
    else this.renderer.surface(id,w,h,format)
  }
  writePixels(id:number,bytes:Uint8Array) {
    if (!this.waiting) return this.renderer.writePixels?.(id,bytes)
    // The GML loader can resize or release the source before the draw queue drains.
    const pixels=bytes.slice()
    this.queued.push(()=>this.renderer.writePixels?.(id,pixels))
  }
  copy(dst:number,x:number,y:number,src:number,sx:number,sy:number,w:number,h:number) {
    if (this.waiting) this.queued.push(()=>this.renderer.copy(dst,x,y,src,sx,sy,w,h))
    else this.renderer.copy(dst,x,y,src,sx,sy,w,h)
  }
  release(id:number) {
    if (this.waiting) this.queued.push(()=>this.renderer.release(id))
    else this.renderer.release(id)
  }
  readPixels(id:number,x:number,y:number,w:number,h:number) {
    if (this.waiting || !this.renderer.readPixels) throw new Error('이미지가 준비되기 전에 서피스를 읽을 수 없습니다.')
    return this.renderer.readPixels(id,x,y,w,h)
  }
  triangles(texture:Texture,v:number[],p:Pipeline) {
    if (!this.wait(texture,p)) return this.renderer.triangles(texture,v,p)
    const state=this.snapshot(p)
    this.queued.push(()=>this.renderer.triangles(texture,v,state))
  }
  mesh(texture:Texture,bytes:Uint8Array,p:Pipeline,state:import('../render/matrices.ts').MeshState) {
    if (!this.renderer.mesh) throw new Error('3D 모델을 표시하려면 WebGL 2가 필요합니다.')
    if (!this.wait(texture,p)) return this.renderer.mesh(texture,bytes,p,state)
    const pipeline=this.snapshot(p)
    this.queued.push(()=>this.renderer.mesh!(texture,bytes,pipeline,state))
  }
  clearDepth(target:number,value:number) {
    if (this.waiting) this.queued.push(()=>this.renderer.clearDepth?.(target,value))
    else this.renderer.clearDepth?.(target,value)
  }
  releaseMesh(bytes:Uint8Array) {
    if (this.waiting) this.queued.push(()=>this.renderer.releaseMesh?.(bytes))
    else this.renderer.releaseMesh?.(bytes)
  }
  particleQuads(texture:Texture,v:Float32Array,used:number,p:Pipeline) {
    if (!this.wait(texture,p)) return this.renderer.particleQuads!(texture,v,used,p)
    const state=this.snapshot(p), vertices=v.slice(0,used)
    this.queued.push(()=>this.renderer.particleQuads!(texture,vertices,used,state))
  }
  flush() {
    if (this.waiting) this.queued.push(()=>this.renderer.flush())
    else this.renderer.flush()
  }
  resetSurfaces() { this.discard(); this.renderer.resetSurfaces() }
  dispose() {
    this.disposed=true
    this.pack.assets.modelFiles?.clear()
    this.discard()
    this.renderer.dispose()
  }
}
