import type { GmlRuntime } from './runtime.ts'
import type { Registry } from './builtins.ts'
import { array, clamp, int, num, Struct, truth, type Value } from './values.ts'
import type { GpuOptions, RenderSink, Texture } from '../render/drawing.ts'
import { build, identity4, lookAt, multiply, orthographic, perspective, projection2d, view2d, type CameraMatrices, type MeshState } from '../render/matrices.ts'
import { vertexBuiltins } from './vertices.ts'
import type { MeshLayout } from '../render/meshLayout.ts'

export const graphicsConstants={matrix_world:0,matrix_view:1,matrix_projection:2,
  vertex_type_float1:1,vertex_type_float2:2,vertex_type_float3:3,vertex_type_float4:4,
  vertex_type_colour:5,vertex_type_color:5,vertex_usage_position:1,vertex_usage_colour:2,
  vertex_usage_color:2,vertex_usage_normal:3,vertex_usage_texcoord:4,
  cull_noculling:0,cull_clockwise:1,cull_counterclockwise:2}

function matrix(value:Value) {
  const a=array(value)
  if (a.length!==16 || !a.every(Number.isFinite)) throw new Error('16개의 유한한 값으로 구성된 행렬이 필요합니다.')
  return a.slice() as number[]
}
function nine(a:Value[]):[number,number,number,number,number,number,number,number,number] {
  return [num(a[0]),num(a[1]),num(a[2]),num(a[3]),num(a[4]),num(a[5]),num(a[6]),num(a[7]),num(a[8])]
}
export function graphicsBuiltins(rt:GmlRuntime,sink:RenderSink|undefined,texture:(id:Value)=>Texture):Registry {
  const p=rt.draw.pipeline
  const cameras=new Map<number,CameraMatrices>([[0,{}]])
  const state:Omit<MeshState,'world'>={test:false,write:false,cull:0,repeat:false}
  const stack:{test:boolean;write:boolean;cull:number;blend:number;smooth:boolean;gpu?:GpuOptions;fog:number[]}[]=[]
  const gpu=(patch:GpuOptions)=>{
    p.gpu={...p.gpu,...patch}
    p.version++
    return undefined
  }
  const mask=(a:Value[])=>gpu({mask:(Array.isArray(a[0])?a[0]:a).slice(0,4).map(truth)})
  let serial=0
  const camera=(id:Value)=>{
    if (int(id)>=10000 && rt.room.viewSlots?.[int(id)-10000] && !cameras.has(int(id))) cameras.set(int(id),{})
    const result=cameras.get(int(id))
    if (!result) throw new Error('존재하지 않는 카메라입니다.')
    return result
  }
  const view=(cam?:CameraMatrices)=>cam?.view?.slice()??view2d(p.view)
  const proj=(cam?:CameraMatrices)=>cam?.projection?.slice()??projection2d(p.view)
  const setCamera=(key:'view'|'projection')=>(a:Value[])=>{
    const cam=camera(a[0]),m=matrix(a[1])
    const base=key==='view'?view():proj()
    cam[key]=a[0]===0 && m.every((v,i)=>v===base[i]) ? undefined : m
    return undefined
  }
  const submit=(data:Uint8Array,id:Value,layout:MeshLayout,primitive:number)=>{
    const t=id===-1?null:texture(id)
    if (t===p.target) throw new Error('활성 서피스를 3D 텍스처로 읽을 수 없습니다.')
    if (!sink?.mesh) throw new Error('3D 모델을 표시하려면 WebGL 2가 필요합니다.')
    // Matrix arrays are immutable after binding. Delayed image loads can
    // retain the draw state even when GML restores it in a finally block.
    sink.mesh(t,data,p,{...state,...p.camera,world:p.world??identity4,layout,primitive})
  }
  return {
    ...vertexBuiltins(rt,submit,data=>sink?.releaseMesh?.(data)),
    matrix_build_identity:()=>identity4.slice(),
    matrix_build:a=>build(...nine(a)),
    matrix_build_lookat:a=>lookAt(...nine(a)),
    matrix_build_projection_perspective_fov:a=>perspective(num(a[0]),num(a[1]),num(a[2]),num(a[3])),
    matrix_build_projection_ortho:a=>orthographic(num(a[0]),num(a[1]),num(a[2]),num(a[3])),
    matrix_multiply:a=>multiply(matrix(a[0]),matrix(a[1])),
    matrix_transform_vertex:a=>{
      const m=matrix(a[0]),x=num(a[1]),y=num(a[2]),z=num(a[3]),w=a[4]===undefined?1:num(a[4])
      return [0,1,2].map(i=>m[i]*x+m[i+4]*y+m[i+8]*z+m[i+12]*w)
    },
    matrix_get:a=>{
      switch (a[0]) {
        case 0:return (p.world??identity4).slice()
        case 1:return view(p.camera)
        case 2:return proj(p.camera)
        default:throw new Error('행렬 종류를 확인하세요.')
      }
    },
    matrix_set:a=>{
      const m=matrix(a[1])
      switch (a[0]) {
        case 0:p.world=m.every((v,i)=>v===identity4[i])?undefined:m;break
        case 1:p.camera={...p.camera,view:m};break
        case 2:p.camera={...p.camera,projection:m};break
        default:throw new Error('행렬 종류를 확인하세요.')
      }
      return undefined
    },
    camera_create:()=>{
      if (cameras.size>=256) throw new Error('카메라 개수 한도를 초과했습니다.')
      cameras.set(++serial,{})
      return serial
    },
    camera_destroy:a=>{if (int(a[0])>0) cameras.delete(int(a[0]));return undefined},
    camera_get_view_mat:a=>view(camera(a[0])),camera_get_proj_mat:a=>proj(camera(a[0])),
    camera_set_view_mat:setCamera('view'),camera_set_proj_mat:setCamera('projection'),
    camera_apply:a=>{p.camera={...camera(a[0])};return undefined},
    camera_set_default:a=>{cameras.set(0,camera(a[0]));p.camera=undefined;return undefined},
    gpu_get_ztestenable:()=>Number(state.test),
    gpu_set_ztestenable:a=>{state.test=truth(a[0]);return undefined},
    gpu_get_zwriteenable:()=>Number(state.write),
    gpu_set_zwriteenable:a=>{state.write=truth(a[0]);return undefined},
    gpu_get_cullmode:()=>state.cull,
    gpu_set_cullmode:a=>{
      const mode=int(a[0])
      if (![0,1,2].includes(mode)) throw new Error('컬링 모드를 확인하세요.')
      state.cull=mode
      return undefined
    },
    gpu_get_tex_repeat:()=>Number(state.repeat),
    gpu_set_tex_repeat:a=>gpu({repeat:state.repeat=truth(a[0])}),
    gpu_set_tex_mip_enable:a=>gpu({mip:int(a[0])}),gpu_get_tex_mip_enable:()=>p.gpu?.mip??0,
    gpu_set_blendenable:a=>gpu({blendEnabled:truth(a[0])}),
    gpu_get_blendenable:()=>+(p.gpu?.blendEnabled!==false),
    gpu_set_colourwriteenable:mask,gpu_set_colorwriteenable:mask,
    gpu_get_colourwriteenable:()=>(p.gpu?.mask??[true,true,true,true]).map(Number),
    gpu_set_alphatestenable:a=>gpu({alphaTest:truth(a[0])}),
    gpu_get_alphatestenable:()=>Number(!!p.gpu?.alphaTest),
    gpu_set_alphatestref:a=>gpu({alphaRef:clamp(int(a[0]),0,255)}),
    gpu_get_alphatestref:()=>p.gpu?.alphaRef??0,
    gpu_set_blendmode_ext_sepalpha:a=>{
      p.blend=1000+int(a[0])*32+int(a[1])
      return gpu({alphaBlend:int(a[2])*32+int(a[3])})
    },
    gpu_get_scissor:()=>{
      const rect=new Struct()
      const [x,y,w,h]=p.gpu?.scissor??[0,0,rt.state.outputWidth,rt.state.outputHeight]
      Object.assign(rect.fields,{x,y,w,h})
      return rect
    },
    gpu_set_scissor:a=>{
      const rect=a[0] instanceof Struct?a[0].fields:undefined
      const [x,y,w,h]=(rect?[rect.x,rect.y,rect.w,rect.h]:a).map(int)
      return gpu({scissor:x===0 && y===0 && w===rt.state.outputWidth && h===rt.state.outputHeight
        ? undefined : [x,y,Math.max(0,w),Math.max(0,h)]})
    },
    gpu_push_state:()=>{
      if (stack.length>=128) throw new Error('GPU 상태 스택 한도를 초과했습니다.')
      stack.push({test:state.test,write:state.write,cull:state.cull,blend:p.blend,smooth:p.smooth,gpu:p.gpu,fog:rt.draw.state.fog})
      return undefined
    },
    gpu_pop_state:()=>{
      const saved=stack.pop()
      if (!saved) throw new Error('복원할 GPU 상태가 없습니다.')
      state.test=saved.test;state.write=saved.write;state.cull=saved.cull;state.repeat=!!saved.gpu?.repeat
      p.gpu=saved.gpu;p.blend=saved.blend;p.smooth=saved.smooth;p.version++
      rt.draw.state.fog=saved.fog
      return undefined
    },
    layer_force_draw_depth:a=>gpu({depth:truth(a[0])?num(a[1]):undefined}),
    draw_clear_depth:a=>{
      if (rt.draw.active) sink?.clearDepth?.(p.target,num(a[0]))
      return undefined
    },
  }
}
