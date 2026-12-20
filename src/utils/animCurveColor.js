export function abgrUint32ToHexRgb(colour) {
  const value = Number(colour) >>> 0;
  const red = value & 0xff;
  const green = (value >>> 8) & 0xff;
  const blue = (value >>> 16) & 0xff;
  return `#${[red, green, blue].map((component) =>
    component.toString(16).padStart(2, "0")
  ).join("")}`.toUpperCase();
}

export function hexRgbToAbgrUint32(hex) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(hex || "").trim());
  if (!match) throw new Error("Expected #RRGGBB color");
  const red = Number.parseInt(match[1].slice(0, 2), 16);
  const green = Number.parseInt(match[1].slice(2, 4), 16);
  const blue = Number.parseInt(match[1].slice(4, 6), 16);
  return (((0xff << 24) | (blue << 16) | (green << 8) | red) >>> 0);
}
