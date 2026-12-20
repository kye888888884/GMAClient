import * as THREE from "three";
import { averageNormal, extrude, inset, bevel } from "./meshOps.ts";
import { partMatrix, faceGroups, writeFaces } from "./editableMesh.js";
import { createCage } from "./meshOverlay.js";

export function extrusionNormal(part,selection) {
  if (selection.kind!=="Face") return null;
  const n=new THREE.Vector3().fromArray(averageNormal(part.editableMesh,selection.items));
  return n.lengthSq() ? n.transformDirection(partMatrix(part)) : null;
}

// Cut the active part out of each slot's draw range. Other parts retain their
// original GPU attributes. Nothing in the saved mesh or compile buffers changes.
export function topologyPreview(view,cage,part,index,selection,mode) {
  const {scene,objects}=view;
  const mesh=part.editableMesh;
  const inverse=new THREE.Matrix3().setFromMatrix4(partMatrix(part)).transpose();
  const hidden=[],remaining=[],materials=new Map();
  let displayed=[],overlay=null,last=null,signature="";
  function slice(object,start,count) {
    if (!count) return;
    const geometry=new THREE.BufferGeometry();
    for (const [name,attribute] of Object.entries(object.geometry.attributes)) geometry.setAttribute(name,attribute);
    geometry.setDrawRange(start,count);
    const copy=new THREE.Mesh(geometry,object.material);
    remaining.push(copy);
    scene.add(copy);
  }
  function clear() {
    overlay?.dispose();
    overlay=null;
    for (const o of displayed) {o.removeFromParent();o.geometry.dispose();}
    displayed=[];
  }
  function restore() {
    clear();
    for (const obj of hidden) obj.visible=true;
    for (const o of remaining) {o.removeFromParent();o.geometry.dispose();}
    hidden.length=remaining.length=0;
    cage.visible(true);
    view.helpers.forEach(h=>h.visible=true);
    signature="";
  }
  function hide() {
    if (hidden.length) return;
    cage.visible(false);
    view.helpers.forEach(h=>h.visible=false);
    for (const object of objects) {
      const range=object.userData.ranges.find(r=>r.index===index);
      if (!range) continue;
      materials.set(object.userData.key,object.material);
      hidden.push(object);
      object.visible=false;
      slice(object,0,range.start);
      const end=range.start+range.count;
      slice(object,end,object.geometry.attributes.position.count-end);
    }
  }
  function update(delta) {
    const result=delta.identity ? null : mode==="e"
      ? extrude(mesh,selection,new THREE.Vector3().setFromMatrixPosition(delta.matrix).applyMatrix3(inverse).toArray())
      : mode==="i" ? inset(mesh,selection,delta.width) : bevel(mesh,selection,delta.width,delta.segments);
    last=result;
    if (!result) {restore();return null;}
    hide();
    const next={...part,editableMesh:result.mesh};
    const stamp=[delta.segments,result.mesh.vertices.length,result.mesh.faces.length].join("/");
    if (signature!==stamp) {
      clear();
      signature=stamp;
      for (const group of faceGroups(next)) {
        const object=new THREE.Mesh(group.geometry,materials.get("slot"+group.slot)??hidden[0].material);
        object.userData.faceIds=group.faceIds;
        object.frustumCulled=false;
        displayed.push(object);
        scene.add(object);
      }
      overlay=createCage(scene,next,{...selection,...result.selection});
    } else {
      for (const o of displayed) {
        const attrs=o.geometry.attributes;
        writeFaces(next,o.userData.faceIds,attrs);
        for (const attr of Object.values(attrs)) attr.needsUpdate=true;
      }
      overlay.update(result.mesh);
    }
    return result;
  }
  return {update,restore,result:()=>last};
}
