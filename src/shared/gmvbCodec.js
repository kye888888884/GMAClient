// GMVB v1. DataView keeps the layout independent of platform endianness and alignment.
export const GMVB_STRIDE = 36;
export const GMVB_HEADER = 36;
const axes = ["minX", "minY", "minZ", "maxX", "maxY", "maxZ"];
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function check(condition, field) {
  if (!condition) throw new Error("Invalid GMVB " + field);
}

function validateBounds(bounds) {
  check(axes.every(key => Number.isFinite(bounds?.[key]) && Number.isFinite(Math.fround(bounds[key]))) &&
    bounds.minX <= bounds.maxX && bounds.minY <= bounds.maxY && bounds.minZ <= bounds.maxZ, "bounds");
}

export function packVertices(vertices) {
  const bytes = new Uint8Array(vertices.length * GMVB_STRIDE);
  const view = new DataView(bytes.buffer);
  let offset = 0;
  function float(value) {
    check(Number.isFinite(value) && Number.isFinite(Math.fround(value)), "vertex");
    view.setFloat32(offset, value, true);
    offset += 4;
  }
  for (const { x, y, z, nx, ny, nz, r, g, b, a, u, v } of vertices) {
    float(x); float(y); float(z);
    float(nx); float(ny); float(nz);
    for (const channel of [r, g, b, a]) {
      check(Number.isInteger(channel) && channel >= 0 && channel <= 255, "colour");
      bytes[offset++] = channel;
    }
    float(u); float(v);
  }
  return bytes;
}

function encodeName(name) {
  check(typeof name === "string" && !name.includes("\0"), "name");
  const data = encoder.encode(name);
  check(data.length <= 65535 && decoder.decode(data) === name, "UTF-8");
  return data;
}

export function encodeGmvb({ bounds, submeshes }) {
  validateBounds(bounds);
  let size = GMVB_HEADER;
  const parts = submeshes.map(({ name, spriteName = "", subimg = 0, texRepeat = false, vertexData }) => {
    const label = encodeName(name);
    const sprite = encodeName(spriteName);
    check(Number.isInteger(subimg) && subimg >= 0 && subimg <= 65535, "subimg");
    check([0, 1, true, false].includes(texRepeat), "texRepeat");
    check(vertexData instanceof Uint8Array && vertexData.length <= 0xffffffff &&
      vertexData.length > 0 && vertexData.length % (3 * GMVB_STRIDE) === 0, "triangle list");
    size += 16 + label.length + sprite.length + vertexData.length;
    return { label, sprite, subimg, texRepeat, vertexData };
  });
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  let offset = 0;
  function u16(n) { view.setUint16(offset, n, true); offset += 2; }
  function u32(n) { view.setUint32(offset, n, true); offset += 4; }
  function copy(data) { bytes.set(data, offset); offset += data.length; }
  copy(encoder.encode("GMVB"));
  u16(1); u16(0); u32(parts.length);
  for (const key of axes) { view.setFloat32(offset, bounds[key], true); offset += 4; }
  for (const part of parts) {
    u16(part.label.length); copy(part.label);
    u16(part.sprite.length); copy(part.sprite);
    u16(part.subimg);
    bytes[offset++] = Number(part.texRepeat);
    bytes[offset++] = 0;
    u32(part.vertexData.length / GMVB_STRIDE);
    u32(part.vertexData.length);
    copy(part.vertexData);
  }
  return bytes;
}

export function decodeGmvb(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  function take(n) {
    check(n <= bytes.length - offset, "length");
    offset += n;
    return offset - n;
  }
  const u16 = () => view.getUint16(take(2), true);
  const u32 = () => view.getUint32(take(4), true);
  function readName() {
    const start = take(u16());
    const value = decoder.decode(bytes.subarray(start, offset));
    check(!value.includes("\0"), "name");
    return value;
  }
  check(u32() === 0x42564d47, "magic");
  const version = u16(), flags = u16(), count = u32();
  check(version === 1 && flags === 0, "version or flags");
  const bounds = Object.fromEntries(axes.map(key => [key, view.getFloat32(take(4), true)]));
  validateBounds(bounds);
  const submeshes = [];
  for (let i = 0; i < count; i++) {
    const name = readName(), spriteName = readName(), subimg = u16();
    const repeat = bytes[take(1)];
    check(repeat <= 1 && bytes[take(1)] === 0, "repeat or reserved");
    const vertexCount = u32(), vertexByteLength = u32();
    check(vertexCount > 0 && vertexCount % 3 === 0 && vertexByteLength === vertexCount * GMVB_STRIDE, "triangle list");
    const start = take(vertexByteLength);
    // RGBA occupies bytes 24..27 and is not a float, even if all bits are set.
    for (let pos = start; pos < offset; pos += GMVB_STRIDE) {
      for (let channel = 0; channel < GMVB_STRIDE; channel += 4) {
        if (channel !== 24) check(Number.isFinite(view.getFloat32(pos + channel, true)), "vertex");
      }
    }
    submeshes.push({ name, spriteName, subimg, texRepeat: !!repeat, vertexCount, vertexByteLength,
      vertexData: bytes.subarray(start, offset) });
  }
  check(offset === bytes.length, "trailing data");
  return { version, flags, bounds, submeshes };
}
