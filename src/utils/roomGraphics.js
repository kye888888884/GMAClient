import { useCallback, useEffect, useRef, useState } from "react";
import { buildSmoothPolyline } from "./pathPolyline";
import { abgrUint32ToRgba } from "./particleColors";
import { evaluateActiveGraphicTracks } from "./sequenceEval";
import { paintHierarchy, trackTree } from "./sequenceTracks";

export const editableGraphic = asset => ["GMRSpriteGraphic", "GMRSequenceGraphic"].includes(asset?.resourceType);
export const editableLayer = layer => ["GMRInstanceLayer", "GMRTileLayer", "GMRBackgroundLayer",
  "GMRPathLayer", "GMRAssetLayer", "GMREffectLayer"].includes(layer?.resourceType);

export function graphicNames(layers, names = new Set()) {
  for (const layer of layers) {
    for (const asset of layer.assets ?? []) names.add(asset.name ?? asset["%Name"]);
    if (Array.isArray(layer.layers)) graphicNames(layer.layers, names);
  }
  return names;
}

export { createGraphic } from "../shared/roomLayers.js";

export function useRoomResources(active, layers, palette, revisionKey = 0) {
  const cache = useRef(new Map());
  const [revision, refresh] = useState(0);
  useEffect(() => {
    cache.current = new Map();
    return () => { cache.current = new Map(); };
  }, [active, revisionKey]);
  useEffect(() => {
    if (!active) return;
    const entries = cache.current;
    function load(type, name) {
      if (!name) return;
      const key = type + "/" + name;
      if (entries.has(key)) return;
      entries.set(key, undefined);
      fetch("/local/" + type + "/" + encodeURIComponent(name), { cache: "no-store" })
        .then(res => res.ok ? res.json() : null)
        .then(data => {
          if (!data) return null;
          if (type === "sequences") return data.raw;
          const line = data.kind === 1 ? buildSmoothPolyline(data.points, data.closed, data.precision) : data.points;
          return { ...data, line };
        }).catch(() => null).then(data => {
          if (cache.current !== entries) return;
          entries.set(key, data);
          refresh(n => n + 1);
        });
    }
    for (const layer of layers ?? []) {
      if (layer.resourceType === "GMRPathLayer") load("paths", layer.pathId?.name);
      if (layer.resourceType === "GMRAssetLayer") {
        for (const asset of layer.assets ?? []) load("sequences", asset.sequenceId?.name);
      }
    }
    if (palette?.type === "sequences") load("sequences", palette.name);
  }, [active, layers, palette, revisionKey]);
  const get = useCallback((type, name) => cache.current.get(type + "/" + name), []);
  return { get, revision };
}

export function drawRoomPath(ctx, path, colour, project) {
  if (!path?.line.length) return;
  const { r, g, b, a } = abgrUint32ToRgba(colour ?? 4278190335);
  ctx.save();
  ctx.globalAlpha = a / 255;
  ctx.fillStyle = ctx.strokeStyle = `rgb(${r},${g},${b})`;
  ctx.lineWidth = 2;
  ctx.lineJoin = "round";
  ctx.beginPath();
  const start = project(path.line[0].x, path.line[0].y);
  ctx.moveTo(start.x, start.y);
  let direction;
  for (const p of path.line) {
    const point = project(p.x, p.y);
    ctx.lineTo(point.x, point.y);
    if (direction == null && Math.hypot(point.x - start.x, point.y - start.y) > 1) {
      direction = Math.atan2(point.y - start.y, point.x - start.x);
    }
  }
  if (path.closed) ctx.closePath();
  ctx.stroke();
  ctx.strokeStyle = "#171717";
  ctx.lineWidth = 1;
  for (const p of path.points) {
    const { x, y } = project(p.x, p.y);
    ctx.beginPath();
    ctx.arc(x, y, 3.5, 0, 2 * Math.PI);
    ctx.fill();
    ctx.stroke();
  }
  if (direction != null) {
    ctx.translate(start.x, start.y);
    ctx.rotate(direction);
    ctx.beginPath();
    ctx.moveTo(19, 0); ctx.lineTo(8, -5); ctx.lineTo(8, 5); ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

const placeholder = { width: 72, height: 36, origin: { x: 36, y: 18 } };
const sequenceScenes = new WeakMap();
const radians = Math.PI / 180;

// Bounds use the same per-track origin and transform as the Sequences canvas.
function sequenceScene(sequence, frame, getMeta) {
  if (!sequence) return placeholder;
  let scenes = sequenceScenes.get(sequence);
  if (!scenes) sequenceScenes.set(sequence, scenes = new Map());
  if (scenes.has(frame)) return scenes.get(frame);
  const rows = trackTree(sequence).rows;
  const entries = evaluateActiveGraphicTracks({ tracks: rows.map(row => row.track) }, frame);
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity, ready = true;
  for (const { spriteName, values: v, trackIndex } of entries) {
    const meta = getMeta(spriteName);
    if (!meta) { ready = false; continue; }
    let row = rows[trackIndex];
    while (row && row.track.resourceType !== "GMClipMask_Mask") row = row.parent;
    if (row) continue;
    const angle = v.rotation * radians;
    for (const x of [0, meta.width]) for (const y of [0, meta.height]) {
      const u = (x - meta.origin.x - v.originX) * v.scaleX;
      const w = (y - meta.origin.y - v.originY) * v.scaleY;
      const px = v.positionX + Math.cos(angle) * u - Math.sin(angle) * w;
      const py = v.positionY + Math.sin(angle) * u + Math.cos(angle) * w;
      left = Math.min(left, px); right = Math.max(right, px);
      top = Math.min(top, py); bottom = Math.max(bottom, py);
    }
  }
  const scene = right > left && bottom > top
    ? { width: right - left, height: bottom - top, origin: { x: -left, y: -top }, sequence, frame }
    : placeholder;
  if (ready) {
    if (scenes.size >= 64) scenes.delete(scenes.keys().next().value);
    scenes.set(frame, scene);
  }
  return scene;
}

const tintCache = new WeakMap();
function tinted(image, r, g, b) {
  if (r === 255 && g === 255 && b === 255) return image;
  const key = [r, g, b].join();
  const cached = tintCache.get(image);
  if (cached?.key === key) return cached.canvas;
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < pixels.data.length; i += 4) {
    pixels.data[i] *= r / 255;
    pixels.data[i + 1] *= g / 255;
    pixels.data[i + 2] *= b / 255;
  }
  ctx.putImageData(pixels, 0, 0);
  tintCache.set(image, { key, canvas });
  return canvas;
}

export function roomGraphicRenderer(getResource, getMeta, getImage, maskPool) {
  const metrics = asset => asset.sequenceId
    ? sequenceScene(getResource("sequences", asset.sequenceId.name), asset.headPosition ?? 0, getMeta)
    : getMeta(asset.spriteId?.name) ?? placeholder;

  function draw(ctx, asset, project, zoom) {
    const info = metrics(asset);
    const { x, y } = project(asset.x, asset.y);
    const tint = abgrUint32ToRgba(asset.colour ?? 0xffffffff);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-(asset.rotation ?? 0) * radians);
    ctx.scale((asset.scaleX ?? 1) * zoom, (asset.scaleY ?? 1) * zoom);
    ctx.globalAlpha *= tint.a / 255;
    const matrix = ctx.getTransform(), alpha = ctx.globalAlpha;
    let drawn = false;
    function sprite(target, name, frame, values, mask) {
      const meta = getMeta(name);
      if (!meta) return;
      const count = Math.max(1, meta.frameCount);
      const image = getImage(name, ((Math.floor(frame) % count) + count) % count);
      if (!image?.naturalWidth) return;
      target.save();
      target.setTransform(matrix);
      target.imageSmoothingEnabled = false;
      target.globalAlpha = mask ? 1 : alpha;
      let { r, g, b } = tint;
      if (values) {
        target.translate(values.positionX, values.positionY);
        target.rotate(values.rotation * radians);
        target.scale(values.scaleX, values.scaleY);
        target.globalAlpha *= values.colour.a / 255;
        r *= values.colour.r / 255; g *= values.colour.g / 255; b *= values.colour.b / 255;
      }
      target.drawImage(mask ? image : tinted(image, r, g, b),
        -meta.origin.x - (values?.originX ?? 0), -meta.origin.y - (values?.originY ?? 0));
      target.restore();
      if (!mask) drawn = true;
    }
    if (info.sequence) {
      ctx.save();
      ctx.resetTransform();
      ctx.globalAlpha = 1;
      paintHierarchy({ draft: info.sequence, hiddenTracks: {} }, info.frame, ctx, maskPool,
        (target, index, name, values, mask) => sprite(target, name, values.imageIndex ?? info.frame * values.imageSpeed, values, mask));
      ctx.restore();
    } else if (asset.spriteId) sprite(ctx, asset.spriteId.name, asset.headPosition ?? 0);
    if (!drawn) {
      ctx.translate(-info.origin.x, -info.origin.y);
      ctx.strokeStyle = "#b5c9eb"; ctx.fillStyle = "#42587999";
      ctx.lineWidth = 1 / zoom; ctx.setLineDash([4, 3]);
      ctx.fillRect(0, 0, info.width, info.height); ctx.strokeRect(0, 0, info.width, info.height);
      ctx.fillStyle = "#dce8ff"; ctx.font = "bold 11px sans-serif";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(asset.sequenceId ? "▶  SEQ" : "◇", info.width / 2, info.height / 2, info.width);
    }
    ctx.restore();
  }
  return { metrics, draw };
}
