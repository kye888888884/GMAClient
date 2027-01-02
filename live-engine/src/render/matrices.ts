// GML exposes flat row-major arrays, multiplying a row vector on the
// left. The same memory reads as the transposed column matrix in GLSL.
export const identity4 = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]
export function multiply(a:number[],b:number[]) {
  const out=new Array<number>(16)
  for (let r=0;r<16;r+=4) for (let c=0;c<4;c++) {
    out[r+c]=a[r]*b[c]+a[r+1]*b[4+c]+a[r+2]*b[8+c]+a[r+3]*b[12+c]
  }
  return out
}
export function build(x:number,y:number,z:number,rx:number,ry:number,rz:number,sx:number,sy:number,sz:number) {
  // Y, X, Z, world-axis scale, translation. The v6 GMA script premultiplies
  // a separate scale matrix for local-axis scaling.
  const d=-Math.PI/180
  const cx=Math.cos(rx*d),ax=Math.sin(rx*d),cy=Math.cos(ry*d),ay=Math.sin(ry*d),cz=Math.cos(rz*d),az=Math.sin(rz*d)
  return [
    (cy*cz-ay*ax*az)*sx,(cy*az+ay*ax*cz)*sy,-ay*cx*sz,0,
    -cx*az*sx,cx*cz*sy,ax*sz,0,
    (ay*cz+cy*ax*az)*sx,(ay*az-cy*ax*cz)*sy,cy*cx*sz,0,
    x,y,z,1,
  ]
}
function unit(x:number,y:number,z:number) {
  const n=Math.hypot(x,y,z)
  if (!n || !Number.isFinite(n)) throw new Error('카메라 방향과 위쪽 벡터를 확인하세요.')
  return [x/n,y/n,z/n]
}
export function lookAt(x:number,y:number,z:number,tx:number,ty:number,tz:number,ux:number,uy:number,uz:number) {
  const [a,b,c]=unit(tx-x,ty-y,tz-z)
  const [i,j,k]=unit(uy*c-uz*b,uz*a-ux*c,ux*b-uy*a)
  const u=b*k-c*j,v=c*i-a*k,w=a*j-b*i
  return [i,u,a,0, j,v,b,0, k,w,c,0, -(x*i+y*j+z*k),-(x*u+y*v+z*w),-(x*a+y*b+z*c),1]
}
export function perspective(fov:number,aspect:number,near:number,far:number) {
  if (!(Math.abs(fov)>0 && Math.abs(fov)<180 && Number.isFinite(aspect) && aspect!==0 && near>0 && far>near)) throw new Error('카메라 투영 범위를 확인하세요.')
  // A paired negative FOV/aspect is used by legacy Y-down projects.
  // The presentation path already compensates for the framebuffer origin.
  if (fov<0 && aspect<0) { fov=-fov; aspect=-aspect }
  const s=1/Math.tan(fov*Math.PI/360)
  return [s/aspect,0,0,0, 0,s,0,0, 0,0,(far+near)/(far-near),1, 0,0,-2*near*far/(far-near),0]
}
export function orthographic(width:number,height:number,near:number,far:number) {
  if (!width || !height || !(far>near)) throw new Error('직교 투영 범위를 확인하세요.')
  return [2/width,0,0,0, 0,2/height,0,0, 0,0,2/(far-near),0, 0,0,-(far+near)/(far-near),1]
}
export interface CameraMatrices { view?:number[]; projection?:number[] }
export interface MeshState extends CameraMatrices {
  layout?:import('./meshLayout.ts').MeshLayout
  primitive?:number
  world:number[]; test:boolean; write:boolean; cull:number; repeat:boolean
}
export function view2d([x,y]:number[]) {
  return [1,0,0,0, 0,1,0,0, 0,0,1,0, -x,-y,0,1]
}
export function projection2d([,,w,h]:number[]) {
  return [2/w,0,0,0, 0,-2/h,0,0, 0,0,1,0, -1,1,0,1]
}
export function meshMatrices(out:Float32Array,state:Pick<MeshState,'world'|'view'|'projection'>,viewport:number[],screen:boolean) {
  const view=state.view??view2d(viewport)
  let projection=state.projection??projection2d(viewport)
  // Render-to-texture targets, including application_surface, have v=0
  // at the top when sampled by the existing 2D sprite pass.
  if (!screen) {
    projection=projection.slice()
    for (let i=1;i<16;i+=4) projection[i]=-projection[i]
  }
  const worldView=multiply(state.world,view)
  out.set(view,0)
  out.set(projection,16)
  out.set(state.world,32)
  out.set(worldView,48)
  out.set(multiply(worldView,projection),64)
  return out
}
