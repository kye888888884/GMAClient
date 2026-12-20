import { encodeGmvb, packVertices } from "../../src/shared/gmvbCodec.js";

export function unitCube() {
  const vertices = [];
  // For each face choose tangents such that U cross V points outwards.
  for (const [normalAxis, uAxis, vAxis] of [[0, 1, 2], [1, 2, 0], [2, 0, 1]]) {
    for (const sign of [-1, 1]) {
      const normal = [0, 0, 0];
      normal[normalAxis] = sign;
      const [nx, ny, nz] = normal;
      for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]]) {
        const point = [0, 0, 0];
        point[normalAxis] = sign * 0.5;
        point[uAxis] = sign * (u - 0.5);
        point[vAxis] = v - 0.5;
        const [x, y, z] = point;
        vertices.push({ x, y, z, nx, ny, nz, r: 255, g: 255, b: 255, a: 255, u, v });
      }
    }
  }
  return encodeGmvb({
    bounds: { minX: -0.5, minY: -0.5, minZ: -0.5, maxX: 0.5, maxY: 0.5, maxZ: 0.5 },
    submeshes: [{ name: "cube", vertexData: packVertices(vertices) }]
  });
}
