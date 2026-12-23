function applyPixelPatches(document, patches, key) {
  const byFrame = new Map();
  for (const patch of patches) {
    if (!byFrame.has(patch.frameId)) byFrame.set(patch.frameId, new Map());
    byFrame.get(patch.frameId).set(patch.layerId, patch[key]);
  }
  let changed = false;
  const frames = document.frames.map((frame) => {
    const edits = byFrame.get(frame.frameId);
    if (!edits) return frame;
    let changedFrame = false;
    const layers = frame.layers.map((layer) => {
      const imageData = edits.get(layer.id);
      if (!imageData || imageData === layer.imageData || imageData.width !== frame.width || imageData.height !== frame.height) return layer;
      changed = changedFrame = true;
      return { ...layer, imageData };
    });
    return changedFrame ? { ...frame, layers } : frame;
  });
  return changed ? { ...document, frames, dirty: true } : document;
}

export function recordPixelHistory(document, patches) {
  const changes = patches.filter(({ before, after }) => before && after && before !== after);
  if (!changes.length) return document;
  return { ...document, undo: [...document.undo, changes].slice(-50), redo: [] };
}

export function commitPixelHistory(document, patches) {
  const edited = applyPixelPatches(document, patches, "after");
  return edited === document ? document : recordPixelHistory(edited, patches);
}

function geometrySnapshot(document) {
  const { width, height } = document.frames[0];
  const { origin, collision } = document.properties;
  return { width, height, frames: document.frames, origin, collision };
}

export function recordResizeHistory(before, after) {
  const transaction = { kind: "resize", before: geometrySnapshot(before), after: geometrySnapshot(after) };
  return { ...after, undo: [...before.undo, transaction].slice(-50), redo: [] };
}

function restoreGeometry(document, snapshot) {
  const originalById = new Map(snapshot.frames.map((frame) => [frame.frameId, frame]));
  if (document.frames.length !== originalById.size || document.frames.some((frame) => !originalById.has(frame.frameId))) {
    return document;
  }
  const frames = [];
  for (const frame of document.frames) {
    const original = originalById.get(frame.frameId);
    const images = new Map(original.layers.map((layer) => [layer.id, layer.imageData]));
    if (frame.layers.length !== images.size || frame.layers.some((layer) => !images.has(layer.id))) return document;
    frames.push({ ...frame, width: snapshot.width, height: snapshot.height,
      layers: frame.layers.map((layer) => ({ ...layer, imageData: images.get(layer.id) })) });
  }
  return { ...document, frames, properties: { ...document.properties, origin: snapshot.origin, collision: snapshot.collision }, dirty: true };
}

export function insertFrameHistory(document, anchorId, added) {
  const index = document.frames.findIndex((frame) => frame.frameId === anchorId);
  if (index < 0 || !added.length) return document;
  const frames = [...document.frames];
  frames.splice(index + 1, 0, ...added);
  const entry = { kind: "insertFrames", anchorId, frames: added };
  return { ...document, frames, dirty: true, undo: [...document.undo, entry].slice(-50), redo: [] };
}

export function recordLayerHistory(document, frameId, beforeLayers, afterLayers, beforeLayerId, afterLayerId) {
  if (!beforeLayers || !afterLayers || beforeLayers === afterLayers) return document;
  const entry = { kind: "layers", frameId, beforeLayers, afterLayers, beforeLayerId, afterLayerId };
  return { ...document, undo: [...document.undo, entry].slice(-50), redo: [] };
}

function applyLayerSnapshot(document, frameId, layers) {
  const index = document.frames.findIndex((frame) => frame.frameId === frameId);
  if (index < 0 || !layers?.length) return document;
  const frames = document.frames.map((frame, i) => i === index
    ? { ...frame, layers: layers.map((layer) => ({ ...layer })) }
    : frame);
  return { ...document, frames, dirty: true };
}

function replayInsertion(document, transaction, direction) {
  const ids = new Set(transaction.frames.map((frame) => frame.frameId));
  if (direction === "undo") {
    const removed = document.frames.filter((frame) => ids.has(frame.frameId));
    if (!removed.length || removed.length === document.frames.length) return null;
    return { frames: document.frames.filter((frame) => !ids.has(frame.frameId)), entry: { ...transaction, frames: removed } };
  }
  const anchor = document.frames.findIndex((frame) => frame.frameId === transaction.anchorId);
  if (anchor < 0 || document.frames.some((frame) => ids.has(frame.frameId))) return null;
  const frames = [...document.frames];
  const savedIds = document.metadata?.frameIds;
  frames.splice(anchor + 1, 0, ...transaction.frames.map((frame) =>
    frame.savedId && savedIds && !savedIds.includes(frame.savedId) ? { ...frame, savedId: undefined } : frame));
  return { frames, entry: transaction };
}

export function replayPixelHistory(document, direction) {
  const opposite = direction === "undo" ? "redo" : "undo";
  const side = direction === "undo" ? "before" : "after";
  const stack = document[direction];
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    const transaction = stack[index];
    if (transaction.kind === "layers") {
      const layers = direction === "undo" ? transaction.beforeLayers : transaction.afterLayers;
      const restored = applyLayerSnapshot(document, transaction.frameId, layers);
      if (restored === document) continue;
      return {
        ...restored,
        [direction]: stack.slice(0, index),
        [opposite]: [...document[opposite], transaction].slice(-50)
      };
    }
    if (transaction.kind === "floatingCut") {
      const restored = transaction.patch ? applyPixelPatches(document, transaction.patch, side) : document;
      return { ...restored, [direction]: stack.slice(0, index),
        [opposite]: [...document[opposite], transaction].slice(-50) };
    }
    if (transaction.kind === "insertFrames") {
      const result = replayInsertion(document, transaction, direction);
      if (!result) continue;
      return { ...document, frames: result.frames, dirty: true, [direction]: stack.slice(0, index),
        [opposite]: [...document[opposite], result.entry].slice(-50) };
    }
    const restored = transaction.kind === "resize"
      ? restoreGeometry(document, transaction[side])
      : applyPixelPatches(document, transaction, side);
    if (restored === document) continue;
    return {
      ...restored,
      [direction]: stack.slice(0, index),
      [opposite]: [...document[opposite], transaction].slice(-50)
    };
  }
  return stack.length ? { ...document, [direction]: [] } : document;
}

export function retainFrameHistory(history, frames) {
  const frameIds = new Set(frames.map((frame) => frame.frameId));
  return history.flatMap((entry) => {
    if (entry.kind === "resize") {
      return entry.before.frames.length === frameIds.size && entry.before.frames.every((frame) => frameIds.has(frame.frameId))
        ? [entry] : [];
    }
    if (entry.kind === "insertFrames") return frameIds.has(entry.anchorId) ? [entry] : [];
    if (entry.kind === "layers") return frameIds.has(entry.frameId) ? [entry] : [];
    if (entry.kind === "floatingCut") return frameIds.has(entry.frameId) ? [entry] : [];
    const kept = entry.filter((patch) => frameIds.has(patch.frameId));
    return kept.length ? [kept] : [];
  });
}
