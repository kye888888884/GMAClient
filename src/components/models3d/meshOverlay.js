import * as THREE from "three";
import { displayPoint } from "./gmSpace.js";
import { meshEdges, partMatrix, toEditable, writeFaces } from "./editableMesh.js";
import { movedVertices, vertexIds } from "./transform.js";

const orange=0xff9900;

// The cage uses the shared mesh, never the diagonals from render triangulation.
export function createCage(scene,part,selection) {
  const mesh=toEditable(part);
  const edges=meshEdges(mesh);
  const {editing,kind,items}=selection;
  const points=new THREE.BufferAttribute(new Float32Array(mesh.vertices.length*3),3);
  const objects=[];
  function add(Type,material,indices,order) {
    if (indices && !indices.length) {material.dispose();return;}
    const geometry=new THREE.BufferGeometry().setAttribute("position",points);
    if (indices) geometry.setIndex(indices);
    material.depthWrite=false;
    const object=new Type(geometry,material);
    object.renderOrder=order;
    object.frustumCulled=false;
    scene.add(object);
    objects.push(object);
  }
  function lines(indices,color,order) {
    add(THREE.LineSegments,new THREE.LineBasicMaterial({color}),indices,order);
  }
  function dots(indices,size,color,order) {
    add(THREE.Points,new THREE.PointsMaterial({color,size,sizeAttenuation:false}),indices,order);
  }
  lines(edges.flat(),editing?0x202327:orange,6);
  if (editing) {
    const selected=vertexIds(mesh,selection);
    if (kind==="Face") {
      const indices=[];
      const boundary=new Set();
      for (const id of items) {
        const face=mesh.faces[id].indices;
        indices.push(...face.slice(0,3));
        if (face.length===4) indices.push(face[0],face[2],face[3]);
        for (let i=0;i<face.length;i++) {
          const a=face[i],b=face[(i+1)%face.length];
          boundary.add(Math.min(a,b)+":"+Math.max(a,b));
        }
      }
      add(THREE.Mesh,new THREE.MeshBasicMaterial({color:orange,side:THREE.DoubleSide,transparent:true,
        opacity:0.48,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1}),indices,5);
      lines(edges.filter(([a,b])=>boundary.has(Math.min(a,b)+":"+Math.max(a,b))).flat(),orange,7);
    }
    if (kind==="Edge") lines(items.flatMap(id=>edges[id]),orange,7);
    if (kind==="Vertex") {
      dots(null,9,0xffffff,8);
      dots(null,6,0x111315,9);
    }
    dots([...selected],8,orange,10);
  }
  const frame=partMatrix(part);
  const point=new THREE.Vector3();
  function update(data=mesh,delta) {
    const matrix=delta ? delta.clone().multiply(frame) : frame;
    data.vertices.forEach((v,i)=>{
      point.fromArray(v).applyMatrix4(matrix);
      points.setXYZ(i,point.x,point.y,point.z);
    });
    points.needsUpdate=true;
  }
  update();
  return {mesh,edges,points,update,visible(value){objects.forEach(o=>o.visible=value);},dispose(){
    for (const o of objects) {o.removeFromParent();o.geometry.dispose();o.material.dispose();}
  }};
}

export function pick(camera,objects,cage,selection,mouse,rect) {
  camera.updateMatrixWorld();
  const ray=new THREE.Raycaster();
  function cast(x,y) {
    ray.setFromCamera({x:2*x/rect.width-1,y:1-2*y/rect.height},camera);
    return ray.intersectObjects(objects,false)[0];
  }
  if (!selection.editing || selection.kind==="Face") {
    const hit=cast(mouse.x,mouse.y);
    if (!hit) return;
    const offset=3*hit.faceIndex;
    const range=hit.object.userData.ranges.find(r=>r.start<=offset && offset<r.start+r.count);
    if (!selection.editing) return range?.index;
    if (range?.index===selection.objects[0]) return range.triangleFaces[(offset-range.start)/3];
    return;
  }
  if (!cage) return;
  const {points,edges}=cage;
  const screen=Array.from({length:points.count},(_,i)=>{
    const v=displayPoint(new THREE.Vector3().fromBufferAttribute(points,i),camera.userData.zUp).project(camera);
    return v.set((v.x+1)*rect.width/2,(1-v.y)*rect.height/2,v.z);
  });
  // Reject candidates behind a nearer surface, including the back edges of a box.
  const candidates=[];
  function test(id,x,y,z) {
    const d=(x-mouse.x)**2+(y-mouse.y)**2;
    if (d<=100 && z>=-1 && z<=1) candidates.push({id,d,x,y,z});
  }
  if (selection.kind==="Vertex") screen.forEach(({x,y,z},i)=>test(i,x,y,z));
  else edges.forEach(([i,j],id)=>{
    const a=screen[i],b=screen[j],x=b.x-a.x,y=b.y-a.y;
    const t=THREE.MathUtils.clamp(((mouse.x-a.x)*x+(mouse.y-a.y)*y)/(x*x+y*y||1),0,1);
    test(id,a.x+x*t,a.y+y*t,a.z+(b.z-a.z)*t);
  });
  candidates.sort((a,b)=>a.d-b.d || a.z-b.z);
  for (const {x,y,z,id} of candidates) {
    const hit=cast(x,y);
    if (!hit || hit.point.project(camera).z>=z-1e-7) return id;
  }
}

// Only snapshot selected spans of the merged vertex buffers. No React state or
// model data is mutated while dragging. Restore these spans before compilation.
export function beginPreview(target,objects,cages) {
  const selected=new Set(target.indices);
  const spans=[];
  for (const object of objects) {
    const {geometry}=object;
    for (const range of object.userData.ranges) {
      if (!selected.has(range.index)) continue;
      const {start,count}=range;
      const backup={};
      for (const key of ["position","normal","uv"]) {
        const {array,itemSize}=geometry.attributes[key];
        backup[key]=array.slice(start*itemSize,(start+count)*itemSize);
      }
      spans.push({geometry,range,backup});
      object.frustumCulled=false;
    }
  }
  const point=new THREE.Vector3(),normalMatrix=new THREE.Matrix3();
  function update(delta) {
    const edit=target.ids && delta && movedVertices(target.parts[target.indices[0]],target.ids,delta.matrix);
    if (delta) normalMatrix.getNormalMatrix(delta.matrix);
    for (const {geometry,range,backup} of spans) {
      const {start,count}=range;
      const {position,normal,uv}=geometry.attributes;
      if (!delta) {
        position.array.set(backup.position,start*3);
        normal.array.set(backup.normal,start*3);
        uv.array.set(backup.uv,start*2);
      } else if (edit) writeFaces(edit,range.faceIds,geometry.attributes,start);
      else {
        for (let i=0;i<count;i++) {
          point.fromArray(backup.position,i*3).applyMatrix4(delta.matrix);
          position.setXYZ(start+i,point.x,point.y,point.z);
          point.fromArray(backup.normal,i*3).applyNormalMatrix(normalMatrix);
          normal.setXYZ(start+i,point.x,point.y,point.z);
        }
      }
      position.needsUpdate=normal.needsUpdate=uv.needsUpdate=true;
    }
    for (const cage of cages.values()) cage.update(edit?.editableMesh,edit ? null : delta?.matrix);
  }
  return {update,restore(){
    update(null);
    for (const o of objects) o.frustumCulled=true;
  }};
}
