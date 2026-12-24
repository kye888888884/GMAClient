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

const triangles=[0,1,2,0,2,3];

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
  const {position,normal,uv}=attributes;
  const ring=ringProjector(part,uv);
  const matrix=partMatrix(part);
  const points=Array.from({length:4},()=>new THREE.Vector3());
  const u=new THREE.Vector3(), v=new THREE.Vector3(), n=new THREE.Vector3(), p=new THREE.Vector3();
  const us=[],vs=[];
  for (const id of faceIds) {
    const {indices}=faces[id];
    const count=indices.length;
    for (let i=0;i<count;i++) points[i].fromArray(vertices[indices[i]]);
    // Crossed diagonals give a stable area-weighted normal even on a bent quad.
    n.subVectors(points[2],points[0]).cross(v.subVectors(points[count===4 ? 3 : 0],points[1])).normalize();
    if (!n.lengthSq()) n.set(0,0,1);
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
    n.transformDirection(matrix);
    for (let k=0;k<(count-2)*3;k++) {
      const j=triangles[k];
      p.copy(points[j]).applyMatrix4(matrix);
      position.setXYZ(start,p.x,p.y,p.z);
      normal.setXYZ(start,n.x,n.y,n.z);
      if (customUv) uv.setXY(start, customUv[j][0], customUv[j][1]);
      else if (ring) ring(start,id,indices[j]);
      else uv.setXY(start,project(us[j],left,right,part),project(-vs[j],-high,-low,part));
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
    group.faceIds.push(id);
    group.triangleFaces.push(id);
    if (face.indices.length===4) group.triangleFaces.push(id);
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
