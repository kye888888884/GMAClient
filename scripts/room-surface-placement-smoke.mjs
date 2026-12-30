import { test } from "node:test";
import assert from "node:assert/strict";
import { Matrix4, Euler, Quaternion, Vector3 } from "three";
import { alignOriginToSurface, transformBounds } from "../src/components/room3d/surfacePlacement.js";

const close = (a, b, eps = 1e-5) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test("alignOriginToSurface seats centered, bottom-origin, and offset bounds flush on floor, walls, and ceiling", () => {
  const centered = [-16, -16, -16, 16, 16, 16];
  const floorHit = { x: 100.3, y: 200.7, z: 32 };

  // Floor (+Z up), no snap
  const top = alignOriginToSurface(floorHit, { x: 0, y: 0, z: 1 }, centered, { gridX: 16, gridY: 16 }, false);
  close(top.x, 100.3);
  close(top.y, 200.7);
  close(top.z, 48); // bottom sits at 48 - 16 = 32

  // Floor (+Z up), with snap: X/Y snap to 16, Z stays EXACTLY flush at 48
  const topSnapped = alignOriginToSurface(floorHit, { x: 0, y: 0, z: 1 }, centered, { gridX: 16, gridY: 16 }, true);
  close(topSnapped.x, 96);
  close(topSnapped.y, 208);
  close(topSnapped.z, 48);

  // Side wall (+X normal)
  const wall = alignOriginToSurface({ x: 64, y: 100, z: 16 }, { x: 1, y: 0, z: 0 }, centered, { gridX: 16, gridY: 16 }, false);
  close(wall.x, 80); // left face sits at 80 - 16 = 64
  close(wall.y, 100);
  close(wall.z, 16);

  // Ceiling (-Z normal)
  const ceil = alignOriginToSurface({ x: 64, y: 100, z: 128 }, { x: 0, y: 0, z: -1 }, centered, { gridX: 16, gridY: 16 }, false);
  close(ceil.x, 64);
  close(ceil.y, 100);
  close(ceil.z, 112); // top face sits at 112 + 16 = 128

  // Bottom-origin model [0,0,0 -> 32,32,32] stays at z=32 (zero extra offset)
  const bottomOrigin = [0, 0, 0, 32, 32, 32];
  const bo = alignOriginToSurface({ x: 10, y: 20, z: 32 }, { x: 0, y: 0, z: 1 }, bottomOrigin, null, false);
  close(bo.z, 32);

  // Legacy -Y up floor (normal = 0, -1, 0)
  const legacyFloor = alignOriginToSurface({ x: 50, y: 0, z: -80 }, { x: 0, y: -1, z: 0 }, centered, { gridX: 16, gridY: 16 }, true);
  close(legacyFloor.x, 48);
  close(legacyFloor.y, -16); // bottom (+Y) sits at -16 + 16 = 0
  close(legacyFloor.z, -80);

  // Angled 45-degree slope normal
  const inv = 1 / Math.SQRT2;
  const slope = alignOriginToSurface({ x: 0, y: 0, z: 0 }, { x: inv, y: 0, z: inv }, centered, null, false);
  // Deepest corner (-16, *, -16) projected onto (inv, 0, inv) = -32*inv, so origin moves +32*inv along normal = (+16, 0, +16)
  close(slope.x, 16);
  close(slope.y, 0);
  close(slope.z, 16);
});

test("transformBounds accounts for mapped object offset, rotation, and scale", () => {
  const quat = new Quaternion().setFromEuler(new Euler(0, 0, Math.PI / 2, "ZXY"));
  const mat = new Matrix4().compose(new Vector3(0, 0, 8), quat, new Vector3(1, 2, 0.5));
  const transformed = transformBounds([-10, -10, -10, 10, 10, 10], mat.elements);
  close(transformed[0], -20);
  close(transformed[3], 20);
  close(transformed[1], -10);
  close(transformed[4], 10);
  close(transformed[2], 3);
  close(transformed[5], 13);

  // Placing this transformed model on a z=32 surface puts origin at 32 - 3 = 29
  const placed = alignOriginToSurface({ x: 0, y: 0, z: 32 }, { x: 0, y: 0, z: 1 }, transformed, null, false);
  close(placed.z, 29);
});
