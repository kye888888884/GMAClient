import { assetChannel, assetKeyframe, keyframeStore, normalizeSequenceKey, realKeyframe, sequenceKey } from "./sequenceKeyframes.js";

const defaultColour = 4284500210;

// Sequence1.yy field order. Containers have no keyframe store. Sprite timelines
// have spriteId instead of a display name (see GMSprite.sequence).
export function sequenceTrack(resourceType, name, builtinName, keyframes, tracks = [], trackColour = defaultColour) {
  const frames = resourceType === "GMSpriteFramesTrack";
  return {
    [`$${resourceType}`]: "",
    ...(!frames && { "%Name": name }),
    builtinName,
    events: [],
    inheritsTrackColour: true,
    interpolation: resourceType === "GMRealTrack" && name === "image_index" ? 0 : 1,
    isCreationTrack: false,
    ...(keyframes && { keyframes }),
    modifiers: [],
    name,
    resourceType,
    resourceVersion: "2.0",
    ...(frames && { spriteId: null }),
    trackColour,
    tracks,
    traits: resourceType === "GMClipMask_Mask" || resourceType === "GMClipMask_Subject" ? 1 : 0
  };
}

export function buildAssetTrack(assetType, name, length, keys, colour = defaultColour) {
  const sprite = assetType === "sprite";
  const type = sprite ? "AssetSpriteKeyframe" : "AssetInstanceKeyframe";
  const ref = { name, path: `${assetType}s/${name}/${name}.yy` };
  const real = (prop, builtinName, values) => sequenceTrack("GMRealTrack", prop, builtinName,
    keyframeStore("RealKeyframe", values), [], colour);
  const children = [
    sequenceTrack("GMColourTrack", "blend_multiply", 10, keyframeStore("ColourKeyframe", keys.blend_multiply), [], colour),
    ...(sprite ? [real("image_index", 18), real("image_speed", 17)] : []),
    real("origin", 16, [realKeyframe(0, [0, 0], true)]),
    real("position", 14, keys.position),
    real("rotation", 8, keys.rotation),
    real("scale", 15, keys.scale)
  ];
  return sequenceTrack(sprite ? "GMGraphicTrack" : "GMInstanceTrack", name, 0,
    keyframeStore(type, [assetKeyframe(type, ref, length)]), children, colour);
}

export function buildSpriteTrack(name, length) {
  return buildAssetTrack("sprite", name, Number.isFinite(Number(length)) ? Number(length) : 60, {
    position: [realKeyframe(0, [0, 0], true)],
    rotation: [realKeyframe(0, [0], true)],
    scale: [realKeyframe(0, [1, 1], true)]
  });
}

const trackTypes = new Map([
  ["GMGraphicTrack", "AssetSpriteKeyframe"], ["GMInstanceTrack", "AssetInstanceKeyframe"],
  ["GMAudioTrack", "AudioKeyframe"], ["GMRealTrack", "RealKeyframe"], ["GMColourTrack", "ColourKeyframe"],
  ["GMGroupTrack", null], ["GMClipMaskTrack", null], ["GMClipMask_Mask", null], ["GMClipMask_Subject", null]
]);

function repairKey(key, type) {
  const complete = key.id && key["$Keyframe<" + type + ">"] !== undefined && key.resourceType && key.resourceVersion;
  if (type === "RealKeyframe" || type === "ColourKeyframe") {
    return complete ? key : normalizeSequenceKey(key, type === "ColourKeyframe");
  }
  const channel = key.Channels?.[0];
  if (!channel?.Id || (channel.resourceType && channel.resourceType !== type)) return key;
  if (complete && channel["$" + type] !== undefined && channel.resourceType && channel.resourceVersion &&
      !Object.hasOwn(channel, "id")) return key;

  // Old editor snapshots put the clip UUID on the channel. Keep the asset Id
  // and all frame flags, including IsCreationKey, independent of track defaults.
  const { id, ...fields } = channel;
  const data = { ...assetChannel(type, channel.Id), ...fields };
  const channels = { ...key.Channels, 0: data };
  return sequenceKey(type, key.Key, channels, false, { ...key, id: key.id || id });
}

// Only work on the serializer's private copy. Unknown types and future schema
// versions are opaque, including any children they own.
export function normalizeSequenceTrack(track, parentColour) {
  const type = track?.resourceType;
  if (!trackTypes.has(type) || (track.resourceVersion && track.resourceVersion !== "2.0") ||
      (track[`$${type}`] != null && track[`$${type}`] !== "")) return track;
  let kind = trackTypes.get(type);
  const store = track.keyframes;
  if (type === "GMAudioTrack" && store?.resourceType === "KeyframeStore<AssetSoundKeyframe>") {
    kind = "AssetSoundKeyframe";
  }
  if (kind && store?.resourceType && store.resourceType !== `KeyframeStore<${kind}>`) return track;
  if (track.tracks != null && !Array.isArray(track.tracks)) throw Error("시퀀스 하위 트랙 형식이 올바르지 않습니다.");
  if (Object.hasOwn(track, "inherits") && (!Array.isArray(track.inherits) || track.inherits.length)) {
    throw Error("비어 있지 않은 inherits 데이터를 무손실 변환할 수 없습니다.");
  }
  const colour = track.trackColour ?? parentColour ?? defaultColour;
  const children = (track.tracks ?? []).map(child => normalizeSequenceTrack(child, colour));
  const defaults = sequenceTrack(type, track.name ?? track["%Name"], track.builtinName, store, children, colour);
  const legacy = Object.hasOwn(track, "id") || Object.hasOwn(track, "inherits") ||
    Object.keys(defaults).some(field => !Object.hasOwn(track, field));
  const result = legacy ? { ...defaults, ...track } : track;
  delete result.inherits;
  delete result.id;
  result.tracks = children;
  if (kind && Array.isArray(store?.Keyframes)) {
    if (!store.resourceVersion || !store.resourceType || store["$KeyframeStore<" + kind + ">"] === undefined) {
      result.keyframes = { ...keyframeStore(kind), ...store };
    }
    result.keyframes.Keyframes = store.Keyframes.map(key => repairKey(key, kind));
  }
  return result;
}
