import fs from "node:fs";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { parseGmJson } from "../project/gmYySchema.js";

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 4, "ascii");
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(Buffer.concat([chunk.subarray(4, 8), data])), 8 + data.length);
  return chunk;
}

function createTransparentPng(width, height) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const row = Buffer.alloc(width * 4 + 1);
  const pixels = Buffer.alloc(row.length * height);
  for (let y = 0; y < height; y += 1) row.copy(pixels, y * row.length);
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(pixels)),
    pngChunk("IEND", Buffer.alloc(0))
  ]);
}

const scriptsDirectory = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.resolve(scriptsDirectory, "..");
const projectRoot = path.resolve(clientRoot, "..");
const spritesRoot = path.join(projectRoot, "sprites");
const repair = process.argv.includes("--fix");
const missing = [];
let sprites = 0;
let combinations = 0;
let repaired = 0;

for (const spriteEntry of fs.readdirSync(spritesRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
  const spriteDir = path.join(spritesRoot, spriteEntry.name);
  const yyPath = path.join(spriteDir, `${spriteEntry.name}.yy`);
  if (!fs.existsSync(yyPath)) continue;
  sprites += 1;
  const metadata = parseGmJson(fs.readFileSync(yyPath, "utf8"));
  const frameIds = (Array.isArray(metadata.frames) ? metadata.frames : [])
    .map((frame) => frame?.["%Name"] ?? frame?.name)
    .filter((id) => typeof id === "string" && id.length > 0);
  const layerIds = (Array.isArray(metadata.layers) ? metadata.layers : [])
    .map((layer) => layer?.["%Name"] ?? layer?.name)
    .filter((id) => typeof id === "string" && id.length > 0);
  const width = Number.isInteger(metadata.width) ? metadata.width : 32;
  const height = Number.isInteger(metadata.height) ? metadata.height : 32;
  const transparentPng = createTransparentPng(width, height);

  for (const frameId of frameIds) {
    for (const [layerIndex, layerId] of layerIds.entries()) {
      combinations += 1;
      const layerDir = path.join(spriteDir, "layers", frameId);
      const layerPath = path.join(layerDir, `${layerId}.png`);
      if (fs.existsSync(layerPath)) continue;
      missing.push({
        sprite: spriteEntry.name,
        frame: frameId,
        layer: layerId
      });
      if (!repair) continue;
      fs.mkdirSync(layerDir, { recursive: true });
      const compositePath = path.join(spriteDir, `${frameId}.png`);
      if (layerIndex === 0 && fs.existsSync(compositePath)) {
        fs.copyFileSync(compositePath, layerPath);
      } else {
        fs.writeFileSync(layerPath, transparentPng);
      }
      repaired += 1;
    }
  }
}

if (repair) {
  for (const item of missing) {
    const layerPath = path.join(spritesRoot, item.sprite, "layers", item.frame, `${item.layer}.png`);
    if (!fs.existsSync(layerPath)) throw new Error(`Repair failed: ${layerPath}`);
  }
  for (const spriteEntry of fs.readdirSync(spritesRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
    const spriteDir = path.join(spritesRoot, spriteEntry.name);
    const yyPath = path.join(spriteDir, `${spriteEntry.name}.yy`);
    if (!fs.existsSync(yyPath)) continue;
    const metadata = parseGmJson(fs.readFileSync(yyPath, "utf8"));
    const frameIds = new Set((Array.isArray(metadata.frames) ? metadata.frames : [])
      .map((frame) => frame?.["%Name"] ?? frame?.name)
      .filter((id) => typeof id === "string" && id.length > 0));
    const layerIds = new Set((Array.isArray(metadata.layers) ? metadata.layers : [])
      .map((layer) => layer?.["%Name"] ?? layer?.name)
      .filter((id) => typeof id === "string" && id.length > 0));
    const layersRoot = path.join(spriteDir, "layers");
    if (!fs.existsSync(layersRoot)) continue;
    for (const entry of fs.readdirSync(layersRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const frameDir = path.join(layersRoot, entry.name);
      if (!frameIds.has(entry.name)) {
        fs.rmSync(frameDir, { recursive: true, force: true });
        continue;
      }
      for (const file of fs.readdirSync(frameDir, { withFileTypes: true })) {
        if (!file.isFile() || path.extname(file.name).toLowerCase() !== ".png") continue;
        if (!layerIds.has(path.basename(file.name, ".png"))) {
          fs.rmSync(path.join(frameDir, file.name), { force: true });
        }
      }
    }
  }
}

console.log(JSON.stringify({
  ok: missing.length === 0 || (repair && missing.every((item) =>
    fs.existsSync(path.join(spritesRoot, item.sprite, "layers", item.frame, `${item.layer}.png`)))),
  sprites,
  combinations,
  missingCount: missing.length,
  repaired
}, null, 2));
