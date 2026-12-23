// Snidr / Bart SMF. The v10 and v12 Blender exporters store static triangle
// streams with packed tangent, bone indices and weights, not vertex colours.
// https://github.com/blender-to-gmstudio/blender-to-smf/wiki/SMF-Format
export interface Mesh {
  name: string;
  texture?: string;
  position: Float32Array;
  normal: Float32Array;
  uv: Float32Array;
  color: Float32Array;
}
export interface SmfTexture {
  name: string;
  width: number;
  height: number;
  rgba: Uint8Array;
}
export interface SmfPackage {
  meshes: Mesh[];
  textures: SmfTexture[];
}
const utf8 = new TextDecoder("utf-8", { fatal: true });
function fail(): never { throw new Error("손상되었거나 지원하지 않는 SMF입니다. v10/v12 또는 삼각형 텍스트를 사용하세요."); }
function mesh(name: string, n: number, texture?: string): Mesh {
  if (!n || n % 3) fail();
  return { name, ...(texture ? { texture } : {}), position: new Float32Array(n*3), normal: new Float32Array(n*3),
    uv: new Float32Array(n*2), color: new Float32Array(n*4).fill(1) };
}

export function smfSpriteName(modelName: string, textureName: string, used = new Set<string>()): string {
  const clean = (value: string) => value.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  const modelPart = clean(modelName) || "model";
  const stripped = textureName.replace(/\.(png|jpe?g|webp|bmp|tga|gif)$/i, "");
  const texPart = clean(stripped) || "tex";
  const base = `spr_${modelPart}_${texPart}`.slice(0, 64).replace(/_+$/g, "") || "spr_smf_tex";
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate.toLowerCase())) {
    const tag = `_${suffix++}`;
    candidate = base.slice(0, 64 - tag.length).replace(/_+$/g, "") + tag;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function parseV12Textures(bytes: Uint8Array, view: DataView, start: number, end: number): SmfTexture[] {
  if (end <= start) return [];
  let pos = start;
  const textures: SmfTexture[] = [];
  const count = bytes[pos++];
  if (!count) return [];
  for (let i = 0; i < count; i++) {
    const stop = bytes.indexOf(0, pos);
    if (stop < pos || stop >= end) return [];
    let name: string;
    try { name = utf8.decode(bytes.subarray(pos, stop)); }
    catch { return []; }
    pos = stop + 1;
    if (pos + 4 > end) return [];
    const width = view.getUint16(pos, true);
    const height = view.getUint16(pos + 2, true);
    pos += 4;
    const size = width * height * 4;
    if (width > 8192 || height > 8192 || pos + size > end) return [];
    if (width > 0 && height > 0) {
      textures.push({ name, width, height, rgba: bytes.subarray(pos, pos + size) });
    }
    pos += size;
  }
  return pos === end ? textures : [];
}

export function parseSmfPackage(input: ArrayBuffer | Uint8Array | string): SmfPackage {
  if (typeof input === "string") return { meshes: parseText(input), textures: [] };
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (utf8.decode(bytes.subarray(0, 4)) !== "SMF_") return { meshes: parseText(utf8.decode(bytes)), textures: [] };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0, end = bytes.length;
  function take(size: number) {
    if (size < 0 || size > end - pos) fail();
    pos += size;
    return pos - size;
  }
  function label() {
    const stop = bytes.indexOf(0, pos);
    if (stop < pos || stop >= end) fail();
    const value = utf8.decode(bytes.subarray(pos, stop));
    pos = stop + 1;
    return value;
  }
  const version = /^SMF_v(10|12)_by_Snidr_and_Bart$/.exec(label())?.[1];
  if (!version) fail();
  const offsets = Array.from({length: 5}, () => view.getUint32(take(4), true));
  const index = version === "12" ? 1 : 2;
  if (offsets[index] < pos || offsets[index+1] > end) fail();
  const textures = version === "12" && offsets[0] >= pos && offsets[1] >= offsets[0]
    ? parseV12Textures(bytes, view, offsets[0], offsets[1])
    : [];
  pos = offsets[index];
  end = offsets[index+1];
  const count = bytes[take(1)];
  const meshes: Mesh[] = [];
  for (let group = 0; group < count; group++) {
    const size = view.getUint32(take(4), true);
    if (size % (44*3)) fail();
    const start = take(size);
    const material = label(), texture = label();
    take(1); // viewport visibility in the Blender scene
    const part = mesh(material || texture || "Mesh " + (group + 1), size / 44, texture || undefined);
    for (let i = 0; i < size / 44; i++) {
      for (let k = 0; k < 8; k++) {
        const n = view.getFloat32(start + i*44 + k*4, true);
        if (!Number.isFinite(n)) fail();
        if (k < 3) part.position[i*3+k] = n;
        else if (k < 6) part.normal[i*3+k-3] = n;
        else part.uv[i*2+k-6] = n;
      }
    }
    meshes.push(part);
  }
  if (!count || pos !== end) fail();
  return { meshes, textures };
}

export function parseSmf(input: ArrayBuffer | Uint8Array | string): Mesh[] {
  return parseSmfPackage(input).meshes;
}

// Text interchange: v x y z [nx ny nz u v [r g b [a]]], optional 1-based f
// polygons, or a flat triangle list. Also accept Simple Model Format c/n/t records.
function parseText(source: string): Mesh[] {
  const rows: number[][] = [];
  const groups = new Map<string, number[]>();
  let name = "Mesh", indexed = false;
  const names: string[] = [];
  const values: Record<string, number[][]> = { c: [], n: [], t: [] };
  function indices(key: string) {
    if (!groups.has(key)) groups.set(key, []);
    return groups.get(key)!;
  }
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.split("#")[0].trim();
    if (!line) continue;
    const fields = line.split(/[\s,]+/);
    const tag = /^[a-z]/i.test(fields[0]) ? fields.shift()!.toLowerCase() : "v";
    if (["g","o","usemtl","mesh","submesh"].includes(tag)) {
      name = fields.join(" ") || "Mesh";
      continue;
    }
    if (["begin","end","bind","smf"].includes(tag)) continue;
    const nums = fields.map(Number);
    if (!nums.every(Number.isFinite)) fail();
    if (tag === "v" || tag === "vertex") {
      if (![3,8,11,12].includes(nums.length)) fail();
      names.push(name);
      rows.push(nums);
    } else if (tag === "f") {
      if (nums.length < 3) fail();
      indexed = true;
      const ids = nums.map(n => n < 0 ? rows.length + n : n - 1);
      for (let i = 2; i < ids.length; i++) indices(name).push(ids[0], ids[i-1], ids[i]);
    } else if (Object.hasOwn(values, tag)) values[tag].push(nums);
    else fail();
  }
  if (!rows.length) fail();
  if (!indexed) rows.forEach((_,i) => indices(names[i]).push(i));
  return Array.from(groups, ([key, ids]) => {
    const part = mesh(key, ids.length);
    ids.forEach((id,i) => {
      const row = rows[id];
      if (!row) fail();
      part.position.set(row.slice(0,3), i*3);
      part.normal.set((values.n[id] ?? row.slice(3,6)).slice(0,3), i*3);
      part.uv.set((values.t[id] ?? row.slice(6,8)).slice(0,2), i*2);
      const rgba = (values.c[id] ?? row.slice(8)).slice(0,4);
      if (rgba.some(x => x < 0 || x > 255)) fail();
      const divisor = rgba.slice(0,3).some(x => x > 1) ? 255 : 1;
      rgba.forEach((n,j) => { part.color[i*4+j] = n / (j === 3 ? (n <= 1 ? 1 : 255) : divisor); });
    });
    return part;
  });
}
