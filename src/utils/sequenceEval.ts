import { unpackColour } from "../../project/sequenceKeyframes.js";

export type SequenceEvalValues = {
  positionX: number;
  positionY: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  originX: number;
  originY: number;
  imageIndex: number | null;
  imageSpeed: number;
  colour: { r: number; g: number; b: number; a: number };
};

type AnyRecord = Record<string, any>;

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const finite = (value: unknown, fallback = 0) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
};

// Edited tracks and point arrays get new references. Never sort source data.
const keyCache = new WeakMap<AnyRecord, AnyRecord[]>();
const pointCache = new WeakMap<AnyRecord[], AnyRecord[]>();

function sortedPoints(points: AnyRecord[]): AnyRecord[] {
  const cached = pointCache.get(points);
  if (cached) return cached;
  const ordered = points.slice().sort((a, b) => finite(a.x) - finite(b.x));
  pointCache.set(points, ordered);
  pointCache.set(ordered, ordered);
  return ordered;
}

function sortedKeys(track: AnyRecord): AnyRecord[] {
  const cached = keyCache.get(track);
  if (cached) return cached;
  const ordered = getKeyframes(track).slice().sort((a, b) => finite(a.Key) - finite(b.Key));
  keyCache.set(track, ordered);
  return ordered;
}

function upperBound(keys: AnyRecord[], frame: number) {
  let lo = 0, hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (finite(keys[mid].Key) <= frame) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// The inline editor samples every visible pixel. Locate a segment in O(log n).
function segmentAt(points: AnyRecord[], t: number) {
  let lo = 0, hi = points.length - 2;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (t > finite(points[mid + 1].x)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function cubicBezierY(sorted: AnyRecord[], t: number): number {
  const segmentIndex = segmentAt(sorted, t);
  const p0Point = sorted[segmentIndex];
  const p1Point = sorted[segmentIndex + 1];
  const p0x = finite(p0Point.x);
  const p1x = finite(p1Point.x);
  const p0y = finite(p0Point.y), p1y = finite(p1Point.y);
  if (t <= p0x) return p0y;
  if (t >= p1x) return p1y;
  const c1x = p0x + finite(p0Point.th1), c1y = p0y + finite(p0Point.tv1);
  const c2x = p1x + finite(p1Point.th0), c2y = p1y + finite(p1Point.tv0);
  let low = 0;
  let high = 1;
  for (let iteration = 0; iteration < 16; iteration += 1) {
    const u = (low + high) / 2;
    const inverseU = 1 - u;
    const x = inverseU * inverseU * (inverseU * p0x + 3 * u * c1x)
      + u * u * (3 * inverseU * c2x + u * p1x);
    if (x === t) { low = high = u; break; }
    if (x < t) low = u;
    else high = u;
  }
  const u = (low + high) / 2;
  const inverseU = 1 - u;
  return inverseU * inverseU * (inverseU * p0y + 3 * u * c1y)
    + u * u * (3 * inverseU * c2y + u * p1y);
}

export function evaluateBezierCurve(points: AnyRecord[], t: number): number {
  if (!Array.isArray(points)) return 0;
  const sorted = sortedPoints(points);
  if (!sorted.length) return 0;
  if (sorted.length === 1) return finite(sorted[0].y);
  const firstX = finite(sorted[0].x);
  const lastX = finite(sorted[sorted.length - 1].x);
  if (lastX <= firstX) return finite(sorted[0].y);
  if (t <= firstX) return finite(sorted[0].y);
  if (t >= lastX) return finite(sorted[sorted.length - 1].y);
  return cubicBezierY(sorted, t);
}

function linearCurve(points: AnyRecord[], t: number): number {
  if (!points.length) return 0;
  const sorted = sortedPoints(points);
  if (t <= finite(sorted[0].x)) return finite(sorted[0].y);
  if (t >= finite(sorted[sorted.length - 1].x)) return finite(sorted[sorted.length - 1].y);
  const index = segmentAt(sorted, t);
  const left = sorted[index], right = sorted[index + 1];
  const span = finite(right.x) - finite(left.x);
  const amount = span === 0 ? 0 : (t - finite(left.x)) / span;
  return finite(left.y) + (finite(right.y) - finite(left.y)) * amount;
}

function smoothCurve(points: AnyRecord[], t: number): number {
  if (!points.length) return 0;
  const sorted = sortedPoints(points);
  if (t <= finite(sorted[0].x)) return finite(sorted[0].y);
  if (t >= finite(sorted[sorted.length - 1].x)) return finite(sorted[sorted.length - 1].y);
  const index = segmentAt(sorted, t);
  const p0 = sorted[Math.max(0, index - 1)];
  const p1 = sorted[index];
  const p2 = sorted[index + 1];
  const p3 = sorted[Math.min(sorted.length - 1, index + 2)];
  const span = finite(p2.x) - finite(p1.x);
  const amount = span === 0 ? 0 : clamp01((t - finite(p1.x)) / span);
  const a = 0.5 * ((2 * finite(p1.y)) + (-finite(p0.y) + finite(p2.y)) * amount
    + (2 * finite(p0.y) - 5 * finite(p1.y) + 4 * finite(p2.y) - finite(p3.y)) * amount * amount
    + (-finite(p0.y) + 3 * finite(p1.y) - 3 * finite(p2.y) + finite(p3.y)) * amount * amount * amount);
  return a;
}

export function hasEmbeddedCurve(ch: any): boolean {
  const curve = ch?.EmbeddedAnimCurve;
  return curve != null && typeof curve === "object" && Array.isArray(curve.channels);
}

export function keyHasEmbeddedCurve(key: AnyRecord): boolean {
  for (const i in key?.Channels) {
    if (hasEmbeddedCurve(key.Channels[i])) return true;
  }
  return false;
}

function getCurveChannel(curve: AnyRecord, channelIndex: number): AnyRecord | null {
  if (Array.isArray(curve.channels)) return curve.channels[channelIndex] || curve.channels[0] || null;
  const channels = curve.channels;
  if (channels && typeof channels === "object") {
    return channels[String(channelIndex)] || channels["0"] || null;
  }
  return curve;
}

export function evaluateCurve(curve: AnyRecord, channelIndex: number, t: number): number {
  const channel = getCurveChannel(curve, channelIndex) || {};
  const functionType = finite(channel.function ?? curve.function, 0);
  const points = Array.isArray(channel.points) ? channel.points : [];
  if (!points.length) return 0;
  const normalizedX = clamp01(t);
  if (functionType === 1) return smoothCurve(points, normalizedX);
  if (functionType === 2) return evaluateBezierCurve(points, normalizedX);
  return linearCurve(points, normalizedX);
}

export function extractChannelValue(channel: any): number {
  if (typeof channel === "number") return channel;
  if (channel && typeof channel === "object") {
    for (const key of ["RealValue", "Value", "value", "Y", "y"]) {
      if (Object.hasOwn(channel, key)) return finite(channel[key]);
    }
  }
  return finite(channel);
}

function getKeyframes(track: AnyRecord): AnyRecord[] {
  const keyframes = track?.keyframes?.Keyframes
    ?? track?.Keyframes
    ?? track?.keyframes?.keyframes
    ?? [];
  return Array.isArray(keyframes) ? keyframes : [];
}

export function evaluateRealTrack(track: AnyRecord | null | undefined, frame: number, channelIndex = 0): number {
  if (!track) return 0;
  const keyframes = sortedKeys(track);
  if (!keyframes.length) return finite(track.builtinName, -1) === 15 ? 1 : 0;
  const index = upperBound(keyframes, frame);
  const previous = keyframes[Math.max(0, index - 1)];
  const channel = previous.Channels?.[channelIndex];
  if (hasEmbeddedCurve(channel)) {
    const activeEmbedded = channel.EmbeddedAnimCurve;
    const key = finite(previous.Key);
    const length = Math.max(1e-6, finite(previous.Length, 1));
    const t = clamp01((frame - key) / length);
    return evaluateCurve(activeEmbedded, channelIndex, t);
  }

  const getValue = (keyframe: AnyRecord) => {
    const channel = keyframe?.Channels?.[String(channelIndex)]
      ?? keyframe?.Channels?.[channelIndex]
      ?? keyframe?.channels?.[String(channelIndex)]
      ?? keyframe?.channels?.[channelIndex];
    return extractChannelValue(channel);
  };
  if (index <= 0) return getValue(previous);
  const next = keyframes[index];
  if (!next) return getValue(previous);
  const interpolation = finite(track.interpolation, 1);
  if (interpolation === 0) return getValue(previous);
  const start = finite(previous.Key);
  const end = finite(next.Key);
  const amount = end <= start ? 0 : clamp01((frame - start) / (end - start));
  return getValue(previous) + (getValue(next) - getValue(previous)) * amount;
}

export function evaluateColourTrack(track: AnyRecord | null | undefined, frame: number) {
  if (!track) return { r: 255, g: 255, b: 255, a: 255 };
  const keyframes = sortedKeys(track);
  if (!keyframes.length) return { r: 255, g: 255, b: 255, a: 255 };
  const index = upperBound(keyframes, frame);
  const previous = keyframes[Math.max(0, index - 1)];
  const next = keyframes[index];
  const rgba = (keyframe: AnyRecord) => {
    const channels = keyframe.Channels;
    if (channels?.[0]?.Colour != null) return unpackColour(Number(channels[0].Colour));
    return {
      r: extractChannelValue(channels?.[0]),
      g: extractChannelValue(channels?.[1]),
      b: extractChannelValue(channels?.[2]),
      a: channels?.[3] == null ? 255 : extractChannelValue(channels[3])
    };
  };
  if (!next || !index || track.interpolation === 0) return rgba(previous);
  const start = finite(previous.Key);
  const end = finite(next.Key);
  const amount = end <= start ? 0 : clamp01((frame - start) / (end - start));
  const from = rgba(previous);
  const to = rgba(next);
  return {
    r: Math.round(from.r + (to.r - from.r) * amount),
    g: Math.round(from.g + (to.g - from.g) * amount),
    b: Math.round(from.b + (to.b - from.b) * amount),
    a: Math.round(from.a + (to.a - from.a) * amount)
  };
}

const builtinMap: Record<number, string> = {
  8: "rotation", 10: "blend_multiply", 14: "position", 15: "scale",
  16: "origin", 17: "image_speed", 18: "image_index"
};
const subtrackCache = new WeakMap<AnyRecord, Map<string, AnyRecord>>();
function subtracksFor(track: AnyRecord) {
  let result = subtrackCache.get(track);
  if (!result) {
    result = new Map();
    for (const child of track.tracks ?? []) {
      if (!["GMRealTrack", "GMColourTrack"].includes(child.resourceType)) continue;
      const name = String(child.name ?? child["%Name"] ?? "").toLowerCase();
      const builtin = builtinMap[child.builtinName];
      if (!result.has(name)) result.set(name, child);
      if (builtin && !result.has(builtin)) result.set(builtin, child);
    }
    subtrackCache.set(track, result);
  }
  return result;
}

export function findSubTrack(track: AnyRecord, names: string[]): AnyRecord | null {
  const children = subtracksFor(track);
  for (const name of names) {
    const child = children.get(name.toLowerCase());
    if (child) return child;
  }
  return null;
}

export function evaluateGraphicTrack(track: AnyRecord, frame: number, elapsedFrames: number): SequenceEvalValues {
  const children = subtracksFor(track);
  const position = children.get("position");
  const scale = children.get("scale");
  const rotation = children.get("rotation");
  const origin = children.get("origin");
  const imageIndex = children.get("image_index");
  const imageSpeed = children.get("image_speed");
  const colour = children.get("blend_multiply");
  return {
    positionX: evaluateRealTrack(position, frame, 0),
    positionY: evaluateRealTrack(position, frame, 1),
    scaleX: scale ? evaluateRealTrack(scale, frame, 0) : 1,
    scaleY: scale ? evaluateRealTrack(scale, frame, 1) : 1,
    rotation: evaluateRealTrack(rotation, frame, 0),
    originX: evaluateRealTrack(origin, frame, 0),
    originY: evaluateRealTrack(origin, frame, 1),
    imageIndex: imageIndex && getKeyframes(imageIndex).length ? evaluateRealTrack(imageIndex, frame, 0) : null,
    imageSpeed: imageSpeed && getKeyframes(imageSpeed).length ? evaluateRealTrack(imageSpeed, frame, 0) : 1,
    colour: evaluateColourTrack(colour, frame)
  };
}

export function getGraphicClipKeyframes(track: AnyRecord): AnyRecord[] {
  return getKeyframes(track);
}

export function getGraphicSpriteName(track: AnyRecord, keyframe: AnyRecord): string | null {
  const channel = keyframe?.Channels?.["0"] ?? keyframe?.Channels?.[0]
    ?? keyframe?.channels?.["0"] ?? keyframe?.channels?.[0];
  const id = channel?.Id ?? channel?.id ?? channel?.assetId ?? channel;
  const name = id?.name ?? id?.["%Name"];
  return typeof name === "string" && name ? name : null;
}

export function evaluateActiveGraphicTracks(sequence: AnyRecord, frame: number) {
  const tracks = Array.isArray(sequence?.tracks) ? sequence.tracks : [];
  const entries = [];
  for (let trackIndex = 0; trackIndex < tracks.length; trackIndex++) {
    const track = tracks[trackIndex];
    if (track?.resourceType !== "GMGraphicTrack" && track?.["$GMGraphicTrack"] === undefined) continue;
    let values;
    for (const clip of getGraphicClipKeyframes(track)) {
      const key = finite(clip.Key);
      if (clip.Disabled || frame < key || frame >= key + finite(clip.Length, 0)) continue;
      values ??= evaluateGraphicTrack(track, frame, frame);
      entries.push({ track, trackIndex, clip, spriteName: getGraphicSpriteName(track, clip), values });
    }
  }
  return entries;
}
