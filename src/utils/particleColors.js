export function abgrUint32ToRgba(colour) {
  const value = Number(colour) >>> 0;
  return {
    r: value & 0xff,
    g: (value >>> 8) & 0xff,
    b: (value >>> 16) & 0xff,
    a: (value >>> 24) & 0xff
  };
}

export function rgbaToAbgrUint32(rgba) {
  const red = Math.max(0, Math.min(255, Math.round(Number(rgba?.r ?? 0))));
  const green = Math.max(0, Math.min(255, Math.round(Number(rgba?.g ?? 0))));
  const blue = Math.max(0, Math.min(255, Math.round(Number(rgba?.b ?? 0))));
  const alpha = Math.max(0, Math.min(255, Math.round(Number(rgba?.a ?? 255))));
  return (((alpha << 24) | (blue << 16) | (green << 8) | red) >>> 0);
}
