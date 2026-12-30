// Pure helpers for aligning a placed 3D model/object flush against a surface.

const clean = n => Math.round(n * 1e6) / 1e6;

/**
 * Transform an axis-aligned local bounding box [minX,minY,minZ,maxX,maxY,maxZ]
 * by a 4x4 matrix (Three.js Matrix4.elements column-major array) and return the
 * resulting axis-aligned bounding box in the target space.
 */
export function transformBounds(bounds, matrixElements) {
  const [x0, y0, z0, x1, y1, z1] = bounds;
  const e = matrixElements;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < 8; i++) {
    const x = i & 1 ? x1 : x0;
    const y = i & 2 ? y1 : y0;
    const z = i & 4 ? z1 : z0;
    const tx = e[0] * x + e[4] * y + e[8] * z + e[12];
    const ty = e[1] * x + e[5] * y + e[9] * z + e[13];
    const tz = e[2] * x + e[6] * y + e[10] * z + e[14];
    if (tx < minX) minX = tx;
    if (ty < minY) minY = ty;
    if (tz < minZ) minZ = tz;
    if (tx > maxX) maxX = tx;
    if (ty > maxY) maxY = ty;
    if (tz > maxZ) maxZ = tz;
  }
  return [minX, minY, minZ, maxX, maxY, maxZ];
}

/**
 * Compute the exact origin (x, y, z) in GameMaker coordinates so that the
 * object's bounding box rests flush on the surface at `hitGM` with outward
 * unit normal `normalGM`.
 *
 * When `doSnap` is true on an axis-aligned surface, only the two tangent axes
 * are snapped to the grid so the normal-axis height/depth remains flush.
 */
export function alignOriginToSurface(hitGM, normalGM, bounds, grid = null, doSnap = false) {
  let x = hitGM.x;
  let y = hitGM.y;
  let z = hitGM.z;
  const nLen = Math.hypot(normalGM.x, normalGM.y, normalGM.z) || 1;
  const nx = normalGM.x / nLen;
  const ny = normalGM.y / nLen;
  const nz = normalGM.z / nLen;

  if (doSnap) {
    const gx = Math.max(1, Number(grid?.gridX) || 16);
    const gy = Math.max(1, Number(grid?.gridY) || 16);
    if (Math.abs(nz) > 0.9) {
      x = Math.round(x / gx) * gx;
      y = Math.round(y / gy) * gy;
    } else if (Math.abs(ny) > 0.9) {
      x = Math.round(x / gx) * gx;
      z = Math.round(z / gy) * gy;
    } else if (Math.abs(nx) > 0.9) {
      y = Math.round(y / gx) * gx;
      z = Math.round(z / gy) * gy;
    }
  }

  const dMin =
    Math.min(nx * bounds[0], nx * bounds[3]) +
    Math.min(ny * bounds[1], ny * bounds[4]) +
    Math.min(nz * bounds[2], nz * bounds[5]);

  return {
    x: clean(x - nx * dMin),
    y: clean(y - ny * dMin),
    z: clean(z - nz * dMin)
  };
}
