type V = [number,number,number];
type Edge = [number,number];
type Face = {indices:number[],materialSlot:number};
export interface EditableMeshData {
  vertices:V[];
  faces:Face[];
  looseEdges?:Edge[];
}
type Selection = {kind:"Vertex"|"Edge"|"Face",items:number[]};
type Result = {mesh:EditableMeshData,selection:Selection,amount:number};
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

// Remove obsolete interior vertices without changing the order of surviving faces.
function compact(mesh:EditableMeshData) {
  const used=new Set<number>();
  for (const f of mesh.faces) for (const i of f.indices) used.add(i);
  for (const e of mesh.looseEdges??[]) for (const i of e) used.add(i);
  if (used.size===mesh.vertices.length) return mesh;
  const remap:number[]=[];
  let next=0;
  const vertices=mesh.vertices.filter((_,i)=>{
    if (!used.has(i)) return false;
    remap[i]=next++;
    return true;
  });
  return {...mesh,vertices,faces:mesh.faces.map(f=>({...f,indices:f.indices.map(i=>remap[i])})),
    looseEdges:mesh.looseEdges?.map(([a,b]):Edge=>[remap[a],remap[b]])};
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
  return {mesh:compact({...mesh,vertices,faces,looseEdges}),selection:{kind,items:selected},amount:length(delta)};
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
  return {mesh:compact({...mesh,vertices,faces}),selection:{kind:"Face",items:selected},amount};
}
