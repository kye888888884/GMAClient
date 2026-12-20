import {
  abgrUint32ToRgba,
  rgbaToAbgrUint32
} from "../src/utils/particleColors.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const cases = [
  { abgr: 4294967295, rgba: { r: 255, g: 255, b: 255, a: 255 } },
  { abgr: 4278190080, rgba: { r: 0, g: 0, b: 0, a: 255 } },
  { abgr: 1090519039, rgba: { r: 255, g: 255, b: 255, a: 64 } },
  { abgr: 0, rgba: { r: 0, g: 0, b: 0, a: 0 } }
];

for (const item of cases) {
  const actual = abgrUint32ToRgba(item.abgr);
  assert(actual.r === item.rgba.r && actual.g === item.rgba.g &&
    actual.b === item.rgba.b && actual.a === item.rgba.a,
  `ABGR conversion mismatch for ${item.abgr}: ${JSON.stringify(actual)}`);
  assert(rgbaToAbgrUint32(item.rgba) === (item.abgr >>> 0),
    `RGBA conversion mismatch for ${item.abgr}`);
}

console.log(JSON.stringify({ ok: true, cases: cases.length }, null, 2));
