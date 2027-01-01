import * as THREE from "three";
import { mergeGeometries, mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { encodeGmvb, GMVB_STRIDE } from "../../shared/gmvbCodec.js";
import { faceGroups, uvChart, curvedChart } from "./editableMesh.js";

export function newPart(type, index = 0, upAxis = "-Y") {
  return { type, ...(upAxis==="+Z"?{upAxis}:{}), name: type + " " + (index + 1), visible: true, x: 0, y: 0, z: 0,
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
      !Array.isArray(mesh.faces) || !mesh.faces.every(face=>
        Array.isArray(face?.indices) && face.indices.length>=3 &&
        face.indices.every(i=>Number.isInteger(i) && i>=0 && i<mesh.vertices.length) &&
        Number.isInteger(face.materialSlot) && face.materialSlot>=0 &&
        (face.uv == null || (Array.isArray(face.uv) && face.uv.length === face.indices.length &&
          face.uv.every(pt => Array.isArray(pt) && pt.length === 2 && pt.every(Number.isFinite)))))) {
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

function mapPrimitive(geo,part) {
  const {width:w,depth:d,height:h,type}=part;
  const {uv}=geo.attributes;
  function apply({du,dv,u,v},start=0,count=uv.count) {
    for (let i=start;i<start+count;i++) {
      uv.setXY(i,du+uv.getX(i)*u,dv+(1-uv.getY(i))*v);
    }
  }
  if (!part.texRepeat) return apply(uvChart(part,1,1));
  if (type==="Sphere") return apply(curvedChart(part));
  if (type==="Cylinder") {
    // Three's wall, top and bottom groups. Cap U follows depth, V width.
    const cap=uvChart(part,d,w);
    for (const {start,count,materialIndex} of geo.groups)
      apply(materialIndex===0 ? curvedChart(part) : cap,start,count);
  } else if (type==="Ramp") {
    // Same order as ramp(): base, back, slope and two triangular ends.
    apply(uvChart(part,w,d),0,6);
    apply(uvChart(part,w,h),6,6);
    apply(uvChart(part,w,Math.hypot(d,h)),12,6);
    apply(uvChart(part,d,h),18,3);
    apply(uvChart(part,h,d),21,3);
  } else if (type==="Plane") apply(uvChart(part,w,part.upAxis==="+Z"?d:h));
  else {
    // Opposite BoxGeometry faces share the same dimensions.
    apply(uvChart(part,h,d),0,12);
    apply(uvChart(part,w,h),12,12);
    apply(uvChart(part,w,d),24,12);
  }
}

export function localPrimitive(part) {
  const { width:w, depth:d, height:h, type } = part;
  let geo;
  const zUp=part.upAxis==="+Z";
  if (type === "Ramp") geo = ramp(w,d,h);
  else if (type === "Sphere") {
    geo = new THREE.SphereGeometry(0.5,part.segments,Math.ceil(part.segments/2)).scale(w,h,d);
  }
  else if (type === "Plane") geo = zUp ? new THREE.PlaneGeometry(w,d) : new THREE.PlaneGeometry(w,h).scale(1,-1,-1);
  else if (type === "Cylinder") {
    geo = new THREE.CylinderGeometry(0.5,0.5,h,part.segments).rotateX(Math.PI/2).scale(w,d,1);
  } else geo = new THREE.BoxGeometry(w,d,h);
  if (type!=="Plane" && (zUp ? type==="Sphere" : type!=="Sphere")) geo.rotateX(Math.PI/2);
  if (geo.index) geo = geo.toNonIndexed();
  mapPrimitive(geo,part);
  return geo;
}

function primitive(part) {
  const geo = localPrimitive(part);
  const rad = THREE.MathUtils.degToRad;
  geo.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rad(part.rotX),rad(part.rotY),rad(part.rotZ))));
  return geo.translate(part.x, part.y, part.z);
}

function transformGeometry(source, options) {
  const geo = source.clone();
  if (options.yUp) {
    if (options.upAxis==="+Z") geo.rotateX(Math.PI/2);
    else geo.scale(1,-1,-1);
  }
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

export function hasWrappedUv(geometry) {
  const uv = geometry?.attributes?.uv;
  if (!uv) return false;
  const eps = 1e-3;
  for (let i = 0; i < uv.count; i++) {
    const u = uv.getX(i), v = uv.getY(i);
    if (u < -eps || u > 1 + eps || v < -eps || v > 1 + eps) return true;
  }
  return false;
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
  if (model.mode === "import") return imported.map(({name,geometry}, i) => {
    const transformed = transformGeometry(geometry, model.transform);
    return { key: "mesh" + i, name, repeat: hasWrappedUv(transformed), geometry: transformed };
  });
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
