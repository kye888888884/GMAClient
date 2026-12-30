import * as THREE from "three";
import { displayPoint } from "./gmSpace.js";
import { meshEdges, partMatrix, toEditable, triangulateFace, writeFaces } from "./editableMesh.js";
import { movedVertices, vertexIds } from "./transform.js";
import { clipPolygonPlane, clipSegmentZ, pointInPolygon, segmentIntersectsRect } from "../room3d/boxSelect.js";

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
        const face=mesh.faces[id]?.indices;
        if (!face || face.length<3) continue;
        for (const k of triangulateFace(mesh.vertices,face)) indices.push(face[k]);
        for (let i=0;i<face.length;i++) {
          const a=face[i],b=face[(i+1)%face.length];
          boundary.add(Math.min(a,b)+":"+Math.max(a,b));
        }
      }
      add(THREE.Mesh,new THREE.MeshBasicMaterial({color:orange,side:THREE.DoubleSide,transparent:true,
        opacity:0.48,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1}),indices,5);
      lines(edges.filter(([a,b])=>boundary.has(Math.min(a,b)+":"+Math.max(a,b))).flat(),orange,7);
    }
    if (kind==="Edge") lines(items.flatMap(id=>edges[id] ?? []),orange,7);
    if (kind==="Vertex" && mesh.vertices.length>0) {
      dots(null,9,0xffffff,8);
      dots(null,6,0x111315,9);
    }
    if (selected.size>0) dots([...selected],8,orange,10);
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

/**
 * Box/marquee selection matching Room 3D Editor conventions:
 * - isCrossing = false (drag rightward / window): element must be completely inside selRect.
 * - isCrossing = true  (drag leftward  / crossing): element touching or crossing selRect is included.
 * Selects only elements matching selection.kind ("Vertex" | "Edge" | "Face").
 */
export function pickMarquee(camera, cage, selection, selRect, rect, isCrossing) {
  if (!selection.editing || !cage || !rect.width || !rect.height) return [];
  camera.updateMatrixWorld();
  if (!camera.matrixWorldInverse.determinant()) camera.updateMatrixWorld(true);
  const viewMatrix = camera.matrixWorldInverse;
  const projMatrix = camera.projectionMatrix;
  const zUp = !!camera.userData?.zUp;
  const zMax = camera.isOrthographicCamera ? -camera.near : -Math.max(0.0001, camera.near ?? 0.1);
  const zMin = camera.isOrthographicCamera
    ? -camera.far
    : -Math.max(Math.abs(camera.near ?? 0.1) + 0.0001, camera.far ?? 1e6);

  const projectView = vp => {
    const p = vp.clone().applyMatrix4(projMatrix);
    return {
      x: (p.x + 1) * 0.5 * rect.width,
      y: (1 - p.y) * 0.5 * rect.height
    };
  };
  const insideRect = (x, y) => x >= selRect.minX && x <= selRect.maxX && y >= selRect.minY && y <= selRect.maxY;
  const inDepth = z => z <= zMax && z >= zMin;

  const { points, edges, mesh } = cage;
  const viewVerts = Array.from({ length: points.count }, (_, i) => {
    const v = new THREE.Vector3().fromBufferAttribute(points, i);
    displayPoint(v, zUp);
    return v.applyMatrix4(viewMatrix);
  });
  const screenVerts = viewVerts.map(projectView);
  const matched = [];

  if (selection.kind === "Vertex") {
    for (let i = 0; i < viewVerts.length; i++) {
      if (!inDepth(viewVerts[i].z)) continue;
      if (insideRect(screenVerts[i].x, screenVerts[i].y)) matched.push(i);
    }
    return matched;
  }

  if (selection.kind === "Edge") {
    for (let id = 0; id < edges.length; id++) {
      const [a, b] = edges[id];
      const va = viewVerts[a], vb = viewVerts[b];
      if (!va || !vb) continue;
      if (!isCrossing) {
        if (inDepth(va.z) && inDepth(vb.z) &&
            insideRect(screenVerts[a].x, screenVerts[a].y) &&
            insideRect(screenVerts[b].x, screenVerts[b].y)) {
          matched.push(id);
        }
      } else {
        const clipped = clipSegmentZ(va, vb, zMax, zMin);
        if (!clipped) continue;
        const sa = projectView(clipped[0]);
        const sb = projectView(clipped[1]);
        if (segmentIntersectsRect(sa.x, sa.y, sb.x, sb.y, selRect)) matched.push(id);
      }
    }
    return matched;
  }

  // selection.kind === "Face"
  const rectCorners = [
    [selRect.minX, selRect.minY],
    [selRect.maxX, selRect.minY],
    [selRect.maxX, selRect.maxY],
    [selRect.minX, selRect.maxY]
  ];
  const lerpZ = zTarget => (a, b) => {
    const t = (zTarget - a.z) / ((b.z - a.z) || 1e-12);
    return new THREE.Vector3().lerpVectors(a, b, t);
  };
  for (let id = 0; id < mesh.faces.length; id++) {
    const indices = mesh.faces[id]?.indices;
    if (!indices || indices.length < 3) continue;
    if (!isCrossing) {
      let allInside = true;
      for (const vi of indices) {
        const vv = viewVerts[vi], sv = screenVerts[vi];
        if (!vv || !sv || !inDepth(vv.z) || !insideRect(sv.x, sv.y)) {
          allInside = false;
          break;
        }
      }
      if (allInside) matched.push(id);
      continue;
    }
    let poly = indices.map(vi => viewVerts[vi]);
    if (poly.some(p => !p)) continue;
    poly = clipPolygonPlane(poly, p => p.z <= zMax, lerpZ(zMax));
    poly = clipPolygonPlane(poly, p => p.z >= zMin, lerpZ(zMin));
    if (poly.length < 3) continue;
    const screenPoly = poly.map(projectView);
    let hit = screenPoly.some(p => insideRect(p.x, p.y));
    if (!hit) {
      for (let i = 0; i < screenPoly.length; i++) {
        const a = screenPoly[i], b = screenPoly[(i + 1) % screenPoly.length];
        if (segmentIntersectsRect(a.x, a.y, b.x, b.y, selRect)) { hit = true; break; }
      }
    }
    if (!hit) {
      for (const [rx, ry] of rectCorners) {
        if (pointInPolygon(rx, ry, screenPoly)) { hit = true; break; }
      }
    }
    if (hit) matched.push(id);
  }
  return matched;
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
