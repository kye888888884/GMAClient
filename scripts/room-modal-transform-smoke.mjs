import assert from "node:assert/strict";
import * as THREE from "three";
import { displayPoint, gmSpace } from "../src/components/models3d/gmSpace.js";
import { createModalTransform } from "../src/components/room3d/modalTransform.js";

const rad = THREE.MathUtils.degToRad;
const rect = { width: 800, height: 800 };

function makeFixture(zUp, camPosGm, targetGm, startRotGm = [0, 0, 0]) {
  const scene = new THREE.Scene();
  const world = gmSpace(scene, zUp);
  world.updateMatrixWorld(true);
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 10000);
  camera.up.set(0, zUp ? 0 : 1, zUp ? 1 : 0);
  camera.position.copy(displayPoint(new THREE.Vector3(...camPosGm), zUp));
  camera.lookAt(displayPoint(new THREE.Vector3(...targetGm), zUp));
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();

  const root = new THREE.Group();
  root.name = "inst_test";
  root.position.set(...targetGm);
  root.rotation.set(-rad(startRotGm[0]), -rad(startRotGm[1]), -rad(startRotGm[2]), "ZXY");
  world.add(root);
  root.updateMatrixWorld(true);

  const entry = {
    root,
    visual: root,
    cam: false,
    instance: { name: "inst_test" },
    layer: {},
    bounds: [-16, -16, -16, 16, 16, 16]
  };

  const project = (gmPt) => {
    const p = gmPt.clone().applyMatrix4(world.matrixWorld).project(camera);
    return { x: (p.x + 1) * rect.width * 0.5, y: (1 - p.y) * rect.height * 0.5 };
  };

  return { world, camera, root, entry, project };
}

function assertClose(actual, expected, eps, label) {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${label}: expected ${expected}, got ${actual} (diff ${Math.abs(actual - expected)})`
  );
}

const cases = [
  { name: "Z-up front-ish", zUp: true, cam: [100, -400, 200], target: [100, 100, 0] },
  { name: "Z-up behind", zUp: true, cam: [100, 600, 200], target: [100, 100, 0] },
  { name: "Z-up top-down", zUp: true, cam: [100, 100, 500], target: [100, 100, 0] },
  { name: "Z-up bottom-up", zUp: true, cam: [100, 100, -500], target: [100, 100, 0] },
  { name: "Z-up oblique", zUp: true, cam: [350, -300, 180], target: [100, 100, 0] },
  { name: "Z-up rotated local", zUp: true, cam: [100, -400, 200], target: [100, 100, 0], rot: [30, 20, 45], space: "local" },
  { name: "Y-up front-ish", zUp: false, cam: [100, 200, -400], target: [100, 0, 100] },
  { name: "Y-up oblique", zUp: false, cam: [350, 180, -300], target: [100, 0, 100] }
];

for (const c of cases) {
  const space = c.space ?? "world";
  // 1) Free grab must track pointer movement in screen space.
  {
    const { world, camera, root, entry, project } = makeFixture(c.zUp, c.cam, c.target, c.rot);
    const startMouse = project(root.position);
    const targetMouse = { x: startMouse.x + 50, y: startMouse.y - 30 };
    const op = createModalTransform({ entries: [entry], entry, mode: "g", space, camera, world, rect, startMouse, zUp: c.zUp, can3d: true });
    op.update(targetMouse, false, false);
    const got = project(root.position);
    assertClose(got.x, targetMouse.x, 0.25, `${c.name} G-free x`);
    assertClose(got.y, targetMouse.y, 0.25, `${c.name} G-free y`);
  }

  // 2) Axis-locked grab must move in the same screen direction as the pointer projection on the axis.
  for (const ax of ["x", "y", "z"]) {
    const { world, camera, root, entry, project } = makeFixture(c.zUp, c.cam, c.target, c.rot);
    const startPos = root.position.clone();
    const startMouse = project(startPos);
    const quat = space === "local" ? root.quaternion.clone() : new THREE.Quaternion();
    const dir = new THREE.Vector3(ax === "x" ? 1 : 0, ax === "y" ? 1 : 0, ax === "z" ? 1 : 0).applyQuaternion(quat).normalize();
    const tipPx = project(startPos.clone().addScaledVector(dir, 100));
    const dx = tipPx.x - startMouse.x;
    const dy = tipPx.y - startMouse.y;
    if (Math.hypot(dx, dy) < 5) continue;
    const mouse = { x: startMouse.x + dx * 0.5, y: startMouse.y + dy * 0.5 };
    const op = createModalTransform({ entries: [entry], entry, mode: "g", space, camera, world, rect, startMouse, zUp: c.zUp, can3d: true });
    op.key(ax, false);
    op.update(mouse, false, false);
    const moved = root.position.clone().sub(startPos);
    const signedDist = moved.dot(dir);
    assert.ok(signedDist > 0, `${c.name} G-${ax} moved opposite to cursor (signedDist=${signedDist})`);
    const perpErr = moved.clone().addScaledVector(dir, -signedDist).length();
    assertClose(perpErr, 0, 1e-4, `${c.name} G-${ax} off-axis drift`);
  }

  // 3) Free screen-space rotate (+90 deg CCW pointer) must rotate +90 deg CCW on screen.
  {
    const { world, camera, root, entry, project } = makeFixture(c.zUp, c.cam, c.target, c.rot);
    const startMouse = project(root.position);
    const q0 = root.quaternion.clone();
    const smR = { x: startMouse.x + 100, y: startMouse.y };
    const emR = { x: startMouse.x, y: startMouse.y - 100 };
    const op = createModalTransform({ entries: [entry], entry, mode: "r", space, camera, world, rect, startMouse: smR, zUp: c.zUp, can3d: true });
    op.update(emR, false, false);
    const dq = root.quaternion.clone().multiply(q0.invert());
    const rightDisp = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).normalize();
    const rightGm = rightDisp.clone().transformDirection(world.matrixWorld.clone().invert());
    const after = project(new THREE.Vector3(...c.target).add(rightGm.multiplyScalar(100).applyQuaternion(dq)));
    const screenAng = THREE.MathUtils.radToDeg(Math.atan2(-(after.y - startMouse.y), after.x - startMouse.x));
    assertClose(screenAng, 90, 0.5, `${c.name} R-free CCW angle`);
  }
}

console.log(`room-modal-transform-smoke PASS (${cases.length}/${cases.length})`);
