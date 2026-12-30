import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import {
  applyPartTranslation,
  collectPartVertices,
  computeSnapDelta
} from "../src/components/models3d/partVertexSnap.js";

function boxPart(overrides = {}) {
  return {
    name: "Box",
    type: "Box",
    upAxis: "+Z",
    visible: true,
    x: 0,
    y: 0,
    z: 0,
    width: 10,
    depth: 20,
    height: 30,
    rotX: 0,
    rotY: 0,
    rotZ: 0,
    materialSlot: 0,
    texRepeat: false,
    texSize: 16,
    minT: 0.01,
    segments: 8,
    ...overrides
  };
}

function asPoints(flat) {
  const pts = [];
  for (let i = 0; i < flat.length; i += 3) pts.push([flat[i], flat[i + 1], flat[i + 2]]);
  return pts;
}

function close(a, b, eps = 1e-6) {
  assert.ok(Math.abs(a - b) <= eps, `expected ${b}, got ${a}`);
}

test("collectPartVertices returns exact transformed unique vertices for Z-up and Y-up parts", () => {
  const box = boxPart({ x: 10, y: 20, z: 30 });
  const pts = asPoints(collectPartVertices(box));
  assert.equal(pts.length, 8);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const zs = pts.map((p) => p[2]);
  close(Math.min(...xs), 5);
  close(Math.max(...xs), 15);
  close(Math.min(...ys), 10);
  close(Math.max(...ys), 30);
  close(Math.min(...zs), 15);
  close(Math.max(...zs), 45);

  const rotated = boxPart({ rotZ: 90, x: 0, y: 0, z: 0 });
  const rPts = asPoints(collectPartVertices(rotated));
  const rXs = rPts.map((p) => p[0]);
  const rYs = rPts.map((p) => p[1]);
  // width=10 along X rotated 90° Z becomes along Y; depth=20 along Y becomes along X
  close(Math.min(...rXs), -10);
  close(Math.max(...rXs), 10);
  close(Math.min(...rYs), -5);
  close(Math.max(...rYs), 5);

  const yUpBox = boxPart({ upAxis: "-Y", width: 10, height: 30, depth: 20 });
  const yPts = asPoints(collectPartVertices(yUpBox));
  assert.equal(yPts.length, 8);
  close(Math.min(...yPts.map((p) => p[0])), -5);
  close(Math.max(...yPts.map((p) => p[0])), 5);
  close(Math.min(...yPts.map((p) => p[1])), -15);
  close(Math.max(...yPts.map((p) => p[1])), 15);
  close(Math.min(...yPts.map((p) => p[2])), -10);
  close(Math.max(...yPts.map((p) => p[2])), 10);
});

test("collectPartVertices deduplicates edited mesh vertices and handles empty meshes", () => {
  const edited = boxPart({
    editableMesh: {
      vertices: [
        [0, 0, 0],
        [0, 0, 0],
        [10, 0, 0]
      ],
      faces: []
    }
  });
  const pts = asPoints(collectPartVertices(edited));
  assert.equal(pts.length, 2);

  const empty = boxPart({ editableMesh: { vertices: [], faces: [] } });
  assert.equal(collectPartVertices(empty).length, 0);
});

test("computeSnapDelta supports free, global axis, and local axis snapping", () => {
  const src = new THREE.Vector3(1, 2, 3);
  const dst = new THREE.Vector3(11, 7, -3);

  const free = computeSnapDelta(src, dst);
  close(free.x, 10);
  close(free.y, 5);
  close(free.z, -6);

  const gX = computeSnapDelta(src, dst, "x");
  close(gX.x, 10);
  close(gX.y, 0);
  close(gX.z, 0);

  const gZ = computeSnapDelta(src, dst, "z");
  close(gZ.x, 0);
  close(gZ.y, 0);
  close(gZ.z, -6);

  // Local X on a part rotated +90° around Z points along global +Y.
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, Math.PI / 2));
  const localX = computeSnapDelta(src, dst, "x", q);
  close(localX.x, 0);
  close(localX.y, 5);
  close(localX.z, 0);
});

test("applyPartTranslation moves selected parts together and preserves reference on zero delta", () => {
  const parts = [
    boxPart({ name: "Bridge", x: 0, y: 0, z: 0 }),
    boxPart({ name: "PostA", x: 10, y: 20, z: 30 }),
    boxPart({ name: "PostB", x: 40, y: 50, z: 60 })
  ];
  assert.equal(applyPartTranslation(parts, [1, 2], new THREE.Vector3(0, 0, 0)), parts);

  const next = applyPartTranslation(parts, [1, 2], new THREE.Vector3(-5, 3, 2));
  assert.notEqual(next, parts);
  assert.deepEqual([next[0].x, next[0].y, next[0].z], [0, 0, 0]);
  assert.deepEqual([next[1].x, next[1].y, next[1].z], [5, 23, 32]);
  assert.deepEqual([next[2].x, next[2].y, next[2].z], [35, 53, 62]);
});
