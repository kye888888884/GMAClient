import { cachePath } from "../project/projectCache.js";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BLOB_47_TEMPLATE,
  CORNER_16_TEMPLATE,
  applyAutoTile47,
  assignAutoTileSlot,
  compileAutoTile9To47,
  compileAutoTile3To47
} from "../src/utils/autotileRules.ts";
import { normalizeGmYy, parseGmJson, serializeGmYy } from "../project/gmYySchema.js";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, "..", "..");
const yyPath = path.join(projectRoot, "tilesets", "tAllTiles", "tAllTiles.yy");
const yy = parseGmJson(fs.readFileSync(yyPath, "utf8"));

const brown = yy.autoTileSets.find((entry) => entry.name === "Brown_blocks");
const metal = yy.autoTileSets.find((entry) => entry.name === "Metal_blocks");
if (!brown || !metal) throw new Error("Missing Brown_blocks or Metal_blocks");

const brown9 = compileAutoTile9To47([0, 1, 0, 0, 2, 0, 0, 0, 0]);
if (JSON.stringify(brown9) !== JSON.stringify(brown.tiles)) {
  throw new Error("compileAutoTile9To47([0,1,0,0,2,0,0,0,0]) does not match Brown_blocks");
}

const metal3 = compileAutoTile3To47([18, 14, 19], { capEndsWithOther: false });
if (JSON.stringify(metal3) !== JSON.stringify(metal.tiles)) {
  throw new Error("compileAutoTile3To47([18,14,19]) does not match Metal_blocks");
}

const metal3WithCaps = compileAutoTile3To47([18, 14, 19], { capEndsWithOther: true });
const metal3WithoutCaps = compileAutoTile3To47([18, 14, 19], { capEndsWithOther: false });
for (const slotIndex of [16, 32]) {
  if (metal3WithCaps[slotIndex] !== 19) {
    throw new Error(`Vertical cap slot ${slotIndex} did not compile to other`);
  }
  if (metal3WithoutCaps[slotIndex] !== 14) {
    throw new Error(`Vertical cap slot ${slotIndex} did not compile to vertical`);
  }
}
if (metal3WithCaps[24] !== 14 || metal3WithoutCaps[24] !== 14) {
  throw new Error("Vertical middle slot did not compile to vertical");
}
for (const slotIndex of [20, 28]) {
  if (metal3WithCaps[slotIndex] !== 19) {
    throw new Error(`Horizontal cap slot ${slotIndex} did not compile to other`);
  }
  if (metal3WithoutCaps[slotIndex] !== 18) {
    throw new Error(`Horizontal cap slot ${slotIndex} did not compile to horizontal`);
  }
}
if (metal3WithCaps[33] !== 18 || metal3WithoutCaps[33] !== 18) {
  throw new Error("Horizontal middle slot did not compile to horizontal");
}

const assigned9 = assignAutoTileSlot(
  { name: "Brown_blocks", tiles: Array(47).fill(0) },
  { Brown_blocks: { mode: "9", slots: [0, 1, 0, 0, 2, 0, 0, 0, 0] } },
  4,
  2
);
if (assigned9.nextSlot !== 5) throw new Error("9-tile slot did not advance to 5");
if (JSON.stringify(assigned9.autoTileMeta.Brown_blocks.slots) !== JSON.stringify([0, 1, 0, 0, 2, 0, 0, 0, 0])) {
  throw new Error("9-tile slot assignment changed immutable metadata unexpectedly");
}
const assigned9Changed = assignAutoTileSlot(
  { name: "Brown_blocks", tiles: brown.tiles },
  { Brown_blocks: { mode: "9", slots: [0, 1, 0, 0, 2, 0, 0, 0, 0] } },
  4,
  7
);
if (assigned9Changed.autoTileMeta.Brown_blocks.slots[4] !== 7) {
  throw new Error("9-tile slot assignment did not update meta slots");
}
if (assigned9Changed.nextSlot !== 5) throw new Error("9-tile slot did not advance");

const assigned3 = assignAutoTileSlot(
  { name: "Metal_blocks", tiles: metal.tiles },
  { Metal_blocks: { mode: "3", slots: [18, 14, 19] } },
  1,
  21
);
if (assigned3.autoTileMeta.Metal_blocks.slots[1] !== 21) {
  throw new Error("3-tile slot assignment did not update meta slots");
}
if (assigned3.nextSlot !== 2) throw new Error("3-tile slot did not advance to 2");
if (JSON.stringify(assigned3.autoTile.tiles) !== JSON.stringify(compileAutoTile3To47([18, 21, 19]))) {
  throw new Error("3-tile slot assignment did not recompile 47 tiles");
}
const assigned3WithoutCaps = assignAutoTileSlot(
  { name: "Metal_blocks", tiles: metal.tiles },
  { Metal_blocks: { mode: "3", slots: [18, 14, 19], capEndsWithOther: false } },
  1,
  21
);
if (assigned3WithoutCaps.autoTileMeta.Metal_blocks.capEndsWithOther !== false) {
  throw new Error("3-tile capEndsWithOther option was not preserved");
}

const brownSlots = [20, 21, 22, 23, 33, 34, 35, 36, 37, 42, 43, 45, 46];
for (const slotIndex of brownSlots) {
  if ((BLOB_47_TEMPLATE[slotIndex].mask8 & 1) !== 0) {
    throw new Error(`Brown_blocks slot ${slotIndex} does not have N=0`);
  }
}

for (const slotIndex of [16, 24, 32]) {
  const mask = BLOB_47_TEMPLATE[slotIndex].mask8;
  if ((mask & 64) !== 0 || (mask & 4) !== 0) {
    throw new Error(`Metal_blocks vertical slot ${slotIndex} is not W=0,E=0`);
  }
}

for (const slotIndex of [20, 28, 33]) {
  const mask = BLOB_47_TEMPLATE[slotIndex].mask8;
  if ((mask & 1) !== 0 || (mask & 16) !== 0) {
    throw new Error(`Metal_blocks horizontal slot ${slotIndex} is not N=0,S=0`);
  }
}

if (BLOB_47_TEMPLATE.length !== 47) throw new Error("47-tile Blob template length mismatch");
if (new Set(BLOB_47_TEMPLATE.map((slot) => slot.mask8)).size !== 47) {
  throw new Error("47-tile Blob template contains duplicate masks");
}
if (CORNER_16_TEMPLATE.length !== 16) throw new Error("16-tile Corner template length mismatch");

const width = 3;
const height = 3;
const data = Array(width * height).fill(1);
data[4] = 0;
data[1] = 99;
const autoTile = { closed_edge: false, tiles: Array(47).fill(1) };
const applied = applyAutoTile47({ width, height, data }, [{ col: 1, row: 1 }], autoTile);
if (applied.data[4] !== 0) throw new Error("Deleted center tile was not preserved as 0");
if (applied.data[1] !== 99) throw new Error("Adjacent ordinary tile was modified");

const temporaryTileSet = normalizeGmYy("GMTileSet", {
  "$GMTileSet": "v1",
  "%Name": "AutotileSmoke",
  name: "AutotileSmoke",
  resourceType: "GMTileSet",
  resourceVersion: "2.0",
  tile_count: 20,
  out_columns: 4,
  out_tilehborder: 2,
  out_tilevborder: 2,
  autoTileSets: [
    { "$GMAutoTileSet": "", "%Name": "Blob47", closed_edge: false, name: "Blob47", resourceType: "GMAutoTileSet", resourceVersion: "2.0", tiles: Array(47).fill(0) },
    { "$GMAutoTileSet": "", "%Name": "Corner16", closed_edge: false, name: "Corner16", resourceType: "GMAutoTileSet", resourceVersion: "2.0", tiles: Array(16).fill(0) }
  ]
});
const serialized = serializeGmYy(temporaryTileSet);
const parsed = JSON.parse(serialized);
const keyOrder = ["$GMAutoTileSet", "%Name", "closed_edge", "name", "resourceType", "resourceVersion", "tiles"];
for (const entry of parsed.autoTileSets) {
  if (JSON.stringify(Object.keys(entry)) !== JSON.stringify(keyOrder)) {
    throw new Error(`GMAutoTileSet key order mismatch: ${Object.keys(entry).join(",")}`);
  }
  if (entry.tiles.length !== 47 && entry.tiles.length !== 16) {
    throw new Error("GMAutoTileSet tile count mismatch");
  }
  if (Object.keys(entry).some((key) => key.startsWith("gma") || key.startsWith("easy") || key === "mode" || key === "slots")) {
    throw new Error("Custom easy-mode fields leaked into GMAutoTileSet");
  }
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "autotile-smoke-"));
const metaDir = cachePath(tempRoot, "autotile_meta");
fs.mkdirSync(metaDir, { recursive: true });
const metaPath = path.join(metaDir, "AutotileSmoke.json");
const meta = {
  Brown_blocks: { mode: "9", slots: [0, 1, 0, 0, 2, 0, 0, 0, 0] },
  Metal_blocks: { mode: "3", slots: [18, 14, 19], capEndsWithOther: false }
};
try {
  fs.writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`, "utf8");
  const reloaded = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  if (reloaded.Brown_blocks.mode !== "9"
    || reloaded.Metal_blocks.mode !== "3"
    || reloaded.Metal_blocks.capEndsWithOther !== false) {
    throw new Error("Auto tile metadata did not reload correctly");
  }
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}

console.log(JSON.stringify({
  brownN0Slots: brownSlots,
  metalVertical: [16, 24, 32],
  metalHorizontal: [20, 28, 33],
  blobSlots: BLOB_47_TEMPLATE.length,
  cornerSlots: CORNER_16_TEMPLATE.length,
  deletedCenterPreserved: true,
  ordinaryTilePreserved: true,
  gmautoTileKeyOrder: true,
  brownCompileMatch: true,
  metalCompileMatch: true,
  easyMetaExternal: true
}, null, 2));
