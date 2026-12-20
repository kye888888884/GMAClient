// Snidr / Bart SMF. The v10 and v12 Blender exporters store static triangle
// streams with packed tangent, bone indices and weights, not vertex colours.
// https://github.com/blender-to-gmstudio/blender-to-smf/wiki/SMF-Format
interface Mesh {
  name: string;
  position: Float32Array;
  normal: Float32Array;
  uv: Float32Array;
  color: Float32Array;
}
const utf8 = new TextDecoder("utf-8", { fatal: true });
function fail(): never { throw new Error("손상되었거나 지원하지 않는 SMF입니다. v10/v12 또는 삼각형 텍스트를 사용하세요."); }
function mesh(name: string, n: number): Mesh {
  if (!n || n % 3) fail();
  return { name, position: new Float32Array(n*3), normal: new Float32Array(n*3),
    uv: new Float32Array(n*2), color: new Float32Array(n*4).fill(1) };
}

export function parseSmf(input: ArrayBuffer | Uint8Array | string): Mesh[] {
  if (typeof input === "string") return parseText(input);
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (utf8.decode(bytes.subarray(0, 4)) !== "SMF_") return parseText(utf8.decode(bytes));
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
    const part = mesh(material || texture || "Mesh " + (group + 1), size / 44);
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
  return meshes;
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
