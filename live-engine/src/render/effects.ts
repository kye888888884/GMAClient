import type { RoomLayer } from '../gml/resources.ts'
import { clamp } from '../gml/values.ts'

export interface RoomEffect { mode:number; params:number[] }

// YY vector components are separate properties with the same name. Keep
// their order and never coerce the list to a name -> scalar dictionary.
export function roomEffect(layer:RoomLayer):RoomEffect|undefined {
  const param=(name:string,fallback:number,index=0)=>{
    const value=Number(layer.properties?.filter(p=>p.name===name)[index]?.value)
    return Number.isFinite(value)?value:fallback
  }
  switch (layer.effectType) {
    case '_filter_tintfilter': {
      const c=param('g_TintCol',0xffffffff)
      return {mode:0,params:[(c&255)/255,(c>>>8&255)/255,(c>>>16&255)/255,(c>>>24)/255]}
    }
    case '_filter_greyscale': return {mode:1,params:[clamp(param('g_Intensity',1),0,1),0,0,0]}
    case '_filter_pixelate': return {mode:2,params:[Math.max(1,param('g_CellSize',16)),0,0,0]}
    case '_filter_vignette': {
      const inner=Math.max(0,param('g_VignetteEdges',.5))
      const outer=Math.max(inner+.001,param('g_VignetteEdges',1.2,1))
      return {mode:3,params:[inner,outer,clamp(param('g_VignetteSharpness',2),.001,32),0]}
    }
  }
}

export const filterFragment = `
varying vec2 v_vTexcoord;
uniform vec4 u_params;
uniform vec2 u_size;
uniform float u_mode;
void main() {
    vec2 uv = v_vTexcoord;
    if (u_mode == 2.) {
        vec2 cells = max(vec2(1.),floor(u_size / u_params.x + .5));
        uv = (floor(uv*cells)+.5) / cells;
    }
    vec4 c = texture2D(gm_BaseTexture,uv);
    if (u_mode == 0.) c.rgb *= mix(vec3(1.),u_params.rgb,u_params.a);
    if (u_mode == 1.) c.rgb = mix(c.rgb,vec3(dot(c.rgb,vec3(.2126,.7152,.0722))),u_params.x);
    if (u_mode == 3.) {
        float radius = length(uv*2.-1.);
        c.rgb *= 1.-pow(clamp((radius-u_params.x)/(u_params.y-u_params.x),0.,1.),u_params.z);
    }
    gl_FragColor = c;
}`
