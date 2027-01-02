import { clamp, int, num, type Value } from './values.ts'
import type { Registry } from './builtins.ts'
import type { GmlRuntime } from './runtime.ts'
import { sliceBuffer } from './modelBuffers.ts'
import { liveHandles } from './roomResources.ts'
import { gmvbLayout, meshLayout, type MeshLayout, type VertexField } from '../render/meshLayout.ts'

interface VertexBuffer {
  bytes?:Uint8Array
  building?:DataView
  cursor:number
  frozen?:boolean
  layout:MeshLayout
  field:number
}
const maxBytes=64*1024*1024
const uvFirstLayout=meshLayout([gmvbLayout.attributes[0],gmvbLayout.attributes[1],
  gmvbLayout.attributes[3],gmvbLayout.attributes[2]])

// Freeze and submit retain the same immutable bytes until delete or rebuild.
export function vertexBuiltins(rt:GmlRuntime,submit:(data:Uint8Array,texture:Value,layout:MeshLayout,primitive:number)=>void,release:(data:Uint8Array)=>void):Registry {
  const buffers=new Map<number,VertexBuffer>()
  let serial=rt.assets.streamed?liveHandles.vertex:0,allocated=0,format:VertexField[]|undefined
  const formats = [gmvbLayout,uvFirstLayout]
  const key=(layout:MeshLayout)=>layout.attributes.map(a=>a.semantic+':'+a.components+(a.packed?'b':'f')).join(',')
  const ids=new Map(formats.map((layout,index)=>[key(layout),index+1]))
  const add=(semantic:VertexField['semantic'],components:number,packed=false)=>{
    if (!format || format.length>=16) throw new Error('정점 형식 선언을 확인하세요.')
    format.push({semantic,components,packed})
    return undefined
  }
  const layoutOf=(id:Value)=>{
    const layout=formats[int(id)-1]
    if (!layout) throw new Error('등록된 정점 형식이 필요합니다.')
    return layout
  }
  // Normalize position/normal/UV/colour to the GPU's GMVB ordering once.
  const normalize=(bytes:Uint8Array)=>{
    const stride=gmvbLayout.stride
    const words=new Uint32Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/4)
    rt.vm.spend(bytes.length/stride)
    for (let i=6;i<words.length;i+=stride/4) {
      const colour=words[i+2]
      words[i+2]=words[i+1]
      words[i+1]=words[i]
      words[i]=colour
    }
  }
  const create=(bytes?:Uint8Array,layout=gmvbLayout)=>{
    const size=bytes?.length??0
    if (buffers.size>=4096 || allocated+size>maxBytes) throw new Error('정점 버퍼 한도를 초과했습니다.')
    // A submesh need not start on an aligned offset. Copy just its range so
    // a retained model never pins the entire room input buffer.
    rt.vm.spend(Math.ceil(size/128))
    const copy=bytes && new Uint8Array(bytes)
    if (layout===uvFirstLayout && copy) { normalize(copy);layout=gmvbLayout }
    buffers.set(++serial,{bytes:copy,cursor:0,field:0,layout})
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
    b.field=0
  }
  rt.releaseVertices = keep => {
    for (const [id, b] of buffers) {
      if (keep.has(id)) continue
      clear(b)
      buffers.delete(id)
    }
  }
  const write=(n:number,packed=false,semantic?:VertexField['semantic'])=>(a:Value[])=>{
    const b=get(a[0])
    // Some generators share one declaration across writers with a different
    // order. In particular, position and normal are both float3. Distinguish
    // them by the first vertex's typed writes, never by their numeric values.
    if (b.cursor<b.layout.stride) {
      const fields=b.layout.attributes
      const here=fields[b.field], next=fields[b.field+1]
      if (n===3 && semantic && next?.semantic===semantic && here.components===3 &&
          (here.semantic==='normal' || here.semantic==='position')) {
        const reordered=fields.slice()
        reordered[b.field]=next
        reordered[b.field+1]=here
        b.layout=meshLayout(reordered)
      } else if (here.semantic==='texcoord' && next?.semantic==='colour' && packed ||
          here.semantic==='colour' && next?.semantic==='texcoord' && n===2) {
        if (b.layout===uvFirstLayout) b.layout=gmvbLayout
        else if (b.layout===gmvbLayout) b.layout=uvFirstLayout
        else {
          const reordered=fields.slice()
          reordered[b.field]=next
          reordered[b.field+1]=here
          b.layout=meshLayout(reordered)
        }
      }
    }
    const field=b.layout.attributes[b.field]
    if (!b.building || field.components!==n || !!field.packed!==packed)
      throw new Error('정점 데이터 작성 순서를 확인하세요.')
    const size=b.building.byteLength
    if (b.cursor===size) {
      if (allocated+size>maxBytes) throw new Error('정점 버퍼 용량을 초과했습니다.')
      rt.vm.spend(Math.ceil(size/128))
      const next=new Uint8Array(size*2)
      next.set(new Uint8Array(b.building.buffer))
      allocated+=size
      b.building=new DataView(next.buffer)
    }
    if (packed) {
      const colour=int(a[1])&0xffffff,alpha=Math.round(clamp(num(a[2]),0,1)*255)
      b.building.setUint32(b.cursor,colour|(alpha<<24),true)
      b.cursor+=4
    } else for (let i=1;i<=n;i++) {
      const f=Math.fround(num(a[i]))
      if (!Number.isFinite(f)) throw new Error('정점 값이 유효하지 않습니다.')
      b.building.setFloat32(b.cursor,f,true)
      b.cursor+=4
    }
    b.field=(b.field+1)%b.layout.attributes.length
    return undefined
  }
  const colour=write(4,true)
  const fromBuffer=(a:Value[])=>{
    const layout=layoutOf(a[1])
    const src=rt.state.data.buffer(a[0]),pos=int(a[2]??0),n=a[3]===undefined?(src.bytes.length-pos)/layout.stride:int(a[3])
    if (!Number.isSafeInteger(n) || n<0) throw new Error('정점 개수를 확인하세요.')
    return create(sliceBuffer(src,pos,n*layout.stride),layout)
  }
  return {
    vertex_format_begin:()=>{format=[];return undefined},
    vertex_format_add_position:()=>add('position',2),
    vertex_format_add_position_3d:()=>add('position',3),
    vertex_format_add_normal:()=>add('normal',3),
    vertex_format_add_colour:()=>add('colour',4,true),vertex_format_add_color:()=>add('colour',4,true),
    vertex_format_add_texcoord:()=>add('texcoord',2),
    vertex_format_add_custom:a=>{
      const type=int(a[0]),usage=int(a[1])
      if (type<1 || type>5) throw new Error('지원하지 않는 정점 속성입니다.')
      const semantic=(['custom','position','colour','normal','texcoord'] as const)[usage]??'custom'
      return add(semantic,Math.min(4,type),type===5)
    },
    vertex_format_end:()=>{
      if (!format?.length) throw new Error('정점 형식이 완성되지 않았습니다.')
      const layout=meshLayout(format),signature=key(layout)
      format=undefined
      if (!ids.has(signature)) {
        if (formats.length>=256) throw new Error('정점 형식 한도를 초과했습니다.')
        ids.set(signature,formats.push(layout))
      }
      return ids.get(signature)
    },
    // Layouts are interned and have no GPU resources of their own.
    vertex_format_delete:a=>{ layoutOf(a[0]);return undefined },
    vertex_create_buffer_from_buffer:fromBuffer,
    vertex_create_buffer_from_buffer_ext:fromBuffer,
    vertex_create_buffer:()=>create(),
    vertex_begin:a=>{
      const b=get(a[0])
      const layout=layoutOf(a[1])
      // A persistent controller can rebuild its geometry at Room Start.
      // Retire the old GPU allocation, keeping queued draws immutable.
      b.frozen=false
      clear(b)
      b.layout=layout
      const capacity=48*layout.stride
      if (allocated+capacity>maxBytes) throw new Error('정점 버퍼 용량을 초과했습니다.')
      b.building=new DataView(new ArrayBuffer(capacity))
      allocated+=capacity
      return undefined
    },
    vertex_position_3d:write(3,false,'position'),vertex_position:write(2),vertex_normal:write(3,false,'normal'),
    vertex_colour:colour,vertex_color:colour,vertex_texcoord:write(2),
    vertex_argb:a=>colour([a[0],int(a[1])&0xffffff,(int(a[1])>>>24)/255]),
    vertex_float1:write(1),vertex_float2:write(2),vertex_float3:write(3),vertex_float4:write(4),
    vertex_end:a=>{
      const b=get(a[0])
      if (!b.building || b.cursor%b.layout.stride) throw new Error('정점 데이터를 완성하세요.')
      b.bytes=new Uint8Array(b.building.buffer.slice(0,b.cursor))
      if (b.layout===uvFirstLayout) { normalize(b.bytes); b.layout=gmvbLayout }
      allocated-=b.building.byteLength-b.cursor
      b.building=undefined
      return undefined
    },
    vertex_get_number:a=>{const b=get(a[0]);return (b.bytes?.length??0)/b.layout.stride},
    vertex_get_buffer_size:a=>get(a[0]).bytes?.length??0,
    vertex_freeze:a=>{get(a[0]).frozen=true;return undefined},
    vertex_delete_buffer:a=>{
      clear(get(a[0]))
      buffers.delete(int(a[0]))
      return undefined
    },
    vertex_submit:a=>{
      const {bytes,layout,frozen}=get(a[0]),primitive=int(a[1])
      if (!bytes || primitive<1 || primitive>6) throw new Error('정점 버퍼 또는 프리미티브를 확인하세요.')
      if (bytes.length && rt.draw.active) {
        // Frozen meshes are uploaded once, then reused via drawArrays.
        rt.vm.spend(32+Math.ceil(bytes.length/(layout.stride*(frozen?64:8))))
        submit(bytes,a[2],layout,primitive)
      }
      return undefined
    },
  }
}
