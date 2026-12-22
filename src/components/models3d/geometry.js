import * as THREE from "three";
import { mergeGeometries, mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { encodeGmvb, GMVB_STRIDE } from "../../shared/gmvbCodec.js";
import { faceGroups } from "./editableMesh.js";

export function newPart(type, index = 0) {
  return { type, name: type + " " + (index + 1), visible: true, x: 0, y: 0, z: 0,
    width: 32, depth: 32, height: 32, rotX: 0, rotY: 0, rotZ: 0, segments: 16,
    texRepeat: false, texSize: 16, minT: 0.01, materialSlot: 0 };
}

export function editable(model) {
  for (const part of model.parts ?? []) {
    const mesh=part.editableMesh;
    if (mesh==null) continue;
    if (!Array.isArray(mesh.vertices) || !mesh.vertices.every(v=>
      Array.isArray(v) && v.length===3 && v.every(Number.isFinite)) ||
      (mesh.looseEdges!=null && (!Array.isArray(mesh.looseEdges) || !mesh.looseEdges.every(e=>
        Array.isArray(e) && e.length===2 && e.every(i=>Number.isInteger(i) && i>=0 && i<mesh.vertices.length)))) ||
      !Array.isArray(mesh.faces) || !mesh.faces.length || !mesh.faces.every(face=>
        Array.isArray(face?.indices) && [3,4].includes(face.indices.length) &&
        face.indices.every(i=>Number.isInteger(i) && i>=0 && i<mesh.vertices.length) &&
        Number.isInteger(face.materialSlot) && face.materialSlot>=0)) {
      throw new Error(part.name+" · 공유 정점 또는 면 데이터가 올바르지 않습니다.");
    }
  }
  if (model.primitive !== "cube") return model;
  const cube = { ...newPart("Box"), width: 1, depth: 1, height: 1, minT: 0 };
  return { name: model.name, mode: "block", parts: [cube], materials: {}, transform: {}, files: [] };
}

function ramp(w, d, h) {
  const x = w/2, y = d/2, z = h/2;
  const a = [-x,-y,-z], b = [x,-y,-z], c = [x,y,-z], e = [-x,y,-z], f = [x,y,z], g = [-x,y,z];
  const points = [], uv = [];
  function face(p, q, r, s) {
    points.push(...p,...q,...r);
    uv.push(0,0, 1,0, 1,1);
    if (s) {
      points.push(...p,...r,...s);
      uv.push(0,0, 1,1, 0,1);
    }
  }
  face(e,c,b,a);
  face(c,e,g,f);
  face(a,b,f,g);
  face(b,c,f);
  face(g,e,a);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  return geo;
}

function primitive(part) {
  const { width:w, depth:d, height:h, texRepeat, texSize, minT, type } = part;
  let geo;
  if (type === "Ramp") geo = ramp(w,d,h);
  else if (type === "Sphere") {
    geo = new THREE.SphereGeometry(0.5,part.segments,Math.ceil(part.segments/2)).scale(w,h,d);
  }
  else if (type === "Plane") geo = new THREE.PlaneGeometry(w,h).scale(1,-1,-1);
  else if (type === "Cylinder") {
    geo = new THREE.CylinderGeometry(0.5,0.5,h,part.segments).rotateX(Math.PI/2).scale(w,d,1);
  } else geo = new THREE.BoxGeometry(w,d,h);
  if (type!=="Plane" && type!=="Sphere") geo.rotateX(Math.PI/2);
  if (geo.index) geo = geo.toNonIndexed();
  // Derive metres per UV unit from each triangle's tangent vectors, including slopes.
  const { position, uv } = geo.attributes;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < uv.count; i += 3) {
    let u = 1, v = 1;
    if (texRepeat) {
      a.fromBufferAttribute(position,i);
      b.fromBufferAttribute(position,i+1).sub(a);
      c.fromBufferAttribute(position,i+2).sub(a);
      const s = uv.getX(i+1)-uv.getX(i), t = uv.getY(i+1)-uv.getY(i);
      const p = uv.getX(i+2)-uv.getX(i), q = uv.getY(i+2)-uv.getY(i);
      const det = Math.abs(s*q-p*t) * texSize;
      if (det > 0) {
        u = a.copy(b).multiplyScalar(q).addScaledVector(c,-t).length() / det;
        v = a.copy(c).multiplyScalar(s).addScaledVector(b,-p).length() / det;
      }
    }
    const du = Math.min(minT,u/2), dv = Math.min(minT,v/2);
    for (let j = i; j < i+3; j++) uv.setXY(j, du + uv.getX(j)*(u-2*du), dv + (1-uv.getY(j))*(v-2*dv));
  }
  const rad = THREE.MathUtils.degToRad;
  geo.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rad(part.rotX),rad(part.rotY),rad(part.rotZ))));
  return geo.translate(part.x, part.y, part.z);
}

function transformGeometry(source, options) {
  const geo = source.clone();
  if (options.yUp) geo.scale(1,-1,-1);
  const scale = options.scale ?? 1;
  geo.scale(scale,scale,scale);
  const { uv, position } = geo.attributes;
  if (options.flipV) for (let i = 0; i < uv.count; i++) uv.setY(i,1-uv.getY(i));
  if (options.normals === "flat") geo.computeVertexNormals();
  if (options.normals === "smooth") {
    // Weld only positions, then scatter the normals back across UV seams.
    const welded = mergeVertices(new THREE.BufferGeometry().setAttribute("position", position), 1e-6);
    welded.computeVertexNormals();
    const normal = new THREE.BufferAttribute(new Float32Array(position.count*3),3);
    for (let i = 0; i < position.count; i++) normal.copyAt(i, welded.attributes.normal, welded.index.getX(i));
    geo.setAttribute("normal", normal);
    welded.dispose();
  }
  return geo;
}

export function buildMeshes(model, imported = []) {
  if (!model) return [];
  let sphereTriangles = 0;
  for (const part of model.parts ?? []) if (part.type==="Sphere" && !part.editableMesh) {
    const n = part.segments;
    if (!Number.isInteger(n) || n<4 || n>64 || (sphereTriangles+=2*n*(Math.ceil(n/2)-1))>250000) {
      throw new Error("Sphere 분할은 4~64, 모델당 구체 삼각형은 25만 개 이내로 지정하세요.");
    }
  }
  if (model.mode === "import") return imported.map(({name,geometry}, i) => ({
    key: "mesh" + i, name, geometry: transformGeometry(geometry, model.transform)
  }));
  const groups = new Map();
  for (const [index,part] of model.parts.entries()) {
    if (!part.visible) continue;
    const chunks = part.editableMesh ? faceGroups(part) : [{slot:part.materialSlot,geometry:primitive(part)}];
    for (const {slot,geometry,faceIds,triangleFaces} of chunks) {
      const key = "slot" + slot;
      if (!groups.has(key)) groups.set(key, {key,name:"Slot "+slot,repeat:false,parts:[],ranges:[],offset:0});
      const group = groups.get(key);
      group.repeat ||= part.texRepeat;
      const count = geometry.attributes.position.count;
      group.ranges.push({index,start:group.offset,count,faceIds,triangleFaces});
      group.offset += count;
      group.parts.push(geometry);
    }
  }
  return [...groups.values()].map(({parts,offset,...group}) => {
    const geometry = parts.length === 1 ? parts[0] : mergeGeometries(parts);
    if (parts.length > 1) parts.forEach(part=>part.dispose());
    return {...group,geometry};
  });
}

export function mapping(materials, mesh) {
  return { spriteName: "", subimg: 0, texRepeat: !!mesh.repeat, ...materials[mesh.key] };
}

export function boundsOf(meshes) {
  const box = new THREE.Box3();
  for (const {geometry} of meshes) {
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    box.union(geometry.boundingBox);
  }
  return box;
}

// Write the exact preview attributes without allocating an object per vertex.
export function compileMeshes(meshes, materials) {
  const { min, max } = boundsOf(meshes);
  return encodeGmvb({
    bounds: { minX:min.x, minY:min.y, minZ:min.z, maxX:max.x, maxY:max.y, maxZ:max.z },
    submeshes: meshes.map(mesh => {
      const { position, normal, uv, color } = mesh.geometry.attributes;
      const vertexData = new Uint8Array(position.count * GMVB_STRIDE);
      const view = new DataView(vertexData.buffer);
      for (let i = 0; i < position.count; i++) {
        const offset = i*GMVB_STRIDE;
        for (let k = 0; k < 3; k++) {
          view.setFloat32(offset + 4*k, position.array[i*3+k], true);
          view.setFloat32(offset + 12 + 4*k, normal.array[i*3+k], true);
        }
        for (let k = 0; k < 4; k++) {
          const value = color && k < color.itemSize ? color.array[i*color.itemSize+k] : 1;
          vertexData[offset+24+k] = Math.round(THREE.MathUtils.clamp(value,0,1)*255);
        }
        view.setFloat32(offset+28, uv.getX(i), true);
        view.setFloat32(offset+32, uv.getY(i), true);
      }
      return { ...mapping(materials, mesh), name: mesh.name, vertexData };
    })
  });
}
