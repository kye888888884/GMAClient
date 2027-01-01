import { Vector3 } from "three";
import { compactAfterEdit, mergeFaceComponent } from "./meshOps.ts";
import { polygonNormal, toEditable, triangulateFace, writeFaces } from "./editableMesh.js";

const edgeKey=(a,b)=>a<b ? a+":"+b : b+":"+a;
const near=(a,b)=>Math.abs(a-b)<=1e-6;

// A shared UV edge alone is insufficient: changing a diagonal can otherwise
// shear the texture inside a quad. Check the whole patch against one affine map.
function sameChart(a,b,points,n) {
  if (!a.uv || !b.uv) return !a.uv && !b.uv;
  const origin=points[a.indices[0]];
  const u=new Vector3(), v=new Vector3(), d=new Vector3();
  let i=0,j=0;
  a.indices.forEach((id,k)=>{
    d.subVectors(points[id],origin);
    if (d.lengthSq()>u.lengthSq()) { u.copy(d); i=k; }
  });
  v.crossVectors(n,u);
  let height=0;
  a.indices.forEach((id,k)=>{
    const h=d.subVectors(points[id],origin).dot(v);
    if (Math.abs(h)>Math.abs(height)) { height=h; j=k; }
  });
  if (!height) return false;
  u.divideScalar(u.lengthSq());
  v.divideScalar(height);
  const skew=d.subVectors(points[a.indices[j]],origin).dot(u);
  return [a,b].every(face=>face.indices.every((id,k)=>{
    d.subVectors(points[id],origin);
    const y=d.dot(v), x=d.dot(u)-skew*y;
    return face.uv[k].every((value,axis)=>{
      const start=a.uv[0][axis];
      return near(value,start+(a.uv[i][axis]-start)*x+(a.uv[j][axis]-start)*y);
    });
  }));
}

function join(mesh,faces,points,normals,i,j,preserve) {
  const a=faces[i], b=faces[j], n=normals[i];
  if (a.materialSlot!==b.materialSlot || n.dot(normals[j])<1-1e-12) return;
  const origin=points[a.indices[0]], d=new Vector3();
  for (const f of [a,b]) for (const id of f.indices) {
    d.subVectors(points[id],origin);
    if (Math.abs(d.dot(n))>1e-8*Math.max(1,d.length())) return;
  }
  if (preserve && !sameChart(a,b,points,n)) return;
  // A face has one boundary. Leave a bridge across holes instead of filling them.
  const merged=mergeFaceComponent(faces,[i,j]);
  // Bound ear clipping cost by the surviving outline, excluding internal edges.
  if (!merged || merged.face.indices.length>256) return;
  const face=merged.face;
  if (preserve && a.uv) {
    const map=new Map();
    for (const f of [a,b]) f.indices.forEach((v,k)=>map.set(v,f.uv[k]));
    face.uv=face.indices.map(v=>map.get(v));
  }
  // A collinear quad corner can put the default diagonal on the boundary.
  for (let attempt=0;attempt<2;attempt++) {
    const tris=triangulateFace(mesh.vertices,face.indices);
    let valid=true;
    const e=new Vector3();
    for (let k=0;k<tris.length;k+=3) {
      const p=points[face.indices[tris[k]]];
      d.subVectors(points[face.indices[tris[k+1]]],p);
      e.subVectors(points[face.indices[tris[k+2]]],p);
      if (d.cross(e).dot(n)<=0) { valid=false; break; }
    }
    if (valid) return face;
    face.indices.push(face.indices.shift());
    if (face.uv) face.uv.push(face.uv.shift());
  }
}

// Only remove a midpoint when every incident face can drop it together.
function removeMidpoints(faces,points,looseEdges) {
  const candidates=new Map();
  for (const [a,b] of looseEdges) { candidates.set(a,null); candidates.set(b,null); }
  const d=new Vector3(), e=new Vector3();
  for (const face of faces) {
    if (!face) continue;
    const {indices,uv}=face, count=indices.length;
    indices.forEach((v,k)=>{
      if (candidates.get(v)===null) return;
      const l=(k+count-1)%count, r=(k+1)%count;
      const a=indices[l], b=indices[r], edge=edgeKey(a,b);
      d.subVectors(points[v],points[a]);
      e.subVectors(points[b],points[a]);
      const t=d.dot(e)/e.lengthSq();
      const ok=count>3 && (!candidates.has(v) || candidates.get(v)===edge) &&
        t>0 && t<1 && d.addScaledVector(e,-t).lengthSq()<=1e-16*e.lengthSq() &&
        (!uv || uv[k].every((x,c)=>near(x,uv[l][c]*(1-t)+uv[r][c]*t)));
      candidates.set(v,ok ? edge : null);
    });
  }
  // Don't let malformed, fully collinear input collapse below three corners.
  for (const face of faces) {
    if (face && face.indices.filter(v=>!candidates.get(v)).length<3) {
      for (const id of face.indices) candidates.set(id,null);
    }
  }
  return faces.map(face=>{
    if (!face) return null;
    const keep=face.indices.map(v=>!candidates.get(v));
    if (keep.every(Boolean)) return face;
    const indices=face.indices.filter((_,i)=>keep[i]);
    return {...face,indices,...(face.uv && {uv:face.uv.filter((_,i)=>keep[i])})};
  });
}

export function simplifyPart(part,materials={},preserve=true) {
  const mesh=toEditable(part);
  const points=mesh.vertices.map(p=>new Vector3(...p));
  const normals=mesh.faces.map(face=>polygonNormal(mesh.vertices,face.indices));
  const loose=mesh.looseEdges ?? [];
  const protectedEdges=new Set(loose.map(([a,b])=>edgeKey(a,b)));
  const charts=[];
  // Implicit projections on a textured part and the primitive ring mapping
  // depend on the old topology. Freeze these before any indices change.
  const ring=part.type==="Cylinder" || part.type==="Sphere";
  const needUv=mesh.faces.flatMap((f,i)=>!f.uv && (ring || materials["slot"+f.materialSlot]?.spriteName) ? [i] : []);
  if (needUv.length) writeFaces({...part,editableMesh:mesh},needUv,{faceUvs:charts});
  let faces=mesh.faces.map((f,i)=>charts[i] ? {...f,uv:charts[i]} : f);
  // Merge disjoint pairs in each pass so a dense grid doesn't need a full
  // adjacency rebuild for every removed diagonal.
  while (true) {
    const owners=new Map();
    faces.forEach((face,i)=>{
      if (!face) return;
      const ids=face.indices;
      ids.forEach((a,k)=>{
        const b=ids[(k+1)%ids.length], key=edgeKey(a,b);
        if (protectedEdges.has(key)) return;
        const entry=owners.get(key);
        if (!entry) owners.set(key,{a,b,i});
        else entry.j=entry.j===undefined && a===entry.b && b===entry.a ? i : -1;
      });
    });
    const used=new Set();
    for (const {i,j} of owners.values()) {
      if (!(j>=0) || i===j || used.has(i) || used.has(j)) continue;
      const face=join(mesh,faces,points,normals,i,j,preserve);
      if (!face) continue;
      faces[i]=face;
      faces[j]=null;
      used.add(i);
      used.add(j);
    }
    if (!used.size) {
      // Removing straight runs can bring a previously oversized outline
      // below the corner limit, so retry adjacent patches after cleanup.
      const cleaned=removeMidpoints(faces,points,loose);
      if (cleaned.every((face,i)=>face===faces[i])) break;
      faces=cleaned;
    }
  }
  const next=compactAfterEdit(mesh,faces.filter(Boolean));
  if (next.faces.length===mesh.faces.length && next.vertices.length===mesh.vertices.length) return part;
  return {...part,editableMesh:next};
}

export function simplifyParts(parts,materials,preserve) {
  const count=list=>list.reduce((sum,part)=>{
    const mesh=toEditable(part);
    sum.vertices+=mesh.vertices.length;
    sum.faces+=mesh.faces.length;
    for (const face of mesh.faces) sum.triangles+=face.indices.length-2;
    return sum;
  },{vertices:0,faces:0,triangles:0});
  const result=parts.map(part=>simplifyPart(part,materials,preserve));
  return {result,before:count(parts),after:count(result),changed:result.filter((p,i)=>p!==parts[i]).length};
}
