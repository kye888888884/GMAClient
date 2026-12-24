import * as THREE from "three";
import { toEditable, writeFaces } from "./editableMesh.js";

const triangles = [0, 1, 2, 0, 2, 3];

export function cloneUvs(uvs) {
  return uvs.map(face => face.map(([u, v]) => [u, v]));
}

export function ensureEditablePart(part) {
  if (part.editableMesh) return part;
  return { ...part, editableMesh: toEditable(part) };
}

/**
 * Returns the exact [u, v][] currently rendered for every face of `part`.
 * Works for both procedural primitives and editable meshes (respecting custom face.uv).
 */
export function extractPartFaceUvs(part) {
  const editable = ensureEditablePart(part);
  const { faces } = editable.editableMesh;
  const out = new Array(faces.length);
  const uvs = [];
  for (let id = 0; id < faces.length; id++) {
    const face = faces[id];
    const count = face.indices.length;
    if (Array.isArray(face.uv) && face.uv.length === count) {
      out[id] = face.uv.map(([u, v]) => [u, v]);
      continue;
    }
    const vertCount = (count - 2) * 3;
    const pos = new THREE.BufferAttribute(new Float32Array(vertCount * 3), 3);
    const nor = new THREE.BufferAttribute(new Float32Array(vertCount * 3), 3);
    const uv = new THREE.BufferAttribute(new Float32Array(vertCount * 2), 2);
    writeFaces(editable, [id], { position: pos, normal: nor, uv }, 0);
    const pts = new Array(count);
    for (let k = 0; k < vertCount; k++) {
      const j = triangles[k];
      if (!pts[j]) pts[j] = [uv.getX(k), uv.getY(k)];
    }
    out[id] = pts;
  }
  uvs.length = 0;
  return out;
}

function facePlaneCoords(vertices, face) {
  const count = face.indices.length;
  const pts = face.indices.map(i => new THREE.Vector3().fromArray(vertices[i]));
  const e1 = new THREE.Vector3().subVectors(pts[2], pts[0]);
  const e2 = new THREE.Vector3().subVectors(pts[count === 4 ? 3 : 0], pts[1]);
  const n = new THREE.Vector3().crossVectors(e1, e2).normalize();
  if (!n.lengthSq()) n.set(0, 0, 1);
  const u = new THREE.Vector3().subVectors(pts[1], pts[0]);
  u.addScaledVector(n, -u.dot(n));
  if (u.lengthSq() < 1e-12) {
    u.set(Math.abs(n.z) > 0.9 ? 1 : 0, 0, Math.abs(n.z) > 0.9 ? 0 : 1);
    u.addScaledVector(n, -u.dot(n));
  }
  u.normalize();
  const v = new THREE.Vector3().crossVectors(n, u);
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  const coords = pts.map(p => {
    const pu = p.dot(u);
    const pv = -p.dot(v);
    minU = Math.min(minU, pu); maxU = Math.max(maxU, pu);
    minV = Math.min(minV, pv); maxV = Math.max(maxV, pv);
    return [pu, pv];
  });
  return {
    coords,
    minU,
    minV,
    w: Math.max(1e-4, maxU - minU),
    h: Math.max(1e-4, maxV - minV)
  };
}

/**
 * Shelf-pack all faces (or selected face indices) cleanly into [padding, 1-padding]^2
 * preserving true-scale aspect ratios with zero overlap.
 */
export function autoPackPartUvs(part, targetFaceIds = null, padding = 0.02) {
  const editable = ensureEditablePart(part);
  const { vertices, faces } = editable.editableMesh;
  const result = extractPartFaceUvs(editable);
  const ids = targetFaceIds?.length ? [...targetFaceIds] : faces.map((_, i) => i);
  if (!ids.length) return result;

  const islands = ids.map(id => {
    const plane = facePlaneCoords(vertices, faces[id]);
    return { id, ...plane };
  });
  islands.sort((a, b) => b.h - a.h || b.w - a.w);

  const area = islands.reduce((sum, it) => sum + it.w * it.h, 0);
  const usable = Math.max(0.1, 1 - padding * 2);
  const gapRatio = Math.min(0.015, usable / Math.max(6, Math.ceil(Math.sqrt(islands.length)) * 8));

  function tryPack(scale) {
    const gap = gapRatio;
    let x = 0, y = 0, rowH = 0;
    const placed = [];
    for (const it of islands) {
      const iw = it.w * scale;
      const ih = it.h * scale;
      if (iw > usable || ih > usable) return null;
      if (x > 0 && x + iw > usable) {
        x = 0;
        y += rowH + gap;
        rowH = 0;
      }
      if (y + ih > usable) return null;
      placed.push({ it, px: padding + x, py: padding + y, scale });
      x += iw + gap;
      if (ih > rowH) rowH = ih;
    }
    return placed;
  }

  let lo = 0;
  let hi = Math.sqrt((usable * usable) / Math.max(1e-6, area)) * 1.4;
  while (tryPack(hi)) hi *= 1.5;
  let best = null;
  for (let iter = 0; iter < 24; iter++) {
    const mid = (lo + hi) * 0.5;
    const packed = tryPack(mid);
    if (packed) {
      best = packed;
      lo = mid;
    } else {
      hi = mid;
    }
  }
  if (!best) best = tryPack(lo) ?? islands.map(it => ({ it, px: padding, py: padding, scale: usable / Math.max(it.w, it.h) }));

  for (const { it, px, py, scale } of best) {
    result[it.id] = it.coords.map(([u, v]) => [
      px + (u - it.minU) * scale,
      py + (v - it.minV) * scale
    ]);
  }
  return result;
}

/**
 * Box/triplanar auto projection: picks X/Y/Z axis plane from each face's normal.
 * Fits projected faces neatly into [padding, 1-padding]^2 (preserving proportions).
 */
export function boxProjectPartUvs(part, targetFaceIds = null, padding = 0.02) {
  const editable = ensureEditablePart(part);
  const { vertices, faces } = editable.editableMesh;
  const result = extractPartFaceUvs(editable);
  const ids = targetFaceIds?.length ? [...targetFaceIds] : faces.map((_, i) => i);
  if (!ids.length) return result;

  const raw = [];
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const id of ids) {
    const face = faces[id];
    const pts = face.indices.map(i => new THREE.Vector3().fromArray(vertices[i]));
    const e1 = new THREE.Vector3().subVectors(pts[2], pts[0]);
    const e2 = new THREE.Vector3().subVectors(pts[face.indices.length === 4 ? 3 : 0], pts[1]);
    const n = new THREE.Vector3().crossVectors(e1, e2).normalize();
    const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
    const coords = pts.map(p => {
      let u, v;
      if (ax >= ay && ax >= az) { u = p.y; v = -p.z; }
      else if (ay >= az) { u = p.x; v = -p.z; }
      else { u = p.x; v = p.y; }
      minU = Math.min(minU, u); maxU = Math.max(maxU, u);
      minV = Math.min(minV, v); maxV = Math.max(maxV, v);
      return [u, v];
    });
    raw.push({ id, coords });
  }
  const span = Math.max(1e-4, maxU - minU, maxV - minV);
  const usable = Math.max(0.1, 1 - padding * 2);
  const ox = padding + (usable - ((maxU - minU) / span) * usable) * 0.5;
  const oy = padding + (usable - ((maxV - minV) / span) * usable) * 0.5;
  for (const { id, coords } of raw) {
    result[id] = coords.map(([u, v]) => [
      ox + ((u - minU) / span) * usable,
      oy + ((v - minV) / span) * usable
    ]);
  }
  return result;
}

export function boundsOfUvs(uvList, faceIds) {
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const id of faceIds) {
    const face = uvList[id];
    if (!face) continue;
    for (const [u, v] of face) {
      minU = Math.min(minU, u); maxU = Math.max(maxU, u);
      minV = Math.min(minV, v); maxV = Math.max(maxV, v);
    }
  }
  if (!Number.isFinite(minU)) return null;
  return { minU, maxU, minV, maxV, cx: (minU + maxU) * 0.5, cy: (minV + maxV) * 0.5, w: maxU - minU, h: maxV - minV };
}

export function transformSelectedUvs(uvList, faceIds, mode, padding = 0.02) {
  const bounds = boundsOfUvs(uvList, faceIds);
  if (!bounds) return uvList;
  const next = cloneUvs(uvList);
  for (const id of faceIds) {
    next[id] = next[id].map(([u, v]) => {
      const dx = u - bounds.cx;
      const dy = v - bounds.cy;
      if (mode === "rot90") return [bounds.cx - dy, bounds.cy + dx];
      if (mode === "flipU") return [bounds.cx - dx, v];
      if (mode === "flipV") return [u, bounds.cy - dy];
      if (mode === "fit") {
        const span = Math.max(1e-4, bounds.w, bounds.h);
        const usable = Math.max(0.1, 1 - padding * 2);
        const ox = padding + (usable - (bounds.w / span) * usable) * 0.5;
        const oy = padding + (usable - (bounds.h / span) * usable) * 0.5;
        return [ox + ((u - bounds.minU) / span) * usable, oy + ((v - bounds.minV) / span) * usable];
      }
      return [u, v];
    });
  }
  return next;
}

export function applyFaceUvsToPart(part, uvList) {
  const editable = ensureEditablePart(part);
  const faces = editable.editableMesh.faces.map((face, id) => ({
    ...face,
    uv: uvList[id].map(([u, v]) => [Number(u.toFixed(6)), Number(v.toFixed(6))])
  }));
  return { ...editable, editableMesh: { ...editable.editableMesh, faces } };
}

export function clearFaceUvsFromPart(part) {
  if (!part.editableMesh) return part;
  const faces = part.editableMesh.faces.map(({ uv: _uv, ...face }) => face);
  return { ...part, editableMesh: { ...part.editableMesh, faces } };
}

export function pointInPolygon(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    const intersect = (yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}
