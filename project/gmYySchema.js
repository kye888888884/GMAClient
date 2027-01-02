import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { normalizeSequenceTrack } from "./sequenceTracks.js";
import { writeTextAtomicSync } from "./atomicFs.js";

const TEMPORARY_KEYS = new Set([
  "_uid",
  "__uid",
  "expanded",
  "folderId",
  "folderPath",
  "isSelected",
  "selected",
  "spriteName",
  "uid",
  "folder",
  "assetName",
  "resourceName",
  "vport",
  "vview"
]);

export function stripTrailingCommas(text) {
  let output = "";
  let inString = false;
  let escaped = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      output += char;
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === "\"") {
        inString = false;
      }
      continue;
    }

    if (char === "\"") {
      inString = true;
      output += char;
      continue;
    }

    if (char === ",") {
      let nextIndex = index + 1;
      while (nextIndex < text.length && /\s/.test(text[nextIndex])) nextIndex += 1;
      if (text[nextIndex] === "}" || text[nextIndex] === "]") continue;
    }
    output += char;
  }
  return output;
}

export function parseGmJson(text) {
  const source = stripTrailingCommas(String(text ?? "").replace(/^\uFEFF/, ""));
  if (!/"(?:copyToTargets|supportedTargets)"\s*:/.test(source)) return JSON.parse(source);
  if (typeof JSON.rawJSON !== "function") {
    // Older Node versions have no reviver source. Consume whole string
    // tokens so escaped examples inside scripts are never rewritten.
    return JSON.parse(source.replace(/"(?:[^"\\]|\\.)*"(?:\s*:\s*-?\d+(?=\s*[,}]))?/g,
      token => token.replace(/^("(?:copyToTargets|supportedTargets)"\s*:\s*)(-?\d+)$/, '$1"$2"')));
  }
  // The reviver's source is the original token, before conversion to a double.
  return JSON.parse(source, (key, value, context) => {
    if ((key === "copyToTargets" || key === "supportedTargets") && typeof value === "number") {
      if (!/^-?\d+$/.test(context?.source)) throw new Error("Invalid GameMaker target mask");
      return context.source;
    }
    return value;
  });
}

function clonePlain(value) {
  return value && typeof value === "object" ? structuredClone(value) : value;
}

function removeTemporaryKeys(value) {
  if (Array.isArray(value)) return value.map(removeTemporaryKeys);
  if (!value || typeof value !== "object") return value;
  const cleaned = {};
  for (const [key, item] of Object.entries(value)) {
    if (TEMPORARY_KEYS.has(key)) continue;
    cleaned[key] = removeTemporaryKeys(item);
  }
  return cleaned;
}

function orderedObject(source, keyOrder) {
  const input = source && typeof source === "object" && !Array.isArray(source) ? source : {};
  const ordered = {};
  const emittedKeys = new Set();
  for (const key of keyOrder) {
    if (Object.hasOwn(input, key) && !emittedKeys.has(key)) {
      emittedKeys.add(key);
      ordered[key] = clonePlain(input[key]);
    }
  }
  return ordered;
}

const ROOT_KEY_ORDERS = {
  GMParticleSystem: [
    "$GMParticleSystem", "%Name", "backdropHeight", "backdropImageOpacity",
    "backdropImagePath", "backdropWidth", "backdropXOffset", "backdropYOffset",
    "drawOrder", "emitters", "name", "parent", "resourceType", "resourceVersion",
    "showBackdrop", "showBackdropImage", "xorigin", "yorigin"
  ],
  GMTimeline: [
    "$GMTimeline", "%Name", "momentList", "name", "parent",
    "resourceType", "resourceVersion"
  ],
  GMAnimCurve: [
    "$GMAnimCurve", "%Name", "channels", "function", "name", "parent",
    "resourceType", "resourceVersion"
  ],
  GMPath: [
    "$GMPath", "%Name", "closed", "kind", "name", "parent",
    "points", "precision", "resourceType", "resourceVersion"
  ],
  GMRoom: [
    "$GMRoom", "%Name", "creationCodeFile", "inheritCode", "inheritCreationOrder",
    "inheritLayers", "instanceCreationOrder", "isDnd", "layers", "name",
    "parent", "parentRoom", "physicsSettings", "resourceType", "resourceVersion",
    "roomSettings", "sequenceId", "views", "viewSettings", "volume"
  ],
  GMTileSet: [
    "$GMTileSet", "%Name", "autoTileSets", "macroPageTiles", "name",
    "out_columns", "out_tilehborder", "out_tilevborder", "parent",
    "resourceType", "resourceVersion", "spriteId", "spriteNoExport",
    "textureGroupId", "tileAnimationFrames", "tileAnimationSpeed",
    "tileHeight", "tilehsep", "tilevsep", "tileWidth", "tilexoff",
    "tileyoff", "tile_count"
  ],
  GMFont: [
    "$GMFont", "%Name", "AntiAlias", "applyKerning", "ascender", "ascenderOffset",
    "bold", "canGenerateBitmap", "charset", "first", "fontName",
    "glyphOperations", "glyphs", "hinting", "includeTTF", "interpreter",
    "italic", "kerningPairs", "last", "lineHeight", "maintainGms1Font",
    "name", "parent", "pointRounding", "ranges", "regenerateBitmap",
    "resourceType", "resourceVersion", "sampleText", "sdfSpread", "size",
    "styleName", "textureGroupId", "TTFName", "usesSDF"
  ]
};

const SUBOBJECT_KEY_ORDERS = {
  GMPSEmitter: [
    "$GMPSEmitter", "%Name", "additiveBlend", "directionIncrease", "directionMax",
    "directionMin", "directionWiggle", "distribution", "editorColour",
    "editorDrawShape", "emitCount", "emitDelayMax", "emitDelayMin",
    "emitDelayUnits", "emitIntervalMax", "emitIntervalMin", "emitIntervalUnits",
    "enabled", "endColour", "GMPresetName", "gravityDirection", "gravityForce",
    "headPosition", "lifetimeMax", "lifetimeMin", "linkedEmitter", "locked",
    "midColour", "mode", "name", "orientationIncrease", "orientationMax",
    "orientationMin", "orientationRelative", "orientationWiggle", "regionH",
    "regionW", "regionX", "regionY", "resourceType", "resourceVersion",
    "scaleX", "scaleY", "shape", "sizeIncrease", "sizeMax", "sizeMin",
    "sizeWiggle", "spawnOnDeathCount", "spawnOnDeathGMPreset",
    "spawnOnUpdateCount", "spawnOnUpdateGMPreset", "speedIncrease", "speedMax",
    "speedMin", "speedWiggle", "spriteAnimate", "spriteId", "spriteRandom",
    "spriteStretch", "startColour", "texture"
  ],
  GMMoment: [
    "$GMMoment", "%Name", "evnt", "moment", "name",
    "resourceType", "resourceVersion"
  ],
  GMEvent: [
    "$GMEvent", "%Name", "collisionObjectId", "eventNum", "eventType",
    "isDnD", "name", "resourceType", "resourceVersion"
  ],
  GMAnimCurveChannel: [
    "$GMAnimCurveChannel", "%Name", "colour", "name", "points",
    "resourceType", "resourceVersion", "visible"
  ],
  GMPathPoint: ["speed", "x", "y"],
  GMAnimCurvePoint: ["th0", "th1", "tv0", "tv1", "x", "y"],
  GMRInstance: [
    "$GMRInstance", "%Name", "colour", "frozen", "hasCreationCode", "ignore",
    "imageIndex", "imageSpeed", "inheritCode", "inheritedItemId",
    "inheritItemSettings", "isDnd", "name", "objectId", "properties",
    "resourceType", "resourceVersion", "rotation", "scaleX", "scaleY", "x", "y"
  ],
  GMRSpriteGraphic: [
    "$GMRSpriteGraphic", "%Name", "animationSpeed", "colour", "frozen",
    "headPosition", "ignore", "inheritedItemId", "inheritItemSettings",
    "name", "resourceType", "resourceVersion", "rotation", "scaleX", "scaleY",
    "spriteId", "x", "y"
  ],
  GMRInstanceLayer: [
    "$GMRInstanceLayer", "%Name", "depth", "effectEnabled", "effectType",
    "gridX", "gridY", "hierarchyFrozen", "inheritLayerDepth",
    "inheritLayerSettings", "inheritSubLayers", "inheritVisibility",
    "instances", "layers", "name", "properties", "resourceType",
    "resourceVersion", "userdefinedDepth", "visible"
  ],
  GMRAssetLayer: [
    "$GMRAssetLayer", "%Name", "assets", "depth", "effectEnabled", "effectType",
    "gridX", "gridY", "hierarchyFrozen", "inheritLayerDepth",
    "inheritLayerSettings", "inheritSubLayers", "inheritVisibility",
    "layers", "name", "properties", "resourceType", "resourceVersion",
    "userdefinedDepth", "visible"
  ],
  GMRTileLayer: [
    "$GMRTileLayer", "%Name", "depth", "effectEnabled", "effectType",
    "gridX", "gridY", "hierarchyFrozen", "inheritLayerDepth",
    "inheritLayerSettings", "inheritSubLayers", "inheritVisibility",
    "layers", "name", "properties", "resourceType", "resourceVersion",
    "tiles", "tilesetId", "userdefinedDepth", "visible", "x", "y"
  ],
  GMRBackgroundLayer: [
    "$GMRBackgroundLayer", "%Name", "animationFPS", "animationSpeedType",
    "colour", "depth", "effectEnabled", "effectType", "gridX", "gridY",
    "hierarchyFrozen", "hspeed", "htiled", "inheritLayerDepth",
    "inheritLayerSettings", "inheritSubLayers", "inheritVisibility",
    "layers", "name", "properties", "resourceType", "resourceVersion",
    "spriteId", "stretch", "userdefinedAnimFPS", "userdefinedDepth",
    "visible", "vspeed", "vtiled", "x", "y"
  ],
  GMAutoTileSet: [
    "$GMAutoTileSet", "%Name", "closed_edge", "name", "resourceType",
    "resourceVersion", "tiles"
  ]
};

function normalizeReference(value) {
  if (!value || typeof value !== "object") return value;
  const name = typeof value.name === "string" ? value.name : "";
  const pathValue = typeof value.path === "string" ? value.path : "";
  if (!name && !pathValue) return value;
  return pathValue ? { name, path: pathValue } : { name };
}

function normalizeAnimCurve(metadata) {
  const normalized = orderedObject(metadata, ROOT_KEY_ORDERS.GMAnimCurve);
  normalized["$GMAnimCurve"] = normalized["$GMAnimCurve"] ?? "";
  normalized["%Name"] = typeof normalized["%Name"] === "string" ? normalized["%Name"] : String(normalized.name || "");
  normalized.function = [0, 1, 2].includes(Number(normalized.function))
    ? Number(normalized.function)
    : 0;
  normalized.name = typeof normalized.name === "string" && normalized.name
    ? normalized.name
    : normalized["%Name"];
  normalized.parent = normalized.parent && typeof normalized.parent === "object"
    ? normalizeReference(normalized.parent)
    : null;
  normalized.resourceType = "GMAnimCurve";
  normalized.resourceVersion = normalized.resourceVersion ?? "2.0";
  normalized.channels = (Array.isArray(normalized.channels) ? normalized.channels : []).map((channel, index) => {
    const source = channel && typeof channel === "object" ? channel : {};
    const channelName = typeof source.name === "string" && source.name
      ? source.name
      : `curve${index + 1}`;
    const channelNormalized = orderedObject(source, SUBOBJECT_KEY_ORDERS.GMAnimCurveChannel);
    channelNormalized["$GMAnimCurveChannel"] = "";
    channelNormalized["%Name"] = typeof source["%Name"] === "string" && source["%Name"]
      ? source["%Name"]
      : channelName;
    channelNormalized.colour = Number.isInteger(Number(source.colour))
      ? Number(source.colour) >>> 0
      : 4290799884;
    channelNormalized.name = channelName;
    channelNormalized.visible = typeof source.visible === "boolean" ? source.visible : true;
    channelNormalized.resourceType = "GMAnimCurveChannel";
    channelNormalized.resourceVersion = source.resourceVersion ?? "2.0";
    channelNormalized.points = (Array.isArray(source.points) ? source.points : []).map((point) => {
      const sourcePoint = point && typeof point === "object" ? point : {};
      return orderedObject({
        th0: Number.isFinite(Number(sourcePoint.th0)) ? Number(sourcePoint.th0) : 0,
        th1: Number.isFinite(Number(sourcePoint.th1)) ? Number(sourcePoint.th1) : 0,
        tv0: Number.isFinite(Number(sourcePoint.tv0)) ? Number(sourcePoint.tv0) : 0,
        tv1: Number.isFinite(Number(sourcePoint.tv1)) ? Number(sourcePoint.tv1) : 0,
        x: Number.isFinite(Number(sourcePoint.x)) ? Number(sourcePoint.x) : 0,
        y: Number.isFinite(Number(sourcePoint.y)) ? Number(sourcePoint.y) : 0
      }, SUBOBJECT_KEY_ORDERS.GMAnimCurvePoint);
    });
    return orderedObject(channelNormalized, SUBOBJECT_KEY_ORDERS.GMAnimCurveChannel);
  });
  return orderedObject(normalized, ROOT_KEY_ORDERS.GMAnimCurve);
}

function normalizePath(metadata) {
  const hSnapSource = metadata?.hSnap ?? metadata?.hsnap;
  const vSnapSource = metadata?.vSnap ?? metadata?.vsnap;
  const normalized = orderedObject(metadata, ROOT_KEY_ORDERS.GMPath);
  normalized["$GMPath"] = normalized["$GMPath"] ?? "";
  normalized["%Name"] = typeof normalized["%Name"] === "string" ? normalized["%Name"] : String(normalized.name || "");
  normalized.closed = typeof normalized.closed === "boolean" ? normalized.closed : false;
  normalized.resourceType = "GMPath";
  normalized.hSnap = Number.isFinite(Number(hSnapSource))
    ? Number(hSnapSource)
    : 0;
  normalized.vSnap = Number.isFinite(Number(vSnapSource))
    ? Number(vSnapSource)
    : 0;
  normalized.kind = Number(normalized.kind ?? 0) === 1 ? 1 : 0;
  normalized.name = typeof normalized.name === "string" && normalized.name
    ? normalized.name
    : normalized["%Name"];
  normalized.parent = normalized.parent && typeof normalized.parent === "object"
    ? normalizeReference(normalized.parent)
    : null;
  normalized.points = (Array.isArray(normalized.points) ? normalized.points : []).map((point) =>
    orderedObject({
      speed: Number.isFinite(Number(point?.speed)) ? Number(point.speed) : 100,
      x: Number(point?.x) || 0,
      y: Number(point?.y) || 0
    }, SUBOBJECT_KEY_ORDERS.GMPathPoint)
  );
  normalized.precision = Number.isInteger(Number(normalized.precision))
    ? Math.min(8, Math.max(1, Number(normalized.precision)))
    : 4;
  normalized.resourceVersion = normalized.resourceVersion ?? "2.0";
  delete normalized.hsnap;
  delete normalized.vsnap;
  delete normalized.unknown;
  return orderedObject(normalized, ROOT_KEY_ORDERS.GMPath);
}

function normalizeRoomObject(metadata) {
  const normalized = metadata && typeof metadata === "object" ? removeTemporaryKeys(metadata) : {};
  if (Array.isArray(normalized.instanceCreationOrder)) {
    normalized.instanceCreationOrder = normalized.instanceCreationOrder.map((entry) =>
      entry && typeof entry === "object"
        ? orderedObject({ name: entry.name, path: entry.path }, ["name", "path"])
        : entry
    );
  }
  if (Array.isArray(normalized.layers)) {
    normalized.layers = normalized.layers.map((layer) => normalizeRoomLayer(layer));
  }
  if (normalized.parent && typeof normalized.parent === "object") {
    normalized.parent = normalizeReference(normalized.parent);
  }
  if (normalized.physicsSettings && typeof normalized.physicsSettings === "object") {
    normalized.physicsSettings = orderedObject(normalized.physicsSettings, [
      "inheritPhysicsSettings", "PhysicsWorld", "PhysicsWorldGravityX",
      "PhysicsWorldGravityY", "PhysicsWorldPixToMetres"
    ]);
  }
  if (normalized.roomSettings && typeof normalized.roomSettings === "object") {
    normalized.roomSettings = orderedObject(normalized.roomSettings, [
      "Height", "inheritRoomSettings", "persistent", "Width"
    ]);
  }
  if (Array.isArray(normalized.views)) {
    normalized.views = normalized.views.map((view) => orderedObject({
      hborder: Number.isFinite(Number(view?.hborder)) ? Number(view.hborder) : 32,
      hport: Number.isFinite(Number(view?.hport)) ? Number(view.hport) : 768,
      hspeed: Number.isFinite(Number(view?.hspeed)) ? Number(view.hspeed) : -1,
      hview: Number.isFinite(Number(view?.hview)) ? Number(view.hview) : 768,
      inherit: typeof view?.inherit === "boolean" ? view.inherit : false,
      objectId: view?.objectId && typeof view.objectId === "object" ? normalizeReference(view.objectId) : null,
      vborder: Number.isFinite(Number(view?.vborder)) ? Number(view.vborder) : 32,
      visible: typeof view?.visible === "boolean" ? view.visible : false,
      vspeed: Number.isFinite(Number(view?.vspeed)) ? Number(view.vspeed) : -1,
      wport: Number.isFinite(Number(view?.wport)) ? Number(view.wport) : 1024,
      wview: Number.isFinite(Number(view?.wview)) ? Number(view.wview) : 1024,
      xport: Number.isFinite(Number(view?.xport)) ? Number(view.xport) : 0,
      xview: Number.isFinite(Number(view?.xview)) ? Number(view.xview) : 0,
      yport: Number.isFinite(Number(view?.yport)) ? Number(view.yport) : 0,
      yview: Number.isFinite(Number(view?.yview)) ? Number(view.yview) : 0
    }, [
      "hborder", "hport", "hspeed", "hview", "inherit", "objectId",
      "vborder", "visible", "vspeed", "wport",
      "wview", "xport", "xview", "yport", "yview"
    ]));
  }
  if (normalized.viewSettings && typeof normalized.viewSettings === "object") {
    normalized.viewSettings = orderedObject(normalized.viewSettings, [
      "clearDisplayBuffer", "clearViewBackground", "enableViews", "inheritViewSettings"
    ]);
  }
  normalized["$GMRoom"] = normalized["$GMRoom"] ?? "v1";
  normalized["%Name"] = typeof normalized["%Name"] === "string" ? normalized["%Name"] : String(normalized.name || "");
  normalized.creationCodeFile = typeof normalized.creationCodeFile === "string" ? normalized.creationCodeFile : "";
  normalized.inheritCode = typeof normalized.inheritCode === "boolean" ? normalized.inheritCode : false;
  normalized.inheritCreationOrder = typeof normalized.inheritCreationOrder === "boolean" ? normalized.inheritCreationOrder : false;
  normalized.inheritLayers = typeof normalized.inheritLayers === "boolean" ? normalized.inheritLayers : false;
  normalized.instanceCreationOrder = Array.isArray(normalized.instanceCreationOrder) ? normalized.instanceCreationOrder : [];
  normalized.isDnd = typeof normalized.isDnd === "boolean" ? normalized.isDnd : false;
  normalized.layers = Array.isArray(normalized.layers) ? normalized.layers : [];
  normalized.name = typeof normalized.name === "string" && normalized.name
    ? normalized.name
    : normalized["%Name"];
  normalized.parent = normalized.parent && typeof normalized.parent === "object"
    ? normalizeReference(normalized.parent)
    : null;
  normalized.parentRoom = normalized.parentRoom && typeof normalized.parentRoom === "object"
    ? normalizeReference(normalized.parentRoom)
    : normalized.parentRoom ?? null;
  normalized.physicsSettings = {
    inheritPhysicsSettings: typeof normalized.physicsSettings?.inheritPhysicsSettings === "boolean" ? normalized.physicsSettings.inheritPhysicsSettings : false,
    PhysicsWorld: typeof normalized.physicsSettings?.PhysicsWorld === "boolean" ? normalized.physicsSettings.PhysicsWorld : false,
    PhysicsWorldGravityX: Number.isFinite(Number(normalized.physicsSettings?.PhysicsWorldGravityX)) ? Number(normalized.physicsSettings.PhysicsWorldGravityX) : 0,
    PhysicsWorldGravityY: Number.isFinite(Number(normalized.physicsSettings?.PhysicsWorldGravityY)) ? Number(normalized.physicsSettings.PhysicsWorldGravityY) : 10,
    PhysicsWorldPixToMetres: Number.isFinite(Number(normalized.physicsSettings?.PhysicsWorldPixToMetres)) ? Number(normalized.physicsSettings.PhysicsWorldPixToMetres) : 0.1
  };
  normalized.resourceType = "GMRoom";
  normalized.resourceVersion = normalized.resourceVersion ?? "2.0";
  normalized.roomSettings = {
    Height: Number.isFinite(Number(normalized.roomSettings?.Height)) ? Number(normalized.roomSettings.Height) : 768,
    inheritRoomSettings: typeof normalized.roomSettings?.inheritRoomSettings === "boolean" ? normalized.roomSettings.inheritRoomSettings : false,
    persistent: typeof normalized.roomSettings?.persistent === "boolean" ? normalized.roomSettings.persistent : false,
    Width: Number.isFinite(Number(normalized.roomSettings?.Width)) ? Number(normalized.roomSettings.Width) : 1366
  };
  normalized.sequenceId = normalized.sequenceId && typeof normalized.sequenceId === "object"
    ? normalizeReference(normalized.sequenceId)
    : normalized.sequenceId ?? null;
  normalized.views = Array.isArray(normalized.views) ? normalized.views : [];
  normalized.viewSettings = {
    clearDisplayBuffer: typeof normalized.viewSettings?.clearDisplayBuffer === "boolean" ? normalized.viewSettings.clearDisplayBuffer : true,
    clearViewBackground: typeof normalized.viewSettings?.clearViewBackground === "boolean" ? normalized.viewSettings.clearViewBackground : true,
    enableViews: typeof normalized.viewSettings?.enableViews === "boolean" ? normalized.viewSettings.enableViews : false,
    inheritViewSettings: typeof normalized.viewSettings?.inheritViewSettings === "boolean" ? normalized.viewSettings.inheritViewSettings : false
  };
  normalized.volume = Number.isFinite(Number(normalized.volume)) ? Number(normalized.volume) : 1;
  return orderedObject(normalized, ROOT_KEY_ORDERS.GMRoom);
}

function normalizeRoomLayer(layer) {
  if (!layer || typeof layer !== "object") return layer;
  const cleaned = removeTemporaryKeys(layer);
  const type = cleaned.resourceType || "";
  const name = typeof cleaned.name === "string" && cleaned.name
    ? cleaned.name
    : (typeof cleaned["%Name"] === "string" ? cleaned["%Name"] : "");
  cleaned.name = name;
  cleaned["%Name"] = name;

  const headers = {
    GMRInstanceLayer: "$GMRInstanceLayer",
    GMRAssetLayer: "$GMRAssetLayer",
    GMRTileLayer: "$GMRTileLayer",
    GMRBackgroundLayer: "$GMRBackgroundLayer"
  };
  if (headers[type]) cleaned[headers[type]] = cleaned[headers[type]] ?? "";

  if (type === "GMRInstanceLayer" && Array.isArray(cleaned.instances)) {
    cleaned.instances = cleaned.instances.map((instance) => normalizeRoomInstance(instance));
  }
  if (type === "GMRAssetLayer" && Array.isArray(cleaned.assets)) {
    cleaned.assets = cleaned.assets.map((asset) => normalizeRoomAsset(asset));
  }
  if (type === "GMRTileLayer" && cleaned.tiles && typeof cleaned.tiles === "object") {
    cleaned.tiles = orderedObject(cleaned.tiles, [
      "SerialiseHeight", "SerialiseWidth", "TileCompressedData",
      "TileDataFormat", "TileSerialiseData"
    ]);
  }
  if (cleaned.tilesetId && typeof cleaned.tilesetId === "object") cleaned.tilesetId = normalizeReference(cleaned.tilesetId);
  if (cleaned.spriteId && typeof cleaned.spriteId === "object") cleaned.spriteId = normalizeReference(cleaned.spriteId);
  if (cleaned.pathId && typeof cleaned.pathId === "object") cleaned.pathId = normalizeReference(cleaned.pathId);

  if (type === "GMRInstanceLayer") {
    Object.assign(cleaned, {
      depth: Number.isFinite(Number(cleaned.depth)) ? Number(cleaned.depth) : 0,
      effectEnabled: typeof cleaned.effectEnabled === "boolean" ? cleaned.effectEnabled : true,
      effectType: cleaned.effectType ?? null,
      gridX: Number.isFinite(Number(cleaned.gridX)) ? Number(cleaned.gridX) : 32,
      gridY: Number.isFinite(Number(cleaned.gridY)) ? Number(cleaned.gridY) : 32,
      hierarchyFrozen: typeof cleaned.hierarchyFrozen === "boolean" ? cleaned.hierarchyFrozen : false,
      inheritLayerDepth: typeof cleaned.inheritLayerDepth === "boolean" ? cleaned.inheritLayerDepth : false,
      inheritLayerSettings: typeof cleaned.inheritLayerSettings === "boolean" ? cleaned.inheritLayerSettings : false,
      inheritSubLayers: typeof cleaned.inheritSubLayers === "boolean" ? cleaned.inheritSubLayers : true,
      inheritVisibility: typeof cleaned.inheritVisibility === "boolean" ? cleaned.inheritVisibility : true,
      instances: Array.isArray(cleaned.instances) ? cleaned.instances : [],
      layers: Array.isArray(cleaned.layers) ? cleaned.layers : [],
      properties: Array.isArray(cleaned.properties) ? cleaned.properties : [],
      resourceVersion: cleaned.resourceVersion ?? "2.0",
      userdefinedDepth: typeof cleaned.userdefinedDepth === "boolean" ? cleaned.userdefinedDepth : false,
      visible: typeof cleaned.visible === "boolean" ? cleaned.visible : true
    });
  } else if (type === "GMRAssetLayer") {
    Object.assign(cleaned, {
      assets: Array.isArray(cleaned.assets) ? cleaned.assets : [],
      depth: Number.isFinite(Number(cleaned.depth)) ? Number(cleaned.depth) : 0,
      effectEnabled: typeof cleaned.effectEnabled === "boolean" ? cleaned.effectEnabled : true,
      effectType: cleaned.effectType ?? null,
      gridX: Number.isFinite(Number(cleaned.gridX)) ? Number(cleaned.gridX) : 32,
      gridY: Number.isFinite(Number(cleaned.gridY)) ? Number(cleaned.gridY) : 32,
      hierarchyFrozen: typeof cleaned.hierarchyFrozen === "boolean" ? cleaned.hierarchyFrozen : false,
      inheritLayerDepth: typeof cleaned.inheritLayerDepth === "boolean" ? cleaned.inheritLayerDepth : false,
      inheritLayerSettings: typeof cleaned.inheritLayerSettings === "boolean" ? cleaned.inheritLayerSettings : false,
      inheritSubLayers: typeof cleaned.inheritSubLayers === "boolean" ? cleaned.inheritSubLayers : true,
      inheritVisibility: typeof cleaned.inheritVisibility === "boolean" ? cleaned.inheritVisibility : true,
      layers: Array.isArray(cleaned.layers) ? cleaned.layers : [],
      properties: Array.isArray(cleaned.properties) ? cleaned.properties : [],
      resourceVersion: cleaned.resourceVersion ?? "2.0",
      userdefinedDepth: typeof cleaned.userdefinedDepth === "boolean" ? cleaned.userdefinedDepth : false,
      visible: typeof cleaned.visible === "boolean" ? cleaned.visible : true
    });
  } else if (type === "GMRTileLayer") {
    const tileData = cleaned.tiles && typeof cleaned.tiles === "object" ? cleaned.tiles : {};
    cleaned.tiles = orderedObject({
      SerialiseHeight: Number.isFinite(Number(tileData.SerialiseHeight)) ? Number(tileData.SerialiseHeight) : 0,
      SerialiseWidth: Number.isFinite(Number(tileData.SerialiseWidth)) ? Number(tileData.SerialiseWidth) : 0,
      TileCompressedData: Array.isArray(tileData.TileCompressedData) ? tileData.TileCompressedData : [],
      TileDataFormat: Number.isFinite(Number(tileData.TileDataFormat)) ? Number(tileData.TileDataFormat) : 1,
      TileSerialiseData: Array.isArray(tileData.TileSerialiseData) ? tileData.TileSerialiseData : []
    }, [
      "SerialiseHeight", "SerialiseWidth", "TileCompressedData",
      "TileDataFormat", "TileSerialiseData"
    ]);
    Object.assign(cleaned, {
      depth: Number.isFinite(Number(cleaned.depth)) ? Number(cleaned.depth) : 0,
      effectEnabled: typeof cleaned.effectEnabled === "boolean" ? cleaned.effectEnabled : true,
      effectType: cleaned.effectType ?? null,
      gridX: Number.isFinite(Number(cleaned.gridX)) ? Number(cleaned.gridX) : 32,
      gridY: Number.isFinite(Number(cleaned.gridY)) ? Number(cleaned.gridY) : 32,
      hierarchyFrozen: typeof cleaned.hierarchyFrozen === "boolean" ? cleaned.hierarchyFrozen : false,
      inheritLayerDepth: typeof cleaned.inheritLayerDepth === "boolean" ? cleaned.inheritLayerDepth : false,
      inheritLayerSettings: typeof cleaned.inheritLayerSettings === "boolean" ? cleaned.inheritLayerSettings : false,
      inheritSubLayers: typeof cleaned.inheritSubLayers === "boolean" ? cleaned.inheritSubLayers : true,
      inheritVisibility: typeof cleaned.inheritVisibility === "boolean" ? cleaned.inheritVisibility : true,
      layers: Array.isArray(cleaned.layers) ? cleaned.layers : [],
      properties: Array.isArray(cleaned.properties) ? cleaned.properties : [],
      resourceVersion: cleaned.resourceVersion ?? "2.0",
      tiles: cleaned.tiles && typeof cleaned.tiles === "object" ? cleaned.tiles : { SerialiseHeight: 0, SerialiseWidth: 0, TileCompressedData: [], TileDataFormat: 1, TileSerialiseData: [] },
      tilesetId: cleaned.tilesetId ?? null,
      userdefinedDepth: typeof cleaned.userdefinedDepth === "boolean" ? cleaned.userdefinedDepth : false,
      visible: typeof cleaned.visible === "boolean" ? cleaned.visible : true,
      x: Number(cleaned.x) || 0,
      y: Number(cleaned.y) || 0
    });
  } else if (type === "GMRBackgroundLayer") {
    Object.assign(cleaned, {
      animationFPS: Number.isFinite(Number(cleaned.animationFPS)) ? Number(cleaned.animationFPS) : 15,
      animationSpeedType: Number(cleaned.animationSpeedType) || 0,
      colour: Number.isFinite(Number(cleaned.colour)) ? Number(cleaned.colour) : 4278190080,
      depth: Number.isFinite(Number(cleaned.depth)) ? Number(cleaned.depth) : 0,
      effectEnabled: typeof cleaned.effectEnabled === "boolean" ? cleaned.effectEnabled : true,
      effectType: cleaned.effectType ?? null,
      gridX: Number.isFinite(Number(cleaned.gridX)) ? Number(cleaned.gridX) : 32,
      gridY: Number.isFinite(Number(cleaned.gridY)) ? Number(cleaned.gridY) : 32,
      hierarchyFrozen: typeof cleaned.hierarchyFrozen === "boolean" ? cleaned.hierarchyFrozen : false,
      hspeed: Number(cleaned.hspeed) || 0,
      htiled: typeof cleaned.htiled === "boolean" ? cleaned.htiled : false,
      inheritLayerDepth: typeof cleaned.inheritLayerDepth === "boolean" ? cleaned.inheritLayerDepth : false,
      inheritLayerSettings: typeof cleaned.inheritLayerSettings === "boolean" ? cleaned.inheritLayerSettings : false,
      inheritSubLayers: typeof cleaned.inheritSubLayers === "boolean" ? cleaned.inheritSubLayers : true,
      inheritVisibility: typeof cleaned.inheritVisibility === "boolean" ? cleaned.inheritVisibility : true,
      layers: Array.isArray(cleaned.layers) ? cleaned.layers : [],
      properties: Array.isArray(cleaned.properties) ? cleaned.properties : [],
      resourceVersion: cleaned.resourceVersion ?? "2.0",
      spriteId: cleaned.spriteId ?? null,
      stretch: typeof cleaned.stretch === "boolean" ? cleaned.stretch : false,
      userdefinedAnimFPS: typeof cleaned.userdefinedAnimFPS === "boolean" ? cleaned.userdefinedAnimFPS : false,
      userdefinedDepth: typeof cleaned.userdefinedDepth === "boolean" ? cleaned.userdefinedDepth : false,
      visible: typeof cleaned.visible === "boolean" ? cleaned.visible : true,
      vspeed: Number(cleaned.vspeed) || 0,
      vtiled: typeof cleaned.vtiled === "boolean" ? cleaned.vtiled : false,
      x: Number(cleaned.x) || 0,
      y: Number(cleaned.y) || 0
    });
  }

  const order = SUBOBJECT_KEY_ORDERS[type];
  return order ? orderedObject(cleaned, order) : cleaned;
}

function normalizeRoomInstance(instance) {
  if (!instance || typeof instance !== "object") return instance;
  const cleaned = removeTemporaryKeys(instance);
  const name = typeof cleaned.name === "string"
    ? cleaned.name
    : (typeof cleaned["%Name"] === "string" ? cleaned["%Name"] : "");
  cleaned["$GMRInstance"] = cleaned["$GMRInstance"] ?? "v4";
  cleaned["%Name"] = typeof cleaned["%Name"] === "string" && cleaned["%Name"] ? cleaned["%Name"] : name;
  cleaned.name = name;
  cleaned.colour = Number.isFinite(Number(cleaned.colour)) ? Number(cleaned.colour) : 4294967295;
  cleaned.frozen = typeof cleaned.frozen === "boolean" ? cleaned.frozen : false;
  cleaned.hasCreationCode = typeof cleaned.hasCreationCode === "boolean" ? cleaned.hasCreationCode : false;
  cleaned.ignore = typeof cleaned.ignore === "boolean" ? cleaned.ignore : false;
  cleaned.imageIndex = Number.isFinite(Number(cleaned.imageIndex)) ? Number(cleaned.imageIndex) : 0;
  cleaned.imageSpeed = Number.isFinite(Number(cleaned.imageSpeed)) ? Number(cleaned.imageSpeed) : 1;
  cleaned.inheritCode = typeof cleaned.inheritCode === "boolean" ? cleaned.inheritCode : false;
  cleaned.inheritedItemId = cleaned.inheritedItemId ?? null;
  cleaned.inheritItemSettings = typeof cleaned.inheritItemSettings === "boolean" ? cleaned.inheritItemSettings : false;
  cleaned.isDnd = typeof cleaned.isDnd === "boolean" ? cleaned.isDnd : false;
  cleaned.properties = Array.isArray(cleaned.properties) ? cleaned.properties : [];
  cleaned.rotation = Number.isFinite(Number(cleaned.rotation)) ? Number(cleaned.rotation) : 0;
  cleaned.scaleX = Number.isFinite(Number(cleaned.scaleX)) ? Number(cleaned.scaleX) : 1;
  cleaned.scaleY = Number.isFinite(Number(cleaned.scaleY)) ? Number(cleaned.scaleY) : 1;
  cleaned.x = Number.isFinite(Number(cleaned.x)) ? Number(cleaned.x) : 0;
  cleaned.y = Number.isFinite(Number(cleaned.y)) ? Number(cleaned.y) : 0;
  cleaned.resourceType = "GMRInstance";
  cleaned.resourceVersion = cleaned.resourceVersion ?? "2.0";
  if (cleaned.objectId && typeof cleaned.objectId === "object") cleaned.objectId = normalizeReference(cleaned.objectId);
  return orderedObject(cleaned, SUBOBJECT_KEY_ORDERS.GMRInstance);
}

function normalizeRoomAsset(asset) {
  if (!asset || typeof asset !== "object") return asset;
  if (asset.resourceType !== "GMRSpriteGraphic") return asset;
  const cleaned = removeTemporaryKeys(asset);
  const name = typeof cleaned.name === "string"
    ? cleaned.name
    : (typeof cleaned["%Name"] === "string" ? cleaned["%Name"] : "");
  cleaned["$GMRSpriteGraphic"] = cleaned["$GMRSpriteGraphic"] ?? "v1";
  cleaned["%Name"] = typeof cleaned["%Name"] === "string" && cleaned["%Name"] ? cleaned["%Name"] : name;
  cleaned.name = name;
  cleaned.animationSpeed = Number.isFinite(Number(cleaned.animationSpeed)) ? Number(cleaned.animationSpeed) : 1;
  delete cleaned.animationSpeedType;
  cleaned.frozen = typeof cleaned.frozen === "boolean" ? cleaned.frozen : false;
  cleaned.headPosition = Number.isFinite(Number(cleaned.headPosition)) ? Number(cleaned.headPosition) : 0;
  cleaned.ignore = typeof cleaned.ignore === "boolean" ? cleaned.ignore : false;
  cleaned.inheritedItemId = cleaned.inheritedItemId ?? null;
  cleaned.inheritItemSettings = typeof cleaned.inheritItemSettings === "boolean" ? cleaned.inheritItemSettings : false;
  cleaned.rotation = Number.isFinite(Number(cleaned.rotation)) ? Number(cleaned.rotation) : 0;
  cleaned.scaleX = Number.isFinite(Number(cleaned.scaleX)) ? Number(cleaned.scaleX) : 1;
  cleaned.scaleY = Number.isFinite(Number(cleaned.scaleY)) ? Number(cleaned.scaleY) : 1;
  cleaned.spriteId = cleaned.spriteId && typeof cleaned.spriteId === "object" ? normalizeReference(cleaned.spriteId) : null;
  cleaned.x = Number.isFinite(Number(cleaned.x)) ? Number(cleaned.x) : 0;
  cleaned.y = Number.isFinite(Number(cleaned.y)) ? Number(cleaned.y) : 0;
  cleaned.resourceType = "GMRSpriteGraphic";
  cleaned.resourceVersion = cleaned.resourceVersion ?? "2.0";
  cleaned.colour = Number.isFinite(Number(cleaned.colour)) ? Number(cleaned.colour) : 4294967295;
  if (cleaned.spriteId && typeof cleaned.spriteId === "object") cleaned.spriteId = normalizeReference(cleaned.spriteId);
  return orderedObject(cleaned, SUBOBJECT_KEY_ORDERS.GMRSpriteGraphic);
}

function normalizeTileSet(metadata) {
  const normalized = removeTemporaryKeys(metadata && typeof metadata === "object" ? metadata : {});
  delete normalized.tileAnimation;
  delete normalized.tilehborder;
  delete normalized.tilevborder;
  delete normalized.hsnap;
  delete normalized.vsnap;
  delete normalized.includeTTF;
  normalized["$GMTileSet"] = normalized["$GMTileSet"] ?? "v1";
  normalized["%Name"] = typeof normalized["%Name"] === "string" ? normalized["%Name"] : String(normalized.name || "");
  normalized.autoTileSets = Array.isArray(normalized.autoTileSets) ? normalized.autoTileSets : [];
  normalized.macroPageTiles = normalized.macroPageTiles && typeof normalized.macroPageTiles === "object"
    ? orderedObject(normalized.macroPageTiles, ["SerialiseHeight", "SerialiseWidth", "TileSerialiseData"])
    : { SerialiseHeight: 0, SerialiseWidth: 0, TileSerialiseData: [] };
  normalized.name = typeof normalized.name === "string" && normalized.name
    ? normalized.name
    : normalized["%Name"];
  normalized.out_columns = Number.isFinite(Number(normalized.out_columns)) ? Number(normalized.out_columns) : 0;
  normalized.out_tilehborder = Number.isFinite(Number(normalized.out_tilehborder)) ? Number(normalized.out_tilehborder) : 2;
  normalized.out_tilevborder = Number.isFinite(Number(normalized.out_tilevborder)) ? Number(normalized.out_tilevborder) : 2;
  normalized.parent = normalized.parent && typeof normalized.parent === "object"
    ? normalizeReference(normalized.parent)
    : null;
  normalized.resourceType = "GMTileSet";
  normalized.resourceVersion = normalized.resourceVersion ?? "2.0";
  normalized.spriteNoExport = typeof normalized.spriteNoExport === "boolean" ? normalized.spriteNoExport : false;
  normalized.tileAnimationSpeed = Number.isFinite(Number(normalized.tileAnimationSpeed)) ? Number(normalized.tileAnimationSpeed) : 15;
  normalized.tileHeight = Number.isFinite(Number(normalized.tileHeight)) ? Number(normalized.tileHeight) : 32;
  normalized.tilehsep = Number.isFinite(Number(normalized.tilehsep)) ? Number(normalized.tilehsep) : 0;
  normalized.tilevsep = Number.isFinite(Number(normalized.tilevsep)) ? Number(normalized.tilevsep) : 0;
  normalized.tileWidth = Number.isFinite(Number(normalized.tileWidth)) ? Number(normalized.tileWidth) : 32;
  normalized.tilexoff = Number.isFinite(Number(normalized.tilexoff)) ? Number(normalized.tilexoff) : 0;
  normalized.tileyoff = Number.isFinite(Number(normalized.tileyoff)) ? Number(normalized.tileyoff) : 0;
  normalized.tile_count = Number.isFinite(Number(normalized.tile_count)) ? Number(normalized.tile_count) : 0;
  normalized.tileAnimationFrames = Array.isArray(normalized.tileAnimationFrames) ? normalized.tileAnimationFrames : [];
  if (normalized.spriteId && typeof normalized.spriteId === "object") normalized.spriteId = normalizeReference(normalized.spriteId);
  if (normalized.textureGroupId && typeof normalized.textureGroupId === "object") normalized.textureGroupId = normalizeReference(normalized.textureGroupId);
  if (Array.isArray(normalized.autoTileSets)) {
    normalized.autoTileSets = normalized.autoTileSets.map((entry) => {
      if (!entry || typeof entry !== "object") return entry;
      const cleaned = removeTemporaryKeys(entry);
      cleaned["$GMAutoTileSet"] = cleaned["$GMAutoTileSet"] ?? "";
      cleaned["%Name"] = typeof cleaned["%Name"] === "string" ? cleaned["%Name"] : String(cleaned.name || "");
      cleaned.resourceType = "GMAutoTileSet";
      cleaned.resourceVersion = cleaned.resourceVersion ?? "2.0";
      return orderedObject(cleaned, SUBOBJECT_KEY_ORDERS.GMAutoTileSet);
    });
  }
  return orderedObject(normalized, ROOT_KEY_ORDERS.GMTileSet);
}

function normalizeFont(metadata) {
  const normalized = removeTemporaryKeys(metadata && typeof metadata === "object" ? metadata : {});
  normalized["$GMFont"] = normalized["$GMFont"] ?? "";
  normalized["%Name"] = typeof normalized["%Name"] === "string" ? normalized["%Name"] : String(normalized.name || "");
  normalized.AntiAlias = Number.isInteger(Number(normalized.AntiAlias)) ? Number(normalized.AntiAlias) : 0;
  normalized.applyKerning ??= 0;
  normalized.ascender = Number.isFinite(Number(normalized.ascender)) ? Number(normalized.ascender) : 0;
  normalized.ascenderOffset = Number.isFinite(Number(normalized.ascenderOffset)) ? Number(normalized.ascenderOffset) : 0;
  normalized.bold = typeof normalized.bold === "boolean" ? normalized.bold : false;
  normalized.canGenerateBitmap = typeof normalized.canGenerateBitmap === "boolean" ? normalized.canGenerateBitmap : true;
  normalized.charset = Number.isInteger(Number(normalized.charset)) ? Number(normalized.charset) : 0;
  normalized.first = Number.isInteger(Number(normalized.first)) ? Number(normalized.first) : 32;
  normalized.fontName = typeof normalized.fontName === "string" ? normalized.fontName : normalized["%Name"];
  normalized.glyphOperations ??= 0;
  normalized.glyphs ??= {};
  normalized.hinting = Number.isInteger(Number(normalized.hinting)) ? Number(normalized.hinting) : 1;
  normalized.includeTTF = typeof normalized.includeTTF === "boolean" ? normalized.includeTTF : false;
  normalized.interpreter = Number.isInteger(Number(normalized.interpreter)) ? Number(normalized.interpreter) : 0;
  normalized.italic = typeof normalized.italic === "boolean" ? normalized.italic : false;
  normalized.kerningPairs = Array.isArray(normalized.kerningPairs) ? normalized.kerningPairs : [];
  normalized.last = Number.isInteger(Number(normalized.last)) ? Number(normalized.last) : 127;
  normalized.lineHeight = Number.isFinite(Number(normalized.lineHeight)) ? Number(normalized.lineHeight) : 0;
  normalized.maintainGms1Font = typeof normalized.maintainGms1Font === "boolean" ? normalized.maintainGms1Font : false;
  normalized.name = typeof normalized.name === "string" && normalized.name ? normalized.name : normalized["%Name"];
  normalized.parent = normalized.parent && typeof normalized.parent === "object" ? normalizeReference(normalized.parent) : null;
  normalized.pointRounding = Number.isInteger(Number(normalized.pointRounding)) ? Number(normalized.pointRounding) : 0;
  normalized.ranges = Array.isArray(normalized.ranges) ? normalized.ranges : [];
  normalized.regenerateBitmap = typeof normalized.regenerateBitmap === "boolean" ? normalized.regenerateBitmap : false;
  normalized.resourceVersion = normalized.resourceVersion ?? "2.0";
  if (!Object.hasOwn(normalized, "sampleText")) normalized.sampleText = null;
  normalized.sdfSpread = Number.isInteger(Number(normalized.sdfSpread)) ? Number(normalized.sdfSpread) : 8;
  normalized.size = Number.isFinite(Number(normalized.size)) ? Number(normalized.size) : 12;
  normalized.styleName = typeof normalized.styleName === "string" ? normalized.styleName : "Regular";
  normalized.textureGroupId = normalized.textureGroupId && typeof normalized.textureGroupId === "object"
    ? normalizeReference(normalized.textureGroupId)
    : { name: "Default", path: "texturegroups/Default" };
  normalized.TTFName = typeof normalized.TTFName === "string" ? normalized.TTFName : "";
  normalized.usesSDF = typeof normalized.usesSDF === "boolean" ? normalized.usesSDF : false;
  normalized.resourceType = "GMFont";
  if (normalized.textureGroupId && typeof normalized.textureGroupId === "object") normalized.textureGroupId = normalizeReference(normalized.textureGroupId);
  return orderedObject(normalized, ROOT_KEY_ORDERS.GMFont);
}

function normalizeTimeline(metadata) {
  const normalized = orderedObject(metadata, ROOT_KEY_ORDERS.GMTimeline);
  normalized["$GMTimeline"] = normalized["$GMTimeline"] ?? "";
  normalized["%Name"] = typeof normalized["%Name"] === "string"
    ? normalized["%Name"]
    : String(normalized.name || "");
  normalized.name = typeof normalized.name === "string" && normalized.name
    ? normalized.name
    : normalized["%Name"];
  normalized.parent = normalized.parent && typeof normalized.parent === "object"
    ? normalizeReference(normalized.parent)
    : null;
  normalized.resourceType = "GMTimeline";
  normalized.resourceVersion = "2.0";
  normalized.momentList = (Array.isArray(normalized.momentList) ? normalized.momentList : []).map((source) => {
    const moment = Number.isInteger(Number(source?.moment)) ? Number(source.moment) : 0;
    const event = source?.evnt && typeof source.evnt === "object" ? source.evnt : {};
    const normalizedEvent = orderedObject({
      "$GMEvent": typeof event["$GMEvent"] === "string" ? event["$GMEvent"] : "v1",
      "%Name": typeof event["%Name"] === "string" ? event["%Name"] : "",
      collisionObjectId: event.collisionObjectId ?? null,
      eventNum: moment,
      eventType: Number.isInteger(Number(event.eventType)) ? Number(event.eventType) : 0,
      isDnD: typeof event.isDnD === "boolean" ? event.isDnD : false,
      name: typeof event.name === "string" ? event.name : "",
      resourceType: "GMEvent",
      resourceVersion: "2.0"
    }, SUBOBJECT_KEY_ORDERS.GMEvent);
    return orderedObject({
      "$GMMoment": typeof source?.["$GMMoment"] === "string" ? source["$GMMoment"] : "",
      "%Name": typeof source?.["%Name"] === "string" ? source["%Name"] : "",
      evnt: normalizedEvent,
      moment,
      name: typeof source?.name === "string" ? source.name : "",
      resourceType: "GMMoment",
      resourceVersion: "2.0"
    }, SUBOBJECT_KEY_ORDERS.GMMoment);
  });
  normalized.momentList.sort((a, b) => a.moment - b.moment);
  return orderedObject(normalized, ROOT_KEY_ORDERS.GMTimeline);
}

function normalizeExtensionFunction(source) {
  const cleaned = removeTemporaryKeys(source && typeof source === "object" ? source : {});
  const normalized = { ...cleaned };
  normalized["$GMExtensionFunction"] = "";
  if (!Object.hasOwn(normalized, "%Name")) normalized["%Name"] = "";
  if (!Object.hasOwn(normalized, "argCount")) normalized.argCount = Array.isArray(normalized.args) ? normalized.args.length : 0;
  if (!Object.hasOwn(normalized, "args")) normalized.args = [];
  if (!Object.hasOwn(normalized, "externalName")) normalized.externalName = "";
  if (!Object.hasOwn(normalized, "help")) normalized.help = "";
  if (!Object.hasOwn(normalized, "hidden")) normalized.hidden = false;
  if (!Object.hasOwn(normalized, "name")) normalized.name = "";
  if (!Object.hasOwn(normalized, "returnType")) normalized.returnType = 1;
  return normalized;
}

function normalizeExtensionConstant(source) {
  const cleaned = removeTemporaryKeys(source && typeof source === "object" ? source : {});
  const normalized = { ...cleaned };
  normalized["$GMExtensionConstant"] = "";
  if (!Object.hasOwn(normalized, "%Name")) normalized["%Name"] = "";
  if (!Object.hasOwn(normalized, "hidden")) normalized.hidden = false;
  if (!Object.hasOwn(normalized, "name")) normalized.name = "";
  if (!Object.hasOwn(normalized, "value")) normalized.value = "";
  return normalized;
}

function normalizeExtensionOption(source) {
  const cleaned = removeTemporaryKeys(source && typeof source === "object" ? source : {});
  const optionName = typeof cleaned.name === "string" && cleaned.name
    ? cleaned.name
    : (typeof cleaned["%Name"] === "string" ? cleaned["%Name"] : "");
  const guid = typeof cleaned.guid === "string" && cleaned.guid
    ? cleaned.guid
    : randomUUID();
  return {
    "$GMExtensionOption": "",
    "%Name": optionName,
    defaultValue: typeof cleaned.defaultValue === "string"
      ? cleaned.defaultValue
      : (typeof cleaned.value === "string" ? cleaned.value : ""),
    description: typeof cleaned.description === "string" ? cleaned.description : "",
    displayName: typeof cleaned.displayName === "string" ? cleaned.displayName : "",
    exportToINI: typeof cleaned.exportToINI === "boolean" ? cleaned.exportToINI : false,
    extensionId: cleaned.extensionId ?? null,
    guid,
    hidden: typeof cleaned.hidden === "boolean" ? cleaned.hidden : false,
    listItems: Array.isArray(cleaned.listItems) ? [...cleaned.listItems] : [],
    name: optionName,
    optType: Number.isInteger(cleaned.optType) ? cleaned.optType : 0,
    resourceType: "GMExtensionOption",
    resourceVersion: "2.0"
  };
}

function normalizeExtensionFile(source) {
  const cleaned = removeTemporaryKeys(source && typeof source === "object" ? source : {});
  const normalized = { ...cleaned };
  normalized["$GMExtensionFile"] = "v1";
  if (!Object.hasOwn(normalized, "%Name")) normalized["%Name"] = "";
  if (!Object.hasOwn(normalized, "constants")) normalized.constants = [];
  if (!Object.hasOwn(normalized, "copyToTargets")) normalized.copyToTargets = "-1";
  if (!Object.hasOwn(normalized, "filename")) normalized.filename = "";
  if (!Object.hasOwn(normalized, "final")) normalized.final = "";
  if (!Object.hasOwn(normalized, "functions")) normalized.functions = [];
  if (!Object.hasOwn(normalized, "init")) normalized.init = "";
  if (!Object.hasOwn(normalized, "kind")) normalized.kind = 4;
  if (!Object.hasOwn(normalized, "name")) normalized.name = "";
  if (!Object.hasOwn(normalized, "origname")) normalized.origname = "";
  if (!Object.hasOwn(normalized, "ProxyFiles")) normalized.ProxyFiles = [];
  normalized.ProxyFiles = (Array.isArray(normalized.ProxyFiles) ? normalized.ProxyFiles : []).map((proxy) => {
    const value = proxy && typeof proxy === "object" && !Array.isArray(proxy) ? { ...proxy } : {};
    value["$GMProxyFile"] = "";
    return value;
  });
  if (!Object.hasOwn(normalized, "resourceType")) normalized.resourceType = "GMExtensionFile";
  if (!Object.hasOwn(normalized, "resourceVersion")) normalized.resourceVersion = "2.0";
  if (!Object.hasOwn(normalized, "uncompress")) normalized.uncompress = false;
  if (!Object.hasOwn(normalized, "usesRunnerInterface")) normalized.usesRunnerInterface = false;
  normalized.constants = (Array.isArray(normalized.constants) ? normalized.constants : []).map(normalizeExtensionConstant);
  normalized.functions = (Array.isArray(normalized.functions) ? normalized.functions : []).map(normalizeExtensionFunction);
  return normalized;
}

function normalizeExtension(metadata) {
  const cleaned = removeTemporaryKeys(metadata && typeof metadata === "object" ? metadata : {});
  const normalized = { ...cleaned };
  const name = typeof normalized["%Name"] === "string" && normalized["%Name"]
    ? normalized["%Name"]
    : (typeof normalized.name === "string" ? normalized.name : "");
  const nullableString = (key) => typeof normalized[key] === "string" ? normalized[key] : null;
  const stringValue = (key, fallback = "") => typeof normalized[key] === "string" ? normalized[key] : fallback;
  const aliasedStringValue = (keys, fallback = "") => {
    for (const key of keys) {
      if (typeof normalized[key] === "string") return normalized[key];
    }
    return fallback;
  };
  const stringArray = (key) => Array.isArray(normalized[key])
    ? normalized[key].filter((item) => typeof item === "string")
    : [];
  const booleanValue = (key) => {
    if (typeof normalized[key] === "boolean") return normalized[key];
    if (normalized[key] && typeof normalized[key] === "object" && !Array.isArray(normalized[key])) {
      return normalized[key].enabled === true;
    }
    return false;
  };
  normalized.resourceType = "GMExtension";
  normalized.resourceVersion = "2.0";
  normalized.files = (Array.isArray(normalized.files) ? normalized.files : []).map(normalizeExtensionFile);
  normalized.options = (Array.isArray(normalized.options) ? normalized.options : []).map(normalizeExtensionOption);
  const ordered = {};
  const emittedKeys = new Set();
  const emit = (key, value) => {
    if (!emittedKeys.has(key)) {
      emittedKeys.add(key);
      ordered[key] = clonePlain(value);
    }
  };
  emit("$GMExtension", "v1");
  emit("%Name", name);
  emit("androidactivityinject", nullableString("androidactivityinject"));
  emit("androidclassname", stringValue("androidclassname"));
  emit("androidcodeinjection", aliasedStringValue(["androidcodeinjection", "androidcodeinject"]));
  emit("androidinject", nullableString("androidinject"));
  emit("androidmanifestinject", nullableString("androidmanifestinject"));
  emit("androidPermissions", stringArray("androidPermissions"));
  emit("androidProps", booleanValue("androidProps"));
  emit("androidsourcedir", stringValue("androidsourcedir"));
  emit("author", stringValue("author"));
  emit("classname", stringValue("classname"));
  emit("copyToTargets", typeof normalized.copyToTargets === "string" || typeof normalized.copyToTargets === "number"
    ? normalized.copyToTargets
    : -1);
  emit("description", stringValue("description"));
  emit("exportToGame", typeof normalized.exportToGame === "boolean" ? normalized.exportToGame : true);
  emit("extensionVersion", stringValue("extensionVersion", "0.0.1"));
  emit("files", normalized.files);
  emit("gradleinject", nullableString("gradleinject"));
  emit("hasConvertedCodeInjection", booleanValue("hasConvertedCodeInjection"));
  emit("helpfile", stringValue("helpfile"));
  emit("HTML5CodeInjection", stringValue("HTML5CodeInjection"));
  emit("html5Props", booleanValue("html5Props"));
  emit("IncludedResources", stringArray("IncludedResources"));
  emit("installdir", stringValue("installdir"));
  emit("iosCocoaPodDependencies", stringValue("iosCocoaPodDependencies"));
  emit("iosCocoaPods", stringValue("iosCocoaPods"));
  emit("ioscodeinjection", aliasedStringValue(["ioscodeinjection", "ioscodeinject"]));
  emit("iosdelegatename", stringValue("iosdelegatename"));
  emit("iosplistinject", nullableString("iosplistinject"));
  emit("iosProps", booleanValue("iosProps"));
  emit("iosSystemFrameworkEntries", stringArray("iosSystemFrameworkEntries"));
  emit("iosThirdPartyFrameworkEntries", stringArray("iosThirdPartyFrameworkEntries"));
  emit("license", stringValue("license"));
  emit("maccodeinjection", stringValue("maccodeinjection"));
  emit("maccompilerflags", stringValue("maccompilerflags"));
  emit("maclinkerflags", stringValue("maclinkerflags"));
  emit("macProps", booleanValue("macProps"));
  emit("macsourcedir", stringValue("macsourcedir"));
  emit("name", name);
  emit("options", normalized.options);
  emit("optionsFile", stringValue("optionsFile", "options.json"));
  emit("packageId", stringValue("packageId"));
  emit("parent", normalized.parent && typeof normalized.parent === "object"
    ? clonePlain(normalized.parent)
    : { name: "Extensions", path: "folders/Extensions.yy" });
  emit("productId", stringValue("productId"));
  emit("resourceType", "GMExtension");
  emit("resourceVersion", "2.0");
  emit("sourcedir", stringValue("sourcedir"));
  emit("supportedTargets", typeof normalized.supportedTargets === "string" || typeof normalized.supportedTargets === "number"
    ? normalized.supportedTargets
    : -1);
  emit("tvosclassname", nullableString("tvosclassname"));
  emit("tvosCocoaPodDependencies", stringValue("tvosCocoaPodDependencies"));
  emit("tvosCocoaPods", stringValue("tvosCocoaPods"));
  emit("tvoscodeinjection", aliasedStringValue(["tvoscodeinjection", "tvoscodeinject"]));
  emit("tvosdelegatename", nullableString("tvosdelegatename"));
  emit("tvosmaccompilerflags", aliasedStringValue(["tvosmaccompilerflags", "tvoscompilerflags"]));
  emit("tvosmaclinkerflags", aliasedStringValue(["tvosmaclinkerflags", "tvoslinkerflags"]));
  emit("tvosplistinject", nullableString("tvosplistinject"));
  emit("tvosProps", booleanValue("tvosProps"));
  emit("tvosSystemFrameworkEntries", stringArray("tvosSystemFrameworkEntries"));
  emit("tvosThirdPartyFrameworkEntries", stringArray("tvosThirdPartyFrameworkEntries"));
  return ordered;
}

function particleFiniteNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function particleInteger(value, fallback, minimum = null, maximum = null) {
  const number = Number(value);
  if (!Number.isFinite(number) || !Number.isInteger(number)) return fallback;
  if (minimum !== null && number < minimum) return fallback;
  if (maximum !== null && number > maximum) return fallback;
  return number;
}

function orderedParticleObject(source, keyOrder) {
  const input = source && typeof source === "object" && !Array.isArray(source) ? source : {};
  const ordered = {};
  for (const key of keyOrder) {
    if (Object.hasOwn(input, key)) ordered[key] = clonePlain(input[key]);
  }
  for (const [key, value] of Object.entries(input)) {
    if (!keyOrder.includes(key)) ordered[key] = clonePlain(value);
  }
  return ordered;
}

function normalizeParticleEmitter(metadata, index = 0) {
  const source = metadata && typeof metadata === "object" && !Array.isArray(metadata) ? clonePlain(metadata) : {};
  const normalized = { ...source };
  if (!Object.hasOwn(normalized, "$GMPSEmitter")) normalized["$GMPSEmitter"] = "";
  const emitterName = typeof normalized.name === "string" && normalized.name
    ? normalized.name
    : `Emitter${index + 1}`;
  normalized.name = emitterName;
  normalized["%Name"] = emitterName;

  const floatDefaults = {
    directionIncrease: 0.0, directionMax: 100.0, directionMin: 80.0, directionWiggle: 0.0,
    emitDelayMax: 0.0, emitDelayMin: 0.0, emitIntervalMax: 0.0, emitIntervalMin: 0.0,
    gravityDirection: 270.0, gravityForce: 0.0, headPosition: 0.0,
    lifetimeMax: 80.0, lifetimeMin: 80.0, orientationIncrease: 0.0,
    orientationMax: 0.0, orientationMin: 0.0, orientationWiggle: 0.0,
    regionH: 64.0, regionW: 64.0, regionX: 0.0, regionY: 0.0,
    scaleX: 1.0, scaleY: 1.0, sizeIncrease: 0.0, sizeMax: 1.0,
    sizeMin: 1.0, sizeWiggle: 0.0, speedIncrease: 0.0, speedMax: 5.0,
    speedMin: 5.0, speedWiggle: 0.0
  };
  for (const [key, fallback] of Object.entries(floatDefaults)) {
    normalized[key] = particleFiniteNumber(normalized[key], fallback);
  }

  const integerDefaults = {
    distribution: [0, 0, 2], editorColour: [1090519039, 0, 4294967295],
    emitCount: [1, 0, null], emitDelayUnits: [0, 0, 1], emitIntervalUnits: [0, 0, 1],
    mode: [0, 0, 1], shape: [0, 0, 3], texture: [7, 0, 13],
    spawnOnDeathCount: [1, 0, null], spawnOnUpdateCount: [1, 0, null],
    endColour: [4294967295, 0, 4294967295], midColour: [4294967295, 0, 4294967295],
    startColour: [4294967295, 0, 4294967295]
  };
  for (const [key, [fallback, minimum, maximum]] of Object.entries(integerDefaults)) {
    normalized[key] = particleInteger(normalized[key], fallback, minimum, maximum);
  }

  const booleanDefaults = {
    additiveBlend: false, editorDrawShape: true, enabled: true, locked: false,
    orientationRelative: false, spriteAnimate: false, spriteRandom: false,
    spriteStretch: true
  };
  for (const [key, fallback] of Object.entries(booleanDefaults)) {
    normalized[key] = typeof normalized[key] === "boolean" ? normalized[key] : fallback;
  }

  if (!Object.hasOwn(normalized, "GMPresetName")) normalized.GMPresetName = null;
  if (!Object.hasOwn(normalized, "linkedEmitter")) normalized.linkedEmitter = null;
  if (!Object.hasOwn(normalized, "spawnOnDeathGMPreset")) normalized.spawnOnDeathGMPreset = "";
  if (!Object.hasOwn(normalized, "spawnOnUpdateGMPreset")) normalized.spawnOnUpdateGMPreset = "";
  if (!Object.hasOwn(normalized, "spriteId")) normalized.spriteId = null;
  if (normalized.spriteId !== null) {
    if (typeof normalized.spriteId === "object") {
      normalized.spriteId = normalizeReference(normalized.spriteId);
    } else {
      normalized.spriteId = null;
    }
  }
  normalized.resourceType = "GMPSEmitter";
  normalized.resourceVersion = "2.0";
  return orderedParticleObject(normalized, SUBOBJECT_KEY_ORDERS.GMPSEmitter);
}

function normalizeParticleSystem(metadata) {
  const source = metadata && typeof metadata === "object" && !Array.isArray(metadata) ? clonePlain(metadata) : {};
  const normalized = { ...source };
  if (!Object.hasOwn(normalized, "$GMParticleSystem")) normalized["$GMParticleSystem"] = "";
  const systemName = typeof normalized.name === "string" && normalized.name
    ? normalized.name
    : String(normalized["%Name"] || "");
  normalized.name = systemName;
  normalized["%Name"] = systemName;

  const numberDefaults = {
    backdropHeight: 768, backdropImageOpacity: 0.5, backdropWidth: 1366,
    backdropXOffset: 0.0, backdropYOffset: 0.0, xorigin: 0, yorigin: 0
  };
  for (const [key, fallback] of Object.entries(numberDefaults)) {
    normalized[key] = particleFiniteNumber(normalized[key], fallback);
  }
  if (!Object.hasOwn(normalized, "backdropImagePath")) normalized.backdropImagePath = "";
  normalized.drawOrder = particleInteger(normalized.drawOrder, 0, 0, 1);
  normalized.emitters = (Array.isArray(normalized.emitters) ? normalized.emitters : [])
    .map((emitter, index) => normalizeParticleEmitter(emitter, index));
  normalized.parent = normalized.parent && typeof normalized.parent === "object"
    ? normalizeReference(normalized.parent)
    : null;
  normalized.resourceType = "GMParticleSystem";
  normalized.resourceVersion = "2.0";
  normalized.showBackdrop = typeof normalized.showBackdrop === "boolean" ? normalized.showBackdrop : true;
  normalized.showBackdropImage = typeof normalized.showBackdropImage === "boolean" ? normalized.showBackdropImage : false;
  return orderedParticleObject(normalized, ROOT_KEY_ORDERS.GMParticleSystem);
}

export function normalizeGmYy(resourceType, metadata, { template = false } = {}) {
  // A complete document has already been validated by its editor. Applying
  // creation defaults to it can discard opaque fields, glyph maps or key order.
  if (!template && resourceType !== "GMSequence" && metadata?.resourceType === resourceType &&
      metadata.resourceVersion && Object.hasOwn(metadata, "$" + resourceType) && Object.hasOwn(metadata, "%Name")) {
    return structuredClone(metadata);
  }
  if (resourceType === "GMParticleSystem") return normalizeParticleSystem(metadata);
  if (resourceType === "GMPSEmitter") return normalizeParticleEmitter(metadata);
  if (resourceType === "GMSequence") {
    const sequence = clonePlain(metadata && typeof metadata === "object" ? metadata : {});
    if (sequence["$GMSequence"] && sequence["$GMSequence"] !== "v1") return sequence;
    sequence["$GMSequence"] = "v1";
    if (typeof sequence.name === "string") sequence["%Name"] = sequence.name;
    else if (typeof sequence["%Name"] === "string") sequence.name = sequence["%Name"];
    sequence.resourceType = "GMSequence";
    sequence.resourceVersion = sequence.resourceVersion ?? "2.0";
    if (sequence.resourceVersion === "2.0" && Array.isArray(sequence.tracks)) {
      sequence.tracks = sequence.tracks.map(track => normalizeSequenceTrack(track));
    }
    return sequence;
  }
  const cleaned = removeTemporaryKeys(metadata && typeof metadata === "object" ? metadata : {});
  if (resourceType === "GMTimeline") return normalizeTimeline(cleaned);
  if (resourceType === "GMAnimCurve") return normalizeAnimCurve(cleaned);
  if (resourceType === "GMPath") return normalizePath(cleaned);
  if (resourceType === "GMRoom") return normalizeRoomObject(cleaned);
  if (resourceType === "GMTileSet") return normalizeTileSet(cleaned);
  if (resourceType === "GMFont") return normalizeFont(cleaned);
  if (resourceType === "GMExtension") return normalizeExtension(cleaned);

  const typeKey = typeof cleaned.resourceType === "string" ? cleaned.resourceType : resourceType;
  const rootOrder = ROOT_KEY_ORDERS[typeKey];
  if (rootOrder) return orderedObject(cleaned, rootOrder);
  return cleaned;
}

export function inferGmResourceType(metadata) {
  if (typeof metadata?.resourceType === "string" && metadata.resourceType === "GMSequence") return "GMSequence";
  if (Object.hasOwn(metadata || {}, "$GMSequence")) return "GMSequence";
  if (typeof metadata?.resourceType === "string") return metadata.resourceType;
  if (Object.hasOwn(metadata || {}, "$GMParticleSystem")) return "GMParticleSystem";
  if (Object.hasOwn(metadata || {}, "$GMPSEmitter")) return "GMPSEmitter";
  if (Object.hasOwn(metadata || {}, "$GMTimeline")) return "GMTimeline";
  if (Object.hasOwn(metadata || {}, "$GMAnimCurve")) return "GMAnimCurve";
  if (Object.hasOwn(metadata || {}, "$GMPath")) return "GMPath";
  if (Object.hasOwn(metadata || {}, "$GMRoom")) return "GMRoom";
  if (Object.hasOwn(metadata || {}, "$GMTileSet")) return "GMTileSet";
  if (Object.hasOwn(metadata || {}, "$GMFont")) return "GMFont";
  return "";
}

export function serializeGmYy(metadata) {
  const resourceType = inferGmResourceType(metadata);
  const normalized = normalizeGmYy(resourceType, metadata);
  return serializeNormalized(resourceType, normalized);
}

function serializeNormalized(resourceType, normalized) {
  const serialized = JSON.stringify(normalized, (key, value) => {
    if (resourceType === "GMExtension" && (key === "copyToTargets" || key === "supportedTargets")) {
      if ((typeof value === "number" && !Number.isSafeInteger(value)) || !/^-?\d+$/.test(String(value))) {
        throw new Error("Invalid GameMaker target mask");
      }
      const digits = BigInt(value).toString();
      return typeof JSON.rawJSON === "function" ? JSON.rawJSON(digits) : digits;
    }
    if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Invalid numeric field " + key);
    return value;
  }, 2);
  if (resourceType === "GMExtension" && typeof JSON.rawJSON !== "function") {
    return serialized.replace(/^(\s*"(?:copyToTargets|supportedTargets)": )"(-?\d+)"(,?)$/gm, "$1$2$3") + "\n";
  }
  return `${serialized}\n`;
}

// Match actual JSON properties at the start of a pretty-printed line.
// Existing opaque fields are preserved even if they share an editor key.
// vport and vview are valid GM room view fields.
const editorField = /^ *"(_{0,2}uid|expanded|isSelected|selected|folderId|folderPath|spriteName|folder|assetName|resourceName|canvasMeta|hiddenTracks|editableMesh)":/gm;
function checkEditorFields(yyPath, text) {
  if (/\.yyp$/i.test(String(yyPath || ""))) return;
  const matches = Array.from(text.matchAll(editorField), match => match[1]);
  if (!matches.length) return;
  const previous = new Map();
  if (fs.existsSync(yyPath)) {
    const source = parseGmJson(fs.readFileSync(yyPath, "utf8"));
    for (const [, key] of JSON.stringify(source, null, 2).matchAll(editorField)) {
      previous.set(key, (previous.get(key) || 0) + 1);
    }
  }
  for (const key of matches) {
    if (!previous.get(key)) {
      throw Object.assign(new Error("편집기 전용 필드는 저장할 수 없습니다. " + key), { status: 400 });
    }
    previous.set(key, previous.get(key) - 1);
  }
}

// Limit the stricter checks to the current operation, including nested async CRUD
// handlers. Ordinary editor requests and opaque documents keep their own rules.
const writeCheck = new AsyncLocalStorage();
export function withGmWriteCheck(check, action) {
  return writeCheck.run(check, action);
}

export function checkGmYyWrite(yyPath, document) {
  const check = writeCheck.getStore();
  if (check) check(yyPath, typeof document === "string" ? parseGmJson(document) : document);
}

// Preserve the exact text of scalar or array patches and legacy GM templates.
export function writeGmYyText(yyPath, text) {
  checkGmYyWrite(yyPath, text);
  writeTextAtomicSync(yyPath, text);
}

export function writeGmYy(yyPath, metadata) {
  const resourceType = inferGmResourceType(metadata);
  // Older files may lack %Name or the $Type marker. These editors patch the
  // parsed original. Creation templates would drop opaque fields on save.
  const existing = ["GMAnimCurve", "GMPath", "GMFont", "GMSound"].includes(resourceType)
    && fs.existsSync(yyPath);
  const normalized = existing ? metadata : normalizeGmYy(resourceType, metadata);
  const text = serializeNormalized(resourceType, normalized);
  checkEditorFields(yyPath, text);
  checkGmYyWrite(yyPath, normalized);
  writeTextAtomicSync(yyPath, text);
  return normalized;
}
