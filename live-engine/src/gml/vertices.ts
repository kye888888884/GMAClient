import { clamp, int, num, type Value } from './values.ts'
import type { Registry } from './builtins.ts'
import type { GmlRuntime } from './runtime.ts'
import { sliceBuffer } from './modelBuffers.ts'

interface VertexBuffer {
  bytes?:Uint8Array
  building?:DataView
  cursor:number
  frozen?:boolean
}
const stride=36
const maxBytes=64*1024*1024
const layout=['position_3d','normal','colour','texcoord']

// Exactly the interleaved format emitted by GMVB v1 and GmaMeshBuilder.
// Freeze and submit retain the same immutable bytes until delete or rebuild.
export function vertexBuiltins(rt:GmlRuntime,submit:(data:Uint8Array,texture:Value)=>void,release:(data:Uint8Array)=>void):Registry {
  const buffers=new Map<number,VertexBuffer>()
  let serial=0,allocated=0,format=-1
  const add=(name:string)=>{
    if (layout[format]!==name) throw new Error('정점 형식은 position_3d, normal, colour, texcoord 순서만 지원합니다.')
    format++
    return undefined
  }
  const validate=(id:Value)=>{
    if (id!==1) throw new Error('GMVB 정점 형식이 필요합니다.')
  }
  const create=(bytes?:Uint8Array)=>{
    const size=bytes?.length??0
    if (buffers.size>=4096 || allocated+size>maxBytes) throw new Error('정점 버퍼 한도를 초과했습니다.')
    // A submesh need not start on an aligned offset. Copy just its range so
    // a retained model never pins the entire room input buffer.
    rt.vm.spend(Math.ceil(size/128))
    buffers.set(++serial,{bytes:bytes?.slice(),cursor:0})
    allocated+=size
    return serial
  }
  const get=(id:Value)=>{
    const b=buffers.get(int(id))
    if (!b) throw new Error('유효하지 않은 정점 버퍼입니다.')
    return b
  }
  const clear=(b:VertexBuffer)=>{
    allocated-=b.building?.byteLength??b.bytes?.length??0
    if (b.bytes) release(b.bytes)
    b.bytes=b.building=undefined
    b.cursor=0
  }
  const write=(offset:number,n:number)=>(a:Value[])=>{
    const b=get(a[0])
    if (!b.building || b.cursor%stride!==offset) throw new Error('정점 데이터 작성 순서를 확인하세요.')
    const size=b.building.byteLength
    if (b.cursor===size) {
      if (allocated+size>maxBytes) throw new Error('정점 버퍼 용량을 초과했습니다.')
      rt.vm.spend(Math.ceil(size/128))
      const next=new Uint8Array(size*2)
      next.set(new Uint8Array(b.building.buffer))
      allocated+=size
      b.building=new DataView(next.buffer)
    }
    if (offset===24) {
      const colour=int(a[1])&0xffffff,alpha=Math.round(clamp(num(a[2]),0,1)*255)
      b.building.setUint32(b.cursor,colour|(alpha<<24),true)
      b.cursor+=4
    } else for (let i=1;i<=n;i++) {
      const f=Math.fround(num(a[i]))
      if (!Number.isFinite(f)) throw new Error('정점 값이 유효하지 않습니다.')
      b.building.setFloat32(b.cursor,f,true)
      b.cursor+=4
    }
    return undefined
  }
  const colour=write(24,1)
  return {
    vertex_format_begin:()=>{format=0;return undefined},
    vertex_format_add_position_3d:()=>add('position_3d'),
    vertex_format_add_normal:()=>add('normal'),
    vertex_format_add_colour:()=>add('colour'),vertex_format_add_color:()=>add('colour'),
    vertex_format_add_texcoord:()=>add('texcoord'),
    vertex_format_end:()=>{
      if (format!==layout.length) throw new Error('GMVB 정점 형식이 완성되지 않았습니다.')
      format=-1
      return 1
    },
    vertex_create_buffer_from_buffer_ext:a=>{
      validate(a[1])
      const src=rt.state.data.buffer(a[0]),pos=int(a[2]),n=int(a[3])
      if (n<=0 || n%3) throw new Error('삼각형 목록의 정점 개수를 확인하세요.')
      return create(sliceBuffer(src,pos,n*stride))
    },
    vertex_create_buffer:()=>create(),
    vertex_begin:a=>{
      const b=get(a[0])
      validate(a[1])
      if (b.frozen) throw new Error('고정한 정점 버퍼는 다시 작성할 수 없습니다.')
      clear(b)
      const capacity=48*stride
      if (allocated+capacity>maxBytes) throw new Error('정점 버퍼 용량을 초과했습니다.')
      b.building=new DataView(new ArrayBuffer(capacity))
      allocated+=capacity
      return undefined
    },
    vertex_position_3d:write(0,3),vertex_normal:write(12,3),
    vertex_colour:colour,vertex_color:colour,vertex_texcoord:write(28,2),
    vertex_end:a=>{
      const b=get(a[0])
      if (!b.building || b.cursor%stride) throw new Error('정점 데이터를 완성하세요.')
      b.bytes=new Uint8Array(b.building.buffer.slice(0,b.cursor))
      allocated-=b.building.byteLength-b.cursor
      b.building=undefined
      return undefined
    },
    vertex_get_number:a=>(get(a[0]).bytes?.length??0)/stride,
    vertex_get_buffer_size:a=>get(a[0]).bytes?.length??0,
    vertex_freeze:a=>{get(a[0]).frozen=true;return undefined},
    vertex_delete_buffer:a=>{
      clear(get(a[0]))
      buffers.delete(int(a[0]))
      return undefined
    },
    vertex_submit:a=>{
      const bytes=get(a[0]).bytes
      if (!bytes || bytes.length%(3*stride) || a[1]!==4) throw new Error('완성된 pr_trianglelist 버퍼가 필요합니다.')
      if (bytes.length && rt.draw.active) {
        rt.vm.spend(32+Math.ceil(bytes.length/(stride*8)))
        submit(bytes,a[2])
      }
      return undefined
    },
  }
}
