import { Euler, MathUtils, Matrix4, Vector3 } from "three";
import { averageNormal, bevel, extrude, inset, meshEdges } from "../../src/components/models3d/meshOps.ts";
import { toEditable, partMatrix } from "../../src/components/models3d/editableMesh.js";
import { movedVertices, transformTarget } from "../../src/components/models3d/transform.js";

const vector = point => new Vector3().fromArray(point);
const round = n => Math.round(n*1e5)/1e5;
const edgeKey = (a,b) => Math.min(a,b) + ":" + Math.max(a,b);
function indices(ids, count) {
  if (!ids?.length || new Set(ids).size !== ids.length || ids.some(id => !Number.isInteger(id) || id < 0 || id >= count)) {
    throw new Error("선택 인덱스가 중복되었거나 범위를 벗어났습니다. 0.." + (count-1));
  }
  return ids;
}

// First propagate a consistent direction across shared edges. A closed shell's
// signed volume then disambiguates inward vs outward even for concave shapes.
export function orientedMesh(mesh) {
  const { vertices, faces } = mesh;
  const edges = new Map();
  const neighbours = faces.map(() => []);
  const open = new Set();
  for (const [id, face] of faces.entries()) {
    const ids = indices(face.indices, vertices.length);
    for (let i=0;i<ids.length;i++) {
      const a = ids[i], b = ids[(i+1)%ids.length], key = edgeKey(a,b);
      if (!edges.has(key)) edges.set(key,[]);
      edges.get(key).push({id,a});
    }
  }
  for (const links of edges.values()) {
    const [a,b] = links;
    if (!b) { open.add(a.id); continue; }
    if (links.length > 2) throw new Error("세 면 이상이 한 모서리를 공유합니다.");
    const sign = a.a === b.a ? -1 : 1;
    neighbours[a.id].push([b.id,sign]);
    neighbours[b.id].push([a.id,sign]);
  }
  const orientation = new Map();
  let openShells = 0;
  for (let seed=0;seed<faces.length;seed++) {
    if (orientation.has(seed)) continue;
    const queue = [seed];
    orientation.set(seed,1);
    let volume = 0, boundary = false;
    const origin = vector(vertices[faces[seed].indices[0]]);
    for (const id of queue) {
      const sign = orientation.get(id);
      if (open.has(id)) boundary = true;
      for (const [other,relative] of neighbours[id]) {
        const expected = sign * relative;
        if (!orientation.has(other)) { orientation.set(other,expected); queue.push(other); }
        else if (orientation.get(other) !== expected) throw new Error("면 방향을 일관되게 정렬할 수 없습니다.");
      }
      const p = faces[id].indices.map(i => vector(vertices[i]).sub(origin));
      const normal = new Vector3();
      for (let k=2;k<p.length;k++) {
        const n = p[k-1].clone().sub(p[0]).cross(p[k].clone().sub(p[0]));
        if (!n.lengthSq() || (k>2 && normal.dot(n)<=0)) throw new Error("면적이 없거나 뒤집힌 삼각형입니다. 면 " + id);
        normal.add(n);
        volume += sign * p[0].dot(n);
      }
    }
    if (boundary) openShells++;
    else {
      if (!volume) throw new Error("닫힌 메시의 부피가 0입니다.");
      if (volume < 0) for (const id of queue) orientation.set(id,-orientation.get(id));
    }
  }
  const fixed = faces.map((face,id) => orientation.get(id) === 1 ? face :
    {...face,indices:[face.indices[0], ...face.indices.slice(1).reverse()]});
  return { mesh:{...mesh,faces:fixed}, flipped:fixed.filter((f,i)=>f!==faces[i]).length, openShells };
}

export function describePart(part, offset=0, limit=128, includeVertices=false) {
  const mesh = toEditable(part);
  const matrix = partMatrix(part);
  const edges = meshEdges(mesh);
  const faces = mesh.faces.slice(offset,offset+limit).map((face,i) => {
    const index = offset+i;
    const center = face.indices.reduce((v,j) => v.add(vector(mesh.vertices[j])),new Vector3())
      .divideScalar(face.indices.length).applyMatrix4(matrix).toArray().map(round);
    const [nx,ny,nz] = vector(averageNormal(mesh,[index])).transformDirection(matrix).toArray().map(round);
    return {index,center,nx,ny,nz,indices:face.indices,materialSlot:face.materialSlot};
  });
  return { vertexCount:mesh.vertices.length, faceCount:mesh.faces.length, edgeCount:edges.length, offset, faces,
    ...(includeVertices && {vertices:mesh.vertices.slice(offset,offset+limit)}),
    edges:edges.slice(offset,offset+limit), more:offset+limit<Math.max(edges.length,mesh.faces.length,mesh.vertices.length) };
}

function transform(part, step) {
  const items = indices(step.vertexIndices,part.editableMesh.vertices.length);
  const { pivot, ids } = transformTarget([part],{objects:[0],editing:true,kind:"Vertex",items});
  const { op,x,y,z } = step;
  const matrix = new Matrix4();
  if (op==="translate") matrix.makeTranslation(x,y,z);
  else {
    const change = op==="scale" ? new Matrix4().makeScale(x,y,z) :
      new Matrix4().makeRotationFromEuler(new Euler(...[x,y,z].map(MathUtils.degToRad)));
    matrix.makeTranslation(...pivot.toArray()).multiply(change)
      .multiply(new Matrix4().makeTranslation(-pivot.x,-pivot.y,-pivot.z));
  }
  return {mesh:movedVertices(part,ids,matrix).editableMesh,selection:{kind:"Vertex",items}};
}

export function operate(part, steps, signal) {
  if (!part.visible) throw new Error("숨겨진 파츠는 편집할 수 없습니다.");
  const reports = [];
  part.editableMesh = toEditable(part);
  for (const step of steps) {
    signal?.throwIfAborted();
    const mesh = part.editableMesh;
    let result;
    if (step.type === "transform_vertices") result = transform(part,step);
    else {
      const edge = step.type === "bevel_edges";
      const items = edge ? indices(step.edgeIndices, meshEdges(mesh).length) : indices(step.faceIndices, mesh.faces.length);
      const selection = {kind:edge ? "Edge" : "Face",items};
      if (step.type === "extrude_faces") {
        const direction = step.axis ? vector(({ X:[1,0,0],Y:[0,1,0],Z:[0,0,1],"-X":[-1,0,0],"-Y":[0,-1,0],"-Z":[0,0,-1] })[step.axis] ?? step.axis)
          .transformDirection(partMatrix(part).invert()) : vector(averageNormal(mesh,items));
        result = extrude(mesh,selection,direction.multiplyScalar(step.distance).toArray());
      } else if (step.type === "inset_faces") result = inset(mesh,selection,step.thickness);
      else result = bevel(mesh,selection,step.width,step.segments);
    }
    if (!result) throw new Error(step.type + " 연산이 불가능합니다. 면 방향과 폭을 확인하세요.");
    if (result.mesh.faces.length > 20000) throw new Error("한 파츠의 편집 한도인 20,000면을 초과했습니다.");
    const checked = orientedMesh(result.mesh);
    part.editableMesh = checked.mesh;
    reports.push({ type:step.type, selection:result.selection, amount:result.amount, ...describePart(part,0,Math.max(12,Math.floor(240/steps.length))) });
  }
  return reports;
}
