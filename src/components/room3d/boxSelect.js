import * as THREE from "three";

const BOX_EDGES = [
  [0, 1], [2, 3], [4, 5], [6, 7],
  [0, 2], [1, 3], [4, 6], [5, 7],
  [0, 4], [1, 5], [2, 6], [3, 7]
];

const BOX_FACES = [
  [0, 1, 3, 2],
  [4, 5, 7, 6],
  [0, 1, 5, 4],
  [2, 3, 7, 6],
  [0, 2, 6, 4],
  [1, 3, 7, 5]
];

export function clipSegmentZ(a, b, zMax, zMin) {
  let t0 = 0;
  let t1 = 1;
  const dz = b.z - a.z;
  // Keep z <= zMax (in front of near plane: -near)
  if (Math.abs(dz) < 1e-12) {
    if (a.z > zMax || a.z < zMin) return null;
  } else {
    let tNear = (zMax - a.z) / dz;
    if (dz > 0) t1 = Math.min(t1, tNear);
    else t0 = Math.max(t0, tNear);
    let tFar = (zMin - a.z) / dz;
    if (dz < 0) t1 = Math.min(t1, tFar);
    else t0 = Math.max(t0, tFar);
    if (t0 > t1) return null;
  }
  return [
    new THREE.Vector3().lerpVectors(a, b, t0),
    new THREE.Vector3().lerpVectors(a, b, t1)
  ];
}

export function clipPolygonPlane(poly, isInside, intersect) {
  if (!poly.length) return poly;
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i];
    const prev = poly[(i + poly.length - 1) % poly.length];
    const curIn = isInside(cur);
    const prevIn = isInside(prev);
    if (curIn) {
      if (!prevIn) out.push(intersect(prev, cur));
      out.push(cur);
    } else if (prevIn) {
      out.push(intersect(prev, cur));
    }
  }
  return out;
}

export function segmentIntersectsRect(x0, y0, x1, y1, rect) {
  const { minX, minY, maxX, maxY } = rect;
  if (x0 >= minX && x0 <= maxX && y0 >= minY && y0 <= maxY) return true;
  if (x1 >= minX && x1 <= maxX && y1 >= minY && y1 <= maxY) return true;
  const dx = x1 - x0;
  const dy = y1 - y0;
  let t0 = 0;
  let t1 = 1;
  const checks = [
    [-dx, x0 - minX],
    [dx, maxX - x0],
    [-dy, y0 - minY],
    [dy, maxY - y0]
  ];
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-12) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1;
}

export function pointInPolygon(px, py, poly) {
  if (poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    if (((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / (yj - yi) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}

function projectToScreen(viewPoint, projMatrix, width, height) {
  const v = viewPoint.clone().applyMatrix4(projMatrix);
  return {
    x: (v.x + 1) * 0.5 * width,
    y: (1 - v.y) * 0.5 * height
  };
}

/**
 * Tests whether a world-space THREE.Box3 matches a screen-space selection rect.
 * - isCrossing = false (drag rightward / window): all 8 corners must be visible and inside rect.
 * - isCrossing = true  (drag leftward  / crossing): any clipped edge or face intersects rect.
 */
export function boxMatchesMarquee(box, camera, rect, width, height, isCrossing) {
  if (!box || box.isEmpty() || width <= 0 || height <= 0) return false;
  const zMax = -Math.max(0.0001, camera.near ?? 0.1);
  const zMin = -Math.max(Math.abs(camera.near ?? 0.1) + 0.0001, camera.far ?? 1e6);
  const viewMatrix = camera.matrixWorldInverse;
  const projMatrix = camera.projectionMatrix;

  const corners = [];
  for (let i = 0; i < 8; i++) {
    const c = new THREE.Vector3(
      i & 1 ? box.max.x : box.min.x,
      i & 2 ? box.max.y : box.min.y,
      i & 4 ? box.max.z : box.min.z
    ).applyMatrix4(viewMatrix);
    corners.push(c);
  }

  if (!isCrossing) {
    for (const c of corners) {
      if (c.z > zMax || c.z < zMin) return false;
      const s = projectToScreen(c, projMatrix, width, height);
      if (s.x < rect.minX || s.x > rect.maxX || s.y < rect.minY || s.y > rect.maxY) {
        return false;
      }
    }
    return true;
  }

  // Crossing select: any edge clipped to near/far intersects the rectangle.
  for (const [ia, ib] of BOX_EDGES) {
    const clipped = clipSegmentZ(corners[ia], corners[ib], zMax, zMin);
    if (!clipped) continue;
    const sa = projectToScreen(clipped[0], projMatrix, width, height);
    const sb = projectToScreen(clipped[1], projMatrix, width, height);
    if (segmentIntersectsRect(sa.x, sa.y, sb.x, sb.y, rect)) return true;
  }

  // Crossing select: check if marquee lies fully inside a projected box face.
  const rectCorners = [
    [rect.minX, rect.minY],
    [rect.maxX, rect.minY],
    [rect.maxX, rect.maxY],
    [rect.minX, rect.maxY]
  ];
  const lerpZ = (zTarget) => (a, b) => {
    const t = (zTarget - a.z) / ((b.z - a.z) || 1e-12);
    return new THREE.Vector3().lerpVectors(a, b, t);
  };
  for (const face of BOX_FACES) {
    let poly = face.map((idx) => corners[idx]);
    poly = clipPolygonPlane(poly, (p) => p.z <= zMax, lerpZ(zMax));
    poly = clipPolygonPlane(poly, (p) => p.z >= zMin, lerpZ(zMin));
    if (poly.length < 3) continue;
    const screenPoly = poly.map((p) => projectToScreen(p, projMatrix, width, height));
    for (const [rx, ry] of rectCorners) {
      if (pointInPolygon(rx, ry, screenPoly)) return true;
    }
  }

  return false;
}
