import { mapping } from "./geometry.js";

const round5 = n => Math.round(n * 1e5) / 1e5;
const round6 = n => Math.round(n * 1e6) / 1e6;

/**
 * Convert an imported model's already-transformed meshes into a GameMaker
 * editable `block` model payload (preserving submeshes as parts, welded shared
 * vertices, exact per-face UVs, material mappings, and collision settings).
 */
export function buildConvertedBlockModel(model, meshes, targetName, fallbackUpAxis = "+Z") {
  if (!model || model.mode !== "import") {
    throw new Error("가져온 모델만 게임메이커 모델로 변환할 수 있습니다.");
  }
  if (!meshes?.length) {
    throw new Error("변환할 메시가 없습니다.");
  }
  if (meshes.length > 5000) {
    throw new Error("서브메시가 5,000개를 초과해 변환할 수 없습니다.");
  }

  const upAxis = model.transform?.upAxis || fallbackUpAxis;
  const parts = [];
  const materials = {};
  let totalTris = 0;

  for (let i = 0; i < meshes.length; i++) {
    const mesh = meshes[i];
    const pos = mesh.geometry?.attributes?.position;
    const uv = mesh.geometry?.attributes?.uv;
    if (!pos || pos.count < 3) continue;
    const triCount = Math.floor(pos.count / 3);
    totalTris += triCount;
    if (totalTris > 100000) {
      throw new Error("삼각형이 100,000개를 초과하는 모델은 직접 편집 모델로 변환할 수 없습니다.");
    }

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let v = 0; v < pos.count; v++) {
      const x = pos.getX(v), y = pos.getY(v), z = pos.getZ(v);
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }

    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const dx = maxX - minX, dy = maxY - minY, dz = maxZ - minZ;
    const diag = Math.hypot(dx, dy, dz);
    const cell = Math.max(1e-5, diag * 1e-6);

    const vertexMap = new Map();
    const vertices = [];
    const weld = (x, y, z) => {
      const lx = x - cx, ly = y - cy, lz = z - cz;
      const key = `${Math.round(lx / cell)},${Math.round(ly / cell)},${Math.round(lz / cell)}`;
      const existing = vertexMap.get(key);
      if (existing !== undefined) return existing;
      const index = vertices.push([round5(lx), round5(ly), round5(lz)]) - 1;
      vertexMap.set(key, index);
      return index;
    };

    const slot = parts.length;
    const faces = [];
    for (let t = 0; t < triCount; t++) {
      const i0 = t * 3, i1 = i0 + 1, i2 = i0 + 2;
      const v0 = weld(pos.getX(i0), pos.getY(i0), pos.getZ(i0));
      const v1 = weld(pos.getX(i1), pos.getY(i1), pos.getZ(i1));
      const v2 = weld(pos.getX(i2), pos.getY(i2), pos.getZ(i2));
      if (v0 === v1 || v1 === v2 || v2 === v0) continue;
      const faceUv = uv
        ? [
            [round6(uv.getX(i0)), round6(uv.getY(i0))],
            [round6(uv.getX(i1)), round6(uv.getY(i1))],
            [round6(uv.getX(i2)), round6(uv.getY(i2))]
          ]
        : [[0, 0], [0, 0], [0, 0]];
      faces.push({ indices: [v0, v1, v2], materialSlot: slot, uv: faceUv });
    }
    if (!faces.length) continue;

    const mat = mapping(model.materials, mesh);
    const texRepeat = Boolean(mat.texRepeat);
    materials["slot" + slot] = {
      spriteName: mat.spriteName || "",
      subimg: mat.subimg ?? 0,
      texRepeat
    };

    parts.push({
      type: "Box",
      ...(upAxis === "+Z" ? { upAxis } : {}),
      name: String(mesh.name || `Part ${slot + 1}`).slice(0, 80),
      visible: true,
      x: round5(cx),
      y: round5(cy),
      z: round5(cz),
      width: Math.max(0.01, round5(dx)),
      depth: Math.max(0.01, round5(upAxis === "+Z" ? dy : dz)),
      height: Math.max(0.01, round5(upAxis === "+Z" ? dz : dy)),
      rotX: 0,
      rotY: 0,
      rotZ: 0,
      segments: 16,
      texRepeat,
      texSize: 16,
      minT: 0,
      materialSlot: slot,
      editableMesh: { vertices, faces }
    });
  }

  if (!parts.length) {
    throw new Error("유효한 삼각형 면이 없어 변환할 수 없습니다.");
  }

  const triOut = parts.reduce((sum, p) => sum + p.editableMesh.faces.length, 0);
  const payload = {
    name: targetName,
    mode: "block",
    parts,
    materials,
    transform: {},
    ...(model.collision ? { collision: model.collision } : {})
  };
  return { payload, partCount: parts.length, triCount: triOut };
}

export function suggestConvertedName(baseName, existingModels) {
  const used = new Set((existingModels || []).map(m => String(m.name || "").toLowerCase()));
  const root = String(baseName || "model").slice(0, 72);
  let candidate = `${root}_gm`;
  let n = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${root}_gm_${n++}`;
  }
  return candidate;
}
