import { findProjectYyp } from "./projectPath.js";
import { cachePath } from "./projectCache.js";
import { pruneBackups } from "./backupManager.js";
import { rmWithRetrySync, writeTextAtomicSync } from "./atomicFs.js";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFile, spawn } from "node:child_process";
import { killProcessTree } from "./processKill.js";
import { promisify } from "node:util";
import crypto from "node:crypto";
import { buildAssetTrack } from "./sequenceTracks.js";
import { keyframeStore, realKeyframe, colourKeyframe, normalizeSequenceKey, realChannel } from "./sequenceKeyframes.js";
import { parseGmJson, writeGmYy, writeGmYyText, stripTrailingCommas as stripGmTrailingCommas } from "./gmYySchema.js";

const execFileAsync = promisify(execFile);

export function findJsonArrayBounds(text, keyPattern, fromIndex = 0) {
  const source = String(text || "");
  const keyRegex = typeof keyPattern === "string"
    ? new RegExp(`"${keyPattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"\\s*:\\s*\\[`)
    : keyPattern;
  keyRegex.lastIndex = fromIndex;
  const match = keyRegex.exec(source);
  if (!match) return null;
  const openIndex = source.indexOf("[", match.index);
  if (openIndex < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = openIndex; index < source.length; index += 1) {
    const char = source[index];
    if (inString) {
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
    } else if (char === "[") {
      depth += 1;
    } else if (char === "]") {
      depth -= 1;
      if (depth === 0) return { openIndex, closeIndex: index };
    }
  }
  return null;
}

export function insertJsonArrayItem(text, keyPattern, itemJson, duplicatePatterns = [], fromIndex = 0) {
    const bounds = findJsonArrayBounds(text, keyPattern, fromIndex);
    if (!bounds) throw new Error(`Could not safely locate the "${keyPattern}" array`);
    const arraySlice = text.slice(bounds.openIndex + 1, bounds.closeIndex);
    if (duplicatePatterns.some((pattern) => pattern.test(arraySlice))) return text;

    const closeLineStart = text.lastIndexOf("\n", bounds.closeIndex) + 1;
    const closeIndent = text.slice(closeLineStart, bounds.closeIndex).match(/^\s*/)?.[0] || "";
    const existingEntry = arraySlice.match(/\n([ \t]*)\{/);
    const entryIndent = existingEntry?.[1] || `${closeIndent}  `;
    const prefix = text.slice(0, bounds.closeIndex);
    const suffix = text.slice(bounds.closeIndex);
    if (arraySlice.trim().length) {
      const trimmedArraySlice = arraySlice.trimEnd();
      if (!trimmedArraySlice.endsWith(",") && !trimmedArraySlice.endsWith("[") && !/\[\s*$/.test(trimmedArraySlice)) {
        const commaPrefix = prefix.trimEnd();
        return `${commaPrefix},\n${entryIndent}${itemJson}\n${closeIndent}${suffix}`;
      }
      if (/\n[ \t]*$/.test(prefix)) {
        return `${prefix}${entryIndent}${itemJson}\n${closeIndent}${suffix}`;
      }
      return `${prefix}\n${entryIndent}${itemJson}\n${closeIndent}${suffix}`;
    }
    return `${prefix}\n${entryIndent}${itemJson}\n${closeIndent}${suffix}`;
}

function stripTrailingCommas(text) {
    return stripGmTrailingCommas(text);
}

function findBalancedObjectBounds(text, fromIndex = 0) {
    const source = String(text || "");
    let start = -1;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = Math.max(0, fromIndex); index < source.length; index += 1) {
      const char = source[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === "\"") inString = false;
        continue;
      }
      if (char === "\"") {
        inString = true;
      } else if (char === "{") {
        if (depth === 0) start = index;
        depth += 1;
      } else if (char === "}") {
        depth -= 1;
        if (depth === 0 && start >= 0) return { openIndex: start, closeIndex: index };
      }
    }
    return null;
}

function findInstanceObjectBounds(text, name) {
    const source = String(text || "");
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const namePattern = new RegExp(`"(?:%Name|name)"\\s*:\\s*"${escapedName}"`, "g");
    for (const match of source.matchAll(namePattern)) {
      const matchIndex = match.index ?? 0;
      let start = source.lastIndexOf("{", matchIndex);
      while (start >= 0) {
        const bounds = findBalancedObjectBounds(source, start);
        if (bounds && bounds.openIndex === start && bounds.closeIndex >= matchIndex) {
          const chunk = source.slice(bounds.openIndex, bounds.closeIndex + 1);
          try {
            const parsed = parseGmJson(chunk);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              if ((parsed.resourceType === "GMRInstance" || Object.hasOwn(parsed, "$GMRInstance")) &&
                  (parsed.name === name || parsed["%Name"] === name)) {
                return bounds;
              }
              // Stop at the innermost valid JSON object (e.g. an instanceCreationOrder entry)
              // instead of walking outward to the enclosing GMRInstanceLayer or root GMRoom.
              break;
            }
          } catch {
            // Continue searching outward if `{` was inside a string or incomplete snippet.
          }
        }
        start = source.lastIndexOf("{", start - 1);
      }
    }
    return null;
}

export function removeJsonArrayObjects(text, keyPattern, predicate) {
    const source = String(text || "");
    const bounds = findJsonArrayBounds(source, keyPattern);
    if (!bounds) throw new Error(`Could not safely locate the JSON array`);
    const arraySlice = source.slice(bounds.openIndex + 1, bounds.closeIndex);
    let removed = false;
    const chunks = [];
    let inString = false;
    let escaped = false;
    let depth = 0;
    let chunkStart = -1;
    for (let index = 0; index < arraySlice.length; index += 1) {
      const char = arraySlice[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === "\"") inString = false;
        continue;
      }
      if (char === "\"") {
        inString = true;
      } else if (char === "{") {
        if (depth === 0) chunkStart = index;
        depth += 1;
      } else if (char === "}") {
        depth -= 1;
        if (depth === 0 && chunkStart >= 0) {
          const rawChunk = arraySlice.slice(chunkStart, index + 1);
          let keep = true;
          try {
            const parsed = JSON.parse(stripTrailingCommas(rawChunk));
            keep = !predicate(parsed, rawChunk);
          } catch {
            keep = true;
          }
          if (keep) chunks.push(rawChunk);
          else removed = true;
          chunkStart = -1;
        }
      }
    }
    if (!removed) return { text: source, removed: false };
    const remainingChunkText = chunks.length ? `${chunks.join(",\n")},\n` : "";
    const prefix = source.slice(0, bounds.openIndex + 1);
    const suffix = source.slice(bounds.closeIndex);
    return { text: `${prefix}${chunks.length ? `\n${remainingChunkText}` : ""}${suffix}`, removed: true };
}

export function buildMissingRoomToolResult(roomName, availableRooms = []) {
  return {
    ok: false,
    error: `Room not found: ${roomName}`,
    hint: `사용 가능한 룸: ${availableRooms.join(", ") || "없음"}`
  };
}

export function resolveObjectEventSpec(eventName) {
  const rawName = String(eventName || "").trim();
  const withoutExt = rawName.replace(/\.gml$/i, "");
  let name = withoutExt;
  const compact = withoutExt.toLowerCase().replace(/[^a-z0-9]/g, "");
  const normalizedNames = {
    create: "Create",
    create0: "Create",
    destroy: "Destroy",
    destroy0: "Destroy",
    cleanup: "CleanUp",
    cleanup0: "CleanUp",
    step: "Step",
    step0: "Step",
    beginstep: "BeginStep",
    beginstep1: "BeginStep",
    step1: "BeginStep",
    endstep: "EndStep",
    endstep2: "EndStep",
    step2: "EndStep",
    draw: "Draw",
    draw0: "Draw",
    drawgui: "Draw_GUI",
    draw64: "Draw_GUI",
    drawbegin: "Draw_Begin",
    draw72: "Draw_Begin",
    drawend: "Draw_End",
    draw73: "Draw_End",
    roomstart: "RoomStart",
    roomstart4: "RoomStart",
    other4: "RoomStart",
    roomend: "RoomEnd",
    roomend5: "RoomEnd",
    other5: "RoomEnd",
    animationend: "AnimationEnd",
    animationend7: "AnimationEnd",
    other7: "AnimationEnd"
  };
  if (normalizedNames[compact]) name = normalizedNames[compact];
  if (/^alarm(?:0|[1-9]|10|11)$/.test(compact)) {
    name = `Alarm_${compact.slice(5)}`;
  }
  const direct = {
    Create: { eventType: 0, eventNum: 0, fileName: "Create_0.gml" },
    Destroy: { eventType: 1, eventNum: 0, fileName: "Destroy_0.gml" },
    CleanUp: { eventType: 12, eventNum: 0, fileName: "CleanUp_0.gml" },
    Step: { eventType: 3, eventNum: 0, fileName: "Step_0.gml" },
    BeginStep: { eventType: 3, eventNum: 1, fileName: "Step_1.gml" },
    EndStep: { eventType: 3, eventNum: 2, fileName: "Step_2.gml" },
    Draw: { eventType: 8, eventNum: 0, fileName: "Draw_0.gml" },
    Draw_GUI: { eventType: 8, eventNum: 64, fileName: "Draw_64.gml" },
    Draw_Begin: { eventType: 8, eventNum: 72, fileName: "Draw_72.gml" },
    Draw_End: { eventType: 8, eventNum: 73, fileName: "Draw_73.gml" },
    RoomStart: { eventType: 7, eventNum: 4, fileName: "Other_4.gml" },
    RoomEnd: { eventType: 7, eventNum: 5, fileName: "Other_5.gml" },
    AnimationEnd: { eventType: 7, eventNum: 7, fileName: "Other_7.gml" }
  };
  if (direct[name]) return { ...direct[name], collisionObjectId: null, normalizedName: name };
  const alarmMatch = /^Alarm_(\d{1,2})$/i.exec(name);
  if (alarmMatch) {
    const eventNum = Number(alarmMatch[1]);
    if (eventNum >= 0 && eventNum <= 11) {
      return { eventType: 2, eventNum, fileName: `Alarm_${eventNum}.gml`, collisionObjectId: null, normalizedName: name };
    }
  }
  const collisionMatch = /^Collision:(.+)$/i.exec(rawName) || /^Collision_([A-Za-z][A-Za-z0-9_]*)\.gml$/i.exec(rawName);
  if (collisionMatch) {
    const targetObj = String(collisionMatch[1]).trim();
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(targetObj)) {
      throw new Error(`Invalid collision target object: ${targetObj}`);
    }
    return {
      eventType: 4,
      eventNum: 0,
      fileName: `Collision_${targetObj}.gml`,
      collisionObjectId: {
        name: targetObj,
        path: `objects/${targetObj}/${targetObj}.yy`
      },
      normalizedName: `Collision:${targetObj}`
    };
  }
  throw new Error(
    `Unsupported object event: ${name}. Supported names: ${Object.keys(direct).join(", ")}, Alarm_0..11, Collision:<ObjectName> (or pass eventType/eventNum).`
  );
}

export function applyTextMode(originalContent, mode, code, search) {
  const original = String(originalContent || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const replacement = String(code ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const normalizedMode = ["replace", "append", "patch"].includes(String(mode)) ? String(mode) : "replace";
  if (normalizedMode === "replace") return replacement;
  if (normalizedMode === "append") return original ? `${original.replace(/\s*$/, "")}\n${replacement}` : replacement;
  const oldText = String(search ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!oldText) throw new Error("patch mode requires search text");
  const matchCount = original.split(oldText).length - 1;
  if (matchCount !== 1) {
    throw new Error(matchCount === 0
      ? "매칭 실패: 대상 코드 구간을 찾을 수 없음"
      : "매칭 실패: 대상 코드 구간이 여러 곳에 일치함");
  }
  return original.replace(oldText, () => replacement);
}

export function calculateChangedLines(originalContent, finalContent) {
  const normalize = (value) => String(value || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const originalLines = normalize(originalContent).split("\n");
  const finalLines = normalize(finalContent).split("\n");
  const dp = Array.from({ length: originalLines.length + 1 }, () =>
    new Uint32Array(finalLines.length + 1)
  );
  for (let i = 1; i <= originalLines.length; i += 1) {
    for (let j = 1; j <= finalLines.length; j += 1) {
      dp[i][j] = originalLines[i - 1] === finalLines[j - 1]
        ? dp[i - 1][j - 1] + 1
        : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  const unchangedFinalLines = new Set();
  let i = originalLines.length;
  let j = finalLines.length;
  while (i > 0 && j > 0) {
    if (originalLines[i - 1] === finalLines[j - 1]) {
      unchangedFinalLines.add(j);
      i -= 1;
      j -= 1;
    } else if (dp[i - 1][j] >= dp[i][j - 1]) {
      i -= 1;
    } else {
      j -= 1;
    }
  }
  const changed = new Set();
  for (let line = 1; line <= finalLines.length; line += 1) {
    if (!unchangedFinalLines.has(line)) changed.add(line);
  }
  return changed;
}

export const FONT_RANGE_PRESETS = {
  ascii: { lower: 32, upper: 127 },
  korean: { lower: 44032, upper: 55203 },
  korean_jamo: { lower: 12593, upper: 12686 },
  japanese: { lower: 12352, upper: 12543 }
};

export function mergeFontRanges(rangePresets = [], customRanges = []) {
  const ranges = [];
  for (const preset of Array.isArray(rangePresets) ? rangePresets : []) {
    const range = FONT_RANGE_PRESETS[String(preset || "").toLowerCase()];
    if (range) ranges.push({ lower: range.lower, upper: range.upper });
  }
  for (const custom of Array.isArray(customRanges) ? customRanges : []) {
    const lower = Number(custom?.lower);
    const upper = Number(custom?.upper);
    if (!Number.isInteger(lower) || !Number.isInteger(upper) || lower < 0 || upper < lower) {
      throw new Error(`Invalid custom Unicode range: ${JSON.stringify(custom)}`);
    }
    ranges.push({ lower, upper });
  }
  ranges.sort((a, b) => a.lower - b.lower || a.upper - b.upper);
  const merged = [];
  for (const range of ranges) {
    const previous = merged[merged.length - 1];
    if (previous && range.lower <= previous.upper + 1) {
      previous.upper = Math.max(previous.upper, range.upper);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

// Agent requests describe only a subset of a sequence. Patch matching data in
// place on the parsed copy. Keep the original array order, including unknown tracks.
function mergeSequenceEdits(original, compiled, request) {
  if (original.resourceType !== "GMSequence" || !Array.isArray(original.tracks)) {
    throw new Error("Cannot safely update this sequence");
  }
  for (const field of ["length", "playback", "playbackSpeed"]) {
    if (request[field] !== undefined) original[field] = compiled[field];
  }
  if (request.origin?.x !== undefined) original.xorigin = compiled.xorigin;
  if (request.origin?.y !== undefined) original.yorigin = compiled.yorigin;
  const fields = { position: ["x", "y"], rotation: ["rotation"], scale: ["scaleX", "scaleY"], blend_multiply: ["alpha"] };
  const used = new Set();
  for (const [i, incoming] of compiled.tracks.entries()) {
    const asset = incoming.keyframes.Keyframes[0].Channels[0].Id;
    const matches = original.tracks.filter((track) =>
      track.resourceType === incoming.resourceType && track.keyframes?.Keyframes?.some(
        (clip) => clip.Channels?.[0]?.Id?.path === asset.path));
    if (!matches.length) {
      original.tracks.push(incoming);
      used.add(incoming);
      continue;
    }
    const target = matches[0];
    if (matches.length !== 1 || used.has(target) || target.keyframes.Keyframes.length !== 1 ||
        !Array.isArray(target.tracks)) throw new Error("Ambiguous sequence track: " + asset.name);
    used.add(target);
    const edits = new Map((request.tracks[i].keyframes ?? []).map((key) => [Number(key.frame), key]));
    for (const child of incoming.tracks) {
      const names = fields[child.name];
      if (!names) continue;
      const requested = child.keyframes.Keyframes.filter((key) =>
        names.some((name) => edits.get(key.Key)[name] !== undefined));
      if (!requested.length) continue;
      const candidates = target.tracks.filter((item) => item.resourceType === child.resourceType &&
        (item.name === child.name || item.builtinName === child.builtinName));
      if (!candidates.length) {
        child.keyframes.Keyframes = requested;
        target.tracks.push(child);
        continue;
      }
      const keys = candidates[0].keyframes?.Keyframes;
      if (candidates.length !== 1 || !Array.isArray(keys)) throw new Error("Ambiguous sequence property: " + child.name);
      for (const added of requested) {
        const index = keys.findIndex((item) => item.Key === added.Key);
        const colour = child.resourceType === "GMColourTrack";
        if (keys.some((item) => item.Key <= added.Key && added.Key < item.Key + item.Length &&
          Object.values(item.Channels ?? {}).some((ch) => ch?.EmbeddedAnimCurve != null || ch?.AnimCurveId != null))) {
          throw new Error("Cannot overwrite a sequence curve: " + child.name);
        }
        if (index < 0) {
          const before = keys.findIndex((item) => item.Key > added.Key);
          keys.splice(before < 0 ? keys.length : before, 0, added);
          continue;
        }
        const key = normalizeSequenceKey(keys[index], colour);
        if (colour) {
          const channel = key.Channels[0];
          if (channel?.Colour == null) throw new Error("Unsupported sequence colour");
          channel.Colour = ((channel.Colour & 0xffffff) | (added.Channels[0].Colour & 0xff000000)) >>> 0;
        } else {
          names.forEach((name, n) => {
            if (edits.get(key.Key)[name] === undefined) return;
            key.Channels[n] = realChannel(added.Channels[n].RealValue, key.Channels[n]);
          });
        }
        keys[index] = key;
      }
    }
  }
  return original;
}

export function buildSequenceStructure({
  name,
  length = 60,
  playbackSpeed = 30,
  playback = "once",
  origin = { x: 0, y: 0 },
  tracks = [],
  projectRoot
}) {
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(String(name || ""))) {
    throw new Error("Invalid sequence resource name");
  }
  const sequenceLength = Number(length);
  const speed = Number(playbackSpeed);
  if (!Number.isFinite(sequenceLength) || sequenceLength <= 0) {
    throw new Error("Sequence length must be a positive number");
  }
  if (!Number.isFinite(speed) || speed <= 0) {
    throw new Error("Sequence playbackSpeed must be a positive number");
  }
  const playbackMap = { once: 0, loop: 1, pingpong: 2 };
  if (!Object.prototype.hasOwnProperty.call(playbackMap, String(playback))) {
    throw new Error(`Invalid sequence playback: ${playback}`);
  }
  const originX = Number(origin?.x ?? 0);
  const originY = Number(origin?.y ?? 0);
  if (!Number.isFinite(originX) || !Number.isFinite(originY)) {
    throw new Error("Sequence origin x and y must be numbers");
  }

  const alphaKeyframe = (frame, alpha) => colourKeyframe(frame, {
    r: 255, g: 255, b: 255, a: Number(alpha) * 255
  });

  const compiledTracks = [];
  for (const [trackIndex, track] of (Array.isArray(tracks) ? tracks : []).entries()) {
    const assetType = String(track?.assetType || "");
    const assetName = String(track?.assetName || "");
    if (!["sprite", "object"].includes(assetType)) {
      throw new Error(`Invalid sequence track assetType: ${assetType}`);
    }
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(assetName)) {
      throw new Error(`Invalid sequence track assetName: ${assetName}`);
    }
    const folder = assetType === "sprite" ? "sprites" : "objects";
    const assetPath = path.join(String(projectRoot || ""), folder, assetName, `${assetName}.yy`);
    if (!projectRoot || !fs.existsSync(assetPath)) {
      throw new Error(`${assetType === "sprite" ? "Sprite" : "Object"} asset not found: ${folder}/${assetName}/${assetName}.yy`);
    }

    const keyframeInputs = Array.isArray(track.keyframes) ? track.keyframes : [];
    const frameMap = new Map();
    for (const keyframe of keyframeInputs) {
      const frame = Number(keyframe?.frame);
      if (!Number.isInteger(frame) || frame < 0 || frame > sequenceLength) {
        throw new Error(`Invalid keyframe frame ${keyframe?.frame} for track ${assetName}`);
      }
      for (const [key, fallback] of [
        ["x", 0],
        ["y", 0],
        ["scaleX", 1],
        ["scaleY", 1],
        ["rotation", 0],
        ["alpha", 1]
      ]) {
        const value = keyframe?.[key] === undefined ? fallback : Number(keyframe[key]);
        if (!Number.isFinite(value)) throw new Error(`Invalid ${key} value for keyframe ${frame} on track ${assetName}`);
      }
      frameMap.set(frame, keyframe);
    }
    const sortedFrames = [...frameMap.entries()].sort((a, b) => a[0] - b[0]);
    const trackColour = trackIndex === 0 ? undefined : (0xff000000 | ((trackIndex + 1) * 0x12345 & 0xffffff)) >>> 0;
    compiledTracks.push(buildAssetTrack(assetType, assetName, sequenceLength, {
      position: sortedFrames.map(([frame, key]) => realKeyframe(frame, [key.x ?? 0, key.y ?? 0])),
      rotation: sortedFrames.map(([frame, key]) => realKeyframe(frame, [key.rotation ?? 0])),
      scale: sortedFrames.map(([frame, key]) => realKeyframe(frame, [key.scaleX ?? 1, key.scaleY ?? 1])),
      blend_multiply: sortedFrames.map(([frame, key]) => alphaKeyframe(frame, key.alpha ?? 1))
    }, trackColour));
  }

  const result = {
    "$GMSequence": "v1",
    "%Name": name,
    autoRecord: true,
    backdropHeight: 768,
    backdropImageOpacity: 0.5,
    backdropImagePath: "",
    backdropWidth: 1366,
    backdropXOffset: 0.0,
    backdropYOffset: 0.0,
    events: keyframeStore("MessageEventKeyframe"),
    eventStubScript: null,
    eventToFunction: {},
    length: sequenceLength,
    lockOrigin: false,
    moments: keyframeStore("MomentsEventKeyframe"),
    name,
    parent: {
      name: "Sequences",
      path: "folders/Sequences.yy"
    },
    playback: playbackMap[String(playback)],
    playbackSpeed: speed,
    playbackSpeedType: 0,
    resourceType: "GMSequence",
    resourceVersion: "2.0",
    seqHeight: 768,
    seqWidth: 1366,
    showBackdrop: true,
    showBackdropImage: false,
    spriteId: null,
    timeUnits: 1,
    tracks: compiledTracks,
    visibleRange: null,
    volume: 1.0,
    xorigin: originX,
    yorigin: originY
  };
  return result;
}

export function stringifyYy(value, indent = 0) {
  const nextIndent = indent + 2;
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    if (!value.length) return "[]";
    const items = value.map((item) => `${" ".repeat(nextIndent)}${stringifyYy(item, nextIndent)},`);
    return `[\n${items.join("\n")}\n${" ".repeat(indent)}]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value);
    if (!entries.length) return "{}";
    const fields = entries.map(([key, item]) =>
      `${" ".repeat(nextIndent)}${JSON.stringify(key)}:${stringifyYy(item, nextIndent)},`
    );
    return `{\n${fields.join("\n")}\n${" ".repeat(indent)}}`;
  }
  return "null";
}

function parseRuntimeVersion(dirName) {
  const match = /^runtime-(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(String(dirName || ""));
  if (!match) return null;
  return match.slice(1).map((part) => Number(part));
}

function compareRuntimeVersions(a, b) {
  for (let i = 0; i < 4; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function encodeGmCliFfe(features) {
  const buffer = Buffer.from(features.join(","), "utf8");
  for (let i = 0; i < buffer.length; i += 1) {
    buffer[i] = (buffer[i] + 10) & 0xff;
  }
  return buffer.toString("base64");
}

const DEFAULT_IGOR_FFE = encodeGmCliFfe(["strip_unused_assets"]);
const GUEST_LICENSE_RENEW_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export function shouldFallbackFromDirectIgor(outputText, { hasSpawnedGame = false } = {}) {
  if (hasSpawnedGame) return null;
  const text = String(outputText || "");
  if (/prefab/i.test(text) && /(missing|not found|could not find|failed to find|restore|does not exist|cannot open)/i.test(text)) {
    return "prefab-missing";
  }
  if (/(licen[cs]e)/i.test(text) && /(expired|invalid|missing|not found|could not|failed|denied|unauthori)/i.test(text)) {
    return "license-issue";
  }
  return null;
}

export class GmCliBridge {
  constructor(projectRoot, selectedYyp) {
    this.selectedYyp = selectedYyp;
    this.projectRoot = path.resolve(projectRoot);
    this.yypPath = this.findYyp();
    this._cachedCliPath = null;
    this._cachedOfficialCacheRoot = null;
    this._officialCacheRootPromise = null;
  }

  getGmCliEnv(extra = {}) {
    return {
      ...process.env,
      ...extra,
      NO_COLOR: "1",
      FORCE_COLOR: "0",
      TERM: "dumb"
    };
  }

  findYyp() {
    return this.selectedYyp || findProjectYyp(this.projectRoot);
  }

  getYypResourceCount(yypText = null) {
    if (!this.yypPath) return 0;
    const text = yypText === null ? fs.readFileSync(this.yypPath, "utf8") : yypText;
    try {
      const parsed = JSON.parse(stripTrailingCommas(text));
      return Array.isArray(parsed.resources) ? parsed.resources.length : 0;
    } catch {
      return 0;
    }
  }

  writeYypWithResourceGuard(yypText, beforeCount = null) {
    if (!this.yypPath) throw new Error("No .yyp project is available");
    const latestBeforeCount = beforeCount === null ? this.getYypResourceCount() : beforeCount;
    const nextCount = this.getYypResourceCount(yypText);
    if (nextCount < latestBeforeCount) {
      throw new Error(`Refusing to save .yyp: resource count would decrease from ${latestBeforeCount} to ${nextCount}`);
    }
    writeTextAtomicSync(this.yypPath, yypText);
  }

  findResourceOrderPath() {
    if (!this.yypPath) return null;
    const yypName = path.basename(this.yypPath, path.extname(this.yypPath));
    const matchingName = path.join(this.projectRoot, `${yypName}.resource_order`);
    if (fs.existsSync(matchingName)) return matchingName;
    if (this.selectedYyp) return null;
    const names = fs.readdirSync(this.projectRoot).filter((name) => name.toLowerCase().endsWith(".resource_order"));
    return names.length ? path.join(this.projectRoot, names[0]) : null;
  }

  replaceYyProperty(text, key, replacement) {
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`"${escapedKey}"\\s*:\\s*(?:null|true|false|-?(?:\\d+(?:\\.\\d*)?|\\.\\d+)|"[^"]*"|\\{[^{}]*\\}|\\[[^\\]]*\\])`);
    if (pattern.test(text)) {
      return text.replace(pattern, `"${key}":${replacement}`);
    }
    const insertionPoint = text.match(/^[ \t]*"resourceVersion"\s*:/m);
    if (!insertionPoint) {
      throw new Error(`Could not add YY property: ${key}`);
    }
    const index = insertionPoint.index;
    return `${text.slice(0, index)}"${key}":${replacement},\n${text.slice(index)}`;
  }

  replaceYyArrayProperty(text, key, items) {
    const bounds = findJsonArrayBounds(text, key);
    const replacement = `[\n${items.map((item) =>
      `    {${Object.entries(item).map(([itemKey, itemValue]) =>
        `"${itemKey}":${JSON.stringify(itemValue)}`
      ).join(",")},}`
    ).join(",\n")}${items.length ? "\n" : ""}  ]`;
    if (!bounds) {
      const insertionPoint = text.match(/^[ \t]*"resourceVersion"\s*:/m);
      if (!insertionPoint) throw new Error(`Could not add YY array property: ${key}`);
      const index = insertionPoint.index;
      return `${text.slice(0, index)}"${key}":${replacement},\n${text.slice(index)}`;
    }
    return `${text.slice(0, bounds.openIndex)}${replacement}${text.slice(bounds.closeIndex + 1)}`;
  }

  ensureResourceInYyp({ name, path: resourcePath, resourceType }) {
    const resourceName = String(name || "").trim();
    const normalizedPath = String(resourcePath || "").replace(/\\/g, "/").replace(/^\.\/+/, "");
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(resourceName)) {
      throw new Error("Invalid resource name");
    }
    if (!normalizedPath || normalizedPath.includes("..")) {
      throw new Error("Invalid resource path");
    }
    this.yypPath = this.findYyp();
    if (!this.yypPath) throw new Error("No .yyp project is available for resource registration");

    const beforeCount = this.getYypResourceCount();
    let yypText = fs.readFileSync(this.yypPath, "utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const escapedName = resourceName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const escapedPath = normalizedPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    yypText = insertJsonArrayItem(
      yypText,
      "resources",
      `{"id":{"name":"${resourceName}","path":"${normalizedPath}",},},`,
      [
        new RegExp(`"name"\\s*:\\s*"${escapedName}"`),
        new RegExp(`"path"\\s*:\\s*"${escapedPath}"`)
      ]
    );
    this.writeYypWithResourceGuard(yypText, beforeCount);

    const resourceOrderPath = this.findResourceOrderPath();
    if (resourceOrderPath && fs.existsSync(resourceOrderPath)) {
      let orderText = fs.readFileSync(resourceOrderPath, "utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      try {
        const parsed = parseGmJson(orderText);
        const entries = Array.isArray(parsed.ResourceOrderSettings) ? parsed.ResourceOrderSettings : [];
        const alreadyRegistered = entries.some((entry) =>
          String(entry.name || "") === resourceName ||
          String(entry.path || "") === normalizedPath
        );
        if (!alreadyRegistered) {
          const folderPrefix = normalizedPath.slice(0, normalizedPath.lastIndexOf("/") + 1);
          const siblingOrders = entries
            .filter((entry) => String(entry.path || "").startsWith(folderPrefix))
            .map((entry) => Number(entry.order))
            .filter((order) => Number.isFinite(order));
          const nextOrder = siblingOrders.length ? Math.max(...siblingOrders) + 1 : 0;
          orderText = insertJsonArrayItem(
            orderText,
            "ResourceOrderSettings",
            `{"name":"${resourceName}","order":${nextOrder},"path":"${normalizedPath}",},`,
            [
              new RegExp(`"name"\\s*:\\s*"${escapedName}"`),
              new RegExp(`"path"\\s*:\\s*"${escapedPath}"`)
            ]
          );
          writeTextAtomicSync(resourceOrderPath, orderText);
        }
      } catch (error) {
        throw new Error(`Failed to safely update ${path.basename(resourceOrderPath)}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return {
      yypPath: path.relative(this.projectRoot, this.yypPath).replace(/\\/g, "/"),
      resourceOrderPath: resourceOrderPath
        ? path.relative(this.projectRoot, resourceOrderPath).replace(/\\/g, "/")
        : null,
      name: resourceName,
      path: normalizedPath,
      resourceType: String(resourceType || "")
    };
  }

  findCachedGmCliSync() {
    if (process.env.GMA_GM_CLI_FORCE_NPX === "1") return null;
    if (this._cachedCliPath && fs.existsSync(this._cachedCliPath)) {
      return this._cachedCliPath;
    }
    this._cachedCliPath = null;
    const cacheDir = process.env.npm_config_cache
      || (process.platform === "win32"
        ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "npm-cache")
        : path.join(os.homedir(), ".npm"));
    if (!cacheDir || !path.isAbsolute(cacheDir)) return null;
    const npxRoot = path.join(cacheDir, "_npx");
    if (!fs.existsSync(npxRoot)) return null;
    let entries;
    try {
      entries = fs.readdirSync(npxRoot);
    } catch {
      return null;
    }
    const candidates = [];
    for (const id of entries) {
      if (!/^[a-f0-9]+$/i.test(id)) continue;
      const pkgDir = path.join(npxRoot, id, "node_modules", "@gamemaker", "gm-cli");
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));
        if (pkg.name !== "@gamemaker/gm-cli" || pkg.bin?.["gm-cli"] !== "dist/cli.js") continue;
        const cliFile = path.join(pkgDir, "dist", "cli.js");
        const stat = fs.statSync(cliFile);
        if (!stat.isFile()) continue;
        candidates.push({ file: cliFile, time: stat.mtimeMs });
      } catch {
        // another npx package or incomplete cache entry
      }
    }
    const resolved = candidates.sort((a, b) => b.time - a.time)[0]?.file || null;
    if (resolved) this._cachedCliPath = resolved;
    return resolved;
  }

  // shell:true joins argv with spaces on Windows. Run the cached gm-cli entry
  // point (or npm's npx-cli.js fallback) directly so paths remain individual
  // arguments, including in ResourceTool, and repeated builds skip npx/@latest.
  gmCliCommand(args) {
    const cachedCli = this.findCachedGmCliSync();
    if (cachedCli) {
      return { file: process.execPath, args: [cachedCli, ...args] };
    }
    const argv = ["--yes", "@gamemaker/gm-cli@latest", ...args];
    if (process.platform !== "win32") return { file: "npx", args: argv };
    const bundled = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npx-cli.js");
    const npm = process.env.npm_execpath;
    const npx = fs.existsSync(bundled) ? bundled
      : npm && path.isAbsolute(npm) && path.join(path.dirname(npm), "npx-cli.js");
    if (!npx || !fs.existsSync(npx)) throw new Error("Node.js 설치 폴더에서 npm의 npx-cli.js를 찾지 못했습니다.");
    return { file: process.execPath, args: [npx, ...argv] };
  }

  resolveDirectIgorRunCommand({ cacheRoot, verbose = true, nowMs = Date.now(), env = process.env } = {}) {
    const reject = (reason) => ({ ok: false, reason });
    if (process.platform !== "win32") return reject("non-windows-platform");
    if (env.GMA_DISABLE_IGOR_FASTPATH === "1") return reject("disabled-by-env");
    if (env.GAMEMAKER_CLI_LICENSE) return reject("custom-license-env");
    if (!this.yypPath || !fs.existsSync(this.yypPath)) return reject("missing-yyp");
    if (!cacheRoot || !fs.existsSync(cacheRoot)) return reject("missing-cache-root");

    const projectDir = path.dirname(this.yypPath);
    if (fs.existsSync(path.join(projectDir, "gm-options.json"))) {
      return reject("gm-options-present");
    }

    const licenseFile = path.join(cacheRoot, "license", "licence.plist");
    if (!fs.existsSync(licenseFile)) return reject("missing-license");
    try {
      const licenseText = fs.readFileSync(licenseFile, "utf8");
      if (/<key>name<\/key>\s*<string>Guest<\/string>/i.test(licenseText)) {
        const expiryMatch = /<key>expiry_date<\/key>\s*<string>([^<]+)<\/string>/i.exec(licenseText);
        const expiryMs = expiryMatch ? new Date(expiryMatch[1]).getTime() : NaN;
        if (!Number.isFinite(expiryMs) || expiryMs - nowMs <= GUEST_LICENSE_RENEW_WINDOW_MS) {
          return reject("guest-license-expiring");
        }
      }
    } catch {
      return reject("unreadable-license");
    }

    const prefabsDir = path.join(cacheRoot, "prefabs");
    if (!fs.existsSync(prefabsDir) || !fs.statSync(prefabsDir).isDirectory()) {
      return reject("missing-prefabs-dir");
    }
    try {
      const yypText = fs.readFileSync(this.yypPath, "utf8");
      const forcedMatch = /"ForcedPrefabProjectReferences"\s*:\s*\[([\s\S]*?)\]/.exec(yypText);
      if (forcedMatch?.[1]) {
        const localPrefabsDir = path.join(projectDir, "prefabs");
        for (const match of forcedMatch[1].matchAll(/"name"\s*:\s*"([^"\\/]+)"/g)) {
          const prefabName = match[1];
          const inCache = fs.existsSync(path.join(prefabsDir, prefabName));
          const inProject = fs.existsSync(path.join(localPrefabsDir, prefabName));
          if (!inCache && !inProject) {
            return reject(`missing-prefab:${prefabName}`);
          }
        }
      }
    } catch {
      return reject("unreadable-yyp");
    }

    const projectToolPath = path.join(
      cacheRoot,
      "project-tool",
      "node_modules",
      "@gm-tools",
      "project-tool-win-x64",
      "ProjectTool.exe"
    );
    if (!fs.existsSync(projectToolPath)) return reject("missing-project-tool");

    const runtimesRoot = path.join(cacheRoot, "runtimes-gms2");
    if (!fs.existsSync(runtimesRoot) || !fs.statSync(runtimesRoot).isDirectory()) {
      return reject("missing-runtimes-dir");
    }
    const candidates = [];
    try {
      for (const entry of fs.readdirSync(runtimesRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const version = parseRuntimeVersion(entry.name);
        if (!version) continue;
        const runtimeDir = path.join(runtimesRoot, entry.name);
        const receiptPath = path.join(runtimeDir, "receipt.json");
        if (!fs.existsSync(receiptPath)) continue;
        try {
          const receipt = JSON.parse(fs.readFileSync(receiptPath, "utf8"));
          if (!receipt || !Object.prototype.hasOwnProperty.call(receipt, "windows")) continue;
        } catch {
          continue;
        }
        candidates.push({ runtimeDir, version });
      }
    } catch {
      return reject("unreadable-runtimes-dir");
    }
    candidates.sort((a, b) => compareRuntimeVersions(b.version, a.version));
    const selected = candidates[0];
    if (!selected) return reject("missing-windows-runtime");

    const bundledIgor = selected.version[0] >= 2026
      ? path.join(selected.runtimeDir, "bin", "igor", "windows", "x64", "Igor.exe")
      : null;
    const sharedIgor = path.join(cacheRoot, "igor", "windows", "x64", "Igor.exe");
    const igorPath = bundledIgor && fs.existsSync(bundledIgor)
      ? bundledIgor
      : fs.existsSync(sharedIgor) ? sharedIgor : null;
    if (!igorPath) return reject("missing-igor");

    const buildCacheDir = path.join(cacheRoot, "build-gms2-windows-VM");
    const projectBaseName = path.basename(this.yypPath, path.extname(this.yypPath));
    const outputFile = path.join(buildCacheDir, "output", `${projectBaseName}.win`);
    const args = [
      "-rp", selected.runtimeDir,
      "-cache", buildCacheDir,
      "-project", this.yypPath,
      "-runtime", "VM",
      "-of", outputFile,
      "-lf", licenseFile,
      "-prefabs", prefabsDir,
      ...(verbose ? ["-v"] : []),
      "-projectool", projectToolPath,
      "-ac", `/ffe=${DEFAULT_IGOR_FFE}`,
      "--", "windows", "Run"
    ];

    return {
      ok: true,
      mode: "igor-direct",
      file: igorPath,
      args,
      runtimeVersion: selected.version.join("."),
      buildCacheDir,
      outputFile
    };
  }

  execGmCli(args, cwd = this.projectRoot, timeout = 120000) {
    const command = this.gmCliCommand(args);
    return new Promise((resolve, reject) => {
      const child = spawn(command.file, command.args, {
        cwd,
        env: this.getGmCliEnv(),
        windowsHide: true,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"]
      });
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      const maxChars = 4 * 1024 * 1024;
      const timer = timeout > 0 ? setTimeout(() => {
        timedOut = true;
        void killProcessTree(child);
      }, timeout) : null;
      child.stdout?.on("data", (chunk) => {
        if (stdout.length < maxChars) stdout += chunk.toString();
      });
      child.stderr?.on("data", (chunk) => {
        if (stderr.length < maxChars) stderr += chunk.toString();
      });
      child.once("error", (error) => {
        if (timer) clearTimeout(timer);
        reject(error);
      });
      child.once("close", (code, signal) => {
        if (timer) clearTimeout(timer);
        if (timedOut) {
          const err = new Error(`gm-cli command timed out after ${timeout}ms`);
          err.killed = true;
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
          return;
        }
        if (code !== 0) {
          const err = new Error(stderr.trim() || stdout.trim() || `gm-cli exited with code ${code}${signal ? ` (${signal})` : ""}`);
          err.code = code;
          err.signal = signal;
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
          return;
        }
        resolve({ stdout, stderr });
      });
    });
  }

  async status() {
    if (!this.yypPath) return { available: false, yypPath: null, error: "No .yyp project was detected" };
    try {
      const result = await this.execGmCli(["--version"], this.projectRoot, 60000);
      return { available: true, yypPath: this.yypPath, version: result.stdout.trim() || "gm-cli available" };
    } catch (error) {
      return {
        available: false,
        yypPath: this.yypPath,
        error: error.stderr?.trim() || error.message || "gm-cli could not be executed"
      };
    }
  }

  async getOfficialCacheRoot({ forceRefresh = false } = {}) {
    if (!forceRefresh && this._cachedOfficialCacheRoot) {
      const { cacheRoot } = this._cachedOfficialCacheRoot;
      if (fs.existsSync(cacheRoot) && fs.statSync(cacheRoot).isDirectory()) {
        return this._cachedOfficialCacheRoot;
      }
      this._cachedOfficialCacheRoot = null;
    }
    if (!forceRefresh && this._officialCacheRootPromise) {
      return this._officialCacheRootPromise;
    }
    const stripAnsi = (text) => String(text || "")
      .replace(/\x1B(?:\[[0-?]*[ -\/]*[@-~]|\][^\x07]*(?:\x07|\x1B\\)|[@-_])/g, "")
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "");
    const request = (async () => {
      const info = await this.execGmCli(["cache", "info"], os.tmpdir());
      const infoText = stripAnsi(`${info.stdout || ""}\n${info.stderr || ""}`);
      const absoluteCachePath = infoText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => /^(?:[A-Za-z]:[\\/]|\/)/.test(line));
      if (!absoluteCachePath) {
        throw new Error(`gm-cli cache info에서 공식 캐시 경로를 찾지 못했습니다.\n${infoText.trim()}`);
      }
      const cacheRoot = path.resolve(absoluteCachePath);
      if (!fs.existsSync(cacheRoot) || !fs.statSync(cacheRoot).isDirectory()) {
        throw new Error(`gm-cli 공식 캐시 경로가 존재하지 않습니다: ${cacheRoot}`);
      }
      const resolved = { cacheRoot, infoText };
      this._cachedOfficialCacheRoot = resolved;
      return resolved;
    })();
    this._officialCacheRootPromise = request;
    try {
      return await request;
    } finally {
      if (this._officialCacheRootPromise === request) {
        this._officialCacheRootPromise = null;
      }
    }
  }

  async cleanCache() {
    const stripAnsi = (text) => String(text || "")
      .replace(/\x1B(?:\[[0-?]*[ -\/]*[@-~]|\][^\x07]*(?:\x07|\x1B\\)|[@-_])/g, "")
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "");

    try {
      const { cacheRoot, infoText } = await this.getOfficialCacheRoot();
      const removed = [];
      for (const entry of fs.readdirSync(cacheRoot, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink() || !/^build-/i.test(entry.name)) continue;
        const target = path.join(cacheRoot, entry.name);
        fs.rmSync(target, { recursive: true, force: true });
        removed.push(entry.name);
      }

      return {
        stdout: infoText.trim(),
        stderr: "",
        cacheRoot,
        removed
      };
    } catch (error) {
      const stdout = stripAnsi(error.stdout);
      const stderr = stripAnsi(error.stderr);
      const detail = [stderr, stdout, error.message].filter(Boolean).join("\n");
      const friendlyError = /EPERM|Runner\.exe/i.test(detail)
        ? "실행 중인 게임(Runner.exe)이 아직 열려 있어 캐시를 비울 수 없습니다. 게임 창을 닫고 다시 시도해 주세요."
        : detail || "gm-cli cache clean failed";
      const cleanError = new Error(friendlyError);
      cleanError.statusCode = /EPERM|Runner\.exe/i.test(detail) ? 409 : 500;
      cleanError.log = detail;
      throw cleanError;
    }
  }

  backup() {
    if (!this.yypPath) throw new Error("No .yyp project is available");
    const stamp = `${new Date().toISOString().replace(/[:.]/g, "-")}-${crypto.randomUUID().slice(0, 8)}`;
    const backupRoot = cachePath(this.projectRoot, "backup", stamp);
    fs.mkdirSync(backupRoot, { recursive: true });
    fs.copyFileSync(this.yypPath, path.join(backupRoot, path.basename(this.yypPath)));
    try { pruneBackups(this.projectRoot); } catch { /* Best-effort retention pruning. */ }
    return backupRoot;
  }

  async runScript(commands, expectedBackupFiles = []) {
    if (!this.yypPath) throw new Error("No .yyp project is available");
    if (!commands.length) throw new Error("No gm-cli ResourceTool commands supplied");

    for (const file of expectedBackupFiles) {
      const absolute = path.resolve(file);
      if (!absolute.startsWith(`${path.resolve(this.projectRoot)}${path.sep}`)) {
        throw new Error(`Refusing to modify a file outside the project: ${file}`);
      }
    }

    const backupRoot = this.backup();
    for (const file of expectedBackupFiles) {
      if (fs.existsSync(file)) {
        const relative = path.relative(this.projectRoot, file);
        const target = path.join(backupRoot, relative);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(file, target);
      }
    }

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gm-cli-"));
    const scriptPath = path.join(tempDir, "apply.txt");
    fs.writeFileSync(scriptPath, commands.join("\n") + "\n", "utf8");
    try {
      const result = await this.execGmCli(["resourcetool", "script", scriptPath, this.yypPath]);
      return {
        stdout: result.stdout,
        stderr: result.stderr,
        backup: path.relative(this.projectRoot, backupRoot).replace(/\\/g, "/")
      };
    } catch (error) {
      const fullCommand = `npx --yes @gamemaker/gm-cli@latest resourcetool script "${scriptPath}" "${this.yypPath}"`;
      const stdoutFull = String(error.stdout || "").trim();
      const stderrFull = String(error.stderr || "").trim();
      const detail = [
        `gm-cli ResourceTool failed (code ${error.code ?? "unknown"})`,
        `Command: ${fullCommand}`,
        stderrFull ? `stderr:\n${stderrFull}` : "",
        stdoutFull ? `stdout:\n${stdoutFull}` : "",
        error.message ? `Error: ${error.message}` : ""
      ].filter(Boolean).join("\n");
      console.error(detail);
      throw new Error(detail);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }

  sanitizeResourceFolder(folder, fallback) {
    const value = String(folder ?? fallback).trim();
    if (!value) return fallback;
    if (/[\r\n\0"']/.test(value) || value.includes("..") || !/^[A-Za-z0-9_./ -]{1,120}$/.test(value)) {
      throw new Error("Invalid resource folder name");
    }
    return value;
  }

  assertSafeScriptPath(filePath) {
    const resolved = path.resolve(String(filePath || ""));
    if (/[\r\n\0"]/.test(resolved)) {
      throw new Error("Invalid source file path");
    }
    return resolved;
  }

  async addSprite({ name, pngPath, folder = "Sprites" }) {
    if (!name || !/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) throw new Error("Invalid sprite resource name");
    const safeFolder = this.sanitizeResourceFolder(folder, "Sprites");
    const safePng = this.assertSafeScriptPath(pngPath);
    if (!pngPath || !fs.existsSync(safePng) || fs.lstatSync(safePng).isSymbolicLink() || path.extname(safePng).toLowerCase() !== ".png") {
      throw new Error("A source PNG file is required");
    }
    const result = await this.runScript([
      `RESOURCE CREATE TYPE=sprites NAME=${name} FOLDER=${safeFolder}`,
      `SPRITE ADDFRAME NAME=${name} PATH="${safePng}" FRAME=LAST`
    ], []);
    this.ensureResourceInYyp({
      name,
      path: `sprites/${name}/${name}.yy`,
      resourceType: "sprite"
    });
    return result;
  }

  async addSound({ name, soundPath, folder = "Sounds" }) {
    if (!name || !/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) throw new Error("Invalid sound resource name");
    const safeFolder = this.sanitizeResourceFolder(folder, "Sounds");
    const safeSound = this.assertSafeScriptPath(soundPath);
    const extension = path.extname(safeSound || "").toLowerCase();
    if (![".wav", ".ogg", ".mp3"].includes(extension) || !fs.existsSync(safeSound) || fs.lstatSync(safeSound).isSymbolicLink()) {
      throw new Error("A WAV, OGG, or MP3 source file is required");
    }
    const result = await this.runScript([
      `RESOURCE CREATE TYPE=sounds NAME=${name} FOLDER=${safeFolder}`,
      `SOUND SETFILE NAME=${name} PATH="${safeSound}"`
    ], []);
    this.ensureResourceInYyp({
      name,
      path: `sounds/${name}/${name}.yy`,
      resourceType: "sound"
    });
    return result;
  }

  async addScript({ name, gmlPath, folder = "Scripts" }) {
    if (!name || !/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) throw new Error("Invalid script resource name");
    const safeFolder = this.sanitizeResourceFolder(folder, "Scripts");
    const safeGml = this.assertSafeScriptPath(gmlPath);
    if (!gmlPath || path.extname(safeGml).toLowerCase() !== ".gml" || !fs.existsSync(safeGml) || fs.lstatSync(safeGml).isSymbolicLink()) {
      throw new Error("A source GML file is required");
    }
    const result = await this.runScript([
      `RESOURCE CREATE TYPE=script NAME=${name} FOLDER=${safeFolder}`,
      `GML SETGMLFILE NAME=${name} PATH="${safeGml}"`
    ], [safeGml]);
    this.ensureResourceInYyp({
      name,
      path: `scripts/${name}/${name}.yy`,
      resourceType: "script"
    });
    return result;
  }

  async addShader({ name, fshPath, vshPath, folder = "Shaders" }) {
    if (!name || !/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) throw new Error("Invalid shader resource name");
    const safeFolder = this.sanitizeResourceFolder(folder, "Shaders");
    const safeFsh = this.assertSafeScriptPath(fshPath);
    const safeVsh = this.assertSafeScriptPath(vshPath);
    for (const [kind, file] of [["fragment", safeFsh], ["vertex", safeVsh]]) {
      if (!file || !fs.existsSync(file) || fs.lstatSync(file).isSymbolicLink()) {
        throw new Error(`A source ${kind} shader file is required`);
      }
    }
    const result = await this.runScript([
      `RESOURCE CREATE TYPE=shaders NAME=${name} FOLDER=${safeFolder}`,
      `SHADER SETFILEPATH NAME=${name} TYPE=FRAGMENT PATH="${safeFsh}"`,
      `SHADER SETFILEPATH NAME=${name} TYPE=VERTEX PATH="${safeVsh}"`
    ], [safeFsh, safeVsh]);
    this.ensureResourceInYyp({
      name,
      path: `shaders/${name}/${name}.yy`,
      resourceType: "shader"
    });
    return result;
  }

  async duplicateResource({ resourceType, sourceName, targetName, onConflict = "error" }) {
    const validType = ["room", "object", "script", "sprite"].includes(resourceType);
    if (!validType) throw new Error(`Unsupported resource type: ${resourceType}`);
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(sourceName || "") || !/^[A-Za-z][A-Za-z0-9_]*$/.test(targetName || "")) {
      throw new Error("Invalid source or target resource name");
    }
    if (sourceName === targetName) throw new Error("Source and target resource names must differ");

    const folderByType = {
      room: "rooms",
      object: "objects",
      script: "scripts",
      sprite: "sprites"
    };
    const folderName = folderByType[resourceType];
    const sourceDir = path.join(this.projectRoot, folderName, sourceName);
    const targetDir = path.join(this.projectRoot, folderName, targetName);
    if (!fs.existsSync(sourceDir) || !fs.statSync(sourceDir).isDirectory()) {
      throw new Error(`Source resource folder not found: ${folderName}/${sourceName}`);
    }
    let existingTarget = false;
    if (fs.existsSync(targetDir)) {
      const targetPath = `${folderName}/${targetName}`;
      if (onConflict === "skip") {
        return { skipped: true, targetPath, method: "skip" };
      }
      if (onConflict !== "overwrite") {
        const error = new Error(`이미 존재하는 리소스입니다: ${targetPath}`);
        error.code = "ALREADY_EXISTS";
        error.targetPath = targetPath;
        throw error;
      }
      existingTarget = true;
    }

    const backupRoot = this.backup();
    if (existingTarget) {
      this.backupResourceDir(targetDir, backupRoot);
      rmWithRetrySync(targetDir, { recursive: true, force: true });
    }
    this.backupResourceDir(sourceDir, backupRoot);
    fs.cpSync(sourceDir, targetDir, { recursive: true });

    const oldSelfPath = `${folderName}/${sourceName}/${sourceName}.yy`;
    const newSelfPath = `${folderName}/${targetName}/${targetName}.yy`;
    for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
      if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== ".yy") continue;
      const targetFile = path.join(targetDir, entry.name);
      const renamedFile = entry.name === `${sourceName}.yy`
        ? path.join(targetDir, `${targetName}.yy`)
        : targetFile;
      const parsed = parseGmJson(fs.readFileSync(targetFile, "utf8"));
      if (entry.name === `${sourceName}.yy`) {
        parsed.name = targetName;
        parsed["%Name"] = targetName;
        if (parsed.sequence && typeof parsed.sequence === "object") {
          if (parsed.sequence.name === sourceName) parsed.sequence.name = targetName;
          if (parsed.sequence["%Name"] === sourceName) parsed.sequence["%Name"] = targetName;
        }
        if (typeof parsed.creationCodeFile === "string" &&
            parsed.creationCodeFile.replace(/\\/g, "/").toLowerCase() === `rooms/${sourceName}/roomcreationcode.gml`.toLowerCase()) {
          parsed.creationCodeFile = `rooms/${targetName}/RoomCreationCode.gml`;
        }
      }
      const updateSelfRefs = (node) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) { node.forEach(updateSelfRefs); return; }
        if (typeof node.path === "string" && node.path.replace(/\\/g, "/") === oldSelfPath) {
          node.path = newSelfPath;
          if (node.name === sourceName) node.name = targetName;
        }
        for (const child of Object.values(node)) {
          if (child && typeof child === "object") updateSelfRefs(child);
        }
      };
      updateSelfRefs(parsed);
      writeGmYy(renamedFile, parsed);
      if (renamedFile !== targetFile) rmWithRetrySync(targetFile, { force: true });
    }

    if (!this.yypPath) throw new Error("No .yyp project is available for resource registration");
    let yypText = fs.readFileSync(this.yypPath, "utf8");
    const targetResourcePath = `${folderName}/${targetName}/${targetName}.yy`;
    yypText = insertJsonArrayItem(
      yypText,
      "resources",
      `{"id":{"name":"${targetName}","path":"${targetResourcePath}",},},`,
      [
        new RegExp(`"name"\\s*:\\s*"${targetName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`),
        new RegExp(targetResourcePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      ]
    );

    if (resourceType === "room") {
      const roomRegistrationPattern = new RegExp(`"roomId":\\{"name":"${targetName}"`);
      if (!roomRegistrationPattern.test(yypText)) {
        yypText = insertJsonArrayItem(
          yypText,
          "RoomOrderNodes",
          `{"roomId":{"name":"${targetName}","path":"rooms/${targetName}/${targetName}.yy",},},`,
          [new RegExp(`"roomId"\\s*:\\s*\\{"name"\\s*:\\s*"${targetName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`)]
        );
      }
    }
    const beforeCount = this.getYypResourceCount();
    this.writeYypWithResourceGuard(yypText, beforeCount);
    this.ensureResourceInYyp({
      name: targetName,
      path: targetResourcePath,
      resourceType
    });
    return {
      backup: path.relative(this.projectRoot, backupRoot).replace(/\\/g, "/"),
      method: "folder-copy"
    };
  }

  async createObject({ name, createGml = "", onConflict = "error" }) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(name || ""))) {
      throw new Error("Invalid object resource name");
    }
    const targetDir = path.join(this.projectRoot, "objects", name);
    let existingTarget = false;
    if (fs.existsSync(targetDir)) {
      if (onConflict === "skip") return { skipped: true, targetPath: `objects/${name}`, method: "skip" };
      if (onConflict !== "overwrite") {
        const error = new Error(`이미 존재하는 리소스입니다: objects/${name}`);
        error.code = "ALREADY_EXISTS";
        error.targetPath = `objects/${name}`;
        throw error;
      }
      existingTarget = true;
    }
    const backupRoot = this.backup();
    if (existingTarget) {
      this.backupResourceDir(targetDir, backupRoot);
      rmWithRetrySync(targetDir, { recursive: true, force: true });
    }
    fs.mkdirSync(targetDir, { recursive: true });
    writeTextAtomicSync(path.join(targetDir, "Create_0.gml"), String(createGml || ""));
    writeGmYyText(path.join(targetDir, `${name}.yy`), `{
  "$GMObject":"",
  "%Name":"${name}",
  "eventList":[
    {"$GMEvent":"v1","%Name":"","collisionObjectId":null,"eventNum":0,"eventType":0,"isDnD":false,"name":"","resourceType":"GMEvent","resourceVersion":"2.0",},
  ],
  "managed":true,
  "name":"${name}",
  "overriddenProperties":[],
  "parent":{
    "name":"Objects",
    "path":"folders/Objects.yy",
  },
  "parentObjectId":null,
  "persistent":false,
  "physicsAngularDamping":0.1,
  "physicsDensity":0.5,
  "physicsFriction":0.2,
  "physicsGroup":1,
  "physicsKinematic":false,
  "physicsLinearDamping":0.1,
  "physicsObject":false,
  "physicsRestitution":0.1,
  "physicsSensor":false,
  "physicsShape":1,
  "physicsShapePoints":[],
  "physicsStartAwake":true,
  "properties":[],
  "resourceType":"GMObject",
  "resourceVersion":"2.0",
  "solid":false,
  "spriteId":null,
  "spriteMaskId":null,
  "visible":true,
}
`);
    if (!this.yypPath) throw new Error("No .yyp project is available for resource registration");
    const resourcePath = `objects/${name}/${name}.yy`;
    this.ensureResourceInYyp({ name, path: resourcePath, resourceType: "object" });
    return {
      backup: path.relative(this.projectRoot, backupRoot).replace(/\\/g, "/"),
      targetPath: `objects/${name}`,
      method: "direct-create"
    };
  }

  replaceYyScalarProperty(text, key, value) {
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`"${escapedKey}"\\s*:\\s*(?:true|false)`);
    if (!pattern.test(text)) throw new Error(`Object property not found: ${key}`);
    return text.replace(pattern, `"${key}":${value ? "true" : "false"}`);
  }

  replaceYyReferenceProperty(text, key, resourceName, resourceFolder) {
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`"${escapedKey}"\\s*:\\s*(?:null|\\{[^{}]*\\})`);
    if (!pattern.test(text)) throw new Error(`Object property not found: ${key}`);
    if (resourceName === null || resourceName === undefined || resourceName === "") {
      return text.replace(pattern, `"${key}":null`);
    }
    const name = typeof resourceName === "object"
      ? String(resourceName.name || "")
      : String(resourceName);
    const pathValue = typeof resourceName === "object" && resourceName.path
      ? String(resourceName.path)
      : `${resourceFolder}/${name}/${name}.yy`;
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) throw new Error(`Invalid ${key} resource name: ${name}`);
    const replacement = `"${key}":{\n    "name":"${name}",\n    "path":"${pathValue}",\n  }`;
    return text.replace(pattern, replacement);
  }

  async upsertObjectEvent({ objectName, event, mode = "replace", code = "", search, description }) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(objectName || ""))) {
      throw new Error("Invalid object resource name");
    }
    const spec = resolveObjectEventSpec(event);
    const objectDir = path.join(this.projectRoot, "objects", objectName);
    if (!fs.existsSync(objectDir)) {
      await this.createObject({ name: objectName, createGml: "", onConflict: "error" });
    }
    const objectFile = path.join(objectDir, `${objectName}.yy`);
    if (!fs.existsSync(objectFile)) throw new Error(`Object file not found: objects/${objectName}/${objectName}.yy`);
    this.ensureResourceInYyp({
      name: objectName,
      path: `objects/${objectName}/${objectName}.yy`,
      resourceType: "object"
    });

    const gmlFile = path.join(objectDir, spec.fileName);
    const gmlExisted = fs.existsSync(gmlFile);
    const originalGml = gmlExisted
      ? fs.readFileSync(gmlFile, "utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n")
      : "";
    // Compute GML patch BEFORE writing .yy so a patch mismatch never leaves a dangling event.
    const finalGml = gmlExisted
      ? applyTextMode(originalGml, mode, code, search)
      : String(code ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");

    const backupRoot = this.backup();
    const relativeObject = path.relative(this.projectRoot, objectFile);
    const backupObject = path.join(backupRoot, relativeObject);
    fs.mkdirSync(path.dirname(backupObject), { recursive: true });
    fs.copyFileSync(objectFile, backupObject);
    if (gmlExisted) {
      const relativeGml = path.relative(this.projectRoot, gmlFile);
      const backupGml = path.join(backupRoot, relativeGml);
      fs.mkdirSync(path.dirname(backupGml), { recursive: true });
      fs.copyFileSync(gmlFile, backupGml);
    }

    let yyText = fs.readFileSync(objectFile, "utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const bounds = findJsonArrayBounds(yyText, "eventList");
    if (!bounds) throw new Error(`Could not safely locate eventList in objects/${objectName}/${objectName}.yy`);
    const parsedObject = parseGmJson(yyText);
    const existingEvents = Array.isArray(parsedObject?.eventList) ? parsedObject.eventList : [];
    const alreadyRegistered = existingEvents.some((item) =>
      Number(item?.eventType) === spec.eventType &&
      Number(item?.eventNum) === spec.eventNum &&
      (!spec.collisionObjectId ||
        String(item?.collisionObjectId?.name || "") === spec.collisionObjectId.name)
    );
    if (!alreadyRegistered) {
      const collisionJson = spec.collisionObjectId
        ? `{"name":"${spec.collisionObjectId.name}","path":"${spec.collisionObjectId.path}",}`
        : "null";
      const eventJson = `{"$GMEvent":"v1","%Name":"","collisionObjectId":${collisionJson},"eventNum":${spec.eventNum},"eventType":${spec.eventType},"isDnD":false,"name":"","resourceType":"GMEvent","resourceVersion":"2.0",}`;
      yyText = insertJsonArrayItem(yyText, "eventList", eventJson, []);
      writeGmYyText(objectFile, yyText);
    }

    fs.mkdirSync(objectDir, { recursive: true });
    writeTextAtomicSync(gmlFile, finalGml);
    return {
      backup: path.relative(this.projectRoot, backupRoot).replace(/\\/g, "/"),
      targetPath: `objects/${objectName}/${spec.fileName}`,
      eventFile: spec.fileName,
      eventType: spec.eventType,
      eventNum: spec.eventNum,
      createdEvent: !alreadyRegistered,
      description: description ? String(description) : undefined,
      method: "object-event-upsert"
    };
  }

  deleteObjectEvent({ objectName, event, description }) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(objectName || ""))) {
      throw new Error("Invalid object resource name");
    }
    const spec = resolveObjectEventSpec(event);
    const objectDir = path.join(this.projectRoot, "objects", objectName);
    const objectFile = path.join(objectDir, `${objectName}.yy`);
    if (!fs.existsSync(objectDir) || !fs.existsSync(objectFile)) {
      throw new Error(`Object not found: objects/${objectName}/${objectName}.yy`);
    }

    let yyText = fs.readFileSync(objectFile, "utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    let removed = false;
    let eventArray = "";
    const bounds = findJsonArrayBounds(yyText, "eventList");
    if (bounds) eventArray = yyText.slice(bounds.openIndex + 1, bounds.closeIndex);
    const removedEvent = removeJsonArrayObjects(yyText, "eventList", (item) =>
      Number(item.eventType) === spec.eventType &&
      Number(item.eventNum) === spec.eventNum &&
      (!spec.collisionObjectId ||
        String(item.collisionObjectId?.name || "") === spec.collisionObjectId.name)
    );
    yyText = removedEvent.text;
    removed = removedEvent.removed;
    if (!removed) {
      throw new Error(`Event not found: ${spec.normalizedName} (${spec.eventType}/${spec.eventNum}) on ${objectName}`);
    }

    const backupRoot = this.backup();
    const relativeObject = path.relative(this.projectRoot, objectFile);
    const backupObject = path.join(backupRoot, relativeObject);
    fs.mkdirSync(path.dirname(backupObject), { recursive: true });
    fs.copyFileSync(path.join(objectDir, `${objectName}.yy`), backupObject);

    writeGmYyText(objectFile, yyText);
    const gmlFile = path.join(objectDir, spec.fileName);
    let gmlRemoved = false;
    if (fs.existsSync(gmlFile)) {
      const relativeGml = path.relative(this.projectRoot, gmlFile);
      const backupGml = path.join(backupRoot, relativeGml);
      fs.mkdirSync(path.dirname(backupGml), { recursive: true });
      fs.copyFileSync(gmlFile, backupGml);
      rmWithRetrySync(gmlFile, { force: true });
      gmlRemoved = true;
    }
    return {
      backup: path.relative(this.projectRoot, backupRoot).replace(/\\/g, "/"),
      targetPath: `objects/${objectName}/${objectName}.yy`,
      eventFile: spec.fileName,
      eventType: spec.eventType,
      eventNum: spec.eventNum,
      gmlRemoved,
      description: description ? String(description) : undefined,
      method: "object-event-delete"
    };
  }

  updateRoomInstance({ roomName, instanceName, objectName, action, x, y, creationCode, description }) {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(String(roomName || ""))) {
      throw new Error("Invalid room resource name");
    }
    if (!["move", "delete", "set_code"].includes(String(action || ""))) {
      throw new Error("Invalid room_update_instance action");
    }
    const roomPath = path.join(this.projectRoot, "rooms", roomName, `${roomName}.yy`);
    if (!fs.existsSync(roomPath)) throw new Error(`Room file not found: rooms/${roomName}/${roomName}.yy`);
    this.ensureResourceInYyp({
      name: roomName,
      path: `rooms/${roomName}/${roomName}.yy`,
      resourceType: "room"
    });

    let text = fs.readFileSync(roomPath, "utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    let parsed;
    try {
      parsed = JSON.parse(stripTrailingCommas(text));
    } catch (error) {
      throw new Error(`Failed to parse room: ${roomName}`);
    }

    const matches = [];
    const visit = (node, layerName = "") => {
      if (!node || typeof node !== "object") return;
      const isLayer = node["$GMRInstanceLayer"] !== undefined || node.resourceType === "GMRInstanceLayer";
      const currentLayer = isLayer ? String(node.name || node["%Name"] || "") : layerName;
      if (Array.isArray(node.instances)) {
        for (const instance of node.instances) {
          const name = String(instance.name || instance["%Name"] || "");
          const objName = String(instance.objectId?.name || "");
          if (!name) continue;
          matches.push({
            name,
            objectName: objName,
            layerName: currentLayer,
            x: Number(instance.x || 0),
            y: Number(instance.y || 0),
            hasCreationCode: instance.hasCreationCode === true
          });
        }
      }
      if (Array.isArray(node.layers)) node.layers.forEach((child) => visit(child, currentLayer));
    };
    (Array.isArray(parsed.layers) ? parsed.layers : []).forEach((layer) => visit(layer));

    let target;
    if (String(instanceName || "").trim()) {
      target = matches.find((item) => item.name === String(instanceName).trim());
      if (!target) {
        throw new Error(`Instance not found: ${instanceName}`);
      }
    } else if (String(objectName || "").trim()) {
      const objectMatches = matches.filter((item) => item.objectName === String(objectName).trim());
      if (objectMatches.length === 0) {
        throw new Error(`Object instance not found: ${objectName} in ${roomName}`);
      }
      if (objectMatches.length > 1) {
        throw new Error(
          `Ambiguous object instances: ${objectName} (${objectMatches.length} matches) — ` +
          JSON.stringify(objectMatches.map((item) => ({
            name: item.name,
            layer: item.layerName,
            x: item.x,
            y: item.y
          })))
        );
      }
      target = objectMatches[0];
    } else {
      throw new Error("Either instanceName or objectName is required");
    }

    const backupRoot = this.backup();
    const roomRelative = path.relative(this.projectRoot, roomPath);
    const backupRoom = path.join(backupRoot, roomRelative);
    fs.mkdirSync(path.dirname(backupRoom), { recursive: true });
    fs.copyFileSync(roomPath, backupRoom);

    if (action === "move") {
      const nextX = Number(x);
      const nextY = Number(y);
      if (!Number.isFinite(nextX) || !Number.isFinite(nextY)) {
        throw new Error("move action requires finite numeric x and y");
      }
      const instanceBounds = findInstanceObjectBounds(text, target.name);
      if (!instanceBounds) throw new Error(`Could not locate instance in room: ${target.name}`);
      let instanceChunk = text.slice(instanceBounds.openIndex, instanceBounds.closeIndex + 1);
      if (!instanceChunk.includes("\"$GMRInstance\"") && !/"resourceType"\s*:\s*"GMRInstance"/.test(instanceChunk)) {
        throw new Error(`Could not verify instance object: ${target.name}`);
      }
      instanceChunk = instanceChunk
        .replace(/("x"\s*:\s*)[-+]?(?:\d+\.?\d*|\.\d+)/, `$1${nextX}`)
        .replace(/("y"\s*:\s*)[-+]?(?:\d+\.?\d*|\.\d+)/, `$1${nextY}`);
      text = `${text.slice(0, instanceBounds.openIndex)}${instanceChunk}${text.slice(instanceBounds.closeIndex + 1)}`;
    } else if (action === "delete") {
      const instanceBounds = findInstanceObjectBounds(text, target.name);
      if (!instanceBounds) throw new Error(`Could not locate instance in room: ${target.name}`);
      let instanceChunk = text.slice(instanceBounds.openIndex, instanceBounds.closeIndex + 1);
      if (!instanceChunk.includes("\"$GMRInstance\"") && !/"resourceType"\s*:\s*"GMRInstance"/.test(instanceChunk)) {
        throw new Error(`Could not verify instance object: ${target.name}`);
      }
      let start = instanceBounds.openIndex;
      let end = instanceBounds.closeIndex + 1;
      let nextIdx = end;
      while (nextIdx < text.length && /\s/.test(text[nextIdx])) nextIdx += 1;
      if (text[nextIdx] === ",") {
        end = nextIdx + 1;
      } else {
        let prevIdx = start - 1;
        while (prevIdx >= 0 && /\s/.test(text[prevIdx])) prevIdx -= 1;
        if (prevIdx >= 0 && text[prevIdx] === ",") start = prevIdx;
      }
      text = `${text.slice(0, start)}${text.slice(end)}`;
      const creationOrder = removeJsonArrayObjects(text, "instanceCreationOrder", (item) => item.name === target.name);
      text = creationOrder.text;

      const creationCodePath = path.join(this.projectRoot, "rooms", roomName, `InstanceCreationCode_${target.name}.gml`);
      if (fs.existsSync(creationCodePath)) {
        const relativeCode = path.relative(this.projectRoot, creationCodePath);
        const backupCode = path.join(backupRoot, relativeCode);
        fs.mkdirSync(path.dirname(backupCode), { recursive: true });
        fs.copyFileSync(creationCodePath, backupCode);
        rmWithRetrySync(creationCodePath, { force: true });
      }
    } else if (action === "set_code") {
      const codeText = String(creationCode ?? "");
      const codePath = path.join(this.projectRoot, "rooms", roomName, `InstanceCreationCode_${target.name}.gml`);
      const instanceBounds = findInstanceObjectBounds(text, target.name);
      if (!instanceBounds) throw new Error(`Could not locate instance in room: ${target.name}`);
      let instanceChunk = text.slice(instanceBounds.openIndex, instanceBounds.closeIndex + 1);
      if (!instanceChunk.includes("\"$GMRInstance\"") && !/"resourceType"\s*:\s*"GMRInstance"/.test(instanceChunk)) {
        throw new Error(`Could not verify instance object: ${target.name}`);
      }
      if (/\"hasCreationCode\"\s*:\s*(?:true|false)/.test(instanceChunk)) {
        instanceChunk = instanceChunk.replace(
          /\"hasCreationCode\"\s*:\s*(?:true|false)/,
          `"hasCreationCode":${codeText.trim() ? "true" : "false"}`
        );
      } else {
        instanceChunk = instanceChunk.replace(/\}$/, `,"hasCreationCode":${codeText.trim() ? "true" : "false"},}`);
      }
      text = `${text.slice(0, instanceBounds.openIndex)}${instanceChunk}${text.slice(instanceBounds.closeIndex + 1)}`;

      if (!codeText.trim()) {
        if (fs.existsSync(codePath)) {
          const relativeCode = path.relative(this.projectRoot, codePath);
          const backupCode = path.join(backupRoot, relativeCode);
          fs.mkdirSync(path.dirname(backupCode), { recursive: true });
          fs.copyFileSync(codePath, backupCode);
          rmWithRetrySync(codePath, { force: true });
        }
      } else {
        if (fs.existsSync(codePath)) {
          const relativeCode = path.relative(this.projectRoot, codePath);
          const backupCode = path.join(backupRoot, relativeCode);
          fs.mkdirSync(path.dirname(backupCode), { recursive: true });
          fs.copyFileSync(codePath, backupCode);
        }
        writeTextAtomicSync(codePath, codeText.replace(/\r\n/g, "\n").replace(/\r/g, "\n"));
      }
    }

    writeGmYyText(roomPath, text);
    return {
      backup: path.relative(this.projectRoot, backupRoot).replace(/\\/g, "/"),
      targetPath: `rooms/${roomName}/${roomName}.yy`,
      instance: target,
      action,
      description: description ? String(description) : undefined,
      method: "room-instance-update"
    };
  }

  deleteResource({ resourceType, name, description }) {
    const type = String(resourceType || "").toLowerCase();
    if (!["object", "script", "room", "shader", "animcurve", "font", "sequence"].includes(type)) {
      throw new Error("Invalid delete_resource resourceType");
    }
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(name || ""))) {
      throw new Error(`Invalid ${type} resource name`);
    }
    const folderName = ({
      object: "objects",
      script: "scripts",
      room: "rooms",
      shader: "shaders",
      animcurve: "animcurves",
      font: "fonts",
      sequence: "sequences"
    })[type];
    const resourceDir = path.join(this.projectRoot, folderName, name);
    if (!fs.existsSync(resourceDir) || !fs.statSync(resourceDir).isDirectory()) {
      throw new Error(`Resource folder not found: ${folderName}/${name}`);
    }
    const root = path.resolve(this.projectRoot);
    const resolvedDir = path.resolve(resourceDir);
    if (resolvedDir !== root && !resolvedDir.startsWith(`${root}${path.sep}`)) {
      throw new Error("Refusing to delete a resource outside the project");
    }

    const warnings = [];
    if (type === "object") {
      const roomsRoot = path.join(this.projectRoot, "rooms");
      if (fs.existsSync(roomsRoot)) {
        for (const roomEntry of fs.readdirSync(roomsRoot, { withFileTypes: true })) {
          if (!roomEntry.isDirectory()) continue;
          const roomFile = path.join(roomsRoot, roomEntry.name, `${roomEntry.name}.yy`);
          if (!fs.existsSync(roomFile)) continue;
          try {
            const room = JSON.parse(stripTrailingCommas(fs.readFileSync(roomFile, "utf8")));
            let count = 0;
            const visit = (node) => {
              if (!node || typeof node !== "object") return;
              if (Array.isArray(node.instances)) {
                count += node.instances.filter((instance) =>
                  String(instance.objectId?.name || "") === name
                ).length;
              }
              if (Array.isArray(node.layers)) node.layers.forEach(visit);
            };
            (Array.isArray(room.layers) ? room.layers : []).forEach(visit);
            if (count > 0) {
              warnings.push(`삭제된 오브젝트 ${name}가 룸 ${roomEntry.name}에 ${count}개 인스턴스로 남아 있습니다.`);
            }
          } catch {}
        }
      }
    }

    const backupRoot = this.backup();
    this.backupResourceDir(resourceDir, backupRoot);
    const resourceOrderPath = this.findResourceOrderPath();
    if (resourceOrderPath && fs.existsSync(resourceOrderPath)) {
      const relativeOrder = path.relative(this.projectRoot, resourceOrderPath);
      const backupOrder = path.join(backupRoot, relativeOrder);
      fs.mkdirSync(path.dirname(backupOrder), { recursive: true });
      fs.copyFileSync(resourceOrderPath, backupOrder);
    }

    if (!this.yypPath) throw new Error("No .yyp project is available for resource deletion");
    let yypText = fs.readFileSync(this.yypPath, "utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const resourcePath = `${folderName}/${name}/${name}.yy`;
    const resourceRemoval = removeJsonArrayObjects(yypText, "resources", (item) =>
      String(item.id?.name || "") === name ||
      String(item.id?.path || "") === resourcePath
    );
    yypText = resourceRemoval.text;
    if (!resourceRemoval.removed) {
      throw new Error(`Resource not found in .yyp resources: ${resourcePath}`);
    }
    if (type === "room") {
      yypText = removeJsonArrayObjects(yypText, "RoomOrderNodes", (item) =>
        String(item.roomId?.name || "") === name ||
        String(item.roomId?.path || "") === resourcePath
      ).text;
    }
    writeTextAtomicSync(this.yypPath, yypText);
    if (resourceOrderPath && fs.existsSync(resourceOrderPath)) {
      let orderText = fs.readFileSync(resourceOrderPath, "utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      try {
        const parsed = parseGmJson(orderText);
        if (Array.isArray(parsed.ResourceOrderSettings)) {
          parsed.ResourceOrderSettings = parsed.ResourceOrderSettings.filter((item) =>
            String(item.name || "") !== name &&
            String(item.path || "") !== resourcePath
          );
          writeTextAtomicSync(resourceOrderPath, stringifyYy(parsed));
        }
      } catch (error) {
        throw new Error(`Failed to safely update ${path.basename(resourceOrderPath)}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    rmWithRetrySync(resourceDir, { recursive: true, force: true });

    return {
      backup: path.relative(this.projectRoot, backupRoot).replace(/\\/g, "/"),
      targetPath: `${folderName}/${name}`,
      resourceType: type,
      name,
      warnings,
      description: description ? String(description) : undefined,
      method: "resource-delete"
    };
  }

  async upsertObject({ name, sprite, parent, solid, visible, persistent, events = [] }) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(name || ""))) {
      throw new Error("Invalid object resource name");
    }
    const objectDir = path.join(this.projectRoot, "objects", name);
    const objectFile = path.join(objectDir, `${name}.yy`);
    let created = false;
    if (!fs.existsSync(objectDir)) {
      await this.createObject({ name, createGml: "", onConflict: "error" });
      created = true;
    }
    if (!fs.existsSync(objectFile)) throw new Error(`Object file not found: objects/${name}/${name}.yy`);
    this.ensureResourceInYyp({
      name,
      path: `objects/${name}/${name}.yy`,
      resourceType: "object"
    });

    let yyText = fs.readFileSync(objectFile, "utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (typeof solid === "boolean") yyText = this.replaceYyScalarProperty(yyText, "solid", solid);
    if (typeof visible === "boolean") yyText = this.replaceYyScalarProperty(yyText, "visible", visible);
    if (typeof persistent === "boolean") yyText = this.replaceYyScalarProperty(yyText, "persistent", persistent);
    if (sprite !== undefined) yyText = this.replaceYyReferenceProperty(yyText, "spriteId", sprite, "sprites");
    if (parent !== undefined) yyText = this.replaceYyReferenceProperty(yyText, "parentObjectId", parent, "objects");

    const backupRoot = this.backup();
    const relativeObject = path.relative(this.projectRoot, objectFile);
    const backupObject = path.join(backupRoot, relativeObject);
    fs.mkdirSync(path.dirname(backupObject), { recursive: true });
    fs.copyFileSync(objectFile, backupObject);
    writeGmYyText(objectFile, yyText);

    const eventResults = [];
    if (Array.isArray(events)) {
      for (const eventInput of events) {
        if (typeof eventInput === "string") {
          eventResults.push(await this.upsertObjectEvent({
            objectName: name,
            event: eventInput,
            mode: "replace",
            code: ""
          }));
        } else if (eventInput && typeof eventInput === "object") {
          eventResults.push(await this.upsertObjectEvent({
            objectName: name,
            event: eventInput.event,
            mode: eventInput.mode || "replace",
            code: eventInput.code || "",
            search: eventInput.search,
            description: eventInput.description
          }));
        }
      }
    }
    return {
      backup: path.relative(this.projectRoot, backupRoot).replace(/\\/g, "/"),
      targetPath: `objects/${name}`,
      created,
      events: eventResults,
      method: "object-upsert"
    };
  }

  upsertFont({
    name,
    fontName,
    size,
    bold,
    italic,
    antiAlias,
    usesSDF,
    rangePresets,
    customRanges,
    description
  }) {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(String(name || ""))) {
      throw new Error("Invalid font resource name");
    }
    const fontDir = path.join(this.projectRoot, "fonts", name);
    const fontFile = path.join(fontDir, `${name}.yy`);
    const created = !fs.existsSync(fontFile);
    const backupRoot = this.backup();

    let font;
    if (created) {
      fs.mkdirSync(fontDir, { recursive: true });
      let template = null;
      const fontsRoot = path.join(this.projectRoot, "fonts");
      if (fs.existsSync(fontsRoot)) {
        for (const entry of fs.readdirSync(fontsRoot, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const candidate = path.join(fontsRoot, entry.name, `${entry.name}.yy`);
          if (!fs.existsSync(candidate)) continue;
          try {
            template = JSON.parse(stripTrailingCommas(fs.readFileSync(candidate, "utf8")));
            if (template.resourceType === "GMFont" || template.$GMFont !== undefined || template["$GMFont"] !== undefined) break;
          } catch {}
        }
      }
      font = template ? JSON.parse(JSON.stringify(template)) : {
        "$GMFont": "",
        "%Name": name,
        AntiAlias: 1,
        applyKerning: 0,
        ascender: 0,
        ascenderOffset: 0,
        bold: false,
        canGenerateBitmap: true,
        charset: 0,
        first: 0,
        fontName: "Arial",
        glyphOperations: 0,
        glyphs: {},
        hinting: 0,
        includeTTF: false,
        interpreter: 0,
        italic: false,
        kerningPairs: [],
        lineHeight: 0,
        maintainGms1Font: false,
        name,
        parent: { name: "Fonts", path: "folders/Fonts.yy" },
        pointRounding: 0,
        ranges: [],
        regenerateBitmap: false,
        resourceType: "GMFont",
        resourceVersion: "2.0",
        sampleText: null,
        sdfSpread: 8,
        size: 12.0,
        styleName: "Regular",
        textureGroupId: { name: "Default", path: "texturegroups/Default" },
        TTFName: "",
        usesSDF: true
      };
    } else {
      try {
        font = JSON.parse(stripTrailingCommas(fs.readFileSync(fontFile, "utf8")));
      } catch (error) {
        throw new Error(`Failed to parse font: ${name}`);
      }
      const relativeFont = path.relative(this.projectRoot, fontFile);
      const backupFont = path.join(backupRoot, relativeFont);
      fs.mkdirSync(path.dirname(backupFont), { recursive: true });
      fs.copyFileSync(fontFile, backupFont);
    }

    font["%Name"] = name;
    font.name = name;
    if (fontName !== undefined) font.fontName = String(fontName);
    if (size !== undefined) {
      const numericSize = Number(size);
      if (!Number.isFinite(numericSize) || numericSize <= 0) throw new Error("Font size must be a positive number");
      font.size = numericSize;
    } else if (created && !Number.isFinite(Number(font.size))) {
      font.size = 12.0;
    }
    if (bold !== undefined) {
      if (typeof bold !== "boolean") throw new Error("Font bold must be a boolean");
      font.bold = bold;
    } else if (created) {
      font.bold = false;
    }
    if (italic !== undefined) {
      if (typeof italic !== "boolean") throw new Error("Font italic must be a boolean");
      font.italic = italic;
    } else if (created) {
      font.italic = false;
    }
    if (antiAlias !== undefined) {
      if (![0, 1].includes(Number(antiAlias))) throw new Error("Font antiAlias must be 0 or 1");
      font.AntiAlias = Number(antiAlias);
    } else if (created) {
      font.AntiAlias = 1;
    }
    if (usesSDF !== undefined) {
      if (typeof usesSDF !== "boolean") throw new Error("Font usesSDF must be a boolean");
      font.usesSDF = usesSDF;
    } else if (created) {
      font.usesSDF = true;
    }
    if (rangePresets !== undefined || customRanges !== undefined) {
      const presets = rangePresets === undefined ? [] : rangePresets;
      for (const preset of Array.isArray(presets) ? presets : []) {
        if (!Object.prototype.hasOwnProperty.call(FONT_RANGE_PRESETS, String(preset))) {
          throw new Error(`Invalid font range preset: ${preset}`);
        }
      }
      font.ranges = mergeFontRanges(presets, customRanges);
    } else if (created) {
      font.ranges = mergeFontRanges(["ascii"], []);
    }
    if (created) {
      font.styleName = font.bold
        ? (font.italic ? "Bold Italic" : "Bold")
        : (font.italic ? "Italic" : "Regular");
    }

    fs.mkdirSync(fontDir, { recursive: true });
    writeGmYyText(fontFile, stringifyYy(font));
    this.ensureResourceInYyp({
      name,
      path: `fonts/${name}/${name}.yy`,
      resourceType: "font"
    });
    return {
      backup: path.relative(this.projectRoot, backupRoot).replace(/\\/g, "/"),
      targetPath: `fonts/${name}/${name}.yy`,
      created,
      ranges: font.ranges,
      description: description ? String(description) : undefined,
      method: "font-upsert"
    };
  }

  updateSoundProperties({
    soundName,
    volume,
    compression,
    channelType,
    sampleRate,
    bitRate,
    bitDepth,
    preload,
    audioGroup,
    description
  }) {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(String(soundName || ""))) {
      throw new Error("Invalid sound resource name");
    }
    const soundDir = path.join(this.projectRoot, "sounds", soundName);
    const soundFile = path.join(soundDir, `${soundName}.yy`);
    if (!fs.existsSync(soundDir) || !fs.existsSync(soundFile)) {
      throw new Error(`Sound not found: sounds/${soundName}/${soundName}.yy`);
    }

    const backupRoot = this.backup();
    const relativeSound = path.relative(this.projectRoot, soundFile);
    const backupSound = path.join(backupRoot, relativeSound);
    fs.mkdirSync(path.dirname(backupSound), { recursive: true });
    fs.copyFileSync(soundFile, backupSound);
    this.ensureResourceInYyp({
      name: soundName,
      path: `sounds/${soundName}/${soundName}.yy`,
      resourceType: "sound"
    });

    let sound;
    try {
      sound = JSON.parse(stripTrailingCommas(fs.readFileSync(soundFile, "utf8")));
    } catch (error) {
      throw new Error(`Failed to parse sound: ${soundName}`);
    }
    if (volume !== undefined) {
      const numericVolume = Number(volume);
      if (!Number.isFinite(numericVolume)) throw new Error("Sound volume must be a number");
      sound.volume = Math.max(0, Math.min(1, numericVolume));
    }
    if (compression !== undefined) {
      const compressionMap = {
        uncompressed: 0,
        compressed: 1,
        uncompressed_on_load: 2,
        compressed_streamed: 3
      };
      if (!Object.prototype.hasOwnProperty.call(compressionMap, String(compression))) {
        throw new Error(`Invalid sound compression: ${compression}`);
      }
      sound.compression = compressionMap[String(compression)];
    }
    if (channelType !== undefined) {
      const channelMap = { mono: 0, stereo: 1, "3d": 2 };
      if (!Object.prototype.hasOwnProperty.call(channelMap, String(channelType))) {
        throw new Error(`Invalid sound channelType: ${channelType}`);
      }
      sound.channelFormat = channelMap[String(channelType)];
    }
    if (sampleRate !== undefined) {
      const numericSampleRate = Number(sampleRate);
      if (!Number.isInteger(numericSampleRate) || numericSampleRate <= 0) throw new Error("Sound sampleRate must be a positive integer");
      sound.sampleRate = numericSampleRate;
    }
    if (bitRate !== undefined) {
      const numericBitRate = Number(bitRate);
      if (!Number.isFinite(numericBitRate) || numericBitRate < 0) throw new Error("Sound bitRate must be a non-negative number");
      sound.bitRate = numericBitRate;
    }
    if (bitDepth !== undefined) {
      const numericBitDepth = Number(bitDepth);
      if (!Number.isInteger(numericBitDepth) || numericBitDepth <= 0) throw new Error("Sound bitDepth must be a positive integer");
      sound.bitDepth = numericBitDepth;
    }
    if (preload !== undefined) {
      if (typeof preload !== "boolean") throw new Error("Sound preload must be a boolean");
      sound.preload = preload;
    }
    if (audioGroup !== undefined) {
      const groupName = String(audioGroup || "").trim();
      if (!groupName) throw new Error("Sound audioGroup must be a non-empty string");
      sound.audioGroupId = {
        name: groupName,
        path: `audiogroups/${groupName}`
      };
    }
    writeGmYyText(soundFile, stringifyYy(sound));
    return {
      backup: path.relative(this.projectRoot, backupRoot).replace(/\\/g, "/"),
      targetPath: `sounds/${soundName}/${soundName}.yy`,
      soundName,
      method: "sound-properties-update"
    };
  }

  upsertSequence(request) {
    const { name, tracks = [] } = request;
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(String(name || ""))) {
      throw new Error("Invalid sequence resource name");
    }
    const sequenceDir = path.join(this.projectRoot, "sequences", name);
    const sequenceFile = path.join(sequenceDir, `${name}.yy`);
    const created = !fs.existsSync(sequenceFile);
    const backupRoot = this.backup();
    if (!created) {
      const relativeSequence = path.relative(this.projectRoot, sequenceFile);
      const backupSequence = path.join(backupRoot, relativeSequence);
      fs.mkdirSync(path.dirname(backupSequence), { recursive: true });
      fs.copyFileSync(sequenceFile, backupSequence);
    }

    const original = created ? null : parseGmJson(fs.readFileSync(sequenceFile, "utf8"));
    const compiled = buildSequenceStructure({
      ...request,
      length: request.length ?? original?.length ?? 60,
      projectRoot: this.projectRoot
    });
    const sequence = created ? compiled : mergeSequenceEdits(original, compiled, request);
    fs.mkdirSync(sequenceDir, { recursive: true });
    writeGmYy(sequenceFile, sequence);
    this.ensureResourceInYyp({
      name,
      path: `sequences/${name}/${name}.yy`,
      resourceType: "sequence"
    });
    return {
      backup: path.relative(this.projectRoot, backupRoot).replace(/\\/g, "/"),
      targetPath: `sequences/${name}/${name}.yy`,
      created,
      tracks: Array.isArray(tracks) ? tracks.length : 0,
      method: "sequence-upsert"
    };
  }

  async upsertScript({ name, mode = "replace", code = "", search, description }) {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(String(name || ""))) {
      throw new Error("Invalid script resource name");
    }
    const scriptDir = path.join(this.projectRoot, "scripts", name);
    const scriptFile = path.join(scriptDir, `${name}.gml`);
    const scriptYy = path.join(scriptDir, `${name}.yy`);
    const created = !fs.existsSync(scriptDir);
    const backupRoot = this.backup();
    this.ensureResourceInYyp({
      name,
      path: `scripts/${name}/${name}.yy`,
      resourceType: "script"
    });

    if (created) {
      fs.mkdirSync(scriptDir, { recursive: true });
      writeGmYyText(scriptYy, `{
  "$GMScript":"v1",
  "%Name":"${name}",
  "isCompatibility":false,
  "isDnD":false,
  "name":"${name}",
  "parent":{
    "name":"Scripts",
    "path":"folders/Scripts.yy",
  },
  "resourceType":"GMScript",
  "resourceVersion":"2.0",
}
`);
      writeTextAtomicSync(scriptFile, String(code ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n"));
    } else {
      if (!fs.existsSync(scriptYy)) throw new Error(`Script metadata file not found: scripts/${name}/${name}.yy`);
      const relativeYy = path.relative(this.projectRoot, scriptYy);
      const backupYy = path.join(backupRoot, relativeYy);
      fs.mkdirSync(path.dirname(backupYy), { recursive: true });
      fs.copyFileSync(scriptYy, backupYy);
      let originalGml = fs.existsSync(scriptFile)
        ? fs.readFileSync(scriptFile, "utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n")
        : "";
      if (fs.existsSync(scriptFile)) {
        const relativeGml = path.relative(this.projectRoot, scriptFile);
        const backupGml = path.join(backupRoot, relativeGml);
        fs.mkdirSync(path.dirname(backupGml), { recursive: true });
        fs.copyFileSync(scriptFile, backupGml);
      }
      const finalGml = fs.existsSync(scriptFile)
        ? applyTextMode(originalGml, mode, code, search)
        : String(code ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      writeTextAtomicSync(scriptFile, finalGml);
    }
    return {
      backup: path.relative(this.projectRoot, backupRoot).replace(/\\/g, "/"),
      targetPath: `scripts/${name}/${name}.gml`,
      created,
      description: description ? String(description) : undefined,
      method: "script-upsert"
    };
  }

  upsertRoom({ name }) {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(String(name || ""))) {
      throw new Error("Invalid room resource name");
    }
    const roomFile = path.join(this.projectRoot, "rooms", name, `${name}.yy`);
    if (!fs.existsSync(roomFile)) throw new Error(`Room file not found: rooms/${name}/${name}.yy`);
    return this.ensureResourceInYyp({
      name,
      path: `rooms/${name}/${name}.yy`,
      resourceType: "room"
    });
  }

  upsertShader({ name }) {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(String(name || ""))) {
      throw new Error("Invalid shader resource name");
    }
    const shaderFile = path.join(this.projectRoot, "shaders", name, `${name}.yy`);
    if (!fs.existsSync(shaderFile)) throw new Error(`Shader file not found: shaders/${name}/${name}.yy`);
    return this.ensureResourceInYyp({
      name,
      path: `shaders/${name}/${name}.yy`,
      resourceType: "shader"
    });
  }

  upsertAnimcurve({ name }) {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(String(name || ""))) {
      throw new Error("Invalid animation curve resource name");
    }
    const animCurveFile = path.join(this.projectRoot, "animcurves", name, `${name}.yy`);
    if (!fs.existsSync(animCurveFile)) throw new Error(`Animation curve file not found: animcurves/${name}/${name}.yy`);
    return this.ensureResourceInYyp({
      name,
      path: `animcurves/${name}/${name}.yy`,
      resourceType: "animcurve"
    });
  }

  async addInstance({ roomName, objectName, x = 0, y = 0, layer = "World", createLayerIfMissing = false, onConflict = "error" }) {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(String(roomName || "")) ||
        !/^[A-Za-z][A-Za-z0-9_]*$/.test(String(objectName || ""))) {
      throw new Error("Invalid room or object name");
    }
    const roomPath = path.join(this.projectRoot, "rooms", roomName, `${roomName}.yy`);
    const objectPath = path.join(this.projectRoot, "objects", objectName, `${objectName}.yy`);
    if (!fs.existsSync(roomPath)) throw new Error(`Room file not found: rooms/${roomName}/${roomName}.yy`);
    if (!fs.existsSync(objectPath)) throw new Error(`Object file not found: objects/${objectName}/${objectName}.yy`);
    this.ensureResourceInYyp({
      name: roomName,
      path: `rooms/${roomName}/${roomName}.yy`,
      resourceType: "room"
    });
    this.ensureResourceInYyp({
      name: objectName,
      path: `objects/${objectName}/${objectName}.yy`,
      resourceType: "object"
    });
    const backupRoot = this.backup();
    const relative = path.relative(this.projectRoot, roomPath);
    const backupPath = path.join(backupRoot, relative);
    fs.mkdirSync(path.dirname(backupPath), { recursive: true });
    fs.copyFileSync(roomPath, backupPath);
    let text = fs.readFileSync(roomPath, "utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const instanceName = `inst_${crypto.randomBytes(4).toString("hex").toUpperCase().slice(0, 8)}`;
    const instance = `{"$GMRInstance":"v4","%Name":"${instanceName}","colour":4294967295,"frozen":false,"hasCreationCode":false,"ignore":false,"imageIndex":0,"imageSpeed":1.0,"inheritCode":false,"inheritedItemId":null,"inheritItemSettings":false,"isDnd":false,"name":"${instanceName}","objectId":{"name":"${objectName}","path":"objects/${objectName}/${objectName}.yy",},"properties":[],"resourceType":"GMRInstance","resourceVersion":"2.0","rotation":0.0,"scaleX":1.0,"scaleY":1.0,"x":${Number.isFinite(Number(x)) ? Number(x) : 0},"y":${Number.isFinite(Number(y)) ? Number(y) : 0},}`;

    text = insertJsonArrayItem(
      text,
      "instanceCreationOrder",
      `{"name":"${instanceName}","path":"rooms/${roomName}/${roomName}.yy",},`,
      [new RegExp(`"name"\\s*:\\s*"${instanceName}"`)]
    );

    let parsedRoom = null;
    try {
      parsedRoom = parseGmJson(text);
    } catch {}
    const collectInstanceLayers = (layers) => {
      const names = [];
      const visit = (item) => {
        if (!item || typeof item !== "object") return;
        if (item["$GMRInstanceLayer"] !== undefined || item.resourceType === "GMRInstanceLayer") {
          const name = item.name || item["%Name"];
          if (typeof name === "string" && name.trim()) names.push(name);
        }
        if (Array.isArray(item.layers)) item.layers.forEach(visit);
      };
      (Array.isArray(layers) ? layers : []).forEach(visit);
      return [...new Set(names)];
    };
    let availableLayers = collectInstanceLayers(parsedRoom?.layers);
    let layerAdjustment = null;
    if (availableLayers.length === 1 && createLayerIfMissing !== true && (!String(layer || "").trim() || !availableLayers.includes(String(layer)))) {
      const originalLayer = String(layer || "").trim() || "(empty)";
      const soleLayer = availableLayers[0];
      layerAdjustment = { from: originalLayer, to: soleLayer };
      layer = soleLayer;
    }
    if (!availableLayers.includes(layer) && createLayerIfMissing) {
      const safeLayerName = String(layer).replace(/"/g, "\\\"");
      const layerJson = `{"$GMRInstanceLayer":"","%Name":"${safeLayerName}","depth":0,"effectEnabled":true,"effectType":null,"gridX":32,"gridY":32,"hierarchyFrozen":false,"inheritLayerDepth":false,"inheritLayerSettings":false,"inheritSubLayers":true,"inheritVisibility":true,"instances":[],"layers":[],"name":"${safeLayerName}","properties":[],"resourceType":"GMRInstanceLayer","resourceVersion":"2.0","userdefinedDepth":false,"visible":true,}`;
      text = insertJsonArrayItem(
        text,
        "layers",
        layerJson,
        [new RegExp(`"name"\\s*:\\s*"${safeLayerName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`)]
      );
      try {
        parsedRoom = parseGmJson(text);
        availableLayers = collectInstanceLayers(parsedRoom?.layers);
      } catch {}
    }
    if (!availableLayers.includes(layer)) {
      throw new Error(`Instance layer not found: ${layer}${availableLayers.length ? ` (사용 가능: ${availableLayers.join(", ")})` : " (사용 가능: 없음)"}`);
    }

    const layerMarkers = [
      ...text.matchAll(/"resourceType"\s*:\s*"GMRInstanceLayer"/g),
      ...text.matchAll(/"\$GMRInstanceLayer"\s*:/g)
    ].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    let layerFromIndex = -1;
    for (const marker of layerMarkers) {
      const markerIndex = marker.index ?? -1;
      const objectStart = text.lastIndexOf("{", markerIndex);
      const objectSlice = text.slice(objectStart, Math.min(text.length, markerIndex + 180));
      const nameMatch = /"name"\s*:\s*"([^"]+)"/.exec(objectSlice) || /"%Name"\s*:\s*"([^"]+)"/.exec(objectSlice);
      if (nameMatch?.[1] === layer) {
        layerFromIndex = objectStart;
        break;
      }
    }
    if (layerFromIndex < 0) {
      throw new Error(`Instance layer not found: ${layer}${availableLayers.length ? ` (사용 가능: ${availableLayers.join(", ")})` : " (사용 가능: 없음)"}`);
    }
    const instancesBounds = findJsonArrayBounds(text, /"instances"\s*:\s*\[/, layerFromIndex);
    if (!instancesBounds) {
      throw new Error(`Instance array not found for layer: ${layer}${availableLayers.length ? ` (사용 가능: ${availableLayers.join(", ")})` : ""}`);
    }
    text = insertJsonArrayItem(
      text,
      /"instances"\s*:\s*\[/,
      instance,
      [new RegExp(`"%Name"\\s*:\\s*"${instanceName}"`)],
      instancesBounds.openIndex
    );
    writeGmYyText(roomPath, text);
    return {
      backup: path.relative(this.projectRoot, backupRoot).replace(/\\/g, "/"),
      targetPath: `rooms/${roomName}/${roomName}.yy`,
      method: "room-instance",
      layerAdjustment
    };
  }

  backupResourceDir(sourceDir, backupRoot) {
    if (!fs.existsSync(sourceDir)) return;
    const relative = path.relative(this.projectRoot, sourceDir);
    const target = path.join(backupRoot, relative);
    fs.cpSync(sourceDir, target, { recursive: true });
  }

  async applyGmlFile({ relativePath, content, edits, name }) {
    if (!relativePath || path.extname(relativePath).toLowerCase() !== ".gml") {
      throw new Error("Only .gml files can be applied as GML resources");
    }
    const target = path.resolve(this.projectRoot, relativePath);
    const root = path.resolve(this.projectRoot);
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
      throw new Error("Refusing to apply a file outside the project");
    }
    const backupRoot = this.backup();
    if (fs.existsSync(target)) {
      const relative = path.relative(this.projectRoot, target);
      const backupPath = path.join(backupRoot, relative);
      fs.mkdirSync(path.dirname(backupPath), { recursive: true });
      fs.copyFileSync(target, backupPath);
    }
    let originalContent = fs.existsSync(target)
      ? fs.readFileSync(target, "utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n")
      : "";
    let finalContent;
    if (Array.isArray(edits) && edits.length) {
      if (!fs.existsSync(target)) throw new Error("매칭 실패: 대상 코드 구간을 찾을 수 없음");
      finalContent = originalContent;
      for (const edit of edits) {
        const oldText = String(edit?.oldText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
        const newText = String(edit?.newText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
        if (!oldText) throw new Error("매칭 실패: 대상 코드 구간을 찾을 수 없음");
        let matchCount = 0;
        let searchFrom = 0;
        while ((searchFrom = finalContent.indexOf(oldText, searchFrom)) >= 0) {
          matchCount += 1;
          searchFrom += oldText.length;
        }
        if (matchCount !== 1) {
          throw new Error(matchCount === 0
            ? "매칭 실패: 대상 코드 구간을 찾을 수 없음"
            : "매칭 실패: 대상 코드 구간이 여러 곳에 일치함");
        }
        finalContent = finalContent.replace(oldText, () => newText);
      }
    } else {
      finalContent = String(content ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    }
    const changedLines = calculateChangedLines(originalContent, finalContent);
    const warnings = [];
    const warningLocations = [];
    const addLineLocations = (pattern, warning) => {
      for (const match of finalContent.matchAll(pattern)) {
        const before = finalContent.slice(0, match.index);
        const line = before.split("\n").length;
        const codeLine = finalContent.split("\n")[line - 1]?.trim() || match[0];
        warnings.push(`${relativePath}:${line} — ${codeLine} — ${warning}`);
        warningLocations.push({ line, code: codeLine, reason: warning });
      }
    };
    addLineLocations(/room_goto\s*\(\s*["']/gi, "room_goto()에 문자열 리소스 이름이 전달되었습니다.");
    addLineLocations(/instance_create_(?:depth|layer)\s*\([^)]*,\s*["'](?:obj|o[A-Z])/gi, "instance_create_depth/layer()에 문자열 오브젝트 식별자가 전달되었습니다.");
    addLineLocations(/(?:sprite_index|object_index|mask_index)\s*=\s*["']/gi, "리소스 인덱스에 문자열 식별자가 대입되었습니다.");
    addLineLocations(/audio_play_sound\s*\(\s*["']/gi, "audio_play_sound()에 문자열 사운드 식별자가 전달되었습니다.");
    addLineLocations(/\binstance_create\s*\(/gi, "폐기된 instance_create()가 포함되었습니다.");
    addLineLocations(/\b(?:class\s+\w+|const\s+\w+\s*=)|=>|===|!==/gi, "비-GML 문법이 포함되었습니다.");
    addLineLocations(/\bkeyboard_check(?:_pressed|_released|_direct)?\s*\([^)]*\bord\s*\(\s*["']([a-z])["']\s*\)/g, "ord()에 소문자 문자 키가 전달되었습니다.");
    writeTextAtomicSync(target, finalContent);
    return {
      backup: path.relative(this.projectRoot, backupRoot).replace(/\\/g, "/"),
      method: "direct-write",
      warnings,
      warningLocations
    };
  }
}
