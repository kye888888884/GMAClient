import * as THREE from "three";
export { meshEdges } from "./meshOps.ts";

/**
 * @typedef {{vertices: [number,number,number][], faces: {indices:number[],materialSlot:number}[]}} EditableMeshData
 */
export function toEditable(part) {
  const zUp=part.upAxis==="+Z";
  if (part.editableMesh) return part.editableMesh;
  const x=part.width/2, y=part.depth/2, z=part.height/2;
  const ring=h=>[[-x,-y,h],[x,-y,h],[x,y,h],[-x,y,h]];
  let vertices, polygons;
  if (part.type==="Plane") {
    vertices=zUp ? ring(0) : [[-x,z,0],[x,z,0],[x,-z,0],[-x,-z,0]];
    polygons=[[0,1,2,3]];
  } else if (part.type==="Ramp") {
    vertices=[...ring(-z),[x,y,z],[-x,y,z]];
    polygons=[[3,2,1,0],[2,3,5,4],[0,1,4,5],[1,2,4],[5,3,0]];
  } else if (part.type==="Sphere") {
    // Use the same longitude, latitude and triangle diagonal as SphereGeometry.
    const n=part.segments, rows=Math.ceil(n/2);
    vertices=[[0,z,0]];
    polygons=[];
    for (let j=1;j<rows;j++) {
      const theta=Math.PI*j/rows;
      for (let i=0;i<n;i++) {
        const phi=2*Math.PI*i/n;
        vertices.push([-x*Math.cos(phi)*Math.sin(theta),z*Math.cos(theta),y*Math.sin(phi)*Math.sin(theta)]);
      }
    }
    const bottom=vertices.push([0,-z,0])-1;
    const at=(j,i)=>j===0 ? 0 : j===rows ? bottom : 1+(j-1)*n+i%n;
    for (let j=0;j<rows;j++) for (let i=0;i<n;i++) {
      const a=at(j,i+1), b=at(j,i), c=at(j+1,i), d=at(j+1,i+1);
      polygons.push(j===0 ? [b,c,d] : j===rows-1 ? [a,b,d] : [b,c,d,a]);
    }
  } else if (part.type==="Cylinder") {
    const n=part.segments;
    vertices=[];
    polygons=[];
    for (const h of [-z,z]) for (let i=0;i<n;i++) {
      const angle=i*2*Math.PI/n;
      vertices.push([x*Math.sin(angle),-y*Math.cos(angle),h]);
    }
    vertices.push([0,0,-z],[0,0,z]);
    for (let i=0;i<n;i++) {
      const j=(i+1)%n;
      polygons.push([i,j,j+n,i+n],[2*n,j,i],[2*n+1,i+n,j+n]);
    }
  } else {
    vertices=[...ring(-z),...ring(z)];
    polygons=[[3,2,1,0],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]];
  }
  if (part.type!=="Plane" && (zUp ? part.type==="Sphere" : part.type!=="Sphere")) vertices=vertices.map(([a,b,c])=>[a,-c,b]);
  return {vertices,faces:polygons.map(indices=>({indices,materialSlot:part.materialSlot}))};
}

export function partMatrix(part) {
  const rad=THREE.MathUtils.degToRad;
  return new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(
    rad(part.rotX),rad(part.rotY),rad(part.rotZ))).setPosition(part.x,part.y,part.z);
}

export const dimensionKeys=part=>part.upAxis==="+Z" ? ["width","depth","height"] : ["width","height","depth"];

export function resizePart(part, patch) {
  const mesh=patch.editableMesh ?? part.editableMesh;
  if (!mesh) return {...part,...patch};
  const ratios=dimensionKeys(part).map(key=>(patch[key]??part[key])/part[key]);
  let {vertices,faces}=mesh;
  if (ratios.some(n=>n!==1)) vertices=vertices.map(v=>v.map((n,k)=>n*ratios[k]));
  if (patch.materialSlot!=null) faces=faces.map(face=>({...face,materialSlot:patch.materialSlot}));
  return {...part,...patch,editableMesh:{...mesh,vertices,faces}};
}

// Compute area-weighted polygon normal. Keeps crossed-diagonals for quads/tris
// and uses Newell's method for N-gons (5+ vertices).
export function polygonNormal(vertices, indices, target = new THREE.Vector3()) {
  const count = indices.length;
  if (count < 3) return target.set(0, 0, 1);
  if (count <= 4) {
    const p0 = vertices[indices[0]], p1 = vertices[indices[1]], p2 = vertices[indices[2]];
    const p3 = count === 4 ? vertices[indices[3]] : p0;
    const ax = p2[0] - p0[0], ay = p2[1] - p0[1], az = p2[2] - p0[2];
    const bx = p3[0] - p1[0], by = p3[1] - p1[1], bz = p3[2] - p1[2];
    target.set(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx).normalize();
  } else {
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < count; i++) {
      const a = vertices[indices[i]], b = vertices[indices[(i + 1) % count]];
      nx += (a[1] - b[1]) * (a[2] + b[2]);
      ny += (a[2] - b[2]) * (a[0] + b[0]);
      nz += (a[0] - b[0]) * (a[1] + b[1]);
    }
    target.set(nx, ny, nz).normalize();
  }
  if (!target.lengthSq()) target.set(0, 0, 1);
  return target;
}

function pointInTri2D(px, py, ax, ay, bx, by, cx, cy) {
  const c1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  const c2 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
  const c3 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
  return c1 >= -1e-9 && c2 >= -1e-9 && c3 >= -1e-9;
}

// Triangulate a face into local corner indices (length = (count - 2) * 3).
// Preserves [0,1,2, 0,2,3] for convex quads and handles concave quads / N-gons via ear clipping.
export function triangulateFace(vertices, indices) {
  const count = indices.length;
  if (count < 3) return [];
  if (count === 3) return [0, 1, 2];
  const n = polygonNormal(vertices, indices);
  const p0 = vertices[indices[0]], p1 = vertices[indices[1]];
  let ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
  const d = ux * n.x + uy * n.y + uz * n.z;
  ux -= n.x * d; uy -= n.y * d; uz -= n.z * d;
  let uLen = Math.hypot(ux, uy, uz);
  if (uLen < 1e-8) {
    ux = Math.abs(n.z) > 0.9 ? 1 : 0;
    uy = 0;
    uz = Math.abs(n.z) > 0.9 ? 0 : 1;
    const d2 = ux * n.x + uy * n.y + uz * n.z;
    ux -= n.x * d2; uy -= n.y * d2; uz -= n.z * d2;
    uLen = Math.hypot(ux, uy, uz) || 1;
  }
  ux /= uLen; uy /= uLen; uz /= uLen;
  const vx = n.y * uz - n.z * uy;
  const vy = n.z * ux - n.x * uz;
  const vz = n.x * uy - n.y * ux;
  const xs = new Array(count), ys = new Array(count);
  for (let i = 0; i < count; i++) {
    const p = vertices[indices[i]];
    xs[i] = p[0] * ux + p[1] * uy + p[2] * uz;
    ys[i] = p[0] * vx + p[1] * vy + p[2] * vz;
  }
  let area2 = 0;
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    area2 += xs[i] * ys[j] - xs[j] * ys[i];
  }
  if (area2 < 0) {
    for (let i = 0; i < count; i++) ys[i] = -ys[i];
  }
  const cross2 = (a, b, c) => (xs[b] - xs[a]) * (ys[c] - ys[a]) - (ys[b] - ys[a]) * (xs[c] - xs[a]);
  if (count === 4) {
    // Use [0,1,2, 0,2,3] unless vertex 1 or 3 is reflex (concave quad).
    if (cross2(0, 1, 2) >= -1e-9 && cross2(0, 2, 3) >= -1e-9) return [0, 1, 2, 0, 2, 3];
    if (cross2(1, 2, 3) >= -1e-9 && cross2(1, 3, 0) >= -1e-9) return [1, 2, 3, 1, 3, 0];
    return [0, 1, 2, 0, 2, 3];
  }
  const remaining = Array.from({ length: count }, (_, i) => i);
  const out = [];
  let guard = count * count;
  while (remaining.length > 3 && guard-- > 0) {
    let clipped = false;
    const m = remaining.length;
    for (let i = 0; i < m; i++) {
      const a = remaining[(i + m - 1) % m];
      const b = remaining[i];
      const c = remaining[(i + 1) % m];
      if (cross2(a, b, c) <= 1e-10) continue;
      let contains = false;
      for (let k = 0; k < m; k++) {
        const p = remaining[k];
        if (p === a || p === b || p === c) continue;
        if (pointInTri2D(xs[p], ys[p], xs[a], ys[a], xs[b], ys[b], xs[c], ys[c])) {
          contains = true;
          break;
        }
      }
      if (!contains) {
        out.push(a, b, c);
        remaining.splice(i, 1);
        clipped = true;
        break;
      }
    }
    if (!clipped) {
      // Degenerate/collinear fallback: clip the largest-area remaining ear.
      let best = 0, bestArea = -Infinity;
      for (let i = 0; i < m; i++) {
        const a = remaining[(i + m - 1) % m], b = remaining[i], c = remaining[(i + 1) % m];
        const area = cross2(a, b, c);
        if (area > bestArea) { bestArea = area; best = i; }
      }
      const a = remaining[(best + m - 1) % m], b = remaining[best], c = remaining[(best + 1) % m];
      out.push(a, b, c);
      remaining.splice(best, 1);
    }
  }
  if (remaining.length === 3) out.push(remaining[0], remaining[1], remaining[2]);
  return out;
}

// One transform per UV island. Insetting a closed edge would change its
// period, so use an integral U span with no inset around the circumference.
export function uvChart(part,width,height,closed=false) {
  const w=part.texRepeat ? width/part.texSize : 1;
  const h=part.texRepeat ? height/part.texSize : 1;
  const wrap=closed && part.texRepeat;
  const du=wrap ? 0 : Math.min(part.minT,w/2);
  const dv=Math.min(part.minT,h/2);
  return {du,dv,u:wrap ? Math.max(1,Math.round(w)) : w-2*du,v:h-2*dv};
}

// Ramanujan's ellipse perimeter approximation, using diameters.
function perimeter(a,b) {
  const k=((a-b)/(a+b))**2;
  return Math.PI*(a+b)/2*(1+3*k/(10+Math.sqrt(4-3*k)));
}

export function curvedChart(part) {
  const {width:w,height:h,depth:d}=part;
  const length=part.type==="Sphere" ? perimeter((w+d)/2,h)/2 : h;
  return uvChart(part,perimeter(w,d),length,true);
}

// Keep the parametric chart when converting a curved primitive to Edit
// mode. Ring indices stay stable across vertex moves and slot changes.
// Once topology changes the generic face projector takes over.
function ringProjector(part,uv) {
  const {type,segments:n,editableMesh:{vertices,faces}}=part;
  if (type==="Sphere") {
    const rows=Math.ceil(n/2);
    if (vertices.length!==2+(rows-1)*n || faces.length!==n*rows) return;
    const {du,dv,u,v}=curvedChart(part);
    return (out,id,index)=>{
      const pole=index===0 || index===vertices.length-1;
      const row=index===0 ? 0 : index===vertices.length-1 ? rows : 1+Math.floor((index-1)/n);
      let col=pole ? id%n+0.5 : (index-1)%n;
      if (col===0 && id%n===n-1) col=n;
      uv.setXY(out,du+u*col/n,dv+v*row/rows);
    };
  }
  if (type==="Cylinder" && vertices.length===2*n+2 && faces.length===3*n) {
    const wall=curvedChart(part),cap=uvChart(part,part.depth,part.width);
    return (out,id,index)=>{
      const col=index%n;
      if (id%3===0) {
        const edge=col===0 && id===3*(n-1) ? n : col;
        uv.setXY(out,wall.du+wall.u*edge/n,wall.dv+(index<n ? wall.v : 0));
      } else {
        const theta=2*Math.PI*col/n, radius=index>=2*n ? 0 : 0.5;
        uv.setXY(out,cap.du+cap.u*(0.5+radius*Math.cos(theta)),
          cap.dv+cap.v*(0.5+(index<n ? 1 : -1)*radius*Math.sin(theta)));
      }
    };
  }
}

function project(n,lo,hi,part) {
  const extent=hi-lo;
  if (extent<1e-12) return 0;
  const span=part.texRepeat ? extent/part.texSize : 1;
  const inset=Math.min(part.minT,span/2);
  return inset+(n-lo)/extent*(span-2*inset);
}

// Write the same face data into a fresh compile buffer or an existing preview range.
export function writeFaces(part, faceIds, attributes, start=0) {
  const {vertices,faces}=part.editableMesh;
  const {position,normal,vertexIds,faceUvs}=attributes;
  let chart;
  const uv=faceUvs ? {setXY(i,x,y){ chart[i]=[x,y]; }} : attributes.uv;
  const ring=ringProjector(part,uv);
  const matrix=partMatrix(part);
  const points=Array.from({length:4},()=>new THREE.Vector3());
  const u=new THREE.Vector3(), v=new THREE.Vector3(), n=new THREE.Vector3(), p=new THREE.Vector3();
  const us=[],vs=[];
  for (const id of faceIds) {
    const {indices}=faces[id];
    const count=indices.length;
    if (count<3) continue;
    while (points.length<count) points.push(new THREE.Vector3());
    for (let i=0;i<count;i++) points[i].fromArray(vertices[indices[i]]);
    // Crossed diagonals give a stable area-weighted normal on tris/quads; Newell's method handles N-gons.
    if (count<=4) {
      n.subVectors(points[2],points[0]).cross(v.subVectors(points[count===4 ? 3 : 0],points[1])).normalize();
      if (!n.lengthSq()) n.set(0,0,1);
    } else {
      polygonNormal(vertices,indices,n);
    }
    u.subVectors(points[1],points[0]).addScaledVector(n,-u.dot(n));
    if (u.lengthSq()<1e-16) {
      u.set(0,0,1);
      if (Math.abs(n.z)>0.9) u.set(1,0,0);
      u.addScaledVector(n,-u.dot(n));
    }
    u.normalize();
    v.crossVectors(n,u);
    let left=Infinity,right=-Infinity,low=Infinity,high=-Infinity;
    for (let i=0;i<count;i++) {
      us[i]=points[i].dot(u);
      vs[i]=points[i].dot(v);
      left=Math.min(left,us[i]); right=Math.max(right,us[i]);
      low=Math.min(low,vs[i]); high=Math.max(high,vs[i]);
    }
    const customUv = Array.isArray(faces[id].uv) && faces[id].uv.length === count ? faces[id].uv : null;
    function writeUv(out,j) {
      if (customUv) uv.setXY(out, customUv[j][0], customUv[j][1]);
      else if (ring) ring(out,id,indices[j]);
      else uv.setXY(out,project(us[j],left,right,part),project(-vs[j],-high,-low,part));
    }
    // Capture the exact pre-edit chart before changing a face's projection basis.
    if (faceUvs) {
      chart=faceUvs[id]=[];
      for (let j=0;j<count;j++) writeUv(j,j);
      continue;
    }
    const tris = triangulateFace(vertices, indices);
    n.transformDirection(matrix);
    for (let k=0;k<tris.length;k++) {
      const j=tris[k];
      if (vertexIds) vertexIds[start]=indices[j];
      p.copy(points[j]).applyMatrix4(matrix);
      position.setXYZ(start,p.x,p.y,p.z);
      normal.setXYZ(start,n.x,n.y,n.z);
      writeUv(start,j);
      start++;
    }
  }
}

export function faceGroups(part) {
  const groups=new Map();
  part.editableMesh.faces.forEach((face,id)=>{
    const slot=face.materialSlot;
    if (!groups.has(slot)) groups.set(slot,{slot,faceIds:[],triangleFaces:[]});
    const group=groups.get(slot);
    if (face.indices.length < 3) return;
    group.faceIds.push(id);
    for (let t=0;t<face.indices.length-2;t++) group.triangleFaces.push(id);
  });
  for (const group of groups.values()) {
    const geometry=new THREE.BufferGeometry();
    for (const [key,size] of [["position",3],["normal",3],["uv",2]]) {
      geometry.setAttribute(key,new THREE.BufferAttribute(new Float32Array(group.triangleFaces.length*3*size),size));
    }
    writeFaces(part,group.faceIds,geometry.attributes);
    group.geometry=geometry;
  }
  return [...groups.values()];
}
