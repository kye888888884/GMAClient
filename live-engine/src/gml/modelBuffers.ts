import type { Registry } from './builtins.ts'
import type { GmlVM } from './vm.ts'
import { checkedText, GmlFault, int, MAX_TEXT, str, type Value } from './values.ts'

// Computed names sometimes become known only inside Create or Step. This
// host fault, unlike a GML throw, cannot be caught in an object's script.
export class ModelRequired extends GmlFault {
  readonly model:string
  constructor(name:string) {
    super({path:'datafiles/gma_3d/'+name+'.gmvb',text:''},0,'동적 모델 요청의 재생 한도를 초과했습니다. 모델 이름을 속성이나 코드에 지정하세요.')
    this.model=name
  }
}

export const bufferConstants={working_directory:'',buffer_u8:1,buffer_u16:3,buffer_u32:5,
  buffer_f32:8,buffer_string:11,buffer_seek_start:0,buffer_seek_relative:1,buffer_seek_end:2}
export interface MemoryBuffer {
  bytes:Uint8Array
  alignment:number
  pos:number
  readonly?:boolean
}
export function sliceBuffer(b:MemoryBuffer,pos:number,length:number,write=false) {
  if (write && b.readonly) throw new Error('포함된 GMVB 버퍼는 읽기 전용입니다.')
  if (!Number.isSafeInteger(pos) || !Number.isSafeInteger(length) || pos<0 || length<0 || pos+length>b.bytes.length)
    throw new Error('버퍼 범위를 벗어났습니다.')
  return b.bytes.subarray(pos,pos+length)
}
// GameMaker's binary reader uses little endian. The host resolves registered
// IncludedFiles at the room barrier. No filesystem or URL is exposed here.
export function bufferBuiltins(vm:GmlVM, get:(id:Value)=>MemoryBuffer, load:(path:string)=>number):Registry {
  const format=bufferConstants
  const read=(b:MemoryBuffer,type:number,pos?:number)=>{
    const start=pos??(Math.ceil(b.pos/b.alignment)*b.alignment)
    let size=0, value:Value
    if (type===format.buffer_string) {
      const block=sliceBuffer(b,start,Math.min(MAX_TEXT+1,b.bytes.length-start))
      const end=block.indexOf(0)
      if (end<0) throw new Error('버퍼 문자열 끝을 찾을 수 없습니다.')
      size=end+1
      vm.spend(size)
      value=checkedText(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(block.subarray(0,end)))
    } else {
      if (type===format.buffer_u8) size=1
      else if (type===format.buffer_u16) size=2
      else if (type===format.buffer_u32 || type===format.buffer_f32) size=4
      else throw new Error('지원하지 않는 버퍼 데이터 형식입니다.')
      const bytes=sliceBuffer(b,start,size),view=new DataView(bytes.buffer,bytes.byteOffset,size)
      value=size===1?bytes[0]:size===2?view.getUint16(0,true):type===format.buffer_f32?view.getFloat32(0,true):view.getUint32(0,true)
    }
    if (pos===undefined) b.pos=start+size
    return value
  }
  return {
    string_byte_length:a=>{
      const text=str(a[0])
      vm.spend(text.length)
      return new TextEncoder().encode(text).length
    },
    buffer_load:a=>load(str(a[0])),
    buffer_tell:a=>get(a[0]).pos,
    buffer_read:a=>read(get(a[0]),int(a[1])),
    buffer_peek:a=>read(get(a[0]),int(a[2]),int(a[1])),
    buffer_seek:a=>{
      const b=get(a[0]), base=int(a[1])
      const pos=(base===0?0:base===1?b.pos:base===2?b.bytes.length:NaN)+int(a[2])
      sliceBuffer(b,pos,0)
      b.pos=pos
      return undefined
    },
    buffer_copy:a=>{
      const n=int(a[2])
      const src=sliceBuffer(get(a[0]),int(a[1]),n)
      vm.spend(Math.ceil(n/32))
      sliceBuffer(get(a[3]),int(a[4]),n,true).set(src)
      return undefined
    },
    buffer_poke:a=>{
      if (int(a[2])!==format.buffer_u8) throw new Error('buffer_poke는 buffer_u8만 지원합니다.')
      sliceBuffer(get(a[0]),int(a[1]),1,true)[0]=int(a[3])
      return undefined
    },
  }
}
