import type { GmlProject, GmlShader } from '../types/gml'
import type { TimelineProject } from '../types/timeline'

export type StudioProject = TimelineProject & { mode: 'gml'; gml: GmlProject }

export function newShader(name: string): GmlShader {
  return {
    name,
    vertex: `attribute vec3 in_Position;
attribute vec4 in_Colour;
attribute vec2 in_TextureCoord;
varying vec2 v_vTexcoord;
varying vec4 v_vColour;

void main() {
    gl_Position = gm_Matrices[MATRIX_WORLD_VIEW_PROJECTION] * vec4(in_Position, 1.0);
    v_vTexcoord = in_TextureCoord;
    v_vColour = in_Colour;
}`,
    fragment: `varying vec2 v_vTexcoord;
varying vec4 v_vColour;
uniform float u_time;

void main() {
    vec4 col = v_vColour * texture2D(gm_BaseTexture, v_vTexcoord);
    col.rgb = mix(col.rgb, col.gbr, 0.5 + 0.5 * sin(u_time));
    gl_FragColor = col;
}`,
  }
}
