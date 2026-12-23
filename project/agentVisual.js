import { PNG } from "pngjs";
import { Vector3 } from "three";
import { decodeGmvb, GMVB_STRIDE } from "../src/shared/gmvbCodec.js";

// Keep binary data separate from the JSON tool response and text-only relay.
export const previewImage = Symbol("agentPreview");
export function imageResult(result, png, label) {
  const data = PNG.sync.write(png).toString("base64");
  if (data.length <= 180000) result[previewImage] = {data,label};
  return result;
}

const size=144;
function projectView(png, view, points, direction, up) {
  const front = new Vector3(...direction).normalize();
  const right = front.clone().cross(new Vector3(...up)).normalize();
  const down = front.clone().cross(right);
  const screen = points.map(p=>new Vector3(p.dot(right),p.dot(down),p.dot(front)));
  let left=Infinity, top=Infinity, bottom=-Infinity, end=-Infinity;
  for (const p of screen) {
    left=Math.min(left,p.x); end=Math.max(end,p.x);
    top=Math.min(top,p.y); bottom=Math.max(bottom,p.y);
  }
  const scale=(size-16)/Math.max(end-left,bottom-top,1e-10);
  for (const p of screen) p.set((p.x-(left+end)/2)*scale+size/2,(p.y-(top+bottom)/2)*scale+size/2,p.z);
  const depth=new Float64Array(size*size).fill(-Infinity);
  let area=0, work=0;
  const normal=new Vector3(), edge=new Vector3(), light=new Vector3(-0.4,-0.7,0.6).normalize();
  for (let i=0;i<screen.length;i+=3) {
    const a=screen[i],b=screen[i+1],c=screen[i+2];
    const det=(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
    if (Math.abs(det)<1e-9) continue;
    normal.subVectors(points[i+1],points[i]).cross(edge.subVectors(points[i+2],points[i])).normalize();
    const shade=0.33+0.67*Math.max(0,normal.dot(light));
    const x0=Math.floor(Math.min(a.x,b.x,c.x)), x1=Math.ceil(Math.max(a.x,b.x,c.x));
    const y0=Math.floor(Math.min(a.y,b.y,c.y)), y1=Math.ceil(Math.max(a.y,b.y,c.y));
    if ((work+=(x1-x0)*(y1-y0))>15000000) throw Error("미리보기 면 겹침이 너무 많습니다.");
    for (let y=y0;y<y1;y++) for (let x=x0;x<x1;x++) {
      const dx=x+0.5-a.x, dy=y+0.5-a.y;
      const v=(dx*(c.y-a.y)-dy*(c.x-a.x))/det, w=(dy*(b.x-a.x)-dx*(b.y-a.y))/det;
      if (v<0 || w<0 || v+w>1) continue;
      const z=a.z+v*(b.z-a.z)+w*(c.z-a.z);
      const j=y*size+x;
      if (depth[j]>=z) continue;
      if (!Number.isFinite(depth[j])) area++;
      depth[j]=z;
      png.data.set([100*shade,225*shade,193*shade,255],4*(y*png.width+view*size+x));
    }
  }
  const silhouette=[];
  for (let y=0;y<size;y+=9) {
    let row="";
    for (let x=0;x<size;x+=9) {
      let count=0;
      for (let v=0;v<9;v++) for (let u=0;u<9;u++) if (Number.isFinite(depth[(y+v)*size+x+u])) count++;
      row+=count>54?"#":count>5?"+":".";
    }
    silhouette.push(row);
  }
  return {width:end-left,height:bottom-top,pixels:area,silhouette};
}

export function renderModel(buffer,upAxis="-Y") {
  const {bounds,submeshes}=decodeGmvb(buffer);
  const points=[];
  for (const {vertexData:bytes} of submeshes) {
    if (points.length+bytes.length/GMVB_STRIDE>180000) throw Error("형상 미리보기는 삼각형 6만 개까지 지원합니다.");
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    for (let i=0;i<bytes.length;i+=GMVB_STRIDE) points.push(new Vector3(view.getFloat32(i,true),view.getFloat32(i+4,true),view.getFloat32(i+8,true)));
  }
  if (!points.length) throw Error("미리 볼 정점이 없습니다.");
  const png=new PNG({width:size*3,height:size});
  for (let i=0;i<png.data.length;i+=4) png.data.set([28,34,39,255],i);
  const views=upAxis==="+Z" ? {
    front:projectView(png,0,points,[0,1,0],[0,0,1]),
    top:projectView(png,1,points,[0,0,1],[0,-1,0]),
    oblique:projectView(png,2,points,[1,1,0.7],[0,0,1])
  } : {
    front:projectView(png,0,points,[0,0,1],[0,-1,0]),
    top:projectView(png,1,points,[0,-1,0],[0,0,-1]),
    oblique:projectView(png,2,points,[1,-0.7,1],[0,-1,0])
  };
  return imageResult({bounds,views,triangleCount:points.length/3,geometryOnly:true},png,"정면 · 위 · 사선 (형상만)");
}
