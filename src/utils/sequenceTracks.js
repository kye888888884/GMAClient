import { assetKeyframe, keyframeStore, sequenceKey } from "../../project/sequenceKeyframes.js";
import { sequenceTrack } from "../../project/sequenceTracks.js";
import { evaluateGraphicTrack, getGraphicSpriteName, evaluateRealTrack } from "./sequenceEval.ts";

export const group = (t) => t?.resourceType === "GMGroupTrack";
export const audio = (t) => t?.resourceType === "GMAudioTrack";
export const container = (t) => group(t) || ["GMClipMaskTrack", "GMClipMask_Mask", "GMClipMask_Subject"].includes(t?.resourceType);
export const movable = (t) => group(t) || audio(t) || ["GMGraphicTrack", "GMClipMaskTrack"].includes(t?.resourceType);
const treeCache = new WeakMap();

// Timeline row indices are just a view. No bookkeeping goes into the .yy.
export function trackTree(draft) {
  if (!draft) return { rows: [], tracks: [], roots: [] };
  const cached = treeCache.get(draft.tracks);
  if (cached) return cached;
  const rows = [];
  const visit = (tracks, parent) => (tracks || []).map((track, slot) => {
    const row = { track, parent, slot, index: rows.length, depth: parent ? parent.depth + 1 : 0 };
    rows.push(row);
    row.children = container(track) ? visit(track.tracks, row) : [];
    return row;
  });
  const roots = visit(draft.tracks, null);
  const tree = { rows, tracks: rows.map(row => row.track), roots };
  if (draft.tracks) treeCache.set(draft.tracks, tree);
  return tree;
}

export function replaceTrack(draft, index, replacement) {
  let row = trackTree(draft).rows[index];
  if (!row || row.track === replacement) return draft;
  while (row) {
    const parent = row.parent?.track ?? draft;
    const tracks = parent.tracks.slice();
    if (replacement) tracks[row.slot] = replacement;
    else tracks.splice(row.slot, 1);
    replacement = { ...parent, tracks };
    row = row.parent;
  }
  return replacement;
}

export function reparent(draft, index, targetIndex) {
  const { rows } = trackTree(draft);
  const src = rows[index], dest = rows[targetIndex];
  if (!movable(src?.track) || (targetIndex !== -1 && !group(dest?.track))) return draft;
  if ((src.parent?.index ?? -1) === targetIndex) return draft;
  for (let r = dest; r; r = r.parent) if (r === src) return draft;
  // Insert first or remove first would invalidate a path when moving to an ancestor.
  const visit = (tracks, parent) => {
    const next = [];
    let changed = false;
    tracks.forEach((track) => {
      if (track === src.track) { changed = true; return; }
      const children = container(track) && (Array.isArray(track.tracks) || track === dest?.track)
        ? visit(track.tracks || [], track) : track.tracks;
      if (children !== track.tracks) {
        next.push({ ...track, tracks: children });
        changed = true;
      } else next.push(track);
    });
    if (parent === dest?.track) { next.push(src.track); changed = true; }
    return changed ? next : tracks;
  };
  return { ...draft, tracks: visit(draft.tracks, undefined) };
}

export function makeGroup(name) {
  return sequenceTrack("GMGroupTrack", name, 19);
}

export function makeAudio(name, length, existing) {
  // ProjectTool uses AudioKeyframe. Respect an existing alternate project schema.
  const type = existing?.keyframes?.resourceType === "KeyframeStore<AssetSoundKeyframe>" ? "AssetSoundKeyframe" : "AudioKeyframe";
  const ref = { name, path: "sounds/" + name + "/" + name + ".yy" };
  return sequenceTrack("GMAudioTrack", name, 0, keyframeStore(type, [assetKeyframe(type, ref, length)]));
}

export function messageKey(frame, events) {
  return sequenceKey("MessageEventKeyframe", frame, { "0": {
    "$MessageEventKeyframe": "", Events: events, resourceType: "MessageEventKeyframe", resourceVersion: "2.0"
  } });
}

export const rowKey = (name, row) => name + ":" + row.index + ":" + (row.track.name || row.track["%Name"] || "");

export function paintHierarchy(view, frame, ctx, pool, drawSprite) {
  const layer = (slot) => {
    const canvas = pool[slot] ??= document.createElement("canvas");
    if (canvas.width !== ctx.canvas.width) canvas.width = ctx.canvas.width;
    if (canvas.height !== ctx.canvas.height) canvas.height = ctx.canvas.height;
    const surface = canvas.getContext("2d");
    surface.clearRect(0, 0, canvas.width, canvas.height);
    return surface;
  };
  function paint(rows, context, depth, alphaOnly = false) {
    for (const row of rows) {
      const { track, index, children } = row;
      if (view.hiddenTracks[rowKey(view.selectedName, row)]) continue;
      if (track.resourceType === "GMClipMaskTrack") {
        const subject = layer(depth), mask = layer(depth + 1);
        for (const part of children) {
          if (part.track.resourceType === "GMClipMask_Mask") paint([part], mask, depth + 2, true);
          if (part.track.resourceType === "GMClipMask_Subject") paint([part], subject, depth + 2, alphaOnly);
        }
        subject.save();
        subject.globalCompositeOperation = "destination-in";
        subject.drawImage(mask.canvas, 0, 0);
        subject.restore();
        context.drawImage(subject.canvas, 0, 0);
      } else if (container(track)) paint(children, context, depth, alphaOnly);
      else if (track.resourceType === "GMGraphicTrack") {
        let values;
        for (const clip of track.keyframes?.Keyframes || []) {
          if (clip.Disabled || frame < clip.Key || frame >= clip.Key + clip.Length) continue;
          values ??= evaluateGraphicTrack(track, frame, frame);
          drawSprite(context, index, getGraphicSpriteName(track, clip), values, alphaOnly);
        }
      }
    }
  }
  paint(trackTree(view.draft).roots, ctx, 0);
}

export function createAudioPreview(onError) {
  const playing = new Map();
  let previous = -1;
  function stop() {
    for (const sound of playing.values()) sound.pause();
    playing.clear();
    previous = -1;
  }
  function sync(view, frame, fps) {
    if (frame < previous - 1) stop();
    previous = frame;
    for (const sound of playing.values()) sound.activeClip = false;
    for (const row of trackTree(view.draft).rows) {
      const { track } = row;
      if (!audio(track)) continue;
      let ancestor = row;
      while (ancestor && !view.hiddenTracks[rowKey(view.selectedName, ancestor)]) ancestor = ancestor.parent;
      if (ancestor) continue;
      for (const clip of track.keyframes?.Keyframes || []) {
        const ch = clip.Channels?.[0];
        const name = ch?.Id?.name;
        if (!name || clip.Disabled || frame < clip.Key || frame >= clip.Key + clip.Length) continue;
        let sound = playing.get(clip);
        const gain = track.tracks?.find(t => ["volume", "gain"].includes(t.name));
        const volume = gain?.keyframes?.Keyframes?.length ? evaluateRealTrack(gain, frame) : 1;
        const offset = (frame - clip.Key) / fps;
        if (!sound) {
          sound = new Audio("/local/sounds/" + encodeURIComponent(name) + "/audio");
          playing.set(clip, sound);
          sound.loop = ch.Mode === 1;
          sound.currentTime = offset;
          sound.play().catch(error => {
            if (playing.has(clip) && error.name !== "AbortError") onError(name + " · " + error.message);
          });
        }
        sound.activeClip = true;
        sound.volume = Math.min(1, Math.max(0, (view.draft.volume ?? 1) * volume));
        const at = sound.loop && sound.duration ? offset % sound.duration : offset;
        if (sound.readyState >= 2 && !sound.ended && Math.abs(sound.currentTime - at) > 0.12) sound.currentTime = at;
      }
    }
    for (const [clip, sound] of playing) if (!sound.activeClip) { sound.pause(); playing.delete(clip); }
  }
  return { stop, sync };
}
