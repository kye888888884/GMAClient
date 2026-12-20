export function createRoomLayer(resourceType, name) {
  const common = {
    "%Name": name,
    name,
    depth: 0,
    effectEnabled: true,
    effectType: null,
    gridX: 32,
    gridY: 32,
    hierarchyFrozen: false,
    inheritLayerDepth: false,
    inheritLayerSettings: false,
    inheritSubLayers: true,
    inheritVisibility: true,
    layers: [],
    properties: [],
    resourceType,
    resourceVersion: "2.0",
    userdefinedDepth: false,
    visible: true
  };

  if (resourceType === "GMRInstanceLayer") {
    const layer = { "$GMRInstanceLayer": "", ...common, instances: [], gridX: 32, gridY: 32 };
    return Object.fromEntries(Object.keys(layer).sort().map(key => [key, layer[key]]));
  }
  if (resourceType === "GMRBackgroundLayer") {
    return {
      "$GMRBackgroundLayer": "",
      ...common,
      animationFPS: 15,
      animationSpeedType: 0,
      colour: 4278190080,
      hspeed: 0,
      htiled: false,
      spriteId: null,
      stretch: false,
      userdefinedAnimFPS: false,
      vspeed: 0,
      vtiled: false,
      x: 0,
      y: 0
    };
  }
  if (resourceType === "GMRTileLayer") {
    return {
      "$GMRTileLayer": "",
      ...common,
      tilesetId: null,
      x: 0,
      y: 0,
      tiles: {
        SerialiseHeight: 0,
        SerialiseWidth: 0,
        TileSerialiseData: []
      }
    };
  }
  if (["GMRAssetLayer", "GMRPathLayer", "GMREffectLayer"].includes(resourceType)) {
    const { properties, resourceType: type, resourceVersion, userdefinedDepth, visible, ...beforeName } = common;
    const { "%Name": label, name: layerName, ...fields } = beforeName;
    return {
      ["$" + type]: "", "%Name": label,
      ...(type === "GMRAssetLayer" ? { assets: [] } : {}),
      ...(type === "GMRPathLayer" ? { colour: 4278190335 } : {}),
      ...fields, name: layerName, ...(type === "GMRPathLayer" ? { pathId: null } : {}),
      properties, resourceType: type, resourceVersion, userdefinedDepth, visible
    };
  }
  return null;
}

export function createGraphic(name, palette, x, y) {
  const seq = palette.type === "sequences";
  const resourceType = seq ? "GMRSequenceGraphic" : "GMRSpriteGraphic";
  return {
    ["$" + resourceType]: "v1", "%Name": name, animationSpeed: 1, colour: 0xffffffff,
    frozen: false, headPosition: 0, ignore: false, inheritedItemId: null, inheritItemSettings: false,
    name, resourceType, resourceVersion: "2.0", rotation: 0, scaleX: 1, scaleY: 1,
    [seq ? "sequenceId" : "spriteId"]: {
      name: palette.name, path: [palette.type, palette.name, palette.name + ".yy"].join("/")
    }, x, y
  };
}

