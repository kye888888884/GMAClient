import * as THREE from "three";

const radius = 24;
const vertexLimit = 8192;

// Keep real positions (not bounding-box corners). For large triangle soups retain
// the six extrema and spread the remaining samples across all material groups.
export function uniqueLocalVertices(meshes) {
  const count = meshes.reduce((n,m)=>n+m.geometry.attributes.position.count,0);
  const step = Math.max(1,count/(vertexLimit*4));
  const seen = new Set(), samples = [], extrema = new Array(6);
  let next = 0, index = 0;
  for (const mesh of meshes) {
    const pos = mesh.geometry.attributes.position.array;
    for (let i=0;i<pos.length;i+=3,index++) {
      for (let axis=0;axis<3;axis++) {
        if (!extrema[axis] || pos[i+axis]<extrema[axis][axis]) extrema[axis]=pos.subarray(i,i+3);
        if (!extrema[axis+3] || pos[i+axis]>extrema[axis+3][axis]) extrema[axis+3]=pos.subarray(i,i+3);
      }
      if (index<next) continue;
      next+=step;
      const key=pos[i]+","+pos[i+1]+","+pos[i+2];
      if (seen.has(key)) continue;
      seen.add(key);
      samples.push(pos[i],pos[i+1],pos[i+2]);
    }
  }
  if (step===1 && samples.length<=vertexLimit*3) return new Float32Array(samples);
  const result=[];
  seen.clear();
  function keep(x,y,z) {
    const key=x+","+y+","+z;
    if (seen.has(key)) return;
    seen.add(key);
    result.push(x,y,z);
  }
  for (const p of extrema) keep(...p);
  const slots=vertexLimit-seen.size;
  const total=samples.length/3;
  for (let i=0;i<Math.min(total,slots);i++) {
    const j=3*Math.floor(i*total/Math.min(total,slots));
    keep(samples[j],samples[j+1],samples[j+2]);
  }
  return new Float32Array(result);
}

// Project the local AABB first. A box crossing the eye plane must not be
// rejected on the basis of its front corners alone.
function nearPointer(bounds,matrix,x,y,hw,hh,clip) {
  if (!bounds) return true;
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity,behind=0;
  for (let i=0;i<8;i++) {
    clip.set(bounds[i&1?3:0],bounds[i&2?4:1],bounds[i&4?5:2],1).applyMatrix4(matrix);
    if (clip.w<=0) {behind++;continue;}
    const sx=hw*(1+clip.x/clip.w), sy=hh*(1-clip.y/clip.w);
    left=Math.min(left,sx);right=Math.max(right,sx);
    top=Math.min(top,sy);bottom=Math.max(bottom,sy);
  }
  if (behind) return behind<8;
  return x>=left-radius && x<=right+radius && y>=top-radius && y<=bottom+radius;
}

export function createVertexSnap({canvas,camera,cameraRef,world,entries,hud,marker,updateVisual,request}) {
  const activeCamera = () => cameraRef ? cameraRef.current : camera;
  const view=new THREE.Matrix4(), mvp=new THREE.Matrix4(), clip=new THREE.Vector4();
  const point=new THREE.Vector3(), cursor=new THREE.Vector2(Infinity,Infinity);
  let source=null, drag=null, held=false, pending=false;
  function track(event) {
    cursor.set(event.clientX,event.clientY);
    if (drag && (cursor.x!==drag.x || cursor.y!==drag.y)) drag.moved=true;
    if (source) {pending=true;request();}
  }
  function nearest() {
    const rect=canvas.getBoundingClientRect();
    const x=cursor.x-rect.left, y=cursor.y-rect.top, hw=rect.width/2, hh=rect.height/2;
    if (x<0 || x>rect.width || y<0 || y>rect.height) return false;
    const cam=activeCamera();
    cam.updateMatrixWorld();
    view.multiplyMatrices(cam.projectionMatrix,cam.matrixWorldInverse).multiply(world.matrixWorld);
    let best=radius*radius, depth=Infinity, found=false, mx=0, my=0;
    for (const entry of drag ? entries.values() : [source]) {
      if (drag && entry===source) continue;
      const vertices=entry.visual.userData.uniqueLocalVertices;
      if (!vertices?.length || !entry.visual.visible) continue;
      mvp.multiplyMatrices(view,entry.visual.matrix);
      if (!nearPointer(entry.bounds,mvp,x,y,hw,hh,clip)) continue;
      for (let i=0;i<vertices.length;i+=3) {
        clip.set(vertices[i],vertices[i+1],vertices[i+2],1).applyMatrix4(mvp);
        if (clip.w<=0 || Math.abs(clip.z)>clip.w || Math.abs(clip.x)>clip.w || Math.abs(clip.y)>clip.w) continue;
        const sx=hw*(1+clip.x/clip.w), sy=hh*(1-clip.y/clip.w);
        const d=(sx-x)**2+(sy-y)**2;
        if (d>best || (d===best && clip.w>=depth)) continue;
        best=d;depth=clip.w;found=true;mx=sx;my=sy;
        // local -> GM (the display-only flip is already in the projection).
        point.fromArray(vertices,i).applyMatrix4(entry.visual.matrix);
      }
    }
    if (found) {
      marker.style.transform="translate("+mx+"px,"+my+"px) translate(-50%,-50%)";
      marker.style.background=drag?"#28f5e3":"#ffce37";
    }
    return found;
  }
  function draw() {
    if (!source || !pending) return;
    pending=false;
    if (drag && !drag.moved) return;
    const found=nearest();
    marker.hidden=!found;
    if (drag && found) {
      source.root.position.copy(drag.origin).add(point).sub(drag.vertex);
      updateVisual(source);
    }
  }
  function start(entry) {
    source=entry;
    held=true;
    hud.hidden=false;
    pending=true;
    request();
  }
  function begin(event) {
    track(event);
    draw();
    if (marker.hidden) return;
    drag={origin:source.root.position.clone(),vertex:point.clone(),pointer:event.pointerId,x:cursor.x,y:cursor.y,moved:false};
    canvas.setPointerCapture(event.pointerId);
  }
  function end(cancel=false) {
    if (drag) {
      const {origin,pointer}=drag;
      drag=null;
      if (cancel) {
        source.root.position.copy(origin);
        updateVisual(source);
      }
      if (canvas.hasPointerCapture(pointer)) canvas.releasePointerCapture(pointer);
    }
    if (!held || cancel) {
      source=null;
      held=false;
      hud.hidden=true;
    }
    marker.hidden=true;
    pending=!!source;
    request();
  }
  function release() {
    held=false;
    if (!drag) end();
  }
  function finish(event) {
    if (!drag || event.pointerId!==drag.pointer) return;
    track(event);
    draw();
    const {origin}=drag, {position}=source.root;
    const patch={};
    for (const k of ["x","y","z"]) {
      if (Math.abs(position[k]-origin[k])>1e-9) patch[k]=position[k];
      else position[k]=origin[k];
    }
    updateVisual(source);
    end();
    return Object.keys(patch).length ? patch : null;
  }
  return {track,draw,start,begin,release,finish,cancel:()=>end(true),
    get source(){return source;},get dragging(){return !!drag;}};
}
