import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseGmJson,
  writeGmYy
} from "../project/gmYySchema.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertRootOrder(metadata, typeKey) {
  const keys = Object.keys(metadata);
  assert(keys[0] === typeKey, `${typeKey}: first key must be ${typeKey}`);
  assert(keys[1] === "%Name", `${typeKey}: second key must be %Name`);
}

function assertNoTemporaryKeys(value, location = "$") {
  const blocked = new Set([
    "_uid",
    "__uid",
    "uid",
    "folderPath",
    "folder",
    "folderId",
    "spriteName",
    "isSelected",
    "selected",
    "expanded",
    "assetName",
    "resourceName",
    "vport",
    "vview"
  ]);
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoTemporaryKeys(item, `${location}[${index}]`));
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, item] of Object.entries(value)) {
    assert(!blocked.has(key), `${location}: temporary key ${key} must be stripped`);
    assertNoTemporaryKeys(item, `${location}.${key}`);
  }
}

function assertHeaders(value, location = "$") {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertHeaders(item, `${location}[${index}]`));
    return;
  }
  if (!value || typeof value !== "object") return;
  const keys = Object.keys(value);
  const header = keys.find((key) => key.startsWith("$GM"));
  if (header) {
    assert(keys[0] === header, `${location}: ${header} header must be first`);
    assert(keys[1] === "%Name", `${location}: %Name must follow ${header}`);
  }
  for (const [key, item] of Object.entries(value)) {
    assertHeaders(item, `${location}.${key}`);
  }
}

function assertRoomViewOrder(value, location = "$") {
  if (!value || typeof value !== "object") return;
  if (Object.keys(value).includes("$GMRoom") && Array.isArray(value.views)) {
    const expected = [
      "hborder", "hport", "hspeed", "hview", "inherit", "objectId",
      "vborder", "visible", "vspeed", "wport", "wview",
      "xport", "xview", "yport", "yview"
    ];
    value.views.forEach((view, index) => {
      const keys = Object.keys(view);
      assert(keys.length === expected.length, `${location}: view ${index + 1} has ${keys.length} keys, expected ${expected.length}`);
      expected.forEach((key, keyIndex) => {
        assert(keys[keyIndex] === key, `${location}: view ${index + 1} key ${keyIndex + 1} must be ${key}, got ${keys[keyIndex]}`);
      });
      assert(!Object.hasOwn(view, "vport"), `${location}: view ${index + 1} must not contain vport`);
      assert(!Object.hasOwn(view, "vview"), `${location}: view ${index + 1} must not contain vview`);
    });
  }
  for (const [key, item] of Object.entries(value)) {
    assertRoomViewOrder(item, `${location}.${key}`);
  }
}

const CRITICAL_KEY_ORDERS = {
  "$GMParticleSystem": ["$GMParticleSystem", "%Name", "backdropHeight", "backdropImageOpacity", "backdropImagePath", "backdropWidth", "backdropXOffset", "backdropYOffset", "drawOrder", "emitters", "name", "parent", "resourceType", "resourceVersion", "showBackdrop", "showBackdropImage", "xorigin", "yorigin"],
  "$GMPSEmitter": ["$GMPSEmitter", "%Name", "additiveBlend", "directionIncrease", "directionMax", "directionMin", "directionWiggle", "distribution", "editorColour", "editorDrawShape", "emitCount", "emitDelayMax", "emitDelayMin", "emitDelayUnits", "emitIntervalMax", "emitIntervalMin", "emitIntervalUnits", "enabled", "endColour", "GMPresetName", "gravityDirection", "gravityForce", "headPosition", "lifetimeMax", "lifetimeMin", "linkedEmitter", "locked", "midColour", "mode", "name", "orientationIncrease", "orientationMax", "orientationMin", "orientationRelative", "orientationWiggle", "regionH", "regionW", "regionX", "regionY", "resourceType", "resourceVersion", "scaleX", "scaleY", "shape", "sizeIncrease", "sizeMax", "sizeMin", "sizeWiggle", "spawnOnDeathCount", "spawnOnDeathGMPreset", "spawnOnUpdateCount", "spawnOnUpdateGMPreset", "speedIncrease", "speedMax", "speedMin", "speedWiggle", "spriteAnimate", "spriteId", "spriteRandom", "spriteStretch", "startColour", "texture"],
  "$GMAnimCurve": ["$GMAnimCurve", "%Name", "channels", "function", "name", "parent", "resourceType", "resourceVersion"],
  "$GMAnimCurveChannel": ["$GMAnimCurveChannel", "%Name", "colour", "name", "points", "resourceType", "resourceVersion", "visible"],
  "$GMPath": ["$GMPath", "%Name", "closed", "kind", "name", "parent", "points", "precision", "resourceType", "resourceVersion"],
  "$GMRoom": ["$GMRoom", "%Name", "creationCodeFile", "inheritCode", "inheritCreationOrder", "inheritLayers", "instanceCreationOrder", "isDnd", "layers", "name", "parent", "parentRoom", "physicsSettings", "resourceType", "resourceVersion", "roomSettings", "sequenceId", "views", "viewSettings", "volume"],
  "$GMRInstance": ["$GMRInstance", "%Name", "colour", "frozen", "hasCreationCode", "ignore", "imageIndex", "imageSpeed", "inheritCode", "inheritedItemId", "inheritItemSettings", "isDnd", "name", "objectId", "properties", "resourceType", "resourceVersion", "rotation", "scaleX", "scaleY", "x", "y"],
  "$GMRSpriteGraphic": ["$GMRSpriteGraphic", "%Name", "animationSpeed", "colour", "frozen", "headPosition", "ignore", "inheritedItemId", "inheritItemSettings", "name", "resourceType", "resourceVersion", "rotation", "scaleX", "scaleY", "spriteId", "x", "y"],
  "$GMRInstanceLayer": ["$GMRInstanceLayer", "%Name", "depth", "effectEnabled", "effectType", "gridX", "gridY", "hierarchyFrozen", "inheritLayerDepth", "inheritLayerSettings", "inheritSubLayers", "inheritVisibility", "instances", "layers", "name", "properties", "resourceType", "resourceVersion", "userdefinedDepth", "visible"],
  "$GMRAssetLayer": ["$GMRAssetLayer", "%Name", "assets", "depth", "effectEnabled", "effectType", "gridX", "gridY", "hierarchyFrozen", "inheritLayerDepth", "inheritLayerSettings", "inheritSubLayers", "inheritVisibility", "layers", "name", "properties", "resourceType", "resourceVersion", "userdefinedDepth", "visible"],
  "$GMRTileLayer": ["$GMRTileLayer", "%Name", "depth", "effectEnabled", "effectType", "gridX", "gridY", "hierarchyFrozen", "inheritLayerDepth", "inheritLayerSettings", "inheritSubLayers", "inheritVisibility", "layers", "name", "properties", "resourceType", "resourceVersion", "tiles", "tilesetId", "userdefinedDepth", "visible", "x", "y"],
  "$GMRBackgroundLayer": ["$GMRBackgroundLayer", "%Name", "animationFPS", "animationSpeedType", "colour", "depth", "effectEnabled", "effectType", "gridX", "gridY", "hierarchyFrozen", "hspeed", "htiled", "inheritLayerDepth", "inheritLayerSettings", "inheritSubLayers", "inheritVisibility", "layers", "name", "properties", "resourceType", "resourceVersion", "spriteId", "stretch", "userdefinedAnimFPS", "userdefinedDepth", "visible", "vspeed", "vtiled", "x", "y"],
  "$GMTileSet": ["$GMTileSet", "%Name", "autoTileSets", "macroPageTiles", "name", "out_columns", "out_tilehborder", "out_tilevborder", "parent", "resourceType", "resourceVersion", "spriteId", "spriteNoExport", "textureGroupId", "tileAnimationFrames", "tileAnimationSpeed", "tileHeight", "tilehsep", "tilevsep", "tileWidth", "tilexoff", "tileyoff", "tile_count"],
  "$GMAutoTileSet": ["$GMAutoTileSet", "%Name", "closed_edge", "name", "resourceType", "resourceVersion", "tiles"]
};

function assertCriticalKeyOrder(value, location = "$") {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertCriticalKeyOrder(item, `${location}[${index}]`));
    return;
  }
  if (!value || typeof value !== "object") return;
  const keys = Object.keys(value);
  const header = keys.find((key) => Object.hasOwn(CRITICAL_KEY_ORDERS, key));
  if (header) {
    const expected = CRITICAL_KEY_ORDERS[header];
    const canonicalLength = expected.length;
    const allowsUnknownFields = header === "$GMParticleSystem" || header === "$GMPSEmitter";
    assert(allowsUnknownFields || keys.length === canonicalLength,
      `${location}: ${header} has ${keys.length} keys, expected ${canonicalLength}`);
    for (let index = 0; index < canonicalLength; index += 1) {
      if (!allowsUnknownFields || Object.hasOwn(value, expected[index])) {
        assert(keys[index] === expected[index], `${location}: ${header} key ${index + 1} must be ${expected[index]}, got ${keys[index]}`);
      }
    }
  }
  for (const [key, item] of Object.entries(value)) {
    assertCriticalKeyOrder(item, `${location}.${key}`);
  }
}

function walkFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? walkFiles(path.join(directory, entry.name))
      : entry.name.endsWith(".yy") ? [path.join(directory, entry.name)] : []
  );
}

const scriptsDirectory = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.resolve(scriptsDirectory, "..");
const projectRoot = path.resolve(clientRoot, "..");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "gm-yy-schema-"));

try {
  const synthetic = [
    {
      path: path.join(tempRoot, "acTest.yy"),
      metadata: {
        resourceType: "GMAnimCurve",
        name: "acTest",
        uid: "frontend-only",
        channels: [{
          uid: "frontend-only",
          name: "curve1",
          points: [{ x: 0, y: 0 }]
        }]
      },
      root: "$GMAnimCurve",
      required: ["channels"]
    },
    {
      path: path.join(tempRoot, "pathTest.yy"),
      metadata: {
        resourceType: "GMPath",
        name: "pathTest",
        folderPath: "Paths",
        points: [{ x: 16, y: -32, speed: 100 }]
      },
      root: "$GMPath",
      required: ["kind", "points"]
    },
    {
      path: path.join(tempRoot, "rTest01.yy"),
      metadata: {
        resourceType: "GMRoom",
        name: "rTest01",
        spriteName: "sprTest",
        layers: [{
          resourceType: "GMRInstanceLayer",
          name: "Instances",
          uid: "frontend-only",
          instances: [{ name: "inst_Test", objectId: { name: "objTest", path: "objects/objTest/objTest.yy" } }]
        }, {
          resourceType: "GMRAssetLayer",
          name: "Assets",
          assets: [{
            resourceType: "GMRSpriteGraphic",
            name: "graphic_Test"
          }]
        }]
      },
      root: "$GMRoom",
      required: ["layers", "roomSettings"]
    },
    {
      path: path.join(tempRoot, "tAllTiles.yy"),
      metadata: {
        resourceType: "GMTileSet",
        name: "tAllTiles",
        spriteName: "sprAllTiles"
      },
      root: "$GMTileSet",
      required: ["tileAnimationFrames", "tileAnimationSpeed"]
    },
    {
      path: path.join(tempRoot, "ParticleSystem1.yy"),
      metadata: {
        resourceType: "GMParticleSystem",
        name: "ParticleSystem1",
      customRootField: { keep: true },
        emitters: [{
          resourceType: "GMPSEmitter",
        name: "Emitter",
        customEmitterField: [1, 2, 3]
        }]
      },
      root: "$GMParticleSystem",
      required: ["emitters", "backdropWidth", "backdropHeight"]
    }
  ];

  for (const item of synthetic) {
    writeGmYy(item.path, item.metadata);
    const saved = parseGmJson(fs.readFileSync(item.path, "utf8"));
    assertRootOrder(saved, item.root);
    assertNoTemporaryKeys(saved, item.path);
    assertHeaders(saved, item.path);
    if (item.root === "$GMParticleSystem") assertCriticalKeyOrder(saved, item.path);
    assertRoomViewOrder(saved, item.path);
    for (const requiredKey of item.required) {
      assert(Object.hasOwn(saved, requiredKey), `${item.root}: missing ${requiredKey}`);
    }
  }

  const particleUnknownPath = path.join(tempRoot, "ParticleUnknown.yy");
  writeGmYy(particleUnknownPath, {
    resourceType: "GMParticleSystem",
    name: "ParticleUnknown",
    futureRootField: { keep: true, value: 42 },
    emitters: [{
      resourceType: "GMPSEmitter",
      name: "FutureEmitter",
      futureEmitterField: ["preserve", 7]
    }]
  });
  const particleUnknown = parseGmJson(fs.readFileSync(particleUnknownPath, "utf8"));
  assert(particleUnknown.futureRootField?.keep === true, "Particle unknown root field was not preserved");
  assert(particleUnknown.emitters[0].futureEmitterField?.[1] === 7, "Particle unknown emitter field was not preserved");
  particleUnknown.futureRootField.value = 99;
  particleUnknown.emitters[0].futureEmitterField.push("roundtrip");
  writeGmYy(particleUnknownPath, particleUnknown);
  const particleUnknownRoundTrip = parseGmJson(fs.readFileSync(particleUnknownPath, "utf8"));
  assert(particleUnknownRoundTrip.futureRootField?.value === 99, "Particle unknown root field changed during roundtrip");
  assert(particleUnknownRoundTrip.emitters[0].futureEmitterField?.[2] === "roundtrip", "Particle unknown emitter field changed during roundtrip");

  const actualTargets = [
    ["animcurves/acTest/acTest.yy", "$GMAnimCurve", ["channels"]],
    ["paths/pathTest/pathTest.yy", "$GMPath", ["kind", "points"]],
    ["rooms/rTest01/rTest01.yy", "$GMRoom", ["layers", "roomSettings"]],
    ["tilesets/tAllTiles/tAllTiles.yy", "$GMTileSet", ["tileAnimationFrames", "tileAnimationSpeed"]]
  ];

  for (const [relative, root, requiredKeys] of actualTargets) {
    const yyPath = path.join(projectRoot, relative);
    const metadata = parseGmJson(fs.readFileSync(yyPath, "utf8"));
    assertRootOrder(metadata, root);
    assertNoTemporaryKeys(metadata, relative);
    assertHeaders(metadata, relative);
    assertCriticalKeyOrder(metadata, relative);
    assertRoomViewOrder(metadata, relative);
    for (const requiredKey of requiredKeys) {
      assert(Object.hasOwn(metadata, requiredKey), `${relative}: missing ${requiredKey}`);
    }
  }

  let fullScanFiles = 0;
  for (const folder of ["animcurves", "paths", "rooms", "tilesets", "fonts", "particles"]) {
    for (const yyPath of walkFiles(path.join(projectRoot, folder))) {
      const metadata = parseGmJson(fs.readFileSync(yyPath, "utf8"));
      const relative = path.relative(projectRoot, yyPath);
      assertNoTemporaryKeys(metadata, relative);
      assertHeaders(metadata, relative);
      assertCriticalKeyOrder(metadata, relative);
      assertRoomViewOrder(metadata, relative);
      fullScanFiles += 1;
    }
  }

  let projectYyFiles = 0;
  for (const yyPath of walkFiles(projectRoot)) {
    if (/[/\\\\](?:node_modules|\.git|\.gm_cache|\.gm_backup)[/\\\\]/i.test(yyPath)) continue;
    if (/[/\\\\]options[/\\\\]/i.test(yyPath)) continue;
    const metadata = parseGmJson(fs.readFileSync(yyPath, "utf8"));
    const relative = path.relative(projectRoot, yyPath);
    assertNoTemporaryKeys(metadata, relative);
    projectYyFiles += 1;
  }

  console.log(JSON.stringify({
    ok: true,
    syntheticFiles: synthetic.length,
    repairedFiles: actualTargets.length,
    fullScanFiles,
    projectYyFiles
  }));
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
