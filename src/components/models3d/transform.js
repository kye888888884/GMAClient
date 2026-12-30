import * as THREE from "three";
import { displayPoint } from "./gmSpace.js";
import { dimensionKeys, meshEdges, partMatrix, toEditable } from "./editableMesh.js";

const vec = () => new THREE.Vector3();
export const axes = {x:vec().setX(1),y:vec().setY(1),z:vec().setZ(1)};
export function vertexIds(mesh,{kind,items}) {
  if (kind==="Vertex") return new Set(items);
  const groups = kind==="Face" ? mesh.faces.map(f=>f.indices) : meshEdges(mesh);
  return new Set(items.flatMap(id=>groups[id] ?? []));
}

// Keep the pivot and original coordinates fixed for the whole modal operation.
export function transformTarget(parts,selection) {
  const indices=selection.objects.filter(i=>parts[i]?.visible);
  if (!indices.length) return null;
  const pivot=vec();
  let ids;
  let localQuat = new THREE.Quaternion();
  if (selection.editing) {
    const part=parts[indices[0]];
    ids=vertexIds(part.editableMesh,selection);
    if (!ids.size) return null;
    localQuat.setFromRotationMatrix(partMatrix(part));
    for (const id of ids) pivot.add(vec().fromArray(part.editableMesh.vertices[id]));
    pivot.divideScalar(ids.size).applyMatrix4(partMatrix(part));
  } else {
    localQuat.setFromRotationMatrix(partMatrix(parts[indices[0]]));
    for (const i of indices) pivot.add(vec().set(parts[i].x,parts[i].y,parts[i].z));
    pivot.divideScalar(indices.length);
  }
  return {indices,ids,pivot,parts,localQuat};
}

function localDelta(part,delta) {
  const frame=partMatrix(part);
  return frame.clone().invert().multiply(delta).multiply(frame);
}

export function movedVertices(part,ids,matrix) {
  const local=localDelta(part,matrix);
  const mesh=part.editableMesh;
  const vertices=mesh.vertices.slice();
  const v=vec();
  for (const id of ids) vertices[id]=v.fromArray(mesh.vertices[id]).applyMatrix4(local).toArray();
  return {...part,editableMesh:{...mesh,vertices}};
}

function scalePart(part,scale,scaleBasis=null) {
  const rotation=partMatrix(part).setPosition(0,0,0);
  let worldScale=new THREE.Matrix4().makeScale(...scale.toArray());
  if (scaleBasis) {
    const basis=new THREE.Matrix4().makeRotationFromQuaternion(scaleBasis);
    worldScale=basis.clone().multiply(worldScale).multiply(basis.transpose());
  }
  const local=rotation.clone().transpose().multiply(worldScale).multiply(rotation);
  const e=local.elements;
  const next={...part};
  const diagonal=[1,2,4,6,8,9].every(i=>Math.abs(e[i])<1e-10);
  const lengths=[0,1,2].map(i=>vec().setFromMatrixColumn(local,i).length());
  dimensionKeys(part).forEach((key,i)=>{
    // A collapsed dimension needs a nonzero reference size for subsequent numeric resizing.
    if (lengths[i]>1e-10) next[key]=part[key]*lengths[i];
  });
  // A world-axis stretch on a rotated primitive can introduce shear, which cannot
  // be represented by dimensions alone. Bake it in local coordinates in this case.
  if (part.editableMesh || !diagonal || Math.min(...scale.toArray())<=0) {
    const mesh=toEditable(part);
    const vertices=mesh.vertices.map(v=>vec().fromArray(v).applyMatrix4(local).toArray());
    const faces=local.determinant()<0 ? mesh.faces.map(f=>({...f,indices:f.indices.slice().reverse()})) : mesh.faces;
    next.editableMesh={...mesh,vertices,faces};
  }
  return next;
}

export function transformedParts(target,delta) {
  const {parts,indices,ids}=target;
  if (delta.identity) return parts;
  const result=parts.slice();
  for (const i of indices) {
    const part=parts[i];
    if (ids) {
      const next=movedVertices(part,ids,delta.matrix);
      const source=part.editableMesh.vertices;
      if (![...ids].some(id=>next.editableMesh.vertices[id].some((v,j)=>Math.abs(v-source[id][j])>1e-10))) return parts;
      result[i]=next;
      continue;
    }
    const pos=vec().set(part.x,part.y,part.z).applyMatrix4(delta.matrix);
    const next=delta.scale ? scalePart(part,delta.scale,delta.scaleBasis) : {...part};
    Object.assign(next,{x:pos.x,y:pos.y,z:pos.z});
    if (delta.rotation) {
      const rotation=delta.rotation.clone().multiply(partMatrix(part));
      const euler=new THREE.Euler().setFromRotationMatrix(rotation);
      [next.rotX,next.rotY,next.rotZ]=[euler.x,euler.y,euler.z].map(r=>THREE.MathUtils.radToDeg(r));
    }
    result[i]=next;
  }
  return result;
}

const names={g:"Grab",r:"Rotate",s:"Scale",e:"Extrude",i:"Inset",b:"Bevel"};
const fmt=n=>Number(n.toFixed(4)).toString();
export function createTransform(target,mode,camera,rect,start,normalAxis=null,space="world") {
  const {pivot}=target;
  const primarySpace=space==="local" ? "local" : "world";
  const localQuat=target.localQuat ?? new THREE.Quaternion();
  const identityQuat=new THREE.Quaternion();
  camera.updateMatrixWorld();
  const convert=v=>displayPoint(v,camera.userData.zUp);
  const view=convert(camera.getWorldDirection(vec())).negate();
  const center=convert(pivot.clone()).project(camera);
  const px=(center.x+1)*rect.width/2, py=(1-center.y)*rect.height/2;
  const initial=new THREE.Vector2(start.x-px,py-start.y);
  const right=convert(vec().setFromMatrixColumn(camera.matrixWorld,0));
  const up=convert(vec().setFromMatrixColumn(camera.matrixWorld,1));
  const unit=2*Math.tan(THREE.MathUtils.degToRad(camera.fov/2))*
    Math.abs(convert(camera.position.clone()).sub(pivot).dot(view))/rect.height;
  let axis="",axisSpace=primarySpace,plane=false,input="",alongNormal=!!normalAxis,segments=1;
  const basisQuat=()=>axisSpace==="local" ? localQuat : identityQuat;
  const axisVec=k=>axes[k].clone().applyQuaternion(basisQuat()).normalize();
  function scroll(step) { segments=THREE.MathUtils.clamp(segments+step,1,8); }
  function key(k,shift) {
    if (mode==="b" && k==="s") segments=segments%8+1;
    else if (mode==="e" && k==="n" && normalAxis) {
      alongNormal=!alongNormal;axis="";plane=false;axisSpace=primarySpace;
    } else if (Object.hasOwn(axes,k) && mode!=="b" && mode!=="i") {
      alongNormal=false;
      const nextPlane=!!shift;
      if (axis===k && plane===nextPlane) {
        if (axisSpace===primarySpace) {
          axisSpace=primarySpace==="local" ? "world" : "local";
        } else {
          axis="";plane=false;axisSpace=primarySpace;
        }
      } else {
        axis=k;plane=nextPlane;axisSpace=primarySpace;
      }
    } else if (k==="backspace") input=input.slice(0,-1);
    else if (k==="-") input=input.startsWith("-") ? input.slice(1) : "-"+input;
    else if (k==="." && !input.includes(".")) input+=".";
    else if (/^[0-9]$/.test(k) && input.length<15) input+=k;
  }
  function update(mouse) {
    const dx=mouse.x-start.x,dy=start.y-mouse.y;
    const current=new THREE.Vector2(mouse.x-px,py-mouse.y);
    const numeric=input.length>0;
    const value=Number(input);
    if (mode==="i" || mode==="b") {
      const width=numeric ? (Number.isFinite(value)?Math.max(0,value):0) : Math.hypot(dx,dy)*unit;
      const suffix=mode==="b" ? "  |  Segments "+segments+" · 휠 / S" : "";
      const label=mode==="b" ? "Bevel · Width " : "Inset · Thickness ";
      return {width,segments,guide:[],guideQuat:identityQuat,identity:width===0,hud:label+(input || fmt(width))+suffix,
        widthLabel:actual=>label+fmt(actual)+" (제한)"+suffix};
    }
    const guideQuat=basisQuat();
    const locked=alongNormal ? normalAxis : (axis ? axisVec(axis) : null);
    const guide=axis ? (plane ? Object.keys(axes).filter(k=>k!==axis) : [axis]) : [];
    const spaceLabel=axisSpace==="local" ? "Local" : "Global";
    const label=names[mode]+" ["+(alongNormal ? "Normal" : axis ? spaceLabel+" "+(plane?"Shift+":"")+axis.toUpperCase() : "Free")+"]  ";
    const matrix=new THREE.Matrix4();
    let amount,rotation,scale,scaleBasis,identity,display;
    if (mode==="g" || mode==="e") {
      const motion=vec().addScaledVector(right,dx*unit).addScaledVector(up,dy*unit);
      if (locked && !plane) {
        const dot=view.dot(locked);
        const projected=1-dot*dot;
        amount=projected>0.001 ? motion.dot(locked)/projected : dy*unit;
        if (numeric) amount=Number.isFinite(value)?value:0;
        motion.copy(locked).multiplyScalar(amount);
      } else {
        if (plane) {
          const dot=view.dot(locked);
          if (Math.abs(dot)>0.05) motion.addScaledVector(view,-motion.dot(locked)/dot);
          motion.addScaledVector(locked,-motion.dot(locked));
        }
        if (numeric) {
          if (!motion.lengthSq()) motion.copy(plane ? axisVec(guide[0]) : right);
          motion.normalize().multiplyScalar(Number.isFinite(value)?value:0);
        }
      }
      matrix.makeTranslation(motion);
      identity=motion.lengthSq()<1e-20;
      display=input || (amount!=null ? fmt(amount) : motion.toArray().map(fmt).join("  "));
    } else {
      if (mode==="r") {
        const normal=locked || view;
        amount=initial.length()>4 ? THREE.MathUtils.radToDeg(Math.atan2(initial.cross(current),initial.dot(current))) : dx;
        if (normal.dot(view)<0) amount=-amount;
        // The Z-up display reverses one axis, so screen rotation reverses too.
        if (camera.userData.zUp) amount=-amount;
        if (numeric) amount=Number.isFinite(value)?value:0;
        rotation=new THREE.Matrix4().makeRotationAxis(normal,THREE.MathUtils.degToRad(amount));
        matrix.copy(rotation);
        identity=Math.abs(amount%360)<1e-10;
        display=(input || fmt(amount))+"°";
      } else {
        amount=initial.length()>4 ? current.length()/initial.length() : 1+dx/100;
        if (numeric) amount=Number.isFinite(value)?value:1;
        scale=vec().setScalar(1);
        for (const k of axis ? guide : Object.keys(axes)) scale[k]=amount;
        scaleBasis=axisSpace==="local" ? guideQuat : null;
        if (scaleBasis) {
          const basis=new THREE.Matrix4().makeRotationFromQuaternion(scaleBasis);
          matrix.copy(basis).multiply(new THREE.Matrix4().makeScale(scale.x,scale.y,scale.z)).multiply(basis.transpose());
        } else {
          matrix.makeScale(scale.x,scale.y,scale.z);
        }
        identity=Math.abs(amount-1)<1e-10;
        display=input || fmt(amount);
      }
      matrix.setPosition(pivot.clone().sub(pivot.clone().applyMatrix4(matrix)));
    }
    return {matrix,scale,scaleBasis,rotation,identity,guide,guideQuat,hud:label+display};
  }
  return {key,update,scroll};
}
