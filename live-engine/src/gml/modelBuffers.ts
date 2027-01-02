import type { Registry } from './builtins.ts'
import type { GmlVM } from './vm.ts'
import { checkedText, GmlFault, int, MAX_TEXT, num, str, truth, type Value } from './values.ts'

// Computed names sometimes become known only inside Create or Step. This
// host fault, unlike a GML throw, cannot be caught in an object's script.
export class ModelRequired extends GmlFault {
  readonly model:string
  constructor(name:string) {
    super({path:'datafiles/'+(name.includes('/')?name:'gma_3d/'+name+'.gmvb'),text:''},0,'동적 모델 요청의 재생 한도를 초과했습니다. 모델 이름을 속성이나 코드에 지정하세요.')
    this.model=name
  }
}

export const bufferConstants={working_directory:'',program_directory:'',buffer_u8:1,buffer_s8:2,buffer_u16:3,
  buffer_s16:4,buffer_u32:5,buffer_s32:6,buffer_f32:8,buffer_f64:9,buffer_bool:10,buffer_string:11,
  buffer_u64:12,buffer_text:13,buffer_seek_start:0,buffer_seek_relative:1,buffer_seek_end:2}
export interface MemoryBuffer {
  bytes:Uint8Array
  alignment:number
  pos:number
  readonly?:boolean
  grow?:boolean
}
export function sliceBuffer(b:MemoryBuffer,pos:number,length:number,write=false) {
  if (write && b.readonly) throw new Error('포함된 모델 버퍼는 읽기 전용입니다.')
  if (!Number.isSafeInteger(pos) || !Number.isSafeInteger(length) || pos<0 || length<0 || pos+length>b.bytes.length)
    throw new Error('버퍼 범위를 벗어났습니다.')
  return b.bytes.subarray(pos,pos+length)
}
// GameMaker's binary reader uses little endian. The host resolves registered
// IncludedFiles at the room barrier. No filesystem or URL is exposed here.
export function bufferBuiltins(vm:GmlVM, get:(id:Value)=>MemoryBuffer, load:(path:string)=>number,
  checkSize:(size:number,b:MemoryBuffer)=>void,source:(path:string)=>Uint8Array|undefined,
  complete:(status:number,size:number)=>number):Registry {
  const f=bufferConstants
  const resize=(b:MemoryBuffer,size:number)=>{
    if (b.readonly) throw new Error('포함된 모델 버퍼는 읽기 전용입니다.')
    checkSize(size,b)
    const bytes=new Uint8Array(size)
    bytes.set(b.bytes.subarray(0,size))
    b.bytes=bytes
    b.pos=Math.min(b.pos,size)
  }
  const writable=(b:MemoryBuffer,start:number,n:number)=>{
    const end=start+n
    if (b.grow && end>b.bytes.length) resize(b,Math.max(end,Math.min(16*1024*1024,2*b.bytes.length)))
    return sliceBuffer(b,start,n,true)
  }
  const sizes=[0,1,1,2,2,4,4,0,4,8,1,0,8]
  const access=(b:MemoryBuffer,type:number,pos?:number,write=false,input?:Value)=>{
    const start=pos??(Math.ceil(b.pos/b.alignment)*b.alignment)
    let size=sizes[type], value:Value
    if (type===f.buffer_string || type===f.buffer_text) {
      const terminated=type===f.buffer_string
      if (write) {
        const bytes=new TextEncoder().encode(checkedText(str(input)))
        size=bytes.length+Number(terminated)
        vm.spend(size)
        const target=writable(b,start,size)
        target.set(bytes)
        if (terminated) target[bytes.length]=0
      } else {
        const block=sliceBuffer(b,start,Math.min(4*MAX_TEXT+1,b.bytes.length-start))
        const end=terminated?block.indexOf(0):block.length
        if (end<0) throw new Error('버퍼 문자열 끝을 찾을 수 없습니다.')
        size=end+Number(terminated)
        vm.spend(size)
        value=checkedText(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(block.subarray(0,end)))
      }
    } else {
      if (!size) throw new Error('지원하지 않는 버퍼 데이터 형식입니다.')
      const bytes=write?writable(b,start,size):sliceBuffer(b,start,size)
      const v=new DataView(bytes.buffer,bytes.byteOffset,size)
      switch (type) {
        case f.buffer_u8: if (write) v.setUint8(0,int(input)); else value=v.getUint8(0); break
        case f.buffer_s8: if (write) v.setInt8(0,int(input)); else value=v.getInt8(0); break
        case f.buffer_u16: if (write) v.setUint16(0,int(input),true); else value=v.getUint16(0,true); break
        case f.buffer_s16: if (write) v.setInt16(0,int(input),true); else value=v.getInt16(0,true); break
        case f.buffer_u32: if (write) v.setUint32(0,int(input),true); else value=v.getUint32(0,true); break
        case f.buffer_s32: if (write) v.setInt32(0,int(input),true); else value=v.getInt32(0,true); break
        case f.buffer_f32: if (write) v.setFloat32(0,num(input),true); else value=v.getFloat32(0,true); break
        case f.buffer_f64: if (write) v.setFloat64(0,num(input),true); else value=v.getFloat64(0,true); break
        case f.buffer_bool: if (write) v.setUint8(0,+truth(input)); else value=+(v.getUint8(0)!==0); break
        case f.buffer_u64: if (write) v.setBigUint64(0,BigInt(int(input)),true); else value=Number(v.getBigUint64(0,true)); break
      }
    }
    if (pos===undefined) b.pos=start+size
    return write?0:value
  }
  return {
    string_byte_length:a=>{
      const text=str(a[0])
      vm.spend(text.length)
      return new TextEncoder().encode(text).length
    },
    buffer_load:a=>load(str(a[0])),
    buffer_load_async:a=>{
      const b=get(a[0]),bytes=source(str(a[1])),start=int(a[2]),length=int(a[3])
      if (!bytes || start<0 || length< -1) return complete(0,0)
      const size=length===-1?bytes.length:Math.min(length,bytes.length)
      if (!b.grow && start+size>b.bytes.length) return complete(0,0)
      vm.spend(Math.ceil(size/32))
      writable(b,start,size).set(bytes.subarray(0,size))
      return complete(1,size)
    },
    buffer_resize:a=>{ resize(get(a[0]),int(a[1]));return undefined },
    buffer_write:a=>access(get(a[0]),int(a[1]),undefined,true,a[2]),
    buffer_tell:a=>get(a[0]).pos,
    buffer_read:a=>access(get(a[0]),int(a[1])),
    buffer_peek:a=>access(get(a[0]),int(a[2]),int(a[1])),
    buffer_seek:a=>{
      const b=get(a[0]), base=int(a[1])
      const pos=(base===0?0:base===1?b.pos:base===2?b.bytes.length:NaN)+int(a[2])
      if (b.grow && pos>b.bytes.length) resize(b,pos)
      sliceBuffer(b,pos,0)
      b.pos=pos
      return undefined
    },
    buffer_copy:a=>{
      const n=int(a[2])
      const src=sliceBuffer(get(a[0]),int(a[1]),n)
      vm.spend(Math.ceil(n/32))
      writable(get(a[3]),int(a[4]),n).set(src)
      return undefined
    },
    buffer_poke:a=>{ access(get(a[0]),int(a[2]),int(a[1]),true,a[3]);return undefined },
  }
}
