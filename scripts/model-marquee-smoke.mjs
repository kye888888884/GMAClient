import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { pickMarquee } from "../src/components/models3d/meshOverlay.js";

function makeCage(mesh) {
  const flat = mesh.vertices.flat();
  const points = new THREE.BufferAttribute(new Float32Array(flat), 3);
  const edgeMap = new Map();
  const edges = [];
  for (const f of mesh.faces) {
    for (let i = 0; i < f.indices.length; i++) {
      const a = f.indices[i], b = f.indices[(i + 1) % f.indices.length];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (!edgeMap.has(key)) { edgeMap.set(key, true); edges.push([a, b]); }
    }
  }
  return { points, edges, mesh };
}

function makeOrthoCamera() {
  // Looking straight down -Z onto XY plane (zUp = true -> display Y is -GM Y)
  const cam = new THREE.OrthographicCamera(-100, 100, 100, -100, -1000, 1000);
  cam.userData.zUp = true;
  cam.position.set(0, 0, 200);
  cam.up.set(0, 1, 0);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld();
  cam.updateProjectionMatrix();
  return cam;
}

function makePerspCamera() {
  const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
  cam.userData.zUp = true;
  cam.position.set(0, 0, 240);
  cam.up.set(0, 1, 0);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld();
  cam.updateProjectionMatrix();
  return cam;
}

// Two side-by-side quads in XY plane (z=0), screen width=200, height=200:
// v0(-60,0), v1(0,0), v2(60,0)
// v3(-60,40), v4(0,40), v5(60,40)
// (GM +Y maps to display -Y, so y=0 -> sy=100, y=40 -> sy=140)
const mesh = {
  vertices: [
    [-60, 0, 0], [0, 0, 0], [60, 0, 0],
    [-60, 40, 0], [0, 40, 0], [60, 40, 0]
  ],
  faces: [
    { indices: [0, 1, 4, 3], materialSlot: 0 }, // left quad: x in [40..100], y in [100..140]
    { indices: [1, 2, 5, 4], materialSlot: 0 }  // right quad: x in [100..160], y in [100..140]
  ]
};

test("pickMarquee supports Vertex, Edge, Face with window vs crossing rules on Orthographic camera", () => {
  const cage = makeCage(mesh);
  const cam = makeOrthoCamera();
  const rect = { width: 200, height: 200 };

  // Marquee covers left quad + crosses into right quad: x in [30..120], y in [90..150]
  const selRect = { minX: 30, maxX: 120, minY: 90, maxY: 150 };

  // Vertex mode: verts inside [30..120] are v0(40), v1(100), v3(40), v4(100)
  assert.deepEqual(pickMarquee(cam, cage, { editing: true, kind: "Vertex" }, selRect, rect, false), [0, 1, 3, 4]);
  assert.deepEqual(pickMarquee(cam, cage, { editing: true, kind: "Vertex" }, selRect, rect, true), [0, 1, 3, 4]);

  // Edge mode window: only edges fully inside [30..120] (left quad's 4 edges: [0,1],[1,4],[4,3],[3,0])
  const winEdges = pickMarquee(cam, cage, { editing: true, kind: "Edge" }, selRect, rect, false);
  assert.equal(winEdges.length, 4);

  // Edge mode crossing: also grabs [1,2] and [5,4] which cross x=120! (6 total, excludes [2,5] at x=160)
  const crossEdges = pickMarquee(cam, cage, { editing: true, kind: "Edge" }, selRect, rect, true);
  assert.equal(crossEdges.length, 6);

  // Face mode window: ONLY left quad (face 0) is fully inside [30..120]
  assert.deepEqual(pickMarquee(cam, cage, { editing: true, kind: "Face" }, selRect, rect, false), [0]);

  // Face mode crossing: BOTH left (0) and right (1) quads intersect [30..120]
  assert.deepEqual(pickMarquee(cam, cage, { editing: true, kind: "Face" }, selRect, rect, true), [0, 1]);

  // Tiny marquee strictly INSIDE the left quad: x in [60..80], y in [115..125]
  const innerRect = { minX: 60, maxX: 80, minY: 115, maxY: 125 };
  assert.deepEqual(pickMarquee(cam, cage, { editing: true, kind: "Vertex" }, innerRect, rect, true), []);
  assert.deepEqual(pickMarquee(cam, cage, { editing: true, kind: "Edge" }, innerRect, rect, true), []);
  assert.deepEqual(pickMarquee(cam, cage, { editing: true, kind: "Face" }, innerRect, rect, false), []);
  assert.deepEqual(pickMarquee(cam, cage, { editing: true, kind: "Face" }, innerRect, rect, true), [0]);
});

test("pickMarquee respects window vs crossing on Perspective camera too", () => {
  const cage = makeCage(mesh);
  const cam = makePerspCamera();
  const rect = { width: 200, height: 200 };

  // Center is x=100; left quad extends to x ~ 40, right quad to x ~ 160
  const partialRect = { minX: 20, maxX: 115, minY: 80, maxY: 160 };
  assert.deepEqual(pickMarquee(cam, cage, { editing: true, kind: "Face" }, partialRect, rect, false), [0]);
  assert.deepEqual(pickMarquee(cam, cage, { editing: true, kind: "Face" }, partialRect, rect, true), [0, 1]);
  assert.deepEqual(pickMarquee(cam, cage, { editing: true, kind: "Vertex" }, partialRect, rect, false), [0, 1, 3, 4]);
});
