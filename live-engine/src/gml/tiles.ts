import type { Registry } from './builtins.ts'
import type { RoomLayer, TileSource } from './resources.ts'
import type { GmlRuntime, Layer } from './runtime.ts'
import { int, num, truth, type Value } from './values.ts'

const INDEX=0x7ffff, MIRROR=0x10000000, FLIP=0x20000000, ROTATE=0x40000000
export interface TileMap {
  width:number; height:number; source:TileSource; data:Uint32Array; chunks:Uint8Array; owned?:boolean
}

// Keep the entire 32-bit word, including custom/autotile bits. Each occupied
// 32-cell row chunk is counted so edits can also turn a chunk back to empty.
export function decodeMap(tiles:NonNullable<RoomLayer['tiles']>,source:TileSource):TileMap {
  const {SerialiseWidth:width,SerialiseHeight:height}=tiles
  const size=width*height
  if (![width,height].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=4194304) || size>4194304 ||
      ![source.width,source.height].every(n=>Number.isInteger(n)&&n>0)) throw new Error('타일맵 크기를 확인하세요.')
  const data=new Uint32Array(size), chunks=new Uint8Array(Math.ceil(width/32)*height)
  const compressed=tiles.TileCompressedData
  if (!compressed?.length) data.set((tiles.TileSerialiseData??[]).slice(0,size))
  else {
    for (let i=0,pos=0;i<compressed.length && pos<size;) {
      const count=compressed[i++]
      if (!Number.isInteger(count)) throw new Error('타일 압축 데이터를 확인하세요.')
      if (count===-2147483648) data[pos++]=count
      else if (count<0) {
        if (i>=compressed.length) throw new Error('타일 반복 값이 없습니다.')
        data.fill(compressed[i++],pos,Math.min(size,pos-count))
        pos-=count
      } else {
        if (i+count>compressed.length) throw new Error('타일 압축 데이터가 잘렸습니다.')
        for (let n=0;n<count && pos<size;n++) data[pos++]=compressed[i++]
      }
    }
  }
  const stride=Math.ceil(width/32)
  for (let y=0,k=0;y<height && width;y++) for (let x=0;x<width;x++) {
    if (data[k++]&INDEX) chunks[y*stride+(x>>>5)]++
  }
  return {source,width,height,data,chunks}
}
// Keep in-game edits (e.g. collected blocks) unless the editor changed the
// same cell. Rebuild occupancy as we merge to avoid stale empty chunks.
export function mergeMap(old:TileMap|undefined,current:TileMap|undefined,next:TileMap|undefined) {
  if (!old || !current?.owned || !next || old.width!==next.width || old.height!==next.height ||
      old.source.sprite!==next.source.sprite) return next
  const data=next.data.slice(), chunks=new Uint8Array(next.chunks.length)
  const stride=Math.ceil(next.width/32)
  for (let y=0,k=0;y<next.height && next.width;y++) for (let x=0;x<next.width;x++,k++) {
    if (data[k]===old.data[k]) data[k]=current.data[k]
    if (data[k]&INDEX) chunks[y*stride+(x>>>5)]++
  }
  return {...next,data,chunks,owned:true}
}
export function drawMap(rt:GmlRuntime,layer:Layer,map:TileMap) {
  if (!rt.draw.active) return
  const {width,height,source,data,chunks}=map
  const {width:w,height:h,x,y,hsep,vsep}=source
  const sprite=rt.draw.spriteInfo(rt.id(source.sprite))
  if (!sprite?.frames.length || !width || !height) return
  const cols=Math.floor((sprite.width-x+hsep)/(w+hsep))
  if (!(cols>0)) return
  const [left,top,vw,vh]=rt.draw.localView, cull=rt.draw.pipeline.shader<0
  const dx=layer.x??0,dy=layer.y??0
  const x0=cull?Math.max(0,Math.floor((left-dx)/w)):0, x1=cull?Math.min(width,Math.ceil((left+vw-dx)/w)):width
  const y0=cull?Math.max(0,Math.floor((top-dy)/h)):0, y1=cull?Math.min(height,Math.ceil((top+vh-dy)/h)):height
  if (x1<=x0 || y1<=y0) return
  const stride=Math.ceil(width/32)
  rt.vm.spend((y1-y0)*Math.ceil((x1-x0)/32))
  for (let row=y0;row<y1;row++) {
    for (let start=x0&~31;start<x1;start+=32) {
      if (!chunks[row*stride+(start>>>5)]) continue
      for (let col=Math.max(x0,start);col<Math.min(x1,start+32);col++) {
        const raw=data[row*width+col], id=raw&INDEX
        if (!id) continue
        const u=x+id%cols*(w+hsep),v=y+Math.floor(id/cols)*(h+vsep)
        if (v+h>sprite.height) continue
        const rotated=!!(raw&ROTATE)
        const sx=(rotated?h:w)*(raw&MIRROR?-1:1), sy=(rotated?w:h)*(raw&FLIP?-1:1)
        rt.draw.quad(sprite.frames[0],dx+(col+.5)*w,dy+(row+.5)*h,sx,sy,sx/2,sy/2,rotated?-90:0,
          0xffffff,1,u/sprite.width,v/sprite.height,(u+w)/sprite.width,(v+h)/sprite.height)
      }
    }
  }
}
export function tileBuiltins(rt:GmlRuntime):Registry {
  function layer(id:Value) {
    const l=rt.layer(id)
    if (!l?.map) throw new Error('타일맵을 찾을 수 없습니다.')
    return l as Layer & {map:TileMap}
  }
  const cellX=(l:Layer,x:Value)=>Math.floor((num(x)-(l.x??0))/l.map!.source.width)
  const cellY=(l:Layer,y:Value)=>Math.floor((num(y)-(l.y??0))/l.map!.source.height)
  function access(set:boolean,pixel:boolean) {
    return (a:Value[])=>{
      const l=layer(a[0]), m=l.map, p=set?2:1
      const x=pixel?cellX(l,a[p]):int(a[p]),y=pixel?cellY(l,a[p+1]):int(a[p+1])
      if (x<0 || x>=m.width || y<0 || y>=m.height) return set?0:-1
      const index=y*m.width+x, prev=m.data[index]
      if (!set) return prev
      const raw=int(a[1])>>>0
      if (prev===raw) return 1
      // Copy on first write. A room restart must see the immutable disk version.
      if (!m.owned) l.map={...m,owned:true,data:m.data.slice(),chunks:m.chunks.slice()}
      l.map.data[index]=raw
      l.map.chunks[y*Math.ceil(m.width/32)+(x>>>5)]+=Number(!!(raw&INDEX))-Number(!!(prev&INDEX))
      return 1
    }
  }
  const flag=(mask:number)=>(a:Value[])=>((int(a[0])&~mask)|(truth(a[1])?mask:0))>>>0
  return {
    layer_tilemap_get_id:a=>{const l=rt.layer(a[0]);return l?.map?l.id:-1},
    draw_tilemap:a=>{
      const l=layer(a[0])
      drawMap(rt,{...l,x:num(a[1]),y:num(a[2])},l.map)
      return undefined
    },
    tilemap_get_width:a=>layer(a[0]).map.width,
    tilemap_get_height:a=>layer(a[0]).map.height,
    tilemap_get_tile_width:a=>layer(a[0]).map.source.width,
    tilemap_get_tile_height:a=>layer(a[0]).map.source.height,
    tilemap_get_tileset:a=>layer(a[0]).tileset,
    tilemap_get_cell_x_at_pixel:a=>cellX(layer(a[0]),a[1]),
    tilemap_get_cell_y_at_pixel:a=>cellY(layer(a[0]),a[2]??a[1]),
    tilemap_get:access(false,false), tilemap_get_at_pixel:access(false,true),
    tilemap_set:access(true,false), tilemap_set_at_pixel:access(true,true),
    tile_get_index:a=>int(a[0])&INDEX,
    tile_set_index:a=>((int(a[0])&~INDEX)|(int(a[1])&INDEX))>>>0,
    tile_get_mirror:a=>Number(!!(int(a[0])&MIRROR)), tile_set_mirror:flag(MIRROR),
    tile_get_flip:a=>Number(!!(int(a[0])&FLIP)), tile_set_flip:flag(FLIP),
    tile_get_rotate:a=>Number(!!(int(a[0])&ROTATE)), tile_set_rotate:flag(ROTATE),
    tile_get_empty:a=>Number(!(int(a[0])&INDEX)),
    tile_set_empty:a=>truth(a[1])?(int(a[0])&~INDEX)>>>0:int(a[0])>>>0,
  }
}
