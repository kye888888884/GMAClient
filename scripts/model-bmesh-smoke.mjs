import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addVertex,
  connectVertexPath,
  deleteElements,
  dissolveEdges,
  dissolveFaces,
  dissolveVertices,
  extrude,
  extrudeToPoint,
  limitedDissolve,
  makeEdgeFace,
  mergeVertices,
  meshEdges,
  subdivideEdges
} from "../src/components/models3d/meshOps.ts";
import { toEditable, triangulateFace } from "../src/components/models3d/editableMesh.js";
import { buildMeshes, compileMeshes, editable, newPart } from "../src/components/models3d/geometry.js";
import { extractPartFaceUvs } from "../src/components/models3d/uvMap.js";
import { decodeGmvb } from "../src/shared/gmvbCodec.js";

const close = (a, b, eps = 1e-5) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
const closeVec = (a, b, eps = 1e-5) => {
  close(a[0], b[0], eps);
  close(a[1], b[1], eps);
  close(a[2], b[2], eps);
};

function makeBoxMesh() {
  return toEditable(newPart("Box", 0, "+Z"));
}

function makePlaneMesh() {
  return toEditable(newPart("Plane", 0, "+Z"));
}

function makeGrid2x2() {
  // 9 vertices in XY plane (z=0), 4 quads
  // 6 - 7 - 8
  // |   |   |
  // 3 - 4 - 5
  // |   |   |
  // 0 - 1 - 2
  const vertices = [];
  for (let y = 0; y < 3; y++) {
    for (let x = 0; x < 3; x++) vertices.push([x * 10, y * 10, 0]);
  }
  const faces = [
    { indices: [0, 1, 4, 3], materialSlot: 0 },
    { indices: [1, 2, 5, 4], materialSlot: 0 },
    { indices: [3, 4, 7, 6], materialSlot: 0 },
    { indices: [4, 5, 8, 7], materialSlot: 0 }
  ];
  return { vertices, faces };
}

test("addVertex and extrudeToPoint (Blender Ctrl+RMB) create vertices, wire chains, and preserve standalone verts", () => {
  let mesh = makePlaneMesh();
  const added = addVertex(mesh, [5, 5, 10]);
  assert.ok(added);
  assert.equal(added.mesh.vertices.length, 5);
  assert.deepEqual(added.selection, { kind: "Vertex", items: [4] });

  // Extruding a face elsewhere preserves the standalone vertex
  const extFace = extrude(added.mesh, { kind: "Face", items: [0] }, [0, 0, 8]);
  assert.ok(extFace);
  assert.ok(extFace.mesh.vertices.some(v => v[0] === 5 && v[1] === 5 && v[2] === 10));

  // Chain wire edges from single vertex via extrudeToPoint
  const step1 = extrudeToPoint(added.mesh, added.selection, [15, 5, 10]);
  assert.ok(step1);
  assert.equal(step1.mesh.vertices.length, 6);
  assert.equal(step1.mesh.looseEdges?.length, 1);
  assert.deepEqual(step1.selection, { kind: "Vertex", items: [5] });

  const step2 = extrudeToPoint(step1.mesh, step1.selection, [15, 15, 10]);
  assert.ok(step2);
  assert.equal(step2.mesh.vertices.length, 7);
  assert.equal(step2.mesh.looseEdges?.length, 2);

  // Empty selection adds standalone vertex
  const emptyAdd = extrudeToPoint(mesh, { kind: "Vertex", items: [] }, [1, 2, 3]);
  assert.ok(emptyAdd);
  assert.equal(emptyAdd.mesh.vertices.length, 5);
  assert.deepEqual(emptyAdd.mesh.vertices[4], [1, 2, 3]);
});

test("makeEdgeFace (Blender F) creates edge, triangle, quad, N-gon, edge bridge, smart fill, and face merge", () => {
  // 2 verts -> loose edge
  const pts = {
    vertices: [[0, 0, 0], [10, 0, 0], [10, 10, 0], [5, 15, 0], [0, 10, 0]],
    faces: []
  };
  const edgeRes = makeEdgeFace(pts, { kind: "Vertex", items: [0, 1] });
  assert.ok(edgeRes);
  assert.equal(edgeRes.mesh.looseEdges?.length, 1);
  // Duplicate edge rejected
  assert.equal(makeEdgeFace(edgeRes.mesh, { kind: "Vertex", items: [1, 0] }), null);

  // 5 unordered vertices -> 5-gon face, loose edge absorbed
  const ngonRes = makeEdgeFace(edgeRes.mesh, { kind: "Vertex", items: [0, 2, 4, 1, 3] }, 2, [0, 0, 1]);
  assert.ok(ngonRes);
  assert.equal(ngonRes.mesh.faces.length, 1);
  assert.equal(ngonRes.mesh.faces[0].indices.length, 5);
  assert.equal(ngonRes.mesh.faces[0].materialSlot, 2);
  assert.equal(ngonRes.mesh.looseEdges, undefined);

  // 2 parallel edges -> quad bridge without bowtie twist
  const twoEdges = {
    vertices: [[0, 0, 0], [10, 0, 0], [0, 10, 0], [10, 10, 0]],
    faces: [],
    looseEdges: [[0, 1], [2, 3]]
  };
  const bridge = makeEdgeFace(twoEdges, { kind: "Edge", items: [0, 1] }, 0, [0, 0, 1]);
  assert.ok(bridge);
  assert.equal(bridge.mesh.faces.length, 1);
  const loop = bridge.mesh.faces[0].indices;
  assert.equal(loop.length, 4);
  // Check adjacent corners are never diagonal (0-3 or 1-2)
  for (let i = 0; i < 4; i++) {
    const a = loop[i], b = loop[(i + 1) % 4];
    const pair = [Math.min(a, b), Math.max(a, b)].join(":");
    assert.notEqual(pair, "0:3");
    assert.notEqual(pair, "1:2");
  }

  // Smart boundary fill from 1 edge
  const corner = {
    vertices: [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]],
    faces: [],
    looseEdges: [[0, 1], [1, 2], [0, 3]]
  };
  const smart = makeEdgeFace(corner, { kind: "Edge", items: [0] }, 0, [0, 0, 1]);
  assert.ok(smart);
  assert.equal(smart.mesh.faces.length, 1);
  assert.equal(smart.mesh.faces[0].indices.length, 4);

  // Face mode F merges 2+ adjacent faces
  const grid = makeGrid2x2();
  const faceMerge = makeEdgeFace(grid, { kind: "Face", items: [0, 1] });
  assert.ok(faceMerge);
  assert.equal(faceMerge.mesh.faces.length, 3);
});

test("connectVertexPath (J) splits faces and subdivideEdges splits 1, 2, or all edges", () => {
  const plane = makePlaneMesh();
  const split = connectVertexPath(plane, { kind: "Vertex", items: [0, 2] });
  assert.ok(split);
  assert.equal(split.mesh.faces.length, 2);
  assert.equal(split.mesh.faces[0].indices.length, 3);
  assert.equal(split.mesh.faces[1].indices.length, 3);

  // Subdivide all 4 edges of a quad -> 4 quads with center vertex
  const subAll = subdivideEdges(plane, { kind: "Face", items: [0] });
  assert.ok(subAll);
  assert.equal(subAll.mesh.faces.length, 4);
  assert.equal(subAll.mesh.vertices.length, 9);

  // Subdivide 2 opposite edges of a quad -> 2 quads
  const sub2 = subdivideEdges(plane, { kind: "Edge", items: [0, 2] });
  assert.ok(sub2);
  assert.equal(sub2.mesh.faces.length, 2);
  assert.equal(sub2.mesh.faces[0].indices.length, 4);
  assert.equal(sub2.mesh.faces[1].indices.length, 4);

  // Subdivide 1 edge of a quad -> 5-gon
  const sub1 = subdivideEdges(plane, { kind: "Edge", items: [0] });
  assert.ok(sub1);
  assert.equal(sub1.mesh.faces.length, 1);
  assert.equal(sub1.mesh.faces[0].indices.length, 5);
});

test("deleteElements follows Blender DEL_VERTS, DEL_EDGES, DEL_FACES, DEL_ONLYFACES, DEL_EDGESFACES", () => {
  const box = makeBoxMesh();

  // Delete 1 vertex of a cube -> removes 3 incident faces, leaves 3 faces and 7 vertices
  const delV = deleteElements(box, { kind: "Vertex", items: [0] }, "vertices");
  assert.ok(delV);
  assert.equal(delV.mesh.vertices.length, 7);
  assert.equal(delV.mesh.faces.length, 3);

  // Delete 1 edge of a cube -> removes 2 incident faces, leaves 4 faces and all 8 vertices (all still used)
  const delE = deleteElements(box, { kind: "Edge", items: [0] }, "edges");
  assert.ok(delE);
  assert.equal(delE.mesh.faces.length, 4);
  assert.equal(delE.mesh.vertices.length, 8);

  // Delete 1 face of a cube -> removes 1 face, leaves 5 faces and all 8 vertices
  const delF = deleteElements(box, { kind: "Face", items: [0] }, "faces");
  assert.ok(delF);
  assert.equal(delF.mesh.faces.length, 5);
  assert.equal(delF.mesh.vertices.length, 8);

  // Delete ALL faces of a plane with DEL_FACES -> 0 faces, 0 vertices (orphans cleaned)
  const plane = makePlaneMesh();
  const delAllF = deleteElements(plane, { kind: "Face", items: [0] }, "faces");
  assert.ok(delAllF);
  assert.equal(delAllF.mesh.faces.length, 0);
  assert.equal(delAllF.mesh.vertices.length, 0);

  // Delete ONLY FACES of a plane -> 0 faces, 4 loose edges preserved, 4 vertices preserved!
  const onlyF = deleteElements(plane, { kind: "Face", items: [0] }, "only_faces");
  assert.ok(onlyF);
  assert.equal(onlyF.mesh.faces.length, 0);
  assert.equal(onlyF.mesh.looseEdges?.length, 4);
  assert.equal(onlyF.mesh.vertices.length, 4);

  // Delete ONLY EDGES & FACES of a plane -> 0 faces, 0 loose edges, 4 vertices preserved!
  const onlyEF = deleteElements(plane, { kind: "Face", items: [0] }, "only_edges_faces");
  assert.ok(onlyEF);
  assert.equal(onlyEF.mesh.faces.length, 0);
  assert.equal(onlyEF.mesh.looseEdges, undefined);
  assert.equal(onlyEF.mesh.vertices.length, 4);

  // Validation allows a part with 0 faces during editing
  const model = { name: "empty_part", mode: "block", parts: [{ ...newPart("Plane", 0, "+Z"), editableMesh: onlyEF.mesh }], materials: {}, transform: {} };
  assert.doesNotThrow(() => editable(model));
});

test("mergeVertices supports At Center, At First, At Last, Collapse, and By Distance", () => {
  const plane = makePlaneMesh();
  // At Center on 2 vertices -> quad collapses to triangle
  const center = mergeVertices(plane, { kind: "Vertex", items: [0, 1] }, "center");
  assert.ok(center);
  assert.equal(center.mesh.vertices.length, 3);
  assert.equal(center.mesh.faces.length, 1);
  assert.equal(center.mesh.faces[0].indices.length, 3);
  closeVec(center.mesh.vertices[center.selection.items[0]], [0, -16, 0]);

  // At First
  const first = mergeVertices(plane, { kind: "Vertex", items: [0, 1] }, "first");
  assert.ok(first);
  closeVec(first.mesh.vertices[first.selection.items[0]], plane.vertices[0]);

  // At Last
  const last = mergeVertices(plane, { kind: "Vertex", items: [0, 1] }, "last");
  assert.ok(last);
  closeVec(last.mesh.vertices[last.selection.items[0]], plane.vertices[1]);

  // Collapse on 2 disjoint edges of a cube -> collapses each edge independently to its own midpoint
  const box = makeBoxMesh();
  const edges = meshEdges(box);
  const e0 = edges.findIndex(([a, b]) => (a === 0 && b === 1) || (a === 1 && b === 0));
  const e1 = edges.findIndex(([a, b]) => (a === 6 && b === 7) || (a === 7 && b === 6));
  const collapsed = mergeVertices(box, { kind: "Edge", items: [e0, e1] }, "collapse");
  assert.ok(collapsed);
  assert.equal(collapsed.mesh.vertices.length, 6);
  assert.equal(collapsed.selection.items.length, 2);

  // By Distance (Remove Doubles)
  const dupMesh = {
    vertices: [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [10.0002, 0, 0], [20, 0, 0], [20, 10, 0], [10.0001, 10, 0]],
    faces: [
      { indices: [0, 1, 2, 3], materialSlot: 0 },
      { indices: [4, 5, 6, 7], materialSlot: 0 }
    ]
  };
  const welded = mergeVertices(dupMesh, { kind: "Vertex", items: [] }, "distance", 0.001);
  assert.ok(welded);
  assert.equal(welded.mesh.vertices.length, 6);
  assert.equal(welded.mesh.faces.length, 2);
});

test("dissolveFaces, dissolveEdges, dissolveVertices, and limitedDissolve follow Blender BMesh rules", () => {
  // 1. Dissolve all 4 quads of a 2x2 grid -> 1 clean 4-vertex quad!
  const grid = makeGrid2x2();
  const disAll = dissolveFaces(grid, { kind: "Face", items: [0, 1, 2, 3] });
  assert.ok(disAll);
  assert.equal(disAll.mesh.faces.length, 1);
  assert.equal(disAll.mesh.faces[0].indices.length, 4);
  assert.equal(disAll.mesh.vertices.length, 4);

  // 2. Dissolve center vertex of 2x2 grid -> 1 8-gon, center vertex gone!
  const disCenterV = dissolveVertices(grid, { kind: "Vertex", items: [4] });
  assert.ok(disCenterV);
  assert.equal(disCenterV.mesh.faces.length, 1);
  assert.equal(disCenterV.mesh.faces[0].indices.length, 8);
  assert.equal(disCenterV.mesh.vertices.length, 8);

  // 3. Dissolve a valence-2 midpoint on a 5-gon -> back to 4-vert quad
  const sub1 = subdivideEdges(makePlaneMesh(), { kind: "Edge", items: [0] });
  const disMidV = dissolveVertices(sub1.mesh, { kind: "Vertex", items: [4] });
  assert.ok(disMidV);
  assert.equal(disMidV.mesh.vertices.length, 4);
  assert.equal(disMidV.mesh.faces[0].indices.length, 4);

  // 4. Dissolve wire vertex of degree 2 bridges a - v - b -> a - b
  const wire = { vertices: [[0, 0, 0], [5, 0, 0], [10, 0, 0]], faces: [], looseEdges: [[0, 1], [1, 2]] };
  const disWireV = dissolveVertices(wire, { kind: "Vertex", items: [1] });
  assert.ok(disWireV);
  assert.equal(disWireV.mesh.vertices.length, 2);
  assert.deepEqual(disWireV.mesh.looseEdges, [[0, 1]]);

  // 5. Dissolve equator edge loop of a 2-level subdivided Cube -> restores 8-vertex, 6-quad Cube!
  const box = makeBoxMesh();
  const vertEdges = meshEdges(box).flatMap(([a, b], i) => {
    const za = box.vertices[a][2], zb = box.vertices[b][2];
    return Math.abs(za - zb) > 1 ? [i] : [];
  });
  assert.equal(vertEdges.length, 4);
  const subCube = subdivideEdges(box, { kind: "Edge", items: vertEdges });
  assert.ok(subCube);
  assert.equal(subCube.mesh.faces.length, 10);
  assert.equal(subCube.mesh.vertices.length, 12);
  const eqEdges = meshEdges(subCube.mesh).flatMap(([a, b], i) => {
    const za = subCube.mesh.vertices[a][2], zb = subCube.mesh.vertices[b][2];
    return Math.abs(za) < 1e-4 && Math.abs(zb) < 1e-4 ? [i] : [];
  });
  assert.equal(eqEdges.length, 4);
  const restoredCube = dissolveEdges(subCube.mesh, { kind: "Edge", items: eqEdges });
  assert.ok(restoredCube);
  assert.equal(restoredCube.mesh.faces.length, 6);
  assert.equal(restoredCube.mesh.vertices.length, 8);
  assert.ok(restoredCube.mesh.faces.every(f => f.indices.length === 4));

  // 6. Dissolve boundary edge is safely rejected (no hole created)
  const plane = makePlaneMesh();
  assert.equal(dissolveEdges(plane, { kind: "Edge", items: [0] }), null);

  // 7. Dissolve face ring around a hole is safely rejected
  // Build 3x3 grid minus center cell (8 faces in a ring)
  const ringVerts = [];
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) ringVerts.push([x * 10, y * 10, 0]);
  const ringFaces = [];
  for (let y = 0; y < 3; y++) {
    for (let x = 0; x < 3; x++) {
      if (x === 1 && y === 1) continue;
      const i = y * 4 + x;
      ringFaces.push({ indices: [i, i + 1, i + 5, i + 4], materialSlot: 0 });
    }
  }
  assert.equal(dissolveFaces({ vertices: ringVerts, faces: ringFaces }, { kind: "Face", items: [0, 1, 2, 3, 4, 5, 6, 7] }), null);

  // 8. Limited Dissolve on triangulated cube restores 6 quads & respects material slots
  const triFaces = [];
  for (const [fi, f] of box.faces.entries()) {
    const [a, b, c, d] = f.indices;
    const slot = fi === 0 ? 1 : 0;
    triFaces.push({ indices: [a, b, c], materialSlot: slot }, { indices: [a, c, d], materialSlot: slot });
  }
  const lim = limitedDissolve({ vertices: box.vertices, faces: triFaces }, { kind: "Face", items: [] }, 5);
  assert.ok(lim);
  assert.equal(lim.mesh.faces.length, 6);
  assert.ok(lim.mesh.faces.every(f => f.indices.length === 4));
});

test("Concave N-gon triangulation, UV extraction, buildMeshes and GMVB compile round-trip", () => {
  // Concave L-shaped 6-gon
  const lMesh = {
    vertices: [
      [0, 0, 0], [20, 0, 0], [20, 10, 0],
      [10, 10, 0], [10, 20, 0], [0, 20, 0]
    ],
    faces: [{ indices: [0, 1, 2, 3, 4, 5], materialSlot: 0 }]
  };
  const tris = triangulateFace(lMesh.vertices, lMesh.faces[0].indices);
  assert.equal(tris.length, 4 * 3);
  // Sum of triangle areas must equal exact L-shape area (20*10 + 10*10 = 300)
  let totalArea = 0;
  for (let i = 0; i < tris.length; i += 3) {
    const a = lMesh.vertices[tris[i]], b = lMesh.vertices[tris[i + 1]], c = lMesh.vertices[tris[i + 2]];
    const area = 0.5 * ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
    assert.ok(area > 0, `triangle ${i / 3} should have positive area, got ${area}`);
    totalArea += area;
  }
  close(totalArea, 300);

  const part = { ...newPart("Plane", 0, "+Z"), editableMesh: lMesh };
  const model = { name: "ngon_test", mode: "block", parts: [part], materials: {}, transform: {} };
  editable(model);
  const uvs = extractPartFaceUvs(part);
  assert.equal(uvs.length, 1);
  assert.equal(uvs[0].length, 6);
  assert.ok(uvs[0].every(pt => Array.isArray(pt) && pt.length === 2 && pt.every(Number.isFinite)));

  const meshes = buildMeshes(model);
  assert.equal(meshes.length, 1);
  assert.equal(meshes[0].geometry.attributes.position.count, 12);
  const gmvb = decodeGmvb(compileMeshes(meshes, {}));
  assert.equal(gmvb.submeshes[0].vertexCount, 12);
  meshes.forEach(m => m.geometry.dispose());
});
