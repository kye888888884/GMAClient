import { decodeGmvb, encodeGmvb, GMVB_STRIDE, packVertices } from "../../src/shared/gmvbCodec.js";

function invalid(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

const RESERVED_MODEL_NAMES = new Set([
  "runtime-status",
  "settings",
  "object_mappings",
  "object-mappings",
  "compile-sample",
  "convert-blend",
  "install-runtime"
]);

export function modelName(name) {
  if (typeof name !== "string" || !/^[\p{L}\d_-][\p{L}\d_ -]{0,79}$/u.test(name) ||
      /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name) || name.trim() !== name ||
      RESERVED_MODEL_NAMES.has(name.toLowerCase())) {
    invalid("모델 이름은 문자, 숫자, 공백, _ 및 -를 사용해 80자 이내로 입력하세요.");
  }
  return name;
}

export function normalizeCollision(input) {
  if (input == null) return undefined;
  if (typeof input !== "object" || Array.isArray(input)) invalid("충돌 설정을 확인하세요.");
  const enabled = input.enabled !== false;
  const mode = input.mode === "mesh" ? "mesh" : "aabb";
  if (input.enabled != null && typeof input.enabled !== "boolean") invalid("충돌 사용 여부를 확인하세요.");
  if (input.mode != null && !["aabb", "mesh"].includes(input.mode)) invalid("충돌 형태를 확인하세요.");
  return { enabled, mode };
}

export function validateModel(input, sourceBytes) {
  const { name, files = [], parts = [], materials = {}, transform = {} } = input;
  const mode = input.mode ?? (input.primitive === "cube" ? "block" : null);
  if (!["block", "import"].includes(mode)) invalid("지원하지 않는 모델입니다.");
  if (!Array.isArray(files) || files.length > 256 || files.some(f => !f || typeof f.name !== "string" ||
      !Number.isSafeInteger(f.size) || f.size < 0) || files.reduce((n,f) => n + f.size, 0) !== sourceBytes ||
      (mode === "import") !== (sourceBytes > 0)) invalid("원본 파일을 확인하세요.");
  if (!Array.isArray(parts) || parts.length > 5000 || parts.some(p =>
      !p || !["Box","Plane","Ramp","Cylinder","Sphere"].includes(p.type) || typeof p.name !== "string" ||
      !Number.isInteger(p.materialSlot) || p.materialSlot < 0 || !Number.isInteger(p.segments) ||
      (p.type==="Sphere" && (p.segments<4 || p.segments>64)) || p.segments < 3 || p.segments > 256 || ![p.x,p.y,p.z,p.rotX,p.rotY,p.rotZ,p.minT].every(Number.isFinite) ||
      ![p.width,p.depth,p.height,p.texSize].every(n => Number.isFinite(n) && n > 0))) invalid("파츠 설정을 확인하세요.");
  if (!materials || typeof materials !== "object" || Array.isArray(materials) ||
      Object.values(materials).some(m => !m || typeof m !== "object" ||
        (m.spriteName != null && typeof m.spriteName !== "string") ||
        (m.texRepeat != null && typeof m.texRepeat !== "boolean") ||
        (m.subimg != null && (!Number.isInteger(m.subimg) || m.subimg < 0 || m.subimg > 65535))) ||
      !transform || typeof transform !== "object" || (transform.scale != null && !(Number.isFinite(transform.scale) && transform.scale > 0))) {
    invalid("모델 설정을 확인하세요.");
  }
  const collision = normalizeCollision(input.collision);
  if (input.primitive === "cube" && !input.mode) return { name, primitive: "cube", size: 1, version: 1, ...(collision ? { collision } : {}) };
  return { version: 2, name, mode, files, parts, materials, transform, ...(collision ? { collision } : {}) };
}

// Treat the client's bounds as a hint. Compute the persisted AABB from the final float32 bytes.
export function compileModel(body) {
  try {
    const submeshes = Buffer.isBuffer(body) ? decodeGmvb(body).submeshes :
      body.submeshes.map(sm => ({ ...sm, vertexData: packVertices(sm.vertices) }));
    if (!submeshes.length) invalid("표시할 삼각형이 없습니다.");
    const lo = [Infinity,Infinity,Infinity], hi = [-Infinity,-Infinity,-Infinity];
    let vertexCount = 0;
    for (const { vertexData } of submeshes) {
      const view = new DataView(vertexData.buffer, vertexData.byteOffset, vertexData.byteLength);
      for (let offset = 0; offset < view.byteLength; offset += GMVB_STRIDE) {
        vertexCount++;
        for (let i = 0; i < 9; i++) {
          if (i === 6) continue;
          const value = view.getFloat32(offset + i*4, true);
          if (!Number.isFinite(value)) invalid("잘못된 정점 값입니다.");
          if (i < 3) {
            lo[i] = Math.min(lo[i], value);
            hi[i] = Math.max(hi[i], value);
          }
        }
      }
    }
    const bounds = { minX:lo[0], minY:lo[1], minZ:lo[2], maxX:hi[0], maxY:hi[1], maxZ:hi[2] };
    return { data: encodeGmvb({ bounds, submeshes }), vertexCount, bounds };
  } catch (err) { invalid("GMVB 컴파일 실패 · " + err.message); }
}
