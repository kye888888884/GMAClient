import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { parseGmJson as parseDocument } from "../project/gmYySchema.js";
import { fileURLToPath } from "node:url";
import { decodeTileLayer } from "../project/tileCodec.js";
import {
  calculateTileGrid,
  decodeTileValue,
  encodeTileValue,
  tileIndexToSource,
  tileCellToIndex
} from "../src/utils/tileIndex.js";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(scriptDir, "..");
const projectRoot = path.resolve(clientDir, "..");

function parseGmJson(filePath) {
  return parseDocument(fs.readFileSync(filePath, "utf8"));
}

const tileSetPath = path.join(projectRoot, "tilesets", "tAllTiles", "tAllTiles.yy");
const spritePath = path.join(projectRoot, "sprites", "sprAllTiles", "sprAllTiles.yy");
const tileSet = parseGmJson(tileSetPath);
const sprite = parseGmJson(spritePath);
const grid = calculateTileGrid(tileSet, sprite.width, sprite.height);

if (grid.sheetCols !== 5 || grid.sheetRows !== 4) {
  throw new Error(`tAllTiles grid mismatch: ${grid.sheetCols}x${grid.sheetRows}`);
}
if (grid.tileCount !== 20) throw new Error(`tAllTiles tile_count mismatch: ${grid.tileCount}`);
// The packed atlas can have a different column count from the source sprite.
const atlas = PNG.sync.read(fs.readFileSync(path.join(path.dirname(tileSetPath), "output_tileset.png")));
const cols = tileSet.out_columns;
const rows = Math.ceil(grid.tileCount / cols);
if (!Number.isInteger(cols) || cols < 1 ||
    atlas.width !== cols * (tileSet.tileWidth + 2 * tileSet.out_tilehborder) ||
    atlas.height !== rows * (tileSet.tileHeight + 2 * tileSet.out_tilevborder)) {
  throw new Error(`tAllTiles atlas ${atlas.width}x${atlas.height} disagrees with out_columns=${cols}`);
}

for (const [index, col, row, sx, sy] of [
  [1, 1, 0, 32, 0],
  [5, 0, 1, 0, 32],
  [11, 1, 2, 32, 64],
  [12, 2, 2, 64, 64],
  [15, 0, 3, 0, 96],
  [19, 4, 3, 128, 96]
]) {
  const source = tileIndexToSource(index, tileSet, sprite.width, sprite.height);
  if (!source || source.col !== col || source.row !== row || source.sx !== sx || source.sy !== sy) {
    throw new Error(`tAllTiles index ${index} mapped to ${JSON.stringify(source)}; expected (${col},${row},${sx},${sy})`);
  }
  if (tileCellToIndex(col, row, grid.sheetCols) !== index) {
    throw new Error(`tAllTiles reverse mapping mismatch for (${col},${row})`);
  }
}

const raw = 1
  | 0x10000000
  | 0x20000000
  | 0x40000000;
const decoded = decodeTileValue(raw);
if (decoded.u !== (raw >>> 0) || decoded.index !== 1 || !decoded.mirror || !decoded.flip || !decoded.rotate) {
  throw new Error("32-bit tile flag decode mismatch");
}
if (encodeTileValue(1, { mirror: true, flip: true, rotate: true }) !== (raw >>> 0)) {
  throw new Error("32-bit tile flag encode mismatch");
}

const roomsRoot = path.join(projectRoot, "rooms");
const samples = [];
const seenIndices = new Set();
for (const roomName of fs.readdirSync(roomsRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)) {
  const roomPath = path.join(roomsRoot, roomName, `${roomName}.yy`);
  if (!fs.existsSync(roomPath)) continue;
  let room;
  try {
    room = parseGmJson(roomPath);
  } catch {
    continue;
  }
  for (const layer of Array.isArray(room.layers) ? room.layers : []) {
    if (layer.resourceType !== "GMRTileLayer" || !layer.tiles) continue;
    const decodedLayer = decodeTileLayer(layer.tiles);
    for (const value of decodedLayer.data) {
      const tile = decodeTileValue(value);
      if (tile.index === 0 || tile.index >= grid.tileCount) continue;
      const source = tileIndexToSource(tile.index, tileSet, sprite.width, sprite.height);
      if (!source) continue;
      if (seenIndices.has(tile.index)) continue;
      seenIndices.add(tile.index);
      samples.push({
        room: roomName,
        index: tile.index,
        col: source.col,
        row: source.row,
        sx: source.sx,
        sy: source.sy,
        mirror: tile.mirror,
        flip: tile.flip,
        rotate: tile.rotate
      });
      if (samples.length >= 12) break;
    }
    if (samples.length >= 12) break;
  }
  if (samples.length >= 12) break;
}

if (!samples.length) throw new Error("No valid placed tile samples found in room YY files");

console.log(`tile-index smoke: tAllTiles ${grid.sheetCols}x${grid.sheetRows}, tile_count=${grid.tileCount}, out_columns=${tileSet.out_columns}`);
for (const sample of samples.slice(0, 6)) {
  console.log(`  ${sample.room}: index=${sample.index} (${sample.col},${sample.row}) sx=${sample.sx} sy=${sample.sy}`);
}
