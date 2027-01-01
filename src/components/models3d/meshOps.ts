type V = [number,number,number];
type Edge = [number,number];
type Face = {indices:number[],materialSlot:number,uv?:[number,number][]};
export interface EditableMeshData {
  vertices:V[];
  faces:Face[];
  looseEdges?:Edge[];
}
export type SelectionKind = "Vertex"|"Edge"|"Face";
export type Selection = {kind:SelectionKind,items:number[]};
type Result = {mesh:EditableMeshData,selection:Selection,amount:number};
export type MeshEditResult = {mesh:EditableMeshData,selection:Selection,message?:string};
export type DeleteMode = "vertices"|"edges"|"faces"|"only_faces"|"only_edges_faces";
export type MergeMode = "center"|"first"|"last"|"collapse"|"distance";
export type DissolveMode = "vertices"|"edges"|"faces"|"limited";
const add=(a:V,b:V):V=>[a[0]+b[0],a[1]+b[1],a[2]+b[2]];
const sub=(a:V,b:V):V=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
const mul=(a:V,s:number):V=>[a[0]*s,a[1]*s,a[2]*s];
const dot=(a:V,b:V)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross=(a:V,b:V):V=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const length=(v:V)=>Math.hypot(...v);
const unit=(v:V)=>mul(v,1/(length(v)||1));
const key=(a:number,b:number)=>a<b?a+":"+b:b+":"+a;
const sides=(ids:number[]):Edge[]=>ids.map((a,i)=>[a,ids[(i+1)%ids.length]]);
const zero=():V=>[0,0,0];

export function meshEdges(mesh:EditableMeshData):Edge[] {
  const edges=new Map<string,Edge>();
  function include(e:Edge) {
    const id=key(...e);
    if (!edges.has(id)) edges.set(id,e);
  }
  for (const face of mesh.faces) sides(face.indices).forEach(include);
  mesh.looseEdges?.forEach(include);
  return [...edges.values()];
}

function normal(vertices:V[],ids:number[]) {
  const a=vertices[ids[0]];
  let n=zero();
  for (let i=2;i<ids.length;i++) n=add(n,cross(sub(vertices[ids[i-1]],a),sub(vertices[ids[i]],a)));
  return unit(n);
}

export function averageNormal(mesh:EditableMeshData,ids:number[]) {
  return unit(ids.reduce((sum,i)=>add(sum,normal(mesh.vertices,mesh.faces[i].indices)),zero()));
}

// Remove obsolete interior vertices without changing the order of surviving faces,
// while preserving any pre-existing standalone vertices.
function compact(mesh:EditableMeshData, priorUsed?:Set<number>) {
  const used=new Set<number>();
  for (const f of mesh.faces) for (const i of f.indices) used.add(i);
  for (const e of mesh.looseEdges??[]) for (const i of e) used.add(i);
  const keep=(i:number)=>used.has(i) || (priorUsed ? !priorUsed.has(i) : false);
  if (mesh.vertices.every((_,i)=>keep(i))) return mesh;
  const remap:number[]=[];
  let next=0;
  const vertices=mesh.vertices.filter((_,i)=>{
    if (!keep(i)) return false;
    remap[i]=next++;
    return true;
  });
  return {...mesh,vertices,faces:mesh.faces.map(f=>({...f,indices:f.indices.map(i=>remap[i])})),
    looseEdges:mesh.looseEdges?.map(([a,b]):Edge=>[remap[a],remap[b]])};
}

export function compactAfterEdit(original:EditableMeshData, faces:Face[]) {
  return compact({...original,faces},usedVerticesOf(original));
}

function usedVerticesOf(mesh:EditableMeshData) {
  const used=new Set<number>();
  for (const f of mesh.faces) for (const i of f.indices) used.add(i);
  for (const e of mesh.looseEdges??[]) for (const i of e) used.add(i);
  return used;
}

export function extrude(mesh:EditableMeshData,selection:Selection,delta:V):Result|null {
  const {kind,items}=selection;
  if (!items.length || !delta.every(Number.isFinite) || length(delta)<1e-9) return null;
  const vertices=mesh.vertices.slice(),faces=mesh.faces.slice();
  const copies=new Map<number,number>();
  const copy=(i:number)=>{
    if (!copies.has(i)) copies.set(i,vertices.push(add(vertices[i],delta))-1);
    return copies.get(i)!;
  };
  let looseEdges=mesh.looseEdges?.slice();
  let selected=items;
  if (kind==="Vertex") {
    looseEdges??=[];
    selected=items.map(i=>{const j=copy(i);looseEdges!.push([i,j]);return j;});
  } else {
    const walls=new Map<string,{a:number,b:number,materialSlot:number,count:number}>();
    if (kind==="Face") {
      for (const i of items) {
        const {indices,materialSlot}=mesh.faces[i];
        faces[i]={...mesh.faces[i],indices:indices.map(copy)};
        for (const [a,b] of sides(indices)) {
          const id=key(a,b),old=walls.get(id);
          if (old) old.count++;
          else walls.set(id,{a,b,materialSlot,count:1});
        }
      }
    } else {
      const edges=meshEdges(mesh);
      const owners=new Map<string,number>();
      for (const face of mesh.faces) for (const e of sides(face.indices)) owners.set(key(...e),face.materialSlot);
      for (const i of items) {
        const [b,a]=edges[i],id=key(a,b);
        walls.set(id,{a,b,materialSlot:owners.get(id)??0,count:1});
      }
      looseEdges=looseEdges?.filter(e=>!walls.has(key(...e)));
    }
    for (const {a,b,count,materialSlot} of walls.values()) {
      if (count!==1) continue;
      if (length(cross(sub(vertices[b],vertices[a]),delta))<1e-12) return null;
      faces.push({indices:[a,b,copy(b),copy(a)],materialSlot});
    }
    if (kind==="Edge") {
      const keys=new Set([...walls.values()].map(w=>key(copy(w.a),copy(w.b))));
      selected=meshEdges({vertices,faces,looseEdges}).flatMap((e,i)=>keys.has(key(...e))?[i]:[]);
    }
  }
  const priorUsed=usedVerticesOf(mesh);
  return {mesh:compact({...mesh,vertices,faces,looseEdges},priorUsed),selection:{kind,items:selected},amount:length(delta)};
}

// Unit-distance intersection of the two offset lines meeting at a corner.
function miter(prev:V,p:V,next:V) {
  const a=unit(sub(prev,p)),b=unit(sub(next,p));
  const sin=length(cross(a,b));
  return sin>1e-8 ? mul(add(a,b),1/sin) : zero();
}

export function inset(mesh:EditableMeshData,selection:Selection,width:number):Result|null {
  if (selection.kind!=="Face" || !selection.items.length || !(width>0)) return null;
  const vertices=mesh.vertices.slice(),faces=mesh.faces.slice();
  let amount=width;
  const plans=selection.items.map(i=>{
    const {indices,materialSlot}=faces[i],n=indices.length;
    const points=indices.map(j=>vertices[j]);
    const directions=points.map((p,j)=>miter(points[(j+n-1)%n],p,points[(j+1)%n]));
    for (let j=0;j<n;j++) {
      const k=(j+1)%n,edge=sub(points[k],points[j]);
      const shrink=dot(unit(edge),sub(directions[j],directions[k]));
      if (shrink>0) amount=Math.min(amount,0.999*length(edge)/shrink);
    }
    return {i,indices,materialSlot,directions};
  });
  if (!Number.isFinite(amount) || amount<1e-9) return null;
  for (const {i,indices,materialSlot,directions} of plans) {
    if (directions.some(v=>!length(v))) return null;
    const inner=indices.map((id,j)=>vertices.push(add(vertices[id],mul(directions[j],amount)))-1);
    faces[i]={...faces[i],indices:inner};
    sides(indices).forEach(([a,b],j)=>faces.push({indices:[a,b,inner[(j+1)%inner.length],inner[j]],materialSlot}));
  }
  return {mesh:{...mesh,vertices,faces},selection,amount};
}

type Rail={a:number,b:number,start:number,end:number,slot:number};
export function bevel(mesh:EditableMeshData,selection:Selection,width:number,segments=1):Result|null {
  if (!selection.items.length || !(width>0)) return null;
  const edges=meshEdges(mesh),chosen=new Set<string>(),corners=new Set<number>();
  const vertexMode=selection.kind==="Vertex";
  function select([a,b]:Edge) {chosen.add(key(a,b));corners.add(a);corners.add(b);}
  if (vertexMode) selection.items.forEach(i=>corners.add(i));
  else if (selection.kind==="Edge") selection.items.forEach(i=>select(edges[i]));
  else for (const i of selection.items) sides(mesh.faces[i].indices).forEach(select);
  const steps=Math.max(1,Math.min(8,Math.round(segments)||1));
  const vertices=mesh.vertices.slice(),faces:Face[]=[],selected:number[]=[];
  let amount=width;
  for (const [a,b] of edges) if (corners.has(a)||corners.has(b)) {
    amount=Math.min(amount,0.45*length(sub(vertices[a],vertices[b])));
  }
  if (!Number.isFinite(amount) || amount<1e-9) return null;

  // Share a cut point for every directed half-edge. Weld coincident profile
  // samples only within their original corner, never across unrelated shells.
  const cuts=new Map<string,number>(),weld=new Map<string,number>();
  const owner=new Map<number,number>();
  const slots=new Map<number,number>();
  const rails=new Map<string,Rail[]>();
  function sample(id:number,v:V) {
    const hash=id+"|"+v.map(x=>Math.round(x*1e9)).join(",");
    if (!weld.has(hash)) {
      const index=vertices.push(v)-1;
      weld.set(hash,index);
      owner.set(index,id);
    }
    return weld.get(hash)!;
  }
  function cut(i:number,j:number) {
    const k=i+":"+j;
    if (!cuts.has(k)) cuts.set(k,sample(i,add(vertices[i],mul(unit(sub(vertices[j],vertices[i])),amount))));
    return cuts.get(k)!;
  }
  function profile(i:number,a:number,b:number) {
    const path=[a];
    const p=vertices[i];
    // Rational quadratic arc with the uncut corner as tangent intersection.
    const w=Math.sqrt(Math.max(0,(1-dot(unit(sub(vertices[a],p)),unit(sub(vertices[b],p))))/2));
    for (let k=1;k<steps;k++) {
      const t=k/steps,s=1-t,c=2*s*t*w;
      const q=add(add(mul(vertices[a],s*s),mul(vertices[b],t*t)),mul(p,c));
      path.push(sample(i,mul(q,1/(s*s+t*t+c))));
    }
    return [...path,b];
  }
  function polygon(ids:number[],slot:number,mark=false) {
    const loop=[...new Set(ids)];
    if (loop.length<3) return;
    const push=(indices:number[])=>{
      if (mark) selected.push(faces.length);
      faces.push({indices,materialSlot:slot});
    };
    if (loop.length<=4) push(loop);
    else for (let i=2;i<loop.length;i++) push([loop[0],loop[i-1],loop[i]]);
  }

  for (const face of mesh.faces) {
    const {indices,materialSlot}=face,n=indices.length;
    if (!indices.some(i=>corners.has(i))) {faces.push(face);continue;}
    const adjusted=indices.map((i,j)=>{
      if (!corners.has(i)) return [i];
      slots.set(i,materialSlot);
      const a=indices[(j+n-1)%n],b=indices[(j+1)%n];
      const left=chosen.has(key(i,a)),right=chosen.has(key(i,b));
      if (left && right) {
        const d=miter(vertices[a],vertices[i],vertices[b]);
        const limit=0.45*Math.min(length(sub(vertices[a],vertices[i])),length(sub(vertices[b],vertices[i])));
        return [sample(i,add(vertices[i],mul(d,Math.min(amount,limit*Math.SQRT2/(length(d)||1)))))];
      }
      if (left || right) return [cut(i,left?b:a)];
      const first=cut(i,a),last=cut(i,b);
      return vertexMode?profile(i,first,last):[first,last];
    });
    polygon(adjusted.flat(),materialSlot);
    sides(indices).forEach(([a,b],j)=>{
      const id=key(a,b);
      if (!chosen.has(id)) return;
      if (!rails.has(id)) rails.set(id,[]);
      rails.get(id)!.push({a,b,start:adjusted[j].at(-1)!,end:adjusted[(j+1)%n][0],slot:materialSlot});
    });
  }

  for (const pair of rails.values()) {
    if (pair.length>2) return null;
    const [one,two]=pair;
    const {a,b,start,end,slot}=one;
    const boundary=(i:number,v:number)=>Array.from({length:steps+1},(_,k)=>
      k===0 ? v : k===steps ? i : sample(i,add(vertices[v],mul(sub(vertices[i],vertices[v]),k/steps))));
    const left=two ? profile(a,start,two.end) : boundary(a,start);
    const right=two ? profile(b,end,two.start) : boundary(b,end);
    for (let i=1;i<left.length;i++) polygon([right[i-1],left[i-1],left[i],right[i]],slot,true);
  }

  // Remaining unmatched directed edges of a corner bound its hole. Reverse
  // their winding to pair every strip edge with the adjacent corner patch.
  const open=new Map<string,Edge>();
  for (const face of faces) for (const [a,b] of sides(face.indices)) {
    if (!owner.has(a) || owner.get(a)!==owner.get(b)) continue;
    const id=key(a,b);
    if (open.has(id)) open.delete(id); else open.set(id,[b,a]);
  }
  const links=new Map<number,number>(open.values());
  for (const start of links.keys()) {
    const loop:number[]=[];
    let cursor=start;
    while (links.has(cursor)) {
      loop.push(cursor);
      const next=links.get(cursor)!;
      links.delete(cursor);
      cursor=next;
    }
    if (cursor!==start || loop.length<3) continue;
    const id=owner.get(start)!,slot=slots.get(id)??0;
    if (loop.length<=3) polygon(loop,slot,true);
    else {
      const mid=mul(loop.reduce((sum,i)=>add(sum,vertices[i]),zero()),1/loop.length);
      const center=sample(id,mid);
      for (const [a,b] of sides(loop)) polygon([a,b,center],slot,true);
    }
  }
  if (!selected.length && !vertexMode) return null;
  if (!slots.size) return null;
  return {mesh:compact({...mesh,vertices,faces},usedVerticesOf(mesh)),selection:{kind:"Face",items:selected},amount};
}

// ---------- Blender BMesh-compatible Add / Delete / Merge / Dissolve ----------

function newellNormal(vertices:V[], ids:number[]):V {
  if (ids.length < 3) return [0, 0, 1];
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < ids.length; i++) {
    const a = vertices[ids[i]], b = vertices[ids[(i + 1) % ids.length]];
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const len = Math.hypot(nx, ny, nz);
  return len > 1e-12 ? [nx / len, ny / len, nz / len] : [0, 0, 1];
}

function cleanLooseEdges(faces:Face[], looseEdges?:Edge[]):Edge[]|undefined {
  if (!looseEdges?.length) return undefined;
  const faceEdges = new Set<string>();
  for (const f of faces) for (const e of sides(f.indices)) faceEdges.add(key(...e));
  const seen = new Set<string>();
  const out:Edge[] = [];
  for (const [a, b] of looseEdges) {
    if (a === b) continue;
    const k = key(a, b);
    if (faceEdges.has(k) || seen.has(k)) continue;
    seen.add(k);
    out.push([a, b]);
  }
  return out.length ? out : undefined;
}

function removeVertexIndices(mesh:EditableMeshData, drop:Set<number>):{mesh:EditableMeshData,remap:number[]} {
  if (!drop.size) {
    return {
      mesh: {...mesh, looseEdges: cleanLooseEdges(mesh.faces, mesh.looseEdges)},
      remap: mesh.vertices.map((_, i) => i)
    };
  }
  const remap = new Array<number>(mesh.vertices.length).fill(-1);
  let next = 0;
  const vertices:V[] = [];
  for (let i = 0; i < mesh.vertices.length; i++) {
    if (drop.has(i)) continue;
    remap[i] = next++;
    vertices.push(mesh.vertices[i]);
  }
  const faces = mesh.faces
    .filter(f => f.indices.every(i => remap[i] >= 0))
    .map(f => ({...f, indices: f.indices.map(i => remap[i])}));
  const loose = mesh.looseEdges
    ?.filter(([a, b]) => remap[a] >= 0 && remap[b] >= 0)
    .map(([a, b]):Edge => [remap[a], remap[b]]);
  return {
    mesh: {...mesh, vertices, faces, looseEdges: cleanLooseEdges(faces, loose)},
    remap
  };
}

function vertexSelectionOf(mesh:EditableMeshData, selection:Selection):number[] {
  const {kind, items} = selection;
  const seen = new Set<number>();
  const out:number[] = [];
  const push = (i:number) => {
    if (i >= 0 && i < mesh.vertices.length && !seen.has(i)) {
      seen.add(i);
      out.push(i);
    }
  };
  if (kind === "Vertex") {
    for (const i of items) push(i);
  } else if (kind === "Edge") {
    const edges = meshEdges(mesh);
    for (const i of items) {
      const e = edges[i];
      if (e) { push(e[0]); push(e[1]); }
    }
  } else {
    for (const i of items) {
      const f = mesh.faces[i];
      if (f) for (const v of f.indices) push(v);
    }
  }
  return out;
}

function selectionTargets(mesh:EditableMeshData, selection:Selection) {
  const allEdges = meshEdges(mesh);
  const verts = new Set<number>();
  const edgeKeys = new Set<string>();
  const faces = new Set<number>();
  if (selection.kind === "Vertex") {
    for (const i of selection.items) if (i >= 0 && i < mesh.vertices.length) verts.add(i);
    for (const [a, b] of allEdges) if (verts.has(a) && verts.has(b)) edgeKeys.add(key(a, b));
    mesh.faces.forEach((f, idx) => { if (f.indices.every(i => verts.has(i))) faces.add(idx); });
  } else if (selection.kind === "Edge") {
    for (const i of selection.items) {
      const e = allEdges[i];
      if (!e) continue;
      edgeKeys.add(key(e[0], e[1]));
      verts.add(e[0]);
      verts.add(e[1]);
    }
    mesh.faces.forEach((f, idx) => { if (sides(f.indices).every(e => edgeKeys.has(key(...e)))) faces.add(idx); });
  } else {
    for (const i of selection.items) {
      const f = mesh.faces[i];
      if (!f) continue;
      faces.add(i);
      for (const v of f.indices) verts.add(v);
      for (const e of sides(f.indices)) edgeKeys.add(key(...e));
    }
  }
  return {verts, edgeKeys, faces, allEdges};
}

function canonicalFaceKey(indices:number[]):string {
  return [...new Set(indices)].sort((a, b) => a - b).join(",");
}

function bestFitBasis(vertices:V[], ids:number[]):{center:V,u:V,v:V,n:V} {
  let center = zero();
  for (const i of ids) center = add(center, vertices[i]);
  center = mul(center, 1 / Math.max(1, ids.length));
  // Estimate plane normal via sum of cross products around centroid.
  let n = zero();
  for (let i = 0; i < ids.length; i++) {
    const a = sub(vertices[ids[i]], center);
    for (let j = i + 1; j < ids.length; j++) {
      const b = sub(vertices[ids[j]], center);
      const c = cross(a, b);
      if (length(c) > 1e-10) {
        if (length(n) > 1e-10 && dot(n, c) < 0) n = sub(n, c);
        else n = add(n, c);
      }
    }
  }
  n = length(n) > 1e-10 ? unit(n) : [0, 0, 1];
  let u:V = [1, 0, 0];
  if (Math.abs(dot(u, n)) > 0.9) u = [0, 1, 0];
  u = unit(sub(u, mul(n, dot(u, n))));
  const v = cross(n, u);
  return {center, u, v, n};
}

function segmentsIntersect2D(a:[number,number], b:[number,number], c:[number,number], d:[number,number]):boolean {
  const ccw = (p:[number,number], q:[number,number], r:[number,number]) =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = ccw(a, b, c), d2 = ccw(a, b, d);
  const d3 = ccw(c, d, a), d4 = ccw(c, d, b);
  return ((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9)) &&
         ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9));
}

function orderVerticesForFace(vertices:V[], verts:number[], inducedEdges:Edge[]):number[] {
  const vertSet = new Set(verts);
  const adj = new Map<number, number[]>();
  for (const v of verts) adj.set(v, []);
  const seen = new Set<string>();
  for (const [a, b] of inducedEdges) {
    if (!vertSet.has(a) || !vertSet.has(b) || a === b) continue;
    const k = key(a, b);
    if (seen.has(k)) continue;
    seen.add(k);
    adj.get(a)!.push(b);
    adj.get(b)!.push(a);
  }

  // Case 1: Single closed cycle of degree-2 vertices.
  if (verts.every(v => adj.get(v)!.length === 2)) {
    const loop:number[] = [];
    const visited = new Set<number>();
    let curr = verts[0], prev = -1;
    while (!visited.has(curr)) {
      visited.add(curr);
      loop.push(curr);
      const next = adj.get(curr)!.find(n => n !== prev);
      if (next === undefined) break;
      prev = curr;
      curr = next;
    }
    if (loop.length === verts.length) return loop;
  }

  // Extract open chains & isolated vertices when max degree <= 2.
  const maxDeg = Math.max(0, ...verts.map(v => adj.get(v)!.length));
  if (maxDeg <= 2) {
    const visited = new Set<number>();
    const chains:number[][] = [];
    for (const v of verts) {
      if (visited.has(v) || adj.get(v)!.length !== 1) continue;
      const chain:number[] = [];
      let curr:number|undefined = v, prev = -1;
      while (curr !== undefined && !visited.has(curr)) {
        visited.add(curr);
        chain.push(curr);
        const next:number|undefined = adj.get(curr)!.find(n => n !== prev);
        prev = curr;
        curr = next;
      }
      chains.push(chain);
    }
    for (const v of verts) {
      if (visited.has(v)) continue;
      if (adj.get(v)!.length === 0) {
        visited.add(v);
        chains.push([v]);
      }
    }
    if (chains.length === 1 && chains[0].length === verts.length) return chains[0];
    // Classic Blender bridge: 2 open chains (e.g., 2 parallel edges).
    if (chains.length === 2 && chains[0].length + chains[1].length === verts.length) {
      const [c1, c2] = chains;
      const {center, u, v} = bestFitBasis(vertices, verts);
      const proj = (id:number):[number,number] => {
        const d = sub(vertices[id], center);
        return [dot(d, u), dot(d, v)];
      };
      const a0 = c1[0], a1 = c1[c1.length - 1];
      const b0 = c2[0], b1 = c2[c2.length - 1];
      const crossDirect = segmentsIntersect2D(proj(a1), proj(b0), proj(b1), proj(a0));
      const crossRev = segmentsIntersect2D(proj(a1), proj(b1), proj(b0), proj(a0));
      if (crossDirect && !crossRev) return [...c1, ...c2.slice().reverse()];
      if (!crossDirect && crossRev) return [...c1, ...c2];
      const lenDirect = length(sub(vertices[a1], vertices[b0])) + length(sub(vertices[b1], vertices[a0]));
      const lenRev = length(sub(vertices[a1], vertices[b1])) + length(sub(vertices[b0], vertices[a0]));
      return lenRev < lenDirect ? [...c1, ...c2.slice().reverse()] : [...c1, ...c2];
    }
    if (visited.size === verts.length && chains.length > 2) {
      const {center, u, v} = bestFitBasis(vertices, verts);
      const angleOf = (p:V) => {
        const d = sub(p, center);
        return Math.atan2(dot(d, v), dot(d, u));
      };
      const ranked = chains.map(chain => {
        let mid = zero();
        for (const id of chain) mid = add(mid, vertices[id]);
        mid = mul(mid, 1 / chain.length);
        const startA = angleOf(vertices[chain[0]]);
        const endA = angleOf(vertices[chain[chain.length - 1]]);
        let diff = endA - startA;
        while (diff > Math.PI) diff -= 2 * Math.PI;
        while (diff < -Math.PI) diff += 2 * Math.PI;
        return {chain: diff < 0 ? chain.slice().reverse() : chain, angle: angleOf(mid)};
      }).sort((a, b) => a.angle - b.angle);
      return ranked.flatMap(r => r.chain);
    }
  }

  // General fallback: radial sort in best-fit plane.
  const {center, u, v} = bestFitBasis(vertices, verts);
  return verts.slice().sort((a, b) => {
    const da = sub(vertices[a], center), db = sub(vertices[b], center);
    return Math.atan2(dot(da, v), dot(da, u)) - Math.atan2(dot(db, v), dot(db, u));
  });
}

function orientNewFaceLoop(mesh:EditableMeshData, loop:number[], viewDir?:V):{loop:number[],slot:number|null} {
  const dirMap = new Map<string, {a:number,b:number,slot:number}[]>();
  for (const f of mesh.faces) {
    for (const [a, b] of sides(f.indices)) {
      const k = key(a, b);
      if (!dirMap.has(k)) dirMap.set(k, []);
      dirMap.get(k)!.push({a, b, slot: f.materialSlot});
    }
  }
  let vote = 0;
  let inheritedSlot:number|null = null;
  for (const [u, v] of sides(loop)) {
    const list = dirMap.get(key(u, v));
    if (!list) continue;
    for (const item of list) {
      if (inheritedSlot === null) inheritedSlot = item.slot;
      if (item.a === v && item.b === u) vote++;
      else if (item.a === u && item.b === v) vote--;
    }
  }
  let oriented = loop.slice();
  if (vote < 0) {
    oriented.reverse();
  } else if (vote === 0 && viewDir && length(viewDir) > 1e-8) {
    const fn = newellNormal(mesh.vertices, oriented);
    if (dot(fn, viewDir) < 0) oriented.reverse();
  }
  return {loop: oriented, slot: inheritedSlot};
}

export function addVertex(mesh:EditableMeshData, position:V):MeshEditResult|null {
  if (!position.every(Number.isFinite)) return null;
  const vertices = [...mesh.vertices, [...position] as V];
  const idx = vertices.length - 1;
  return {
    mesh: {...mesh, vertices},
    selection: {kind: "Vertex", items: [idx]},
    message: "정점 1개 추가"
  };
}

// Blender Ctrl+RMB: add standalone vertex or extrude current selection to target local point.
export function extrudeToPoint(
  mesh:EditableMeshData,
  selection:Selection,
  position:V
):MeshEditResult|null {
  if (!position.every(Number.isFinite)) return null;
  if (!selection.items.length) return addVertex(mesh, position);
  const selectedVerts = vertexSelectionOf(mesh, selection);
  if (!selectedVerts.length) return addVertex(mesh, position);
  if (selection.kind === "Vertex" && selectedVerts.length === 1) {
    const src = selectedVerts[0];
    if (length(sub(position, mesh.vertices[src])) < 1e-7) return null;
    const vertices = [...mesh.vertices, [...position] as V];
    const nextIdx = vertices.length - 1;
    const looseEdges = cleanLooseEdges(mesh.faces, [...(mesh.looseEdges ?? []), [src, nextIdx]]);
    return {
      mesh: {...mesh, vertices, looseEdges},
      selection: {kind: "Vertex", items: [nextIdx]},
      message: "정점 및 선 추가"
    };
  }
  let center = zero();
  for (const i of selectedVerts) center = add(center, mesh.vertices[i]);
  center = mul(center, 1 / selectedVerts.length);
  const delta = sub(position, center);
  if (length(delta) < 1e-7) return null;
  const ext = extrude(mesh, selection, delta);
  if (ext) return {mesh: ext.mesh, selection: ext.selection, message: "커서 위치로 돌출"};
  return null;
}

// Blender F (bmo_contextual_create): make edge from 2 verts, face from 3+ verts / edges, or merge 2+ faces.
export function makeEdgeFace(
  mesh:EditableMeshData,
  selection:Selection,
  defaultSlot = 0,
  viewDir?:V
):MeshEditResult|null {
  if (!selection.items.length) return null;
  if (selection.kind === "Face") {
    if (selection.items.length < 2) return null;
    return dissolveFaces(mesh, selection, {useVerts: true});
  }

  const allEdges = meshEdges(mesh);
  const existingEdges = new Set(allEdges.map(e => key(...e)));
  const existingFaces = new Set(mesh.faces.map(f => canonicalFaceKey(f.indices)));

  // Blender smart boundary fill when 1 edge is selected.
  if (selection.kind === "Edge" && selection.items.length === 1) {
    const edge = allEdges[selection.items[0]];
    if (!edge) return null;
    const [a, b] = edge;
    const edgeFaceCount = new Map<string, number>();
    for (const f of mesh.faces) {
      for (const e of sides(f.indices)) {
        const k = key(...e);
        edgeFaceCount.set(k, (edgeFaceCount.get(k) ?? 0) + 1);
      }
    }
    if ((edgeFaceCount.get(key(a, b)) ?? 0) >= 2) return null;
    const boundaryNeighbors = (v:number, exclude:number) => {
      const out:number[] = [];
      for (const [u, w] of allEdges) {
        if ((edgeFaceCount.get(key(u, w)) ?? 0) >= 2) continue;
        const other = u === v ? w : w === v ? u : -1;
        if (other < 0 || other === exclude) continue;
        // Skip neighbors already forming an existing face with edge (a, b).
        const sharedExisting = mesh.faces.some(f => f.indices.includes(a) && f.indices.includes(b) && f.indices.includes(other));
        if (!sharedExisting) out.push(other);
      }
      return out;
    };
    const adjA = boundaryNeighbors(a, b);
    const adjB = boundaryNeighbors(b, a);
    const common = adjA.find(v => adjB.includes(v));
    let rawLoop:number[]|null = null;
    if (common !== undefined) {
      rawLoop = [a, b, common];
    } else if (adjA.length === 1 && adjB.length === 1 && adjA[0] !== adjB[0]) {
      rawLoop = [a, b, adjB[0], adjA[0]];
    }
    if (!rawLoop || existingFaces.has(canonicalFaceKey(rawLoop))) return null;
    const {loop, slot} = orientNewFaceLoop(mesh, rawLoop, viewDir);
    const faces = [...mesh.faces, {indices: loop, materialSlot: slot ?? defaultSlot}];
    const looseEdges = cleanLooseEdges(faces, mesh.looseEdges);
    const nextMesh:EditableMeshData = {...mesh, faces, looseEdges};
    const nextEdges = meshEdges(nextMesh);
    const newEdgeKey = rawLoop.length === 4 ? key(adjA[0], adjB[0]) : key(a, b);
    const newEdgeIdx = nextEdges.findIndex(e => key(...e) === newEdgeKey);
    return {
      mesh: nextMesh,
      selection: newEdgeIdx >= 0 ? {kind: "Edge", items: [newEdgeIdx]} : selection,
      message: "면 1개 생성"
    };
  }

  const verts = vertexSelectionOf(mesh, selection);
  if (verts.length < 2) return null;

  // 2 vertices -> create wire edge.
  if (verts.length === 2) {
    const [a, b] = verts;
    if (existingEdges.has(key(a, b))) return null;
    const looseEdges = cleanLooseEdges(mesh.faces, [...(mesh.looseEdges ?? []), [a, b]]);
    return {
      mesh: {...mesh, looseEdges},
      selection,
      message: "선 1개 생성"
    };
  }

  // 3+ vertices -> create face (triangle, quad, or N-gon).
  const vertSet = new Set(verts);
  const inducedEdges:Edge[] = selection.kind === "Edge"
    ? selection.items.map(i => allEdges[i]).filter((e):e is Edge => !!e)
    : allEdges.filter(([a, b]) => vertSet.has(a) && vertSet.has(b));
  const rawLoop = orderVerticesForFace(mesh.vertices, verts, inducedEdges);
  if (rawLoop.length < 3 || new Set(rawLoop).size !== rawLoop.length) return null;
  if (existingFaces.has(canonicalFaceKey(rawLoop))) return null;
  const {loop, slot} = orientNewFaceLoop(mesh, rawLoop, viewDir);
  const faces = [...mesh.faces, {indices: loop, materialSlot: slot ?? defaultSlot}];
  const looseEdges = cleanLooseEdges(faces, mesh.looseEdges);
  return {
    mesh: {...mesh, faces, looseEdges},
    selection,
    message: `${loop.length}각형 면 1개 생성`
  };
}

// Blender J (vert_connect_path): split shared face(s) between selected vertices.
export function connectVertexPath(mesh:EditableMeshData, selection:Selection):MeshEditResult|null {
  if (selection.kind !== "Vertex" || selection.items.length < 2) return null;
  let faces = mesh.faces.slice();
  let splits = 0;
  for (let p = 0; p < selection.items.length - 1; p++) {
    const a = selection.items[p], b = selection.items[p + 1];
    if (a === b) continue;
    const nextFaces:Face[] = [];
    for (const face of faces) {
      const ia = face.indices.indexOf(a), ib = face.indices.indexOf(b);
      const n = face.indices.length;
      if (ia >= 0 && ib >= 0) {
        const diff = Math.abs(ia - ib);
        if (diff > 1 && diff < n - 1) {
          const sliceLoop = (from:number, to:number) => {
            const idx:number[] = [];
            const uv:[number,number][]|undefined = face.uv ? [] : undefined;
            let k = from;
            while (true) {
              idx.push(face.indices[k]);
              if (uv && face.uv) uv.push(face.uv[k]);
              if (k === to) break;
              k = (k + 1) % n;
            }
            return uv ? {indices: idx, materialSlot: face.materialSlot, uv} : {indices: idx, materialSlot: face.materialSlot};
          };
          nextFaces.push(sliceLoop(ia, ib), sliceLoop(ib, ia));
          splits++;
          continue;
        }
      }
      nextFaces.push(face);
    }
    faces = nextFaces;
  }
  if (!splits) return null;
  return {
    mesh: {...mesh, faces, looseEdges: cleanLooseEdges(faces, mesh.looseEdges)},
    selection,
    message: `면 ${splits}개 분할`
  };
}

// Blender Subdivide: insert midpoints on selected edges and split affected faces cleanly.
export function subdivideEdges(mesh:EditableMeshData, selection:Selection):MeshEditResult|null {
  if (!selection.items.length) return null;
  const {edgeKeys} = selectionTargets(mesh, selection);
  if (!edgeKeys.size) return null;
  const vertices = mesh.vertices.slice();
  const midMap = new Map<string, number>();
  const getMid = (a:number, b:number) => {
    const k = key(a, b);
    if (!midMap.has(k)) {
      const m = mul(add(vertices[a], vertices[b]), 0.5);
      midMap.set(k, vertices.push(m) - 1);
    }
    return midMap.get(k)!;
  };
  const faces:Face[] = [];
  const createdFaceIds:number[] = [];
  for (const face of mesh.faces) {
    const {indices, materialSlot} = face;
    const n = indices.length;
    const splitPos:number[] = [];
    for (let i = 0; i < n; i++) {
      if (edgeKeys.has(key(indices[i], indices[(i + 1) % n]))) splitPos.push(i);
    }
    if (!splitPos.length) {
      faces.push(face);
      continue;
    }
    if (splitPos.length === n) {
      const mids = indices.map((a, i) => getMid(a, indices[(i + 1) % n]));
      if (n === 3) {
        const tris = [
          [indices[0], mids[0], mids[2]],
          [mids[0], indices[1], mids[1]],
          [mids[1], indices[2], mids[2]],
          [mids[0], mids[1], mids[2]]
        ];
        for (const tri of tris) {
          createdFaceIds.push(faces.length);
          faces.push({indices: tri, materialSlot});
        }
      } else {
        let center = zero();
        for (const id of indices) center = add(center, vertices[id]);
        const cIdx = vertices.push(mul(center, 1 / n)) - 1;
        for (let i = 0; i < n; i++) {
          createdFaceIds.push(faces.length);
          faces.push({indices: [indices[i], mids[i], cIdx, mids[(i + n - 1) % n]], materialSlot});
        }
      }
      continue;
    }
    const expanded:number[] = [];
    const midIndicesInLoop:number[] = [];
    for (let i = 0; i < n; i++) {
      const a = indices[i], b = indices[(i + 1) % n];
      expanded.push(a);
      if (edgeKeys.has(key(a, b))) {
        midIndicesInLoop.push(expanded.length);
        expanded.push(getMid(a, b));
      }
    }
    if (midIndicesInLoop.length === 2) {
      const [m0, m1] = midIndicesInLoop;
      const len = expanded.length;
      const build = (from:number, to:number) => {
        const out:number[] = [];
        let k = from;
        while (true) {
          out.push(expanded[k]);
          if (k === to) break;
          k = (k + 1) % len;
        }
        return out;
      };
      createdFaceIds.push(faces.length);
      faces.push({indices: build(m0, m1), materialSlot});
      createdFaceIds.push(faces.length);
      faces.push({indices: build(m1, m0), materialSlot});
    } else {
      createdFaceIds.push(faces.length);
      faces.push({indices: expanded, materialSlot});
    }
  }
  const looseEdges:Edge[] = [];
  for (const [a, b] of mesh.looseEdges ?? []) {
    if (edgeKeys.has(key(a, b))) {
      const m = getMid(a, b);
      looseEdges.push([a, m], [m, b]);
    } else {
      looseEdges.push([a, b]);
    }
  }
  const nextMesh:EditableMeshData = {...mesh, vertices, faces, looseEdges: cleanLooseEdges(faces, looseEdges)};
  let nextSelection:Selection;
  if (selection.kind === "Vertex") {
    nextSelection = {kind: "Vertex", items: [...midMap.values()]};
  } else if (selection.kind === "Face") {
    nextSelection = {kind: "Face", items: createdFaceIds};
  } else {
    const nextEdgeSet = new Set<string>();
    for (const eKey of edgeKeys) {
      const [a, b] = eKey.split(":").map(Number);
      const m = midMap.get(eKey);
      if (m !== undefined) {
        nextEdgeSet.add(key(a, m));
        nextEdgeSet.add(key(m, b));
      }
    }
    const items = meshEdges(nextMesh).flatMap((e, i) => nextEdgeSet.has(key(...e)) ? [i] : []);
    nextSelection = {kind: "Edge", items};
  }
  return {mesh: nextMesh, selection: nextSelection, message: `선 ${midMap.size}개 세분화`};
}

// Blender X / Delete menu: DEL_VERTS, DEL_EDGES, DEL_FACES, DEL_ONLYFACES, DEL_EDGESFACES.
export function deleteElements(
  mesh:EditableMeshData,
  selection:Selection,
  mode:DeleteMode
):MeshEditResult|null {
  if (!selection.items.length) return null;
  const {verts, edgeKeys, faces: selFaces} = selectionTargets(mesh, selection);

  if (mode === "vertices") {
    if (!verts.size) return null;
    const survivingFaces = mesh.faces.filter(f => !f.indices.some(i => verts.has(i)));
    const survivingLoose = mesh.looseEdges?.filter(([a, b]) => !verts.has(a) && !verts.has(b));
    const {mesh: next} = removeVertexIndices({...mesh, faces: survivingFaces, looseEdges: survivingLoose}, verts);
    return {
      mesh: next,
      selection: {kind: selection.kind, items: []},
      message: `정점 ${verts.size}개 삭제`
    };
  }

  if (mode === "edges") {
    if (!edgeKeys.size) return null;
    const affectedVerts = new Set<number>();
    for (const k of edgeKeys) {
      const [a, b] = k.split(":").map(Number);
      affectedVerts.add(a);
      affectedVerts.add(b);
    }
    const survivingFaces:Face[] = [];
    let removedFaces = 0;
    for (const f of mesh.faces) {
      if (sides(f.indices).some(e => edgeKeys.has(key(...e)))) {
        removedFaces++;
        for (const v of f.indices) affectedVerts.add(v);
      } else {
        survivingFaces.push(f);
      }
    }
    const survivingLoose = mesh.looseEdges?.filter(([a, b]) => !edgeKeys.has(key(a, b)));
    const used = new Set<number>();
    for (const f of survivingFaces) for (const v of f.indices) used.add(v);
    for (const [a, b] of survivingLoose ?? []) { used.add(a); used.add(b); }
    const orphaned = new Set<number>();
    for (const v of affectedVerts) if (!used.has(v)) orphaned.add(v);
    const {mesh: next} = removeVertexIndices({...mesh, faces: survivingFaces, looseEdges: survivingLoose}, orphaned);
    return {
      mesh: next,
      selection: {kind: selection.kind, items: []},
      message: `선 ${edgeKeys.size}개${removedFaces ? ` · 면 ${removedFaces}개` : ""} 삭제`
    };
  }

  if (mode === "faces") {
    if (!selFaces.size) return null;
    const affectedVerts = new Set<number>();
    const survivingFaces:Face[] = [];
    mesh.faces.forEach((f, idx) => {
      if (selFaces.has(idx)) {
        for (const v of f.indices) affectedVerts.add(v);
      } else {
        survivingFaces.push(f);
      }
    });
    const used = new Set<number>();
    for (const f of survivingFaces) for (const v of f.indices) used.add(v);
    for (const [a, b] of mesh.looseEdges ?? []) { used.add(a); used.add(b); }
    const orphaned = new Set<number>();
    for (const v of affectedVerts) if (!used.has(v)) orphaned.add(v);
    const {mesh: next} = removeVertexIndices({...mesh, faces: survivingFaces}, orphaned);
    return {
      mesh: next,
      selection: {kind: selection.kind, items: []},
      message: `면 ${selFaces.size}개 삭제`
    };
  }

  if (mode === "only_faces") {
    if (!selFaces.size) return null;
    const preservedEdges:Edge[] = [...(mesh.looseEdges ?? [])];
    const survivingFaces:Face[] = [];
    mesh.faces.forEach((f, idx) => {
      if (selFaces.has(idx)) {
        for (const e of sides(f.indices)) preservedEdges.push(e);
      } else {
        survivingFaces.push(f);
      }
    });
    return {
      mesh: {...mesh, faces: survivingFaces, looseEdges: cleanLooseEdges(survivingFaces, preservedEdges)},
      selection: {kind: selection.kind, items: []},
      message: `면만 ${selFaces.size}개 삭제 (선 유지)`
    };
  }

  // mode === "only_edges_faces"
  if (!edgeKeys.size && !selFaces.size) return null;
  const survivingFaces = mesh.faces.filter((f, idx) =>
    !selFaces.has(idx) && !sides(f.indices).some(e => edgeKeys.has(key(...e)))
  );
  const survivingLoose = mesh.looseEdges?.filter(([a, b]) => !edgeKeys.has(key(a, b)));
  if (survivingFaces.length === mesh.faces.length &&
      (survivingLoose?.length ?? 0) === (mesh.looseEdges?.length ?? 0)) return null;
  return {
    mesh: {...mesh, faces: survivingFaces, looseEdges: cleanLooseEdges(survivingFaces, survivingLoose)},
    selection: {kind: selection.kind, items: []},
    message: "선과 면만 삭제 (정점 유지)"
  };
}

// Simplify a face loop after vertex welding (strip consecutive duplicates and split/drop pinched loops).
function normalizeWeldedFace(face:Face, remap:(i:number)=>number):Face[] {
  const mapped = face.indices.map(remap);
  const hasUv = Array.isArray(face.uv) && face.uv.length === face.indices.length;
  const idx:number[] = [];
  const uv:[number,number][]|undefined = hasUv ? [] : undefined;
  for (let i = 0; i < mapped.length; i++) {
    const v = mapped[i];
    if (idx.length && idx[idx.length - 1] === v) continue;
    idx.push(v);
    if (uv && face.uv) uv.push(face.uv[i]);
  }
  while (idx.length > 1 && idx[0] === idx[idx.length - 1]) {
    idx.pop();
    uv?.pop();
  }
  if (idx.length < 3 || new Set(idx).size < 3) return [];
  // If a vertex repeats non-consecutively (pinched figure-8), extract simple sub-loops.
  if (new Set(idx).size < idx.length) {
    const out:Face[] = [];
    const stack:number[] = [];
    const uvStack:[number,number][] = [];
    for (let i = 0; i < idx.length; i++) {
      const v = idx[i];
      const pos = stack.indexOf(v);
      if (pos >= 0) {
        const subLoop = stack.splice(pos);
        const subUv = uv ? uvStack.splice(pos) : undefined;
        if (subLoop.length >= 3 && new Set(subLoop).size === subLoop.length) {
          out.push(subUv ? {indices: subLoop, materialSlot: face.materialSlot, uv: subUv} : {indices: subLoop, materialSlot: face.materialSlot});
        }
      }
      stack.push(v);
      if (uv) uvStack.push(uv[i]);
    }
    if (stack.length >= 3 && new Set(stack).size === stack.length) {
      out.push(uv ? {indices: stack, materialSlot: face.materialSlot, uv: uvStack} : {indices: stack, materialSlot: face.materialSlot});
    }
    return out;
  }
  return [uv ? {indices: idx, materialSlot: face.materialSlot, uv} : {indices: idx, materialSlot: face.materialSlot}];
}

function weldClusters(mesh:EditableMeshData, clusters:{members:number[],pos:V}[]):{mesh:EditableMeshData,reps:number[],removed:number}|null {
  const valid = clusters.filter(c => c.members.length >= 2);
  if (!valid.length) return null;
  const vertices = mesh.vertices.slice();
  const target = vertices.map((_, i) => i);
  const dropped = new Set<number>();
  const oldReps:number[] = [];
  let removed = 0;
  for (const {members, pos} of valid) {
    const rep = members[0];
    vertices[rep] = [...pos] as V;
    oldReps.push(rep);
    for (let i = 1; i < members.length; i++) {
      target[members[i]] = rep;
      dropped.add(members[i]);
      removed++;
    }
  }
  const seenFaces = new Set<string>();
  const faces:Face[] = [];
  for (const f of mesh.faces) {
    for (const next of normalizeWeldedFace(f, i => target[i])) {
      const fk = canonicalFaceKey(next.indices);
      if (seenFaces.has(fk)) continue;
      seenFaces.add(fk);
      faces.push(next);
    }
  }
  const loose = mesh.looseEdges?.map(([a, b]):Edge => [target[a], target[b]]);
  const {mesh: compacted, remap} = removeVertexIndices(
    {...mesh, vertices, faces, looseEdges: cleanLooseEdges(faces, loose)},
    dropped
  );
  const reps = [...new Set(oldReps.map(r => remap[r]).filter(r => r >= 0))];
  return {mesh: compacted, reps, removed};
}

// Blender M (Merge Vertices): At Center, At First, At Last, Collapse, By Distance.
export function mergeVertices(
  mesh:EditableMeshData,
  selection:Selection,
  mode:MergeMode,
  distance = 0.001
):MeshEditResult|null {
  const verts = vertexSelectionOf(mesh, selection);
  const clusters:{members:number[],pos:V}[] = [];
  const centroid = (ids:number[]):V => {
    let s = zero();
    for (const i of ids) s = add(s, mesh.vertices[i]);
    return mul(s, 1 / ids.length);
  };

  if (mode === "center") {
    if (verts.length < 2) return null;
    clusters.push({members: verts, pos: centroid(verts)});
  } else if (mode === "first") {
    if (selection.kind !== "Vertex" || verts.length < 2) return null;
    clusters.push({members: verts, pos: mesh.vertices[verts[0]]});
  } else if (mode === "last") {
    if (selection.kind !== "Vertex" || verts.length < 2) return null;
    const last = verts[verts.length - 1];
    clusters.push({members: [last, ...verts.slice(0, -1)], pos: mesh.vertices[last]});
  } else if (mode === "collapse") {
    if (verts.length < 2) return null;
    const {edgeKeys} = selectionTargets(mesh, selection);
    const adj = new Map<number, number[]>();
    for (const v of verts) adj.set(v, []);
    for (const k of edgeKeys) {
      const [a, b] = k.split(":").map(Number);
      if (adj.has(a) && adj.has(b)) {
        adj.get(a)!.push(b);
        adj.get(b)!.push(a);
      }
    }
    const visited = new Set<number>();
    for (const v of verts) {
      if (visited.has(v)) continue;
      const comp:number[] = [];
      const queue = [v];
      visited.add(v);
      while (queue.length) {
        const cur = queue.pop()!;
        comp.push(cur);
        for (const nb of adj.get(cur)!) {
          if (!visited.has(nb)) { visited.add(nb); queue.push(nb); }
        }
      }
      if (comp.length >= 2) clusters.push({members: comp, pos: centroid(comp)});
    }
    if (!clusters.length) clusters.push({members: verts, pos: centroid(verts)});
  } else {
    // mode === "distance" (Remove Doubles)
    const thresh = Number.isFinite(distance) && distance >= 0 ? distance : 0.001;
    const targets = verts.length >= 2 ? verts : mesh.vertices.map((_, i) => i);
    if (targets.length < 2) return null;
    const parent = new Map<number, number>(targets.map(i => [i, i]));
    const find = (x:number):number => {
      let r = x;
      while (parent.get(r) !== r) r = parent.get(r)!;
      let c = x;
      while (parent.get(c) !== r) { const p = parent.get(c)!; parent.set(c, r); c = p; }
      return r;
    };
    const unite = (a:number, b:number) => {
      const ra = find(a), rb = find(b);
      if (ra !== rb) parent.set(rb, ra);
    };
    const cellSize = Math.max(thresh, 1e-6);
    const grid = new Map<string, number[]>();
    const coords = (p:V) => [Math.floor(p[0] / cellSize), Math.floor(p[1] / cellSize), Math.floor(p[2] / cellSize)];
    for (const i of targets) {
      const [cx, cy, cz] = coords(mesh.vertices[i]);
      const ck = `${cx},${cy},${cz}`;
      if (!grid.has(ck)) grid.set(ck, []);
      grid.get(ck)!.push(i);
    }
    const threshSq = thresh * thresh + 1e-18;
    for (const i of targets) {
      const pi = mesh.vertices[i];
      const [cx, cy, cz] = coords(pi);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dz = -1; dz <= 1; dz++) {
            const bucket = grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
            if (!bucket) continue;
            for (const j of bucket) {
              if (j <= i) continue;
              const pj = mesh.vertices[j];
              const dSq = (pi[0] - pj[0]) ** 2 + (pi[1] - pj[1]) ** 2 + (pi[2] - pj[2]) ** 2;
              if (dSq <= threshSq) unite(i, j);
            }
          }
        }
      }
    }
    const groups = new Map<number, number[]>();
    for (const i of targets) {
      const r = find(i);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r)!.push(i);
    }
    for (const members of groups.values()) {
      if (members.length >= 2) clusters.push({members, pos: centroid(members)});
    }
  }

  const welded = weldClusters(mesh, clusters);
  if (!welded) return null;
  return {
    mesh: welded.mesh,
    selection: {kind: "Vertex", items: welded.reps},
    message: `정점 ${welded.removed}개 병합됨`
  };
}

// Merge a connected component of faces into a single simple boundary polygon (BMesh region join).
export function mergeFaceComponent(
  allFaces:(Face|null)[],
  compIds:number[]
):{face:Face,interiorVerts:number[],dissolvedEndpoints:number[]}|null {
  if (compIds.length < 2) return null;
  const edgeUses = new Map<string, {idx:number,a:number,b:number}[]>();
  for (const id of compIds) {
    const f = allFaces[id];
    if (!f) return null;
    for (const [a, b] of sides(f.indices)) {
      const k = key(a, b);
      if (!edgeUses.has(k)) edgeUses.set(k, []);
      edgeUses.get(k)!.push({idx: id, a, b});
    }
  }
  const adj = new Map<number, {other:number,flip:boolean}[]>();
  for (const id of compIds) adj.set(id, []);
  for (const list of edgeUses.values()) {
    if (list.length > 2) return null; // non-manifold inside group
    if (list.length === 2) {
      const [u, v] = list;
      const sameDir = u.a === v.a;
      adj.get(u.idx)!.push({other: v.idx, flip: sameDir});
      adj.get(v.idx)!.push({other: u.idx, flip: sameDir});
    }
  }
  // Propagate consistent orientation across the component.
  const orient = new Map<number, number>([[compIds[0], 1]]);
  const queue = [compIds[0]];
  while (queue.length) {
    const cur = queue.shift()!;
    const sign = orient.get(cur)!;
    for (const {other, flip} of adj.get(cur)!) {
      const expected = flip ? -sign : sign;
      if (!orient.has(other)) {
        orient.set(other, expected);
        queue.push(other);
      } else if (orient.get(other) !== expected) {
        return null; // non-orientable Möbius-like patch
      }
    }
  }
  if (orient.size !== compIds.length) return null; // disconnected

  const directedCount = new Map<string, number>();
  const allVerts = new Set<number>();
  const dissolvedEndpoints = new Set<number>();
  const boundaryNext = new Map<number, number[]>();
  const boundaryIn = new Map<number, number>();
  for (const id of compIds) {
    const f = allFaces[id]!;
    const ids = orient.get(id) === 1 ? f.indices : f.indices.slice().reverse();
    for (const v of ids) allVerts.add(v);
    for (const [a, b] of sides(ids)) {
      const k = key(a, b);
      directedCount.set(k, (directedCount.get(k) ?? 0) + 1);
    }
  }
  for (const id of compIds) {
    const f = allFaces[id]!;
    const ids = orient.get(id) === 1 ? f.indices : f.indices.slice().reverse();
    for (const [a, b] of sides(ids)) {
      const k = key(a, b);
      if (directedCount.get(k) === 2) {
        dissolvedEndpoints.add(a);
        dissolvedEndpoints.add(b);
      } else if (directedCount.get(k) === 1) {
        if (!boundaryNext.has(a)) boundaryNext.set(a, []);
        boundaryNext.get(a)!.push(b);
        boundaryIn.set(b, (boundaryIn.get(b) ?? 0) + 1);
      }
    }
  }
  if (!boundaryNext.size) return null;
  for (const [v, outs] of boundaryNext) {
    if (outs.length !== 1 || boundaryIn.get(v) !== 1) return null; // pinched / figure-8 boundary
  }
  const start = boundaryNext.keys().next().value!;
  const loop:number[] = [];
  const seen = new Set<number>();
  let curr = start;
  while (!seen.has(curr)) {
    seen.add(curr);
    loop.push(curr);
    curr = boundaryNext.get(curr)![0];
  }
  if (curr !== start || loop.length !== boundaryNext.size || loop.length < 3) {
    return null; // multiple boundary loops (hole) or degenerate
  }
  const loopSet = new Set(loop);
  const interiorVerts = [...allVerts].filter(v => !loopSet.has(v));
  return {
    face: {indices: loop, materialSlot: allFaces[compIds[0]]!.materialSlot},
    interiorVerts,
    dissolvedEndpoints: [...dissolvedEndpoints]
  };
}

// Blender use_verts=True cleanup: dissolve valence-2 candidate vertices without breaking faces.
function cleanupValence2Vertices(
  faces:(Face|null)[],
  looseEdges:Edge[],
  candidates:Set<number>
):Set<number> {
  const dropped = new Set<number>();
  let progress = true;
  while (progress) {
    progress = false;
    for (const v of candidates) {
      if (dropped.has(v)) continue;
      const incidentFaces:number[] = [];
      const neighborSet = new Set<number>();
      for (let fi = 0; fi < faces.length; fi++) {
        const f = faces[fi];
        if (!f) continue;
        const pos = f.indices.indexOf(v);
        if (pos < 0) continue;
        incidentFaces.push(fi);
        const n = f.indices.length;
        neighborSet.add(f.indices[(pos + n - 1) % n]);
        neighborSet.add(f.indices[(pos + 1) % n]);
      }
      const incidentLoose:number[] = [];
      for (let li = 0; li < looseEdges.length; li++) {
        const [a, b] = looseEdges[li];
        if (a === v) { incidentLoose.push(li); neighborSet.add(b); }
        else if (b === v) { incidentLoose.push(li); neighborSet.add(a); }
      }
      if (neighborSet.size === 0) {
        dropped.add(v);
        progress = true;
        continue;
      }
      if (neighborSet.size !== 2) continue;
      if (incidentFaces.length > 0 && incidentLoose.length === 0) {
        const [n1, n2] = [...neighborSet];
        const canStrip = incidentFaces.every(fi => {
          const ids = faces[fi]!.indices;
          return ids.length > 3 && ids.indexOf(v) >= 0;
        });
        if (!canStrip) continue;
        // Make sure removing v won't produce duplicate adjacent edges inside any incident face.
        let safe = true;
        for (const fi of incidentFaces) {
          const nextIds = faces[fi]!.indices.filter(x => x !== v);
          if (nextIds.length < 3 || new Set(nextIds).size !== nextIds.length) { safe = false; break; }
          // Ensure n1 and n2 weren't already adjacent elsewhere in the face.
          let adjCount = 0;
          for (const [a, b] of sides(nextIds)) if (key(a, b) === key(n1, n2)) adjCount++;
          if (adjCount > 1) { safe = false; break; }
        }
        if (!safe) continue;
        for (const fi of incidentFaces) {
          const f = faces[fi]!;
          const pos = f.indices.indexOf(v);
          const nextIds = f.indices.slice();
          nextIds.splice(pos, 1);
          const nextUv = f.uv && f.uv.length === f.indices.length ? f.uv.filter((_, idx) => idx !== pos) : undefined;
          faces[fi] = nextUv ? {indices: nextIds, materialSlot: f.materialSlot, uv: nextUv} : {indices: nextIds, materialSlot: f.materialSlot};
        }
        dropped.add(v);
        progress = true;
      } else if (incidentFaces.length === 0 && incidentLoose.length === 2) {
        const [n1, n2] = [...neighborSet];
        for (let i = incidentLoose.length - 1; i >= 0; i--) looseEdges.splice(incidentLoose[i], 1);
        if (n1 !== n2) looseEdges.push([n1, n2]);
        dropped.add(v);
        progress = true;
      }
    }
  }
  return dropped;
}

// Blender Dissolve Faces: merge contiguous islands of selected faces into single face(s).
export function dissolveFaces(
  mesh:EditableMeshData,
  selection:Selection,
  options:{useVerts?:boolean} = {}
):MeshEditResult|null {
  const useVerts = options.useVerts ?? true;
  const {faces: selFaces} = selectionTargets(mesh, selection);
  if (selFaces.size < 2) return null;

  const faceAdj = new Map<number, Set<number>>();
  for (const id of selFaces) faceAdj.set(id, new Set());
  const edgeToFaces = new Map<string, number[]>();
  for (const id of selFaces) {
    for (const e of sides(mesh.faces[id].indices)) {
      const k = key(...e);
      if (!edgeToFaces.has(k)) edgeToFaces.set(k, []);
      edgeToFaces.get(k)!.push(id);
    }
  }
  for (const list of edgeToFaces.values()) {
    if (list.length === 2) {
      faceAdj.get(list[0])!.add(list[1]);
      faceAdj.get(list[1])!.add(list[0]);
    }
  }

  const visited = new Set<number>();
  const faces:(Face|null)[] = mesh.faces.slice();
  const looseEdges:Edge[] = (mesh.looseEdges ?? []).slice();
  const candidates = new Set<number>();
  const mergedMarkers = new Set<number>();
  let mergedCount = 0;

  for (const id of selFaces) {
    if (visited.has(id)) continue;
    const comp:number[] = [];
    const queue = [id];
    visited.add(id);
    while (queue.length) {
      const cur = queue.pop()!;
      comp.push(cur);
      for (const nb of faceAdj.get(cur)!) {
        if (!visited.has(nb)) { visited.add(nb); queue.push(nb); }
      }
    }
    if (comp.length < 2) continue;
    const merged = mergeFaceComponent(faces, comp);
    if (!merged) continue;
    faces[comp[0]] = merged.face;
    mergedMarkers.add(comp[0]);
    for (let i = 1; i < comp.length; i++) faces[comp[i]] = null;
    for (const v of merged.interiorVerts) candidates.add(v);
    for (const v of merged.dissolvedEndpoints) candidates.add(v);
    mergedCount += comp.length;
  }

  if (!mergedCount) return null;
  const dropped = useVerts ? cleanupValence2Vertices(faces, looseEdges, candidates) : new Set<number>();
  // Always drop completely isolated interior vertices that belonged solely to the dissolved faces.
  const used = new Set<number>();
  for (const f of faces) if (f) for (const v of f.indices) used.add(v);
  for (const [a, b] of looseEdges) { used.add(a); used.add(b); }
  for (const v of candidates) if (!used.has(v)) dropped.add(v);

  const compactedFaces:Face[] = [];
  const selectedMerged:number[] = [];
  faces.forEach((f, oldIdx) => {
    if (!f) return;
    if (mergedMarkers.has(oldIdx)) selectedMerged.push(compactedFaces.length);
    compactedFaces.push(f);
  });
  const {mesh: next} = removeVertexIndices({...mesh, faces: compactedFaces, looseEdges}, dropped);
  return {
    mesh: next,
    selection: {kind: "Face", items: selectedMerged},
    message: `면 ${mergedCount}개 합치기(디졸브) 완료`
  };
}

// Blender Dissolve Edges: dissolve selected interior edges & merge adjacent faces (preserving unselected edges).
export function dissolveEdges(
  mesh:EditableMeshData,
  selection:Selection,
  options:{useVerts?:boolean} = {}
):MeshEditResult|null {
  const useVerts = options.useVerts ?? true;
  const {edgeKeys} = selectionTargets(mesh, selection);
  if (!edgeKeys.size) return null;

  const faces:(Face|null)[] = mesh.faces.slice();
  const looseEdges:Edge[] = [];
  const candidates = new Set<number>();
  let dissolvedCount = 0;

  for (const [a, b] of mesh.looseEdges ?? []) {
    if (edgeKeys.has(key(a, b))) {
      candidates.add(a);
      candidates.add(b);
      dissolvedCount++;
    } else {
      looseEdges.push([a, b]);
    }
  }

  for (const targetKey of edgeKeys) {
    const owners:number[] = [];
    for (let i = 0; i < faces.length; i++) {
      const f = faces[i];
      if (!f) continue;
      if (sides(f.indices).some(e => key(...e) === targetKey)) owners.push(i);
    }
    if (owners.length !== 2) continue;
    const [f1, f2] = owners;
    // Refuse if f1 and f2 also share an UNSELECTED edge (would silently erase unselected geometry).
    const edges1 = new Set(sides(faces[f1]!.indices).map(e => key(...e)));
    const sharedAllSelected = sides(faces[f2]!.indices).every(e => {
      const k = key(...e);
      return !edges1.has(k) || edgeKeys.has(k);
    });
    if (!sharedAllSelected) continue;
    const merged = mergeFaceComponent(faces, [f1, f2]);
    if (!merged) continue;
    faces[f1] = merged.face;
    faces[f2] = null;
    for (const v of merged.interiorVerts) candidates.add(v);
    for (const v of merged.dissolvedEndpoints) candidates.add(v);
    dissolvedCount++;
  }

  if (!dissolvedCount) return null;
  const dropped = useVerts ? cleanupValence2Vertices(faces, looseEdges, candidates) : new Set<number>();
  const used = new Set<number>();
  for (const f of faces) if (f) for (const v of f.indices) used.add(v);
  for (const [a, b] of looseEdges) { used.add(a); used.add(b); }
  for (const v of candidates) if (!used.has(v)) dropped.add(v);

  const survivingFaces = faces.filter((f):f is Face => f !== null);
  const {mesh: next} = removeVertexIndices({...mesh, faces: survivingFaces, looseEdges}, dropped);
  return {
    mesh: next,
    selection: {kind: selection.kind, items: []},
    message: `선 ${dissolvedCount}개 디졸브 완료`
  };
}

// Blender Dissolve Vertices: remove selected vertices while healing surrounding faces/wires.
export function dissolveVertices(mesh:EditableMeshData, selection:Selection):MeshEditResult|null {
  const verts = vertexSelectionOf(mesh, selection);
  if (!verts.length) return null;

  const faces:(Face|null)[] = mesh.faces.slice();
  const looseEdges:Edge[] = (mesh.looseEdges ?? []).slice();
  const dropped = new Set<number>();
  let dissolvedCount = 0;

  for (const v of verts) {
    const incidentFaces:number[] = [];
    for (let i = 0; i < faces.length; i++) {
      const f = faces[i];
      if (f && f.indices.includes(v)) incidentFaces.push(i);
    }
    const incidentLoose:number[] = [];
    for (let i = 0; i < looseEdges.length; i++) {
      if (looseEdges[i][0] === v || looseEdges[i][1] === v) incidentLoose.push(i);
    }

    if (incidentFaces.length === 0 && incidentLoose.length === 0) {
      dropped.add(v);
      dissolvedCount++;
      continue;
    }
    if (incidentFaces.length === 0 && incidentLoose.length === 1) {
      looseEdges.splice(incidentLoose[0], 1);
      dropped.add(v);
      dissolvedCount++;
      continue;
    }
    if (incidentFaces.length === 0 && incidentLoose.length === 2) {
      const e1 = looseEdges[incidentLoose[0]], e2 = looseEdges[incidentLoose[1]];
      const a = e1[0] === v ? e1[1] : e1[0];
      const b = e2[0] === v ? e2[1] : e2[0];
      for (let i = incidentLoose.length - 1; i >= 0; i--) looseEdges.splice(incidentLoose[i], 1);
      if (a !== b) looseEdges.push([a, b]);
      dropped.add(v);
      dissolvedCount++;
      continue;
    }
    if (incidentLoose.length > 0) continue; // mixed wire + face vertex: preserve safely

    if (incidentFaces.length === 1) {
      const fi = incidentFaces[0];
      const f = faces[fi]!;
      if (f.indices.length <= 3) continue; // cannot dissolve corner of a triangle
      const pos = f.indices.indexOf(v);
      const nextIds = f.indices.slice();
      nextIds.splice(pos, 1);
      const nextUv = f.uv && f.uv.length === f.indices.length ? f.uv.filter((_, idx) => idx !== pos) : undefined;
      faces[fi] = nextUv ? {indices: nextIds, materialSlot: f.materialSlot, uv: nextUv} : {indices: nextIds, materialSlot: f.materialSlot};
      dropped.add(v);
      dissolvedCount++;
      continue;
    }

    // Vertex shared by 2+ faces: merge incident faces into one surrounding polygon.
    const merged = mergeFaceComponent(faces, incidentFaces);
    if (!merged) continue;
    let loop = merged.face.indices;
    if (loop.includes(v)) {
      if (loop.length <= 3) continue;
      loop = loop.filter(x => x !== v);
    }
    if (loop.length < 3 || new Set(loop).size !== loop.length) continue;
    faces[incidentFaces[0]] = {indices: loop, materialSlot: merged.face.materialSlot};
    for (let i = 1; i < incidentFaces.length; i++) faces[incidentFaces[i]] = null;
    dropped.add(v);
    for (const iv of merged.interiorVerts) dropped.add(iv);
    dissolvedCount++;
  }

  if (!dissolvedCount) return null;
  const survivingFaces = faces.filter((f):f is Face => f !== null);
  // Only drop vertices in `dropped` that have no remaining references.
  const used = new Set<number>();
  for (const f of survivingFaces) for (const x of f.indices) used.add(x);
  for (const [a, b] of looseEdges) { used.add(a); used.add(b); }
  const safeDrop = new Set<number>();
  for (const v of dropped) if (!used.has(v)) safeDrop.add(v);

  const {mesh: next} = removeVertexIndices({...mesh, faces: survivingFaces, looseEdges}, safeDrop);
  return {
    mesh: next,
    selection: {kind: "Vertex", items: []},
    message: `정점 ${dissolvedCount}개 디졸브 완료`
  };
}

// Blender Limited Dissolve: dissolve nearly-coplanar interior edges (same material) and collinear boundary vertices.
export function limitedDissolve(
  mesh:EditableMeshData,
  selection:Selection,
  maxAngleDeg = 5
):MeshEditResult|null {
  const angleRad = Math.max(0, Math.min(180, Number.isFinite(maxAngleDeg) ? maxAngleDeg : 5)) * Math.PI / 180;
  const cosThresh = Math.cos(angleRad);
  const scoped = selection.items.length > 0;
  const scopeTargets = scoped ? selectionTargets(mesh, selection) : null;

  const faces:(Face|null)[] = mesh.faces.slice();
  const looseEdges:Edge[] = (mesh.looseEdges ?? []).slice();
  const candidates = new Set<number>();
  let dissolvedEdgesCount = 0;

  // Pass 1: iteratively dissolve coplanar interior edges (same materialSlot).
  let progress = true;
  while (progress) {
    progress = false;
    const edgeOwners = new Map<string, number[]>();
    for (let i = 0; i < faces.length; i++) {
      const f = faces[i];
      if (!f) continue;
      for (const e of sides(f.indices)) {
        const k = key(...e);
        if (scopeTargets && !scopeTargets.edgeKeys.has(k)) continue;
        if (!edgeOwners.has(k)) edgeOwners.set(k, []);
        edgeOwners.get(k)!.push(i);
      }
    }
    for (const [k, owners] of edgeOwners) {
      if (owners.length !== 2) continue;
      const [f1, f2] = owners;
      if (!faces[f1] || !faces[f2]) continue;
      if (faces[f1]!.materialSlot !== faces[f2]!.materialSlot) continue;
      const n1 = newellNormal(mesh.vertices, faces[f1]!.indices);
      const n2 = newellNormal(mesh.vertices, faces[f2]!.indices);
      if (dot(n1, n2) < cosThresh - 1e-9) continue;
      const merged = mergeFaceComponent(faces, [f1, f2]);
      if (!merged) continue;
      faces[f1] = merged.face;
      faces[f2] = null;
      for (const v of merged.interiorVerts) candidates.add(v);
      for (const v of merged.dissolvedEndpoints) candidates.add(v);
      const [a, b] = k.split(":").map(Number);
      candidates.add(a);
      candidates.add(b);
      dissolvedEdgesCount++;
      progress = true;
      break;
    }
  }

  // Pass 2: dissolve collinear valence-2 vertices within angle threshold.
  const vertScope = scopeTargets ? scopeTargets.verts : new Set(mesh.vertices.map((_, i) => i));
  const collinearCandidates = new Set<number>();
  for (const v of vertScope) {
    const neighbors = new Set<number>();
    for (const f of faces) {
      if (!f) continue;
      const pos = f.indices.indexOf(v);
      if (pos < 0) continue;
      const n = f.indices.length;
      neighbors.add(f.indices[(pos + n - 1) % n]);
      neighbors.add(f.indices[(pos + 1) % n]);
    }
    for (const [a, b] of looseEdges) {
      if (a === v) neighbors.add(b);
      else if (b === v) neighbors.add(a);
    }
    if (neighbors.size === 2) {
      const [a, b] = [...neighbors];
      const d1 = unit(sub(mesh.vertices[v], mesh.vertices[a]));
      const d2 = unit(sub(mesh.vertices[b], mesh.vertices[v]));
      if (dot(d1, d2) >= cosThresh - 1e-9) collinearCandidates.add(v);
    }
  }
  const dropped = cleanupValence2Vertices(faces, looseEdges, new Set([...candidates, ...collinearCandidates]));
  const used = new Set<number>();
  for (const f of faces) if (f) for (const v of f.indices) used.add(v);
  for (const [a, b] of looseEdges) { used.add(a); used.add(b); }
  for (const v of candidates) if (!used.has(v)) dropped.add(v);

  if (!dissolvedEdgesCount && !dropped.size) return null;
  const survivingFaces = faces.filter((f):f is Face => f !== null);
  const {mesh: next} = removeVertexIndices({...mesh, faces: survivingFaces, looseEdges}, dropped);
  return {
    mesh: next,
    selection: {kind: selection.kind, items: []},
    message: `제한 디졸브 완료 (선 ${dissolvedEdgesCount}개 · 정점 ${dropped.size}개 정리)`
  };
}
