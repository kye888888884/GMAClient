import * as THREE from "three";
import { localPrimitive } from "./geometry.js";
import { partMatrix, writeFaces } from "./editableMesh.js";

const names = { union:"Union", difference:"Difference", intersection:"Intersection", xor:"XOR" };

// One property vertex per triangle corner preserves UV seams. Merge only the
// positions that share an editor vertex, even for solids touching along an edge.
function inputMesh({ Mesh64 }, part) {
  const mesh = part.editableMesh;
  const primitive = mesh ? null : localPrimitive(part);
  const count = mesh ? mesh.faces.reduce((n,f)=>n+3*(f.indices.length-2),0)
    : primitive.attributes.position.count;
  const buffer = new THREE.InterleavedBuffer(new Float64Array(count*5),5);
  const position = new THREE.InterleavedBufferAttribute(buffer,3,0);
  const uv = new THREE.InterleavedBufferAttribute(buffer,2,3);
  // Manifold carries face IDs through splitting and removal of redundant edges.
  const faceID = new Uint32Array(count/3);
  const from = [], to = [];
  if (mesh) {
    const vertexIds = new Uint32Array(count);
    const normal = new THREE.BufferAttribute(new Float32Array(count*3),3);
    writeFaces(part,mesh.faces.keys(),{position,normal,uv,vertexIds});
    let offset = 0;
    for (const face of mesh.faces) {
      const end = offset + face.indices.length - 2;
      faceID.fill(face.materialSlot,offset,end);
      offset = end;
    }
    const first = new Map();
    vertexIds.forEach((id,i)=>{
      if (!first.has(id)) first.set(id,i);
      else { from.push(i); to.push(first.get(id)); }
    });
  } else {
    const {position:pos,uv:tex} = primitive.attributes;
    for (let i=0;i<count;i++) {
      position.setXYZ(i,pos.getX(i),pos.getY(i),pos.getZ(i));
      uv.setXY(i,tex.getX(i),tex.getY(i));
    }
    position.applyMatrix4(partMatrix(part));
    primitive.dispose();
    faceID.fill(part.materialSlot);
  }
  const data = new Mesh64({
    numProp:5, vertProperties:buffer.array, faceID,
    triVerts:Uint32Array.from({length:count},(_,i)=>i),
    mergeFromVert:Uint32Array.from(from), mergeToVert:Uint32Array.from(to)
  });
  // Three primitives duplicate positions at caps, poles and UV seams.
  return mesh ? data : data.merge();
}

function outputPart({vertProperties,triVerts,mergeFromVert,mergeToVert,faceID,numProp}, parts, op) {
  const base = parts[0];
  const merged = new Map();
  mergeFromVert.forEach((id,i)=>merged.set(id,mergeToVert[i]));
  const vertices = [], faces = [], indices = new Map();
  const bounds = new THREE.Box3();
  const p = new THREE.Vector3();
  for (let i=0;i<triVerts.length;i+=3) {
    const face = {indices:[],uv:[],materialSlot:faceID[i/3]};
    for (let j=i;j<i+3;j++) {
      const corner = triVerts[j], id = merged.get(corner) ?? corner;
      const offset = corner*numProp;
      face.uv.push([vertProperties[offset+3],vertProperties[offset+4]]);
      if (!indices.has(id)) {
        p.fromArray(vertProperties,id*numProp);
        bounds.expandByPoint(p);
        indices.set(id,vertices.push(p.toArray())-1);
      }
      face.indices.push(indices.get(id));
    }
    faces.push(face);
  }
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  for (const vertex of vertices) p.fromArray(vertex).sub(center).toArray(vertex);
  const zUp = base.upAxis==="+Z";
  return {
    ...base, type:"Box", name:names[op]+" · "+(base.name || base.type), visible:true,
    x:center.x, y:center.y, z:center.z, rotX:0, rotY:0, rotZ:0,
    width:size.x, depth:zUp ? size.y : size.z, height:zUp ? size.z : size.y,
    texRepeat:parts.some(part=>part.texRepeat),
    materialSlot:faces.some(f=>f.materialSlot===base.materialSlot) ? base.materialSlot : faces[0].materialSlot,
    editableMesh:{vertices,faces}
  };
}

export function booleanPart(kernel, parts, op) {
  const { Manifold } = kernel;
  const handles = [];
  const own = handle => { handles.push(handle); return handle; };
  function xor(solids) {
    if (solids.length===1) return solids[0];
    const mid = Math.floor(solids.length/2);
    const a = xor(solids.slice(0,mid)), b = xor(solids.slice(mid));
    const left = own(a.subtract(b)), right = own(b.subtract(a));
    return own(left.add(right));
  }
  try {
    const solids = parts.map(part=>{
      const name = part.name || part.type;
      if (part.editableMesh?.looseEdges?.length) throw new Error(name+" · 면에 연결되지 않은 선이 있습니다.");
      let solid;
      try {
        solid = own(new Manifold(inputMesh(kernel,part)));
      } catch (error) {
        if (!(error instanceof kernel.ManifoldError)) throw error;
      }
      if (!solid || !(solid.volume()>0)) throw new Error(name+" · 면이 닫혀 있고 바깥을 향하는 입체 파츠를 선택하세요.");
      return solid;
    });
    const result = op==="xor" ? xor(solids) : own(Manifold[op](solids));
    const clean = own(result.removeDegenerates());
    if (clean.isEmpty() || !(clean.volume()>0)) {
      throw new Error("연산 결과가 비어 있어 원본을 유지했습니다.");
    }
    return outputPart(clean.getMesh64(),parts,op);
  } finally {
    for (const handle of handles.reverse()) handle.delete();
  }
}

export function replaceParts(parts, objects, result, keep) {
  const selected = new Set(objects);
  const next = [];
  let index;
  parts.forEach((part,i)=>{
    if (!selected.has(i)) next.push(part);
    else {
      if (i===objects[0]) index = next.push(result)-1;
      if (keep) next.push({...part,visible:false});
    }
  });
  return {parts:next,index};
}
