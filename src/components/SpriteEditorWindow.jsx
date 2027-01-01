import { flushSync } from "react-dom";
import { useAutoSaveResource } from "../utils/useAutoSaveResource";
import { hasEditingFocus } from "../utils/editorKeys";
import { DeferredInput } from "./DeferredInput";
import SpriteAiPanel from "./SpriteAiPanel";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { EditorOption, SpriteEditorIcon, spriteEditorTools } from "./SpriteEditorIcon";
import { SpriteEditorProperties, SpriteEditorTimeline } from "./SpriteEditorTimeline";

import {
  bayerMatrix, blendPixel, fillMaskPixels, floatingSelectionMask, forEachMaskEdge, forEachSelectionPixel, gradientPixels, matchingMask,
  pixelIndexAt, polygonMask, rectangularMask, selectionFromMask, shadePixel, shadingRamp, tileOffsets
} from "./spriteEditorPixels";

import { SpriteFxMenu, SpriteFxPanel } from "./SpriteEditorFx";
import { buildFxPatches, createFxSession, getFxSourceFrame } from "./spriteFxSession";
import { commitPixelHistory, recordLayerHistory, recordPixelHistory, recordResizeHistory, replayPixelHistory, retainFrameHistory, insertFrameHistory } from "./spriteEditorHistory";

import { SpriteEditMenu, SpriteExportPanel, SpriteResizeDialog } from "./SpriteEditorCommands";
import { getPngExportLayout, originCoordinates, renderPngExport, resizeSpriteGeometry, resizePixels } from "./spriteResize";

import { nextLayerName, SpriteLayerThumbnail } from "./SpriteLayerThumbnail";

import { fitEditorWindow, readEditorWindowSize, resizeEditorWindow, saveEditorWindowSize } from "./spriteEditorWindowGeometry";

const WINDOW_RESIZE_HANDLES = [
  ["n", "inset-x-3 top-0 h-1 cursor-ns-resize"],
  ["s", "inset-x-3 bottom-0 h-1 cursor-ns-resize"],
  ["w", "inset-y-3 left-0 w-1 cursor-ew-resize"],
  ["e", "inset-y-3 right-0 w-1 cursor-ew-resize"],
  ["nw", "left-0 top-0 h-3 w-3 cursor-nwse-resize"],
  ["ne", "right-0 top-0 h-3 w-3 cursor-nesw-resize"],
  ["sw", "bottom-0 left-0 h-3 w-3 cursor-nesw-resize"],
  ["se", "bottom-0 right-0 grid h-4 w-4 place-items-center cursor-nwse-resize"],
];

const EYEDROPPER_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20">'
  + '<path d="M2.5 17.5l1.1-3.2L12.8 5.1l2.1 2.1-9.2 9.2-3.2 1.1z" fill="#ffffff" stroke="#111111" stroke-width="1.3" stroke-linejoin="round"/>'
  + '<path d="M11.6 3.9l2.1-2.1a1.5 1.5 0 012.1 0l1.4 1.4a1.5 1.5 0 010 2.1l-2.1 2.1-3.5-3.5z" fill="#36A364" stroke="#111111" stroke-width="1.2" stroke-linejoin="round"/>'
  + '</svg>'
)}") 2 18, crosshair`;

const PICKER_ALT_TOOLS = new Set(["pencil", "fill", "line", "rect", "ellipse", "eraser", "spray", "gradient", "contour", "text"]);
const SELECTION_MOVE_TOOLS = new Set(["move", "marquee", "lasso", "wand"]);
const IMAGE_FILE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|svg|avif|ico)$/i;
const TEXT_FONT_OPTIONS = [
  ["Segoe UI", "Segoe UI"],
  ["Malgun Gothic", "맑은 고딕"],
  ["Arial", "Arial"],
  ["Georgia", "Georgia"],
  ["Courier New", "Courier New"],
  ["Impact", "Impact"],
  ["sans-serif", "Sans-Serif"],
  ["serif", "Serif"],
  ["monospace", "Monospace"]
];

function isPointInFloating(floating, x, y, width, height, tiled) {
  if (!floating) return false;
  const target = pixelIndexAt(x, y, width, height, tiled);
  if (target < 0) return false;
  const tx = target % width;
  const ty = Math.floor(target / width);
  const wrapX = tiled === "x" || tiled === "xy";
  const wrapY = tiled === "y" || tiled === "xy";
  const dxs = wrapX ? [0, width, -width] : [0];
  const dys = wrapY ? [0, height, -height] : [0];
  for (const dy of dys) {
    const fy = ty + dy - floating.y;
    if (fy < 0 || fy >= floating.h) continue;
    for (const dx of dxs) {
      const fx = tx + dx - floating.x;
      if (fx >= 0 && fx < floating.w && floating.mask[fy * floating.w + fx]) return true;
    }
  }
  return false;
}

function isImageFile(file) {
  if (!file) return false;
  return (typeof file.type === "string" && file.type.startsWith("image/")) || IMAGE_FILE_EXT_RE.test(file.name || "");
}

async function decodeImageFileToCanvas(file) {
  let bitmap = null;
  let objectUrl = null;
  try {
    if (typeof createImageBitmap === "function" && file.type !== "image/svg+xml") {
      try {
        bitmap = await createImageBitmap(file);
        const canvas = makeCanvas(bitmap.width, bitmap.height);
        canvas.getContext("2d").drawImage(bitmap, 0, 0);
        return canvas;
      } catch {
        // Fallback to <img> decoding below.
      }
    }
    objectUrl = URL.createObjectURL(file);
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error(`"${file.name}" 이미지를 디코딩하지 못했습니다.`));
      image.src = objectUrl;
    });
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (!width || !height) throw new Error(`"${file.name}" 이미지 크기가 올바르지 않습니다.`);
    const canvas = makeCanvas(width, height);
    canvas.getContext("2d").drawImage(image, 0, 0, width, height);
    return canvas;
  } finally {
    bitmap?.close?.();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

function renderTextFloating(draft, options, foreground) {
  const rawText = draft?.value ?? "";
  if (!rawText.trim()) return null;
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");
  const size = Math.max(4, Math.min(256, Math.round(Number(options.size) || 16)));
  const lineHeight = Math.max(1, Math.round(size * 1.2));
  const styleParts = [];
  if (options.italic) styleParts.push("italic");
  if (options.bold) styleParts.push("bold");
  styleParts.push(`${size}px`);
  styleParts.push(`"${options.font || "Segoe UI"}", sans-serif`);
  const fontCss = styleParts.join(" ");

  const measure = makeCanvas(4, 4).getContext("2d");
  measure.font = fontCss;
  let maxWidth = 1;
  for (const line of lines) {
    maxWidth = Math.max(maxWidth, Math.ceil(measure.measureText(line || " ").width));
  }
  const pad = Math.max(2, Math.ceil(size * 0.35));
  const cw = Math.min(4096, maxWidth + pad * 2);
  const ch = Math.min(4096, lines.length * lineHeight + pad * 2);

  const canvas = makeCanvas(cw, ch);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.clearRect(0, 0, cw, ch);
  ctx.font = fontCss;
  ctx.textBaseline = "top";
  ctx.fillStyle = `rgba(${foreground[0]}, ${foreground[1]}, ${foreground[2]}, ${foreground[3] / 255})`;
  lines.forEach((line, index) => {
    ctx.fillText(line, pad, pad + index * lineHeight);
  });

  const full = ctx.getImageData(0, 0, cw, ch);
  const data = full.data;
  if (!options.antiAlias) {
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] >= 128) {
        data[i] = foreground[0];
        data[i + 1] = foreground[1];
        data[i + 2] = foreground[2];
        data[i + 3] = foreground[3];
      } else {
        data[i] = 0;
        data[i + 1] = 0;
        data[i + 2] = 0;
        data[i + 3] = 0;
      }
    }
  }

  let left = cw;
  let top = ch;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < ch; y += 1) {
    for (let x = 0; x < cw; x += 1) {
      if (data[(y * cw + x) * 4 + 3] === 0) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < left || bottom < top) return null;
  const w = right - left + 1;
  const h = bottom - top + 1;
  const imageData = new ImageData(w, h);
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const src = ((top + y) * cw + (left + x)) * 4;
      const dst = (y * w + x) * 4;
      const alpha = data[src + 3];
      if (alpha === 0) continue;
      imageData.data[dst] = data[src];
      imageData.data[dst + 1] = data[src + 1];
      imageData.data[dst + 2] = data[src + 2];
      imageData.data[dst + 3] = alpha;
      mask[y * w + x] = 1;
    }
  }
  return {
    imageData,
    mask,
    w,
    h,
    x: draft.x + (left - pad),
    y: draft.y + (top - pad)
  };
}

function getWindowViewport() {
  return { width: window.innerWidth, height: window.innerHeight };
}

const DEFAULT_ASEPRITE_PALETTE = [
  "#000000", "#222034", "#45283c", "#663931", "#8f563b", "#df7126", "#d9a066", "#eec39a",
  "#fbf236", "#99e550", "#6abe30", "#37946e", "#4b692f", "#524b24", "#323c39", "#3f3f74",
  "#306082", "#5b6ee1", "#639bff", "#5fcde4", "#cbdbfc", "#ffffff", "#9badb7", "#847e87",
  "#696a6a", "#595652", "#76428a", "#ac3232", "#d95763", "#d77bba", "#8f974a", "#8a6f30"
].map((color) => hexToRgba(color, 255));

function maskPath(mask, width, height, zoom) {
  const path = new Path2D();
  const stride = width + 1;
  const edges = new Map();
  forEachMaskEdge(mask, width, height, (x, y, nextX, nextY) => {
    const from = y * stride + x;
    const to = nextY * stride + nextX;
    const next = edges.get(from);
    if (next) next.push(to);
    else edges.set(from, [to]);
  });
  const canvasX = (vertex) => Math.max(0.25, Math.min(width * zoom - 0.25, vertex % stride * zoom + 0.5));
  const canvasY = (vertex) => Math.max(0.25, Math.min(height * zoom - 0.25, Math.floor(vertex / stride) * zoom + 0.5));
  while (edges.size) {
    const start = edges.keys().next().value;
    let vertex = start;
    path.moveTo(canvasX(vertex), canvasY(vertex));
    do {
      const next = edges.get(vertex);
      if (!next?.length) break;
      const target = next.pop();
      if (!next.length) edges.delete(vertex);
      path.lineTo(canvasX(target), canvasY(target));
      vertex = target;
    } while (vertex !== start);
    if (vertex === start) path.closePath();
  }
  return path;
}

function drawAnts(context, path) {
  context.save();
  context.strokeStyle = "#111";
  context.lineWidth = 1;
  context.stroke(path);
  context.strokeStyle = "#FFF";
  context.setLineDash([3, 3]);
  context.lineDashOffset = -(Math.floor(performance.now() / 100) % 6);
  context.stroke(path);
  context.restore();
}

function brushOffsets(size, shape) {
  const offsets = [];
  const radius = (size - 1) / 2;
  const start = Math.floor(-radius);
  const end = start + size - 1;
  const center = start + radius;
  const radiusSquared = (radius + 0.25) ** 2;
  for (let y = start; y <= end; y += 1) {
    for (let x = start; x <= end; x += 1) {
      if (shape !== "circle" || (x - center) ** 2 + (y - center) ** 2 <= radiusSquared) offsets.push([x, y]);
    }
  }
  return offsets;
}

const flattenedFrames = new WeakMap();
const alphaBoundsByFrame = new WeakMap();

function automaticBounds(frames) {
  let result;
  for (const frame of frames) {
    if (!alphaBoundsByFrame.has(frame)) {
      const image = getComposite(frame).getContext("2d").getImageData(0, 0, frame.width, frame.height);
      let left = frame.width;
      let right = -1;
      let top = frame.height;
      let bottom = -1;
      for (let y = 0; y < frame.height; y += 1) {
        for (let x = 0; x < frame.width; x += 1) {
          if (!image.data[(y * frame.width + x) * 4 + 3]) continue;
          left = Math.min(left, x);
          right = Math.max(right, x);
          top = Math.min(top, y);
          bottom = y;
        }
      }
      alphaBoundsByFrame.set(frame, right >= 0 ? { left, right, top, bottom } : null);
    }
    const bounds = alphaBoundsByFrame.get(frame);
    if (!bounds) continue;
    result = result ? { left: Math.min(result.left, bounds.left), right: Math.max(result.right, bounds.right),
      top: Math.min(result.top, bounds.top), bottom: Math.max(result.bottom, bounds.bottom) } : bounds;
  }
  return result;
}

function getComposite(frame) {
  let canvas = flattenedFrames.get(frame);
  if (!canvas) {
    canvas = flattenFrame(frame);
    flattenedFrames.set(frame, canvas);
  }
  return canvas;
}

function cloneImageData(imageData) {
  return new ImageData(new Uint8ClampedArray(imageData.data), imageData.width, imageData.height);
}

function makeCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function compositeLayers(canvas, layers, getLayerCanvas) {
  const context = canvas.getContext("2d");
  context.clearRect(0, 0, canvas.width, canvas.height);
  for (const layer of layers) {
    if (!layer.visible || !layer.imageData) continue;
    context.globalAlpha = layer.opacity;
    context.drawImage(getLayerCanvas(layer), 0, 0);
  }
  context.globalAlpha = 1;
}

function flattenFrame(frame) {
  const canvas = makeCanvas(frame.width, frame.height);
  const scratch = makeCanvas(frame.width, frame.height);
  const context = scratch.getContext("2d");
  compositeLayers(canvas, frame.layers, (layer) => {
    context.putImageData(layer.imageData, 0, 0);
    return scratch;
  });
  return canvas;
}

function exportNativeLayers(frames, nativeLayers) {
  const ids = nativeLayers.map((layer) => layer.id);
  if (ids.length === 1) return { nativeLayerSettings: [{ id: ids[0], visible: true, opacity: 1 }] };

  // The project owns the native slots. Extra editor layers share the nearest slot
  // in compositing order, and remain separately editable in the sidecar.
  const groupsByFrame = frames.map((frame) => {
    const groups = ids.map(() => []);
    let nextSlot = 0;
    frame.layers.forEach((layer, index) => {
      const nativeIndex = ids.indexOf(layer.id);
      const layersRemaining = frame.layers.length - index - 1;
      const lastSlot = Math.max(nextSlot, ids.length - 1 - layersRemaining);
      const slot = Math.min(ids.length - 1, Math.max(nextSlot, Math.min(lastSlot, nativeIndex)));
      groups[slot].push(layer);
      nextSlot = slot + 1;
    });
    return groups;
  });

  const slots = ids.map((id, index) => {
    const groups = groupsByFrame.map((groups) => groups[index]).filter((group) => group.length);
    const first = groups[0]?.[0];
    const raw = groups.every(([layer, ...others]) =>
      !others.length && layer.visible === first.visible && layer.opacity === first.opacity);
    return { id, raw, visible: raw ? first?.visible ?? true : true, opacity: raw ? first?.opacity ?? 1 : 1 };
  });

  return {
    nativeLayerSettings: slots.map(({ raw, ...settings }) => settings),
    nativeFrames: frames.map((frame, index) => ({
      index,
      frameId: frame.frameId,
      layers: slots.map(({ id, raw }, slot) => {
        const layers = groupsByFrame[index][slot];
        if (raw && layers.length) return { id, editorLayerId: layers[0].id };
        return { id, base64: flattenFrame({ ...frame, layers }).toDataURL("image/png") };
      })
    }))
  };
}

async function loadLayerPixels(url, width, height) {
  const canvas = makeCanvas(width, height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (url) {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error("스프라이트 PNG를 불러오지 못했습니다."));
      image.src = url;
    });
    context.drawImage(image, 0, 0);
  }
  return context.getImageData(0, 0, width, height);
}

function framePixels(frame) {
  return flattenFrame(frame).getContext("2d").getImageData(0, 0, frame.width, frame.height);
}

function encodeLayer(imageData) {
  const canvas = makeCanvas(imageData.width, imageData.height);
  canvas.getContext("2d").putImageData(imageData, 0, 0);
  return canvas.toDataURL("image/png");
}

function applyPixelEdit(doc, { frameIndex, frameId, layerId, imageData, before }) {
  if (doc.frames[frameIndex]?.frameId !== frameId) return doc;
  return commitPixelHistory(doc, [{ frameId, layerId, before, after: imageData }]);
}

function hexToRgba(hex, alpha = 255) {
  const normalized = String(hex).replace("#", "").trim();
  if (!/^[0-9a-f]{6}$/i.test(normalized)) return [52, 199, 89, alpha];
  return [parseInt(normalized.slice(0, 2), 16), parseInt(normalized.slice(2, 4), 16), parseInt(normalized.slice(4, 6), 16), alpha];
}

function rgbaToHex(rgba) {
  return "#" + [rgba[0], rgba[1], rgba[2]].map((value) => value.toString(16).padStart(2, "0")).join("");
}

function walkLine(x0, y0, x1, y1, visit) {
  let dx = Math.abs(x1 - x0);
  const sx = x0 < x1 ? 1 : -1;
  let dy = -Math.abs(y1 - y0);
  const sy = y0 < y1 ? 1 : -1;
  let error = dx + dy;
  while (true) {
    visit(x0, y0);
    if (x0 === x1 && y0 === y1) break;
    const twiceError = 2 * error;
    if (twiceError >= dy) {
      error += dy;
      x0 += sx;
    }
    if (twiceError <= dx) {
      error += dx;
      y0 += sy;
    }
  }
}

function isPixelCorner(a, b, c) {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y) === 1
    && Math.abs(b.x - c.x) + Math.abs(b.y - c.y) === 1
    && Math.abs(a.x - c.x) === 1 && Math.abs(a.y - c.y) === 1;
}

function SpriteEditorWindow({ baseUrl, apiKey, openRequest, onCloseRequest, focusAreaRef, modalOpen, pane, reload }) {
  const [documents, setDocuments] = useState([]);
  const [activeName, setActiveName] = useState("");
  const [collapsed, setMinimized] = useState(false);
  const minimized = pane ? !pane.isActive : collapsed;
  const [maximized, setMaximized] = useState(false);
  const [viewport, setViewport] = useState(getWindowViewport);
  const [windowRect, setWindowRect] = useState(() => {
    const size = readEditorWindowSize();
    return { ...size, x: Math.max(0, window.innerWidth - size.width - 32), y: 48 };
  });
  const [resizingWindow, setResizingWindow] = useState(false);
  const windowBounds = fitEditorWindow(windowRect, viewport);

  useEffect(() => {
    const updateViewport = () => setViewport(getWindowViewport());
    window.addEventListener("resize", updateViewport);
    return () => window.removeEventListener("resize", updateViewport);
  }, []);
  const [tool, setTool] = useState("pencil");
  const [brushSize, setBrushSize] = useState(1);
  const [brushShape, setBrushShape] = useState("square");
  const [shapeFilled, setShapeFilled] = useState(true);
  const [pixelPerfect, setPixelPerfect] = useState(false);
  const [lockAlpha, setLockAlpha] = useState(false);
  const [symmetry, setSymmetry] = useState("off");
  const [blendMode, setBlendMode] = useState("blend");
  const [foreground, setForeground] = useState([52, 199, 89, 255]);
  const [background, setBackground] = useState([0, 0, 0, 0]);
  const [paletteExtras, setPaletteExtras] = useState([]);
  const [frameIndex, setFrameIndex] = useState(0);
  const [requestedZoom, setZoom] = useState(8);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [grid, setGrid] = useState(true);
  const [guides, setGuides] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [aiOpen, setAiOpen] = useState(false);
  const [aiToast, setAiToast] = useState("");
  const [showBounds, setShowBounds] = useState(false);
  const [pickOrigin, setPickOrigin] = useState(false);
  const [panel, setPanel] = useState("layers");
  const [strip, setStrip] = useState(null);
  const [activeLayerId, setActiveLayerId] = useState("Layer 1");
  const [selection, setSelection] = useState(null);
  const selectionMask = selection?.mask;
  const [tiled, setTiled] = useState("off");
  const [ink, setInk] = useState("simple");
  const [customBrush, setCustomBrush] = useState(null);
  const [dither, setDither] = useState(4);
  const [gradientSnap, setGradientSnap] = useState(15);
  const [sprayRadius, setSprayRadius] = useState(6);
  const [sprayDensity, setSprayDensity] = useState(35);
  const [fxMenuPosition, setFxMenuPosition] = useState(null);
  const [commandPopup, setCommandPopup] = useState(null);
  const [resizeKind, setResizeKind] = useState(null);
  const [fxSession, setFxSession] = useState(null);
  const [fxPickingColor, setFxPickingColor] = useState(false);
  const [tolerance, setTolerance] = useState(0);
  const [contiguous, setContiguous] = useState(true);
  const [bucketContiguous, setBucketContiguous] = useState(true);
  const [floatingSelection, setFloatingSelectionState] = useState(null);
  const floatingSelectionRef = useRef(null);
  const [gridSettingsOpen, setGridSettingsOpen] = useState(false);
  const [altPressed, setAltPressed] = useState(false);
  const [dragOverImage, setDragOverImage] = useState(false);
  const [textFont, setTextFont] = useState("Segoe UI");
  const [textSize, setTextSize] = useState(16);
  const [textBold, setTextBold] = useState(false);
  const [textItalic, setTextItalic] = useState(false);
  const [textAntiAlias, setTextAntiAlias] = useState(false);
  const [textDraft, setTextDraft] = useState(null);
  const importFileInputRef = useRef(null);
  const dragDepthRef = useRef(0);
  const textInputRef = useRef(null);
  const gridPopoverRef = useRef(null);
  const gridButtonRef = useRef(null);
  const [gridSettings, setGridSettings] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("gm_sprite_editor_grid") || "null") || {
        checkerLight: "#2A2A2A",
        checkerDark: "#232323",
        checkerSize: 8,
        pixelGrid: true,
        gridWidth: 1,
        gridHeight: 1,
        gridColor: "#FFFFFF",
        gridOpacity: 0.18
      };
    } catch {
      return { checkerLight: "#2A2A2A", checkerDark: "#232323", checkerSize: 8, pixelGrid: true, gridWidth: 1, gridHeight: 1, gridColor: "#FFFFFF", gridOpacity: 0.18 };
    }
  });
  const editorWindowRef = useRef(null);
  const canvasRef = useRef(null);
  const repeatedTilesRef = useRef(new Map());
  const overlayCanvasRef = useRef(null);
  const canvasPositionRef = useRef(null);
  const renderOverlayRef = useRef(null);
  const samplePixelRef = useRef(null);
  const shapeGhostRef = useRef(null);
  const stripRequestRef = useRef(0);
  const viewportRef = useRef(null);
  const dragRef = useRef(null);
  const resizeRef = useRef(null);
  const strokeRef = useRef(null);
  const spaceRef = useRef(false);
  const panRef = useRef(null);
  const brushStrokeRef = useRef(null);
  const lastPointRef = useRef(null);
  const dirtyRef = useRef(false);
  const animationRef = useRef(null);
  const fxButtonRef = useRef(null);
  const editButtonRef = useRef(null);
  const exportButtonRef = useRef(null);
  const commandPopupRef = useRef(null);
  const fxMenuRef = useRef(null);
  const fxPreviewRef = useRef(null);
  const renderCanvasRef = useRef(null);
  const hoverPixelRef = useRef(null);
  const hoverBadgeRef = useRef(null);
  const hoverTextRef = useRef(null);
  const eraseBadgeRef = useRef(null);
  const savingRef = useRef(false);
  const saveNoticeTimer = useRef(null);
  const altToolRef = useRef(false);
  const lastPencilPointRef = useRef(null);
  const clipboardRef = useRef(null);

  useEffect(() => {
    localStorage.setItem("gm_sprite_editor_grid", JSON.stringify(gridSettings));
  }, [gridSettings]);

  const activeDoc = documents.find((document) => document.name === activeName);
  const activeFrame = activeDoc?.frames?.[frameIndex];
  // Bound the display and overlay surfaces before the fit-to-window effect runs.
  const maxZoom = activeFrame ? Math.max(1, Math.floor(Math.min(
    32, 8192 / Math.max(activeFrame.width, activeFrame.height),
    Math.sqrt(16777216 / (activeFrame.width * activeFrame.height))
  ))) : 32;
  const zoom = Math.min(requestedZoom, maxZoom);
  const modified = activeDoc?.dirty || false;
  const properties = activeDoc?.properties;
  const fps = properties ? properties.playbackSpeed * (properties.playbackSpeedType === 1 ? 60 : 1) : 0;
  const autoBounds = useMemo(() => showBounds && properties?.collision.bboxMode === 0
    ? automaticBounds(activeDoc?.frames ?? []) : null, [showBounds, properties?.collision.bboxMode, activeDoc?.frames]);
  const stampOffsets = useMemo(() => brushOffsets(brushSize, brushShape), [brushSize, brushShape]);
  const repeats = useMemo(() => tileOffsets(tiled), [tiled]);
  const matrix = useMemo(() => bayerMatrix(dither), [dither]);
  const textPreview = useMemo(() => {
    if (!textDraft?.value) return null;
    return renderTextFloating(textDraft, {
      font: textFont, size: textSize, bold: textBold, italic: textItalic, antiAlias: textAntiAlias
    }, foreground);
  }, [textDraft, textFont, textSize, textBold, textItalic, textAntiAlias, foreground]);

  const { flush: flushDocument, status } = useAutoSaveResource({
    active: pane?.isActive ?? true,
    resourceKey: activeDoc?.frames?.length ? activeName : "",
    revision: activeDoc,
    isDirty: modified || Boolean(floatingSelection),
    // Moving a floating selection or previewing an effect is not a commit.
    enabled: !floatingSelection && !fxSession && !resizeKind && !textDraft,
    save: () => saveDocument(false)
  });
  const paneDirty = modified || Boolean(floatingSelection || textDraft?.value);
  useEffect(() => { pane?.onDirtyChange(paneDirty); }, [pane?.onDirtyChange, paneDirty]);
  useEffect(() => {
    pane?.onStatusChange({ saving: status === "saving", error: status === "error" ? "스프라이트 저장 실패" : null });
  }, [pane?.onStatusChange, status]);
  useEffect(() => {
    if (!pane) return;
    pane.onRegisterHandle({
      save: async () => {
        if (textDraft?.value) flushSync(() => commitTextDraft());
        return flushDocument();
      },
      reload: () => {
        if (paneDirty || savingRef.current) return false;
        reload();
        return true;
      }
    });
    return () => pane.onRegisterHandle(null);
  }, [pane?.onRegisterHandle, textDraft, paneDirty, flushDocument, reload]);

  useEffect(() => {
    function syncProperties(event) {
      const data = event.detail;
      setDocuments(docs => docs.map(doc => {
        if (!doc.properties || doc.name !== data?.name) return doc;
        const properties = { ...doc.properties };
        for (const key of ["origin", "collision", "playbackSpeed", "playbackSpeedType"]) {
          if (JSON.stringify(doc.properties[key]) === JSON.stringify(doc.metadata[key])) properties[key] = data[key];
        }
        return { ...doc, properties, metadata: { ...doc.metadata, ...data } };
      }));
    }
    window.addEventListener("sprite-properties-saved", syncProperties);
    return () => {
      window.clearTimeout(saveNoticeTimer.current);
      window.removeEventListener("sprite-properties-saved", syncProperties);
    };
  }, []);

  useEffect(() => {
    if (!openRequest?.name) return;
    const name = openRequest.name;
    setFxSession(null);
    setFxMenuPosition(null);
    setCommandPopup(null);
    setResizeKind(null);
    setFxPickingColor(false);
    setTextDraft(null);
    commitFloatingSelection();
    setSelection(null);
    clearHover();
    setDocuments((current) => current.some((document) => document.name === name)
      ? current
      : [...current, { name, loading: true, frames: [], undo: [], redo: [], dirty: false, metadata: openRequest }]);
    setActiveName(name);
    setPlaying(false);
    lastPencilPointRef.current = null;
    setFrameIndex(0);
    setMinimized(false);
  }, [openRequest?.id]);

  useEffect(() => {
    stripRequestRef.current += 1;
    setStrip(null);
    setPickOrigin(false);
  }, [activeName]);

  useEffect(() => {
    if (!activeName) return;
    if (documents.find((document) => document.name === activeName)?.frames?.length) return;
    let disposed = false;
    async function load() {
      try {
        const cacheVersion = Date.now();
        const url = `/local/sprites/${encodeURIComponent(activeName)}`;
        const response = await fetch(`${url}/editor-layers?v=${cacheVersion}`, { cache: "no-store" });
        if (!response.ok) throw new Error("스프라이트 레이어를 불러오지 못했습니다.");
        const { metadata, nativeLayers, frames } = await response.json();
        const loadedFrames = [];
        for (const [index, frame] of frames.entries()) {
          const layers = [];
          for (const layer of frame.layers) {
            const imageUrl = layer.base64 || (layer.runtimeFallback ? `${url}/frame/${index}?v=${cacheVersion}` : null);
            const imageData = await loadLayerPixels(imageUrl, metadata.width, metadata.height);
            const { base64, runtimeFallback, ...settings } = layer;
            layers.push({ ...settings, imageData });
          }
          loadedFrames.push({ frameId: frame.frameId, savedId: frame.frameId, width: metadata.width, height: metadata.height, layers });
        }
        if (disposed) return;
        const firstLoadedFrame = loadedFrames[0];
        setActiveLayerId(firstLoadedFrame?.layers?.[0]?.id || "Layer 1");
        setDocuments((current) => current.map((document) => document.name === activeName ? {
          ...document,
          loading: false,
          frames: loadedFrames,
          undo: [],
          redo: [],
          dirty: false,
          metadata,
          properties: { origin: metadata.origin, collision: metadata.collision,
            playbackSpeed: metadata.playbackSpeed, playbackSpeedType: metadata.playbackSpeedType },
          nativeLayers
        } : document));
      } catch (error) {
        if (!disposed) setNotice(error.message);
      }
    }
    load();
    return () => { disposed = true; };
  }, [activeName]);

  useEffect(() => {
    setSelection(null);
    lastPencilPointRef.current = null;
    clearHover();
  }, [activeFrame?.width, activeFrame?.height]);

  useEffect(() => {
    if (!activeFrame) return;
    const timer = window.setTimeout(fitCanvas, 50);
    return () => window.clearTimeout(timer);
  }, [activeName, activeFrame?.width, activeFrame?.height]);

  useEffect(() => {
    if (minimized || !playing || !activeDoc?.frames?.length || fps <= 0) return;
    let last = performance.now();
    let animation;
    const advance = (now) => {
      const interval = 1000 / fps;
      const steps = Math.floor((now - last) / interval);
      if (steps > 0) {
        last += steps * interval;
        setFrameIndex((current) => (current + steps) % activeDoc.frames.length);
      }
      animation = requestAnimationFrame(advance);
    };
    animation = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(animation);
  }, [minimized, playing, fps, activeDoc?.frames?.length]);

  const palette = useMemo(() => [...DEFAULT_ASEPRITE_PALETTE, ...paletteExtras], [paletteExtras]);
  const inkRamp = useMemo(() => ink === "shading" ? shadingRamp(palette) : null, [ink, palette]);

  function addPaletteColor(color) {
    if (palette.some((item) => item.join(",") === color.join(","))) return;
    setPaletteExtras((current) => [...current, color]);
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    const frame = activeFrame;
    if (!canvas || !frame) return;
    const width = frame.width * zoom;
    const height = frame.height * zoom;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const display = canvas.getContext("2d");
    display.imageSmoothingEnabled = false;
    const backdrop = makeCanvas(width, height);
    const overlay = makeCanvas(width, height);
    const background = backdrop.getContext("2d");
    background.imageSmoothingEnabled = false;

    const checkerSize = gridSettings.checkerSize;
    const tile = makeCanvas(checkerSize * 2, checkerSize * 2);
    const tileContext = tile.getContext("2d");
    tileContext.fillStyle = gridSettings.checkerLight;
    tileContext.fillRect(0, 0, tile.width, tile.height);
    tileContext.fillStyle = gridSettings.checkerDark;
    tileContext.fillRect(checkerSize, 0, checkerSize, checkerSize);
    tileContext.fillRect(0, checkerSize, checkerSize, checkerSize);
    background.fillStyle = background.createPattern(tile, "repeat");
    background.fillRect(0, 0, width, height);

    const context = overlay.getContext("2d");
    if (symmetry !== "off") {
      context.save();
      context.strokeStyle = "rgba(255,255,255,0.42)";
      context.setLineDash([4, 4]);
      context.lineWidth = 1;
      context.beginPath();
      if (symmetry === "x" || symmetry === "xy") {
        const x = frame.width / 2 * zoom + 0.5;
        context.moveTo(x, 0);
        context.lineTo(x, canvas.height);
      }
      if (symmetry === "y" || symmetry === "xy") {
        const y = frame.height / 2 * zoom + 0.5;
        context.moveTo(0, y);
        context.lineTo(canvas.width, y);
      }
      context.stroke();
      context.restore();
    }

    if (gridSettings.pixelGrid && grid && zoom >= 4) {
      context.strokeStyle = gridSettings.gridColor;
      context.globalAlpha = gridSettings.gridOpacity;
      context.lineWidth = 1;
      context.beginPath();
      for (let x = 0; x <= frame.width; x += gridSettings.gridWidth) {
        context.moveTo(x * zoom + 0.5, 0);
        context.lineTo(x * zoom + 0.5, canvas.height);
      }
      for (let y = 0; y <= frame.height; y += gridSettings.gridHeight) {
        context.moveTo(0, y * zoom + 0.5);
        context.lineTo(canvas.width, y * zoom + 0.5);
      }
      context.stroke();
      context.globalAlpha = 1;
    }

    if (guides && properties?.origin) {
      const origin = properties.origin;
      context.save();
      context.strokeStyle = "#FF8A34";
      context.lineWidth = 1;
      context.beginPath();
      const x = Math.min(width - 0.5, origin.x * zoom + 0.5);
      const y = Math.min(height - 0.5, origin.y * zoom + 0.5);
      context.moveTo(x - 6, y);
      context.lineTo(x + 6, y);
      context.moveTo(x, y - 6);
      context.lineTo(x, y + 6);
      context.stroke();
      context.restore();
    }

    if (showBounds && properties?.collision && (properties.collision.bboxMode !== 0 || autoBounds)) {
      const collision = { ...properties.collision, ...autoBounds };
      const left = collision.bboxMode === 1 ? 0 : Math.min(collision.left, collision.right);
      const right = collision.bboxMode === 1 ? frame.width - 1 : Math.max(collision.left, collision.right);
      const top = collision.bboxMode === 1 ? 0 : Math.min(collision.top, collision.bottom);
      const bottom = collision.bboxMode === 1 ? frame.height - 1 : Math.max(collision.top, collision.bottom);
      context.fillStyle = "rgba(145,220,91,0.18)";
      context.strokeStyle = "#C4E46F";
      context.lineWidth = 1;
      const box = [left * zoom, top * zoom, (right - left + 1) * zoom, (bottom - top + 1) * zoom];
      context.fillRect(...box);
      context.strokeRect(box[0] + 0.5, box[1] + 0.5, box[2] - 1, box[3] - 1);
    }

    const composite = makeCanvas(frame.width, frame.height);
    const scratch = makeCanvas(frame.width, frame.height);
    const scratchContext = scratch.getContext("2d");
    const layerCanvases = new Map(frame.layers.filter((layer) => layer.visible).map((layer) => {
      const layerCanvas = makeCanvas(frame.width, frame.height);
      layerCanvas.getContext("2d").putImageData(layer.imageData, 0, 0);
      return [layer.id, layerCanvas];
    }));
    samplePixelRef.current = (point) => {
      const index = pixelIndexAt(point.x, point.y, frame.width, frame.height, tiled);
      if (index < 0) return null;
      return Array.from(composite.getContext("2d").getImageData(index % frame.width, Math.floor(index / frame.width), 1, 1).data);
    };
    const repeatedContexts = [...repeatedTilesRef.current.values()].map((tile) => {
      tile.width = frame.width;
      tile.height = frame.height;
      return tile.getContext("2d");
    });
    let renderedSession;
    let fxLayers = new Map();
    renderCanvasRef.current = () => {
      const session = fxPreviewRef.current;
      if (session !== renderedSession) {
        renderedSession = session;
        fxLayers = new Map();
        if (session) {
          const sourceFrame = getFxSourceFrame(frame, session);
          const floating = session.floatingEdit;
          const changes = session.preview ? buildFxPatches([sourceFrame], session) : [];
          const images = new Map(changes.map(({ layerId, after }) => [layerId, after]));
          if (floating?.frameId === frame.frameId && !images.has(floating.layerId)) {
            images.set(floating.layerId, floating.imageData);
          }
          for (const [layerId, image] of images) {
            if (!layerCanvases.has(layerId)) continue;
            const surface = makeCanvas(frame.width, frame.height);
            surface.getContext("2d").putImageData(image, 0, 0);
            fxLayers.set(layerId, surface);
          }
        }
      }
      const preview = brushStrokeRef.current ?? strokeRef.current;
      if (preview?.tool === "gradient" && preview.paintPending) renderGradient(preview);
      const floating = floatingSelectionRef.current;
      const drawing = preview?.imageData && preview.frameId === frame.frameId;
      const cut = !session && floating?.base && floating.frameId === frame.frameId ? floating : null;
      const scratchPixels = drawing ? preview.imageData : cut?.base;
      const scratchLayerId = drawing ? preview.layerId : cut?.layerId;
      if (scratchPixels) scratchContext.putImageData(scratchPixels, 0, 0);
      compositeLayers(composite, frame.layers, (layer) =>
        scratchPixels && layer.id === scratchLayerId ? scratch : fxLayers.get(layer.id) ?? layerCanvases.get(layer.id));
      display.drawImage(backdrop, 0, 0);
      display.drawImage(composite, 0, 0, width, height);
      display.drawImage(overlay, 0, 0);
      for (const ctx of repeatedContexts) {
        ctx.clearRect(0, 0, frame.width, frame.height);
        ctx.drawImage(composite, 0, 0);
      }
    };
    requestCanvasRender();
    return () => {
      renderCanvasRef.current = null;
      samplePixelRef.current = null;
    };
  }, [activeFrame, zoom, grid, guides, showBounds, properties, autoBounds, symmetry, gridSettings, minimized, tiled]);

  useEffect(() => {
    fxPreviewRef.current = fxSession;
    requestCanvasRender();
  }, [fxSession]);

  useEffect(() => {
    if (!fxMenuPosition) return;
    function dismissOutside(event) {
      if (fxMenuRef.current?.contains(event.target) || fxButtonRef.current?.contains(event.target)) return;
      setFxMenuPosition(null);
    }
    document.addEventListener("pointerdown", dismissOutside, true);
    return () => document.removeEventListener("pointerdown", dismissOutside, true);
  }, [fxMenuPosition]);

  useEffect(() => {
    if (!commandPopup) return;
    const button = commandPopup.kind === "edit" ? editButtonRef : exportButtonRef;
    function dismissOutside(event) {
      if (commandPopupRef.current?.contains(event.target) || button.current?.contains(event.target)) return;
      setCommandPopup(null);
    }
    document.addEventListener("pointerdown", dismissOutside, true);
    return () => document.removeEventListener("pointerdown", dismissOutside, true);
  }, [commandPopup]);

  useEffect(() => {
    if (!gridSettingsOpen) return;
    const options = { capture: true };
    function handleOutsideGridPointer(event) {
      const { target } = event;
      if (!(target instanceof Node)) return;
      if (!gridPopoverRef.current?.contains(target) && !gridButtonRef.current?.contains(target)) {
        setGridSettingsOpen(false);
      }
    }
    window.addEventListener("pointerdown", handleOutsideGridPointer, options);
    return () => window.removeEventListener("pointerdown", handleOutsideGridPointer, options);
  }, [gridSettingsOpen]);

  useEffect(() => {
    const overlay = overlayCanvasRef.current;
    if (minimized || !overlay || !activeFrame) return;
    const width = activeFrame.width * zoom;
    const height = activeFrame.height * zoom;
    if (overlay.width !== width) overlay.width = width;
    if (overlay.height !== height) overlay.height = height;
    const overlayContext = overlay.getContext("2d");
    overlayContext.imageSmoothingEnabled = false;
    const floatingCanvas = floatingSelection && makeCanvas(floatingSelection.w, floatingSelection.h);
    if (floatingCanvas) floatingCanvas.getContext("2d").putImageData(floatingSelection.imageData, 0, 0);
    const textPreviewCanvas = textPreview && makeCanvas(textPreview.w, textPreview.h);
    if (textPreviewCanvas) textPreviewCanvas.getContext("2d").putImageData(textPreview.imageData, 0, 0);
    overlayContext.clearRect(0, 0, width, height);
    const overlayMask = fxSession ? fxSession.selection?.mask : selectionMask;
    const ants = overlayMask ? maskPath(overlayMask, activeFrame.width, activeFrame.height, zoom) : null;
    const floatingAnts = floatingSelection ? maskPath(floatingSelection.mask, floatingSelection.w, floatingSelection.h, zoom) : null;
    let previousBounds;
    let hadTransient = false;
    renderOverlayRef.current = () => {
      const floating = fxSession ? null : floatingSelectionRef.current;
      const shapeGhost = shapeGhostRef.current;
      const hasTransient = Boolean(ants || (floating && floatingCanvas) || textPreviewCanvas || shapeGhost);
      if (hasTransient || hadTransient) overlayContext.clearRect(0, 0, width, height);
      else if (previousBounds) overlayContext.clearRect(...previousBounds);
      hadTransient = hasTransient;
      if (floating && floatingCanvas) {
        overlayContext.imageSmoothingEnabled = false;
        overlayContext.globalCompositeOperation = "source-over";
        for (const [dx, dy] of [[0, 0], ...repeats]) {
          const x = (floating.x + dx * activeFrame.width) * zoom;
          const y = (floating.y + dy * activeFrame.height) * zoom;
          overlayContext.drawImage(floatingCanvas, x, y, floating.w * zoom, floating.h * zoom);
          overlayContext.save();
          overlayContext.translate(x, y);
          drawAnts(overlayContext, floatingAnts);
          overlayContext.restore();
        }
      } else if (ants) {
        drawAnts(overlayContext, ants);
      }

      if (textPreview && textPreviewCanvas && !fxSession) {
        overlayContext.save();
        overlayContext.imageSmoothingEnabled = false;
        overlayContext.drawImage(textPreviewCanvas, textPreview.x * zoom, textPreview.y * zoom, textPreview.w * zoom, textPreview.h * zoom);
        overlayContext.strokeStyle = "#111";
        overlayContext.lineWidth = 1;
        overlayContext.strokeRect(textPreview.x * zoom + 0.5, textPreview.y * zoom + 0.5, textPreview.w * zoom, textPreview.h * zoom);
        overlayContext.strokeStyle = "#FFF";
        overlayContext.setLineDash([3, 3]);
        overlayContext.strokeRect(textPreview.x * zoom + 0.5, textPreview.y * zoom + 0.5, textPreview.w * zoom, textPreview.h * zoom);
        overlayContext.restore();
      }

      if (shapeGhost) {
        overlayContext.save();
        if (shapeGhost.isSelection) {
          const buildSelectionPath = () => {
            if (shapeGhost.kind === "path") {
              overlayContext.beginPath();
              shapeGhost.points.forEach(({ x, y }, index) => {
                if (index === 0) overlayContext.moveTo((x + 0.5) * zoom, (y + 0.5) * zoom);
                else overlayContext.lineTo((x + 0.5) * zoom, (y + 0.5) * zoom);
              });
              overlayContext.closePath();
            } else {
              overlayContext.beginPath();
              overlayContext.rect(shapeGhost.x * zoom + 0.5, shapeGhost.y * zoom + 0.5, shapeGhost.width * zoom, shapeGhost.height * zoom);
            }
          };
          buildSelectionPath();
          overlayContext.strokeStyle = "#111";
          overlayContext.lineWidth = 1;
          overlayContext.setLineDash([]);
          overlayContext.stroke();
          buildSelectionPath();
          overlayContext.strokeStyle = "#FFF";
          overlayContext.setLineDash([3, 3]);
          overlayContext.lineDashOffset = -(Math.floor(performance.now() / 100) % 6);
          overlayContext.stroke();
        } else {
          overlayContext.strokeStyle = "#36A364";
          overlayContext.setLineDash([4, 2]);
          if (shapeGhost.kind === "path") {
            overlayContext.beginPath();
            shapeGhost.points.forEach(({ x, y }, index) => {
              if (index === 0) overlayContext.moveTo((x + 0.5) * zoom, (y + 0.5) * zoom);
              else overlayContext.lineTo((x + 0.5) * zoom, (y + 0.5) * zoom);
            });
            overlayContext.closePath();
            overlayContext.stroke();
          } else if (shapeGhost.kind === "line") {
            drawLinePreview(overlayContext, shapeGhost);
          } else if (shapeGhost.kind === "ellipse") {
            overlayContext.beginPath();
            overlayContext.ellipse(
              (shapeGhost.x + shapeGhost.width / 2) * zoom,
              (shapeGhost.y + shapeGhost.height / 2) * zoom,
              Math.max(0.5, shapeGhost.width * zoom / 2),
              Math.max(0.5, shapeGhost.height * zoom / 2),
              0,
              0,
              Math.PI * 2
            );
            overlayContext.stroke();
          } else {
            overlayContext.strokeRect(shapeGhost.x * zoom, shapeGhost.y * zoom, shapeGhost.width * zoom, shapeGhost.height * zoom);
          }
        }
        overlayContext.restore();
      }

      previousBounds = drawBrushPreview(overlayContext);
      if (hoverPixelRef.current) updateHover(hoverPixelRef.current);
      else if (hoverBadgeRef.current) hoverBadgeRef.current.hidden = true;
    };
    requestCanvasRender(false);
    const timer = ants || floatingAnts ? window.setInterval(() => requestCanvasRender(false), 100) : null;
    return () => {
      if (timer !== null) window.clearInterval(timer);
      renderOverlayRef.current = null;
    };
  }, [activeFrame, zoom, playing, pickOrigin, tool, stampOffsets, symmetry, foreground, lockAlpha,
    activeLayerId, selectionMask, floatingSelection, textPreview, minimized, customBrush, tiled, repeats, fxSession, resizeKind, sprayRadius]);

  useEffect(() => () => {
    if (animationRef.current !== null) cancelAnimationFrame(animationRef.current);
    animationRef.current = null;
  }, []);

  function requestCanvasRender(repaintScene = true) {
    dirtyRef.current ||= repaintScene;
    if (animationRef.current !== null) return;
    animationRef.current = requestAnimationFrame(() => {
      animationRef.current = null;
      const position = panRef.current?.position;
      if (position && canvasPositionRef.current) {
        canvasPositionRef.current.style.left = `${position.x}px`;
        canvasPositionRef.current.style.top = `${position.y}px`;
      }
      if (dirtyRef.current) renderCanvasRef.current?.();
      dirtyRef.current = false;
      renderOverlayRef.current?.();
    });
  }

  function setShapeGhost(ghost) {
    shapeGhostRef.current = ghost;
    requestCanvasRender(false);
  }

  function clearHover() {
    hoverPixelRef.current = null;
    requestCanvasRender(false);
  }

  useEffect(() => {
    if (!activeFrame || minimized || (pane && !pane.isFocused)) return;
    function handleKeyDown(event) {
      // This window also owns non-modal FX, resize and export dialogs.
      // Only their own dismiss/confirm keys may pass the global focus guard.
      if (hasEditingFocus(event)) {
        const panel = event.target?.closest?.("[role=dialog]");
        if (!panel || !editorWindowRef.current?.contains(panel) || event.isComposing || event.defaultPrevented) return;
        if (event.key !== "Escape" && !(event.key === "Enter" && fxSession && event.target === panel)) return;
      }
      if (modalOpen
        || document.querySelector('dialog[open], [aria-modal="true"], [data-sprite-inspector-modal]')) return;
      const target = event.target;
      if (target?.closest?.("[data-sprite-ai-panel]")) return;
      const editingText = target instanceof HTMLElement && (
        target.isContentEditable || Boolean(target.closest("input, textarea, select"))
      );
      const key = event.key.toLowerCase();
      const command = event.ctrlKey || event.metaKey;
      if (!event.isComposing && !event.defaultPrevented && key === "escape" && (fxSession || fxMenuPosition || commandPopup || resizeKind || gridSettingsOpen)) {
        event.preventDefault();
        const returnFocus = focusAreaRef.current === "editor";
        if (resizeKind) closeResizeDialog(returnFocus);
        else if (commandPopup) closeCommandPopup(returnFocus);
        else if (fxMenuPosition) closeFxMenu(returnFocus);
        else if (fxSession) closeFxSession(returnFocus);
        else {
          setGridSettingsOpen(false);
          if (returnFocus) gridButtonRef.current?.focus({ preventScroll: true });
        }
        return;
      }
      if (focusAreaRef.current !== "editor" || commandPopup || resizeKind) return;
      if (fxSession || fxMenuPosition) {
        if (event.isComposing) return;
        if (fxSession && !fxMenuPosition && key === "enter" && !event.repeat && !target?.closest?.("[data-fx-action], select")) {
          event.preventDefault();
          confirmFxSession();
        }
        return;
      }
      if (command && key === "s" && (!editingText || editorWindowRef.current?.contains(target))) {
        event.preventDefault();
        if (brushStrokeRef.current || strokeRef.current) void saveDocument(true);
        else void flushDocument();
        return;
      }
      if (editingText || event.isComposing) return;
      if (command && key === "a" && !event.altKey && !brushStrokeRef.current && !strokeRef.current
        && !gridSettingsOpen) {
        event.preventDefault();
        if (!event.repeat) selectAll();
        return;
      }
      if (event.key === "Shift" && strokeRef.current?.tool === "line") updateLinePreview(strokeRef.current.last, true);
      if (event.key === "Alt" && !command && !playing) {
        altToolRef.current = true;
        setAltPressed(true);
        sampleBrushColor(hoverPixelRef.current);
        event.preventDefault();
        requestCanvasRender(false);
        return;
      }
      if (event.code === "Space" && !command && !brushStrokeRef.current) {
        event.preventDefault();
        spaceRef.current = true;
        requestCanvasRender(false);
        return;
      }
      if (brushStrokeRef.current || strokeRef.current || event.altKey) return;
      if (gridSettingsOpen && key !== "escape") return;
      if (playing && !["enter", "escape", ",", "<", ".", ">"].includes(key)) return;

      let action;
      if (command) {
        action = { z: event.shiftKey ? redo : undo, y: redo, c: copySelection, x: cutSelection, v: pasteSelection,
          d: deselect, b: captureCustomBrush, u: () => openFxSession("hsl") }[key];
      } else {
        const shortcut = event.shiftKey && /^[a-z]$/.test(key) ? `shift+${key}` : key;
        const toolBinding = spriteEditorTools.find(([, , binding]) => binding.toLowerCase() === shortcut);
        if (toolBinding) action = () => switchTool(toolBinding[0]);
        else action = {
          "[": () => resizeBrush(-1), "]": () => resizeBrush(1),
          "+": () => zoomCanvas(1), "=": () => zoomCanvas(1), "-": () => zoomCanvas(-1), "0": fitCanvas,
          ",": () => stepFrame(-1), "<": () => stepFrame(-1), ".": () => stepFrame(1), ">": () => stepFrame(1),
          enter: () => { if (textDraft) commitTextDraft(); else if (floatingSelectionRef.current) commitFloatingSelection(); else togglePlayback(); },
          escape: () => {
            if (textDraft) {
              cancelTextDraft();
              return;
            }
            deselect();
            setCustomBrush(null);
            setGridSettingsOpen(false);
            setPlaying(false);
            setPickOrigin(false);
          },
          delete: eraseSelectionOrClearLayer, backspace: eraseSelection,
          f: selectionMask || floatingSelectionRef.current ? fillSelection : undefined,
          x: swapInkColors
        }[key];
        if (shortcut === "shift+o") action = () => openFxSession("outline");
        if (shortcut === "shift+r") action = () => openFxSession("replace");
        if (!action && event.key.startsWith("Arrow") && (tool === "move" || floatingSelectionRef.current || selection)) {
          action = () => nudgeSelection(event.key);
        }
      }
      if (!action) return;
      event.preventDefault();
      if (event.repeat && (key === "enter" || key === "f")) return;
      action();
    }

    function resetModifiers(event) {
      const lostFocus = event.type === "blur";
      if ((lostFocus || event.key === "Shift") && strokeRef.current?.tool === "line") {
        updateLinePreview(strokeRef.current.last, false);
      }
      if (lostFocus || event.code === "Space") spaceRef.current = false;
      if (lostFocus || event.key === "Alt") {
        altToolRef.current = false;
        setAltPressed(false);
      }
      if (lostFocus || event.code === "Space" || event.key === "Alt") requestCanvasRender(false);
    }

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", resetModifiers);
    window.addEventListener("blur", resetModifiers);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", resetModifiers);
      window.removeEventListener("blur", resetModifiers);
    };
  });

  function swapInkColors() {
    setForeground(background);
    setBackground(foreground);
  }

  function resizeBrush(delta) {
    setBrushSize((size) => Math.min(16, Math.max(1, size + delta)));
  }

  function stepFrame(delta) {
    const next = (frameIndex + delta + activeDoc.frames.length) % activeDoc.frames.length;
    selectFrame(next);
  }

  function deselect() {
    commitFloatingSelection();
    setSelection(null);
  }

  function selectAll() {
    commitFloatingSelection();
    const { width, height } = activeFrame;
    setSelection({ mask: new Uint8Array(width * height).fill(1), x: 0, y: 0, w: width, h: height });
  }

  function fillSelection() {
    const floating = floatingSelectionRef.current;
    const floatingEdit = floatingSelectionEdit();
    const { width, height } = activeFrame;
    const projected = floatingEdit ? floatingSelectionMask(floating, width, height, tiled) : selection;
    if (!projected && !floatingEdit) return;
    const layer = activeFrame.layers.find((item) => item.id === activeLayerId) ?? activeFrame.layers[0];
    const imageData = floatingEdit?.imageData ?? cloneImageData(layer.imageData);
    const changed = projected && fillMaskPixels(imageData.data, projected.mask, foreground, lockAlpha);
    if (!changed && !floatingEdit) return;
    const edit = floatingEdit ?? {
      frameIndex, frameId: activeFrame.frameId, layerId: layer.id, imageData, before: layer.imageData
    };
    setDocuments((current) => current.map((doc) => doc.name === activeName ? applyPixelEdit(doc, edit) : doc));
    if (floatingEdit) {
      setFloatingSelection(null);
      setSelection(projected);
    }
  }

  function nudgeSelection(key) {
    if (!floatingSelectionRef.current && selection) beginFloatingSelection();
    if (!floatingSelectionRef.current) {
      moveActiveLayerWithArrow(key);
      return;
    }
    const dx = key === "ArrowLeft" ? -1 : key === "ArrowRight" ? 1 : 0;
    const dy = key === "ArrowUp" ? -1 : key === "ArrowDown" ? 1 : 0;
    setFloatingSelection((current) => ({ ...current, x: current.x + dx, y: current.y + dy }));
  }

  function cutSelection() {
    const floating = floatingSelectionRef.current;
    if (!floating && !selectionMask) return;
    copySelection();
    if (!floating) {
      eraseSelection();
      return;
    }
    const patch = floating.cut ? [{ frameId: activeFrame.frameId, layerId: floating.layerId,
      before: floating.before, after: floating.base }] : null;
    const entry = { kind: "floatingCut", frameId: activeFrame.frameId, floating, patch };
    setDocuments((current) => current.map((doc) => {
      if (doc.name !== activeName) return doc;
      const next = patch ? commitPixelHistory(doc, patch) : doc;
      return { ...next, undo: [...doc.undo, entry].slice(-50), redo: [] };
    }));
    finishFloatingSelection();
  }

  function eraseSelectionOrClearLayer() {
    if (floatingSelectionRef.current || selectionMask) {
      eraseSelection();
      return;
    }
    clearActiveLayerImage();
  }

  function clearActiveLayerImage() {
    if (!activeFrame) return;
    const layer = activeFrame.layers.find((item) => item.id === activeLayerId) ?? activeFrame.layers[0];
    if (!layer?.imageData) return;
    let hasPixels = false;
    for (let i = 0; i < layer.imageData.data.length; i += 1) {
      if (layer.imageData.data[i] !== 0) { hasPixels = true; break; }
    }
    if (!hasPixels) return;
    const empty = new ImageData(activeFrame.width, activeFrame.height);
    const edit = { frameIndex, frameId: activeFrame.frameId, layerId: layer.id, imageData: empty, before: layer.imageData };
    setDocuments((current) => current.map((doc) => doc.name === activeName ? applyPixelEdit(doc, edit) : doc));
    setNotice(`"${layer.name}" 레이어 이미지를 비웠습니다.`);
  }

  function eraseSelection() {
    const floating = floatingSelectionRef.current;
    if (floating) {
      if (floating.cut) {
        const edit = { frameIndex, frameId: activeFrame.frameId, layerId: floating.layerId,
          imageData: floating.base, before: floating.before };
        setDocuments((current) => current.map((doc) => doc.name === activeName ? applyPixelEdit(doc, edit) : doc));
      }
      finishFloatingSelection();
      return;
    }
    if (!selectionMask) return;
    const layer = activeFrame.layers.find((item) => item.id === activeLayerId) ?? activeFrame.layers[0];
    const imageData = cloneImageData(layer.imageData);
    for (let index = 0; index < selectionMask.length; index += 1) {
      if (selectionMask[index]) imageData.data.fill(0, index * 4, index * 4 + 4);
    }
    const edit = { frameIndex, frameId: activeFrame.frameId, layerId: layer.id, imageData, before: layer.imageData };
    setDocuments((current) => current.map((doc) => doc.name === activeName ? applyPixelEdit(doc, edit) : doc));
  }

  function updateActiveFrame(mutator) {
    setDocuments((current) => current.map((document) => {
      if (document.name !== activeName) return document;
      const next = { ...document, frames: document.frames.map((frame, index) => index === frameIndex ? mutator(frame) : frame), dirty: true };
      return next;
    }));
  }

  function snapshotFrame() {
    if (!activeDoc || !activeFrame) return null;
    const layer = activeFrame.layers.find((item) => item.id === activeLayerId) || activeFrame.layers[0];
    return cloneImageData(layer.imageData);
  }

  function pushUndo(before) {
    if (!before || !activeFrame) return;
    const frameId = activeFrame.frameId;
    setDocuments((current) => current.map((doc) => {
      if (doc.name !== activeName) return doc;
      const frame = doc.frames.find((item) => item.frameId === frameId);
      const layer = frame?.layers.find((item) => item.id === activeLayerId) ?? frame?.layers[0];
      return layer ? recordPixelHistory(doc, [{ frameId, layerId: layer.id, before, after: layer.imageData }]) : doc;
    }));
  }

  function undo() {
    if (textDraft) {
      cancelTextDraft();
      return;
    }
    const floating = floatingSelectionRef.current;
    if (floating) {
      setFloatingSelection(null);
      return;
    }
    const entry = activeDoc.undo.at(-1);
    setDocuments((current) => current.map((doc) => doc.name === activeName ? replayPixelHistory(doc, "undo") : doc));
    if (entry?.kind === "floatingCut") {
      const index = activeDoc.frames.findIndex((frame) => frame.frameId === entry.frameId);
      if (index >= 0) {
        setFrameIndex(index);
        setActiveLayerId(entry.floating.layerId);
        setFloatingSelection(entry.floating);
      }
    } else if (entry?.kind === "layers") {
      const index = activeDoc.frames.findIndex((frame) => frame.frameId === entry.frameId);
      if (index >= 0) setFrameIndex(index);
      const restoreId = entry.beforeLayers.some((layer) => layer.id === entry.beforeLayerId)
        ? entry.beforeLayerId
        : entry.beforeLayers[0]?.id;
      if (restoreId) setActiveLayerId(restoreId);
    }
  }

  function redo() {
    const floating = floatingSelectionRef.current;
    if (floating && activeDoc.redo.at(-1)?.floating !== floating) return;
    if (floating) finishFloatingSelection();
    const entry = activeDoc.redo.at(-1);
    setDocuments((current) => current.map((doc) => doc.name === activeName ? replayPixelHistory(doc, "redo") : doc));
    if (entry?.kind === "layers") {
      const index = activeDoc.frames.findIndex((frame) => frame.frameId === entry.frameId);
      if (index >= 0) setFrameIndex(index);
      const restoreId = entry.afterLayers.some((layer) => layer.id === entry.afterLayerId)
        ? entry.afterLayerId
        : entry.afterLayers[0]?.id;
      if (restoreId) setActiveLayerId(restoreId);
    }
  }

  function switchTool(nextTool) {
    if (textDraft) commitTextDraft();
    // Preserve active floating selection (pasted, text, or moved) when switching between selection/move tools
    // so switching to Move (V) after Paste/Text does not bake it into the layer and cut the image underneath.
    if (!SELECTION_MOVE_TOOLS.has(nextTool)) {
      commitFloatingSelection();
    }
    setTool(nextTool);
  }

  async function selectFrame(index, name = activeName) {
    if (name !== activeName && !await flushDocument()) return;
    if ((fxSession || resizeKind) && name === activeName) return;
    if (textDraft) commitTextDraft();
    if (fxSession) closeFxSession(false);
    if (resizeKind) closeResizeDialog(false);
    if (commandPopup) closeCommandPopup(false);
    commitFloatingSelection();
    if (name !== activeName) setSelection(null);
    setPlaying(false);
    clearHover();
    lastPencilPointRef.current = null;
    if (name !== activeName) setActiveName(name);
    setFrameIndex(index);
  }

  function selectLayer(id) {
    if (id === activeLayerId) return;
    if (textDraft) commitTextDraft();
    commitFloatingSelection();
    setActiveLayerId(id);
  }

  function captureSelection(layer, cutImage = null) {
    const imageData = new ImageData(selection.w, selection.h);
    const mask = new Uint8Array(selection.w * selection.h);
    forEachSelectionPixel(selection, activeFrame.width, (source, index) => {
      imageData.data.set(layer.imageData.data.subarray(source * 4, source * 4 + 4), index * 4);
      mask[index] = 1;
      if (cutImage) cutImage.data.fill(0, source * 4, source * 4 + 4);
    });
    return { imageData, mask, w: selection.w, h: selection.h };
  }

  function copySelection() {
    const floating = floatingSelectionRef.current;
    if (floating) {
      clipboardRef.current = { imageData: cloneImageData(floating.imageData), mask: floating.mask, w: floating.w, h: floating.h };
      return;
    }
    if (!activeFrame || !selection) return;
    const layer = activeFrame.layers.find((item) => item.id === activeLayerId) ?? activeFrame.layers[0];
    clipboardRef.current = captureSelection(layer);
  }

  function captureCustomBrush() {
    const floating = floatingSelectionRef.current;
    if (!floating && !selection) return;
    const layer = activeFrame.layers.find((item) => item.id === activeLayerId) ?? activeFrame.layers[0];
    const source = floating ?? captureSelection(layer);
    const centerX = Math.floor(source.w / 2);
    const centerY = Math.floor(source.h / 2);
    const pixels = [];
    for (let index = 0; index < source.mask.length; index += 1) {
      const start = index * 4;
      if (source.mask[index] && source.imageData.data[start + 3]) {
        pixels.push([index % source.w - centerX, Math.floor(index / source.w) - centerY,
          source.imageData.data.slice(start, start + 4)]);
      }
    }
    if (!pixels.length) {
      setNotice("선택 영역에 브러시로 캡처할 픽셀이 없습니다.");
      return;
    }
    commitFloatingSelection();
    setInk("simple");
    setCustomBrush(pixels);
    setTool("pencil");
  }

  function selectBrushShape(shape) {
    setBrushShape(shape);
    setCustomBrush(null);
  }

  function closeFxMenu(returnFocus = true) {
    setFxMenuPosition(null);
    if (returnFocus) fxButtonRef.current?.focus({ preventScroll: true });
  }

  function popupPosition(buttonRef, width) {
    const root = editorWindowRef.current?.getBoundingClientRect();
    const button = buttonRef.current?.getBoundingClientRect();
    if (!root || !button) return null;
    return {
      top: button.bottom - root.top + 3,
      left: Math.max(4, Math.min(button.left - root.left, root.width - width - 6))
    };
  }

  function toggleFxMenu() {
    if (fxMenuPosition) {
      closeFxMenu();
      return;
    }
    closeCommandPopup(false);
    setFxMenuPosition(popupPosition(fxButtonRef, 224));
  }

  function toggleCommandPopup(kind) {
    if (commandPopup?.kind === kind) {
      closeCommandPopup();
      return;
    }
    closeFxMenu(false);
    const position = popupPosition(kind === "edit" ? editButtonRef : exportButtonRef, kind === "edit" ? 144 : 224);
    if (position) setCommandPopup({ kind, position });
  }

  function closeCommandPopup(returnFocus = true) {
    setCommandPopup(null);
    if (returnFocus) (commandPopup?.kind === "edit" ? editButtonRef : exportButtonRef).current?.focus({ preventScroll: true });
  }

  function openResizeDialog(kind) {
    if (!activeFrame || playing || savingRef.current || fxSession || brushStrokeRef.current || strokeRef.current) return;
    closeCommandPopup(false);
    setGridSettingsOpen(false);
    clearHover();
    setResizeKind(kind);
  }

  function closeResizeDialog(returnFocus = true) {
    setResizeKind(null);
    if (returnFocus) editButtonRef.current?.focus({ preventScroll: true });
  }

  function applyResize(settings) {
    const floating = floatingSelectionEdit();
    try {
      const base = floating ? applyPixelEdit(activeDoc, floating) : activeDoc;
      const resized = resizeSpriteGeometry(base, settings);
      const next = recordResizeHistory(base, resized);
      setDocuments((current) => current.map((doc) => doc === activeDoc ? next : doc));
      clearFloatingSelection();
      lastPencilPointRef.current = null;
      clearHover();
      setNotice(`${settings.width} × ${settings.height} px로 변경했습니다.`);
      closeResizeDialog();
    } catch (error) {
      setNotice(error.message);
      closeResizeDialog();
    }
  }

  function openFxSession(id) {
    if (!activeFrame || playing || resizeKind || brushStrokeRef.current || strokeRef.current) return;
    if (fxSession?.id === id) {
      closeFxMenu();
      return;
    }
    const floating = floatingSelectionRef.current;
    const floatingEdit = floatingSelectionEdit();
    let mask = selectionMask;
    if (floating && floatingEdit) {
      const { width, height } = activeFrame;
      mask = new Uint8Array(width * height);
      for (let index = 0; index < floating.mask.length; index += 1) {
        if (!floating.mask[index]) continue;
        const at = pixelIndexAt(floating.x + index % floating.w,
          floating.y + Math.floor(index / floating.w), width, height, tiled);
        if (at >= 0) mask[at] = 1;
      }
    }
    const layer = activeFrame.layers.find((item) => item.id === activeLayerId) ?? activeFrame.layers[0];
    const session = createFxSession(id, activeFrame, layer.id, mask, rgbaToHex(foreground), rgbaToHex(background), tiled);
    closeFxMenu(false);
    closeCommandPopup(false);
    clearHover();
    setGridSettingsOpen(false);
    setFxPickingColor(false);
    setFxSession({ ...session, floatingEdit, documentName: activeName });
  }

  function closeFxSession(returnFocus = true) {
    setFxPickingColor(false);
    setFxSession(null);
    closeFxMenu(returnFocus);
  }

  function updateFxSession(update) {
    setFxSession((current) => current && { ...current, ...update, options: { ...current.options, ...update.options } });
  }

  function confirmFxSession() {
    const session = fxSession;
    if (!session || session.documentName !== activeName) return;
    const sourceFrames = activeDoc.frames.map((frame) => getFxSourceFrame(frame, session));
    const changes = buildFxPatches(sourceFrames, session);
    if (!changes.length) {
      setNotice("변경된 픽셀이 없습니다.");
      closeFxSession();
      return;
    }
    const floating = session.floatingEdit;
    setDocuments((current) => current.map((doc) => {
      if (doc.name !== session.documentName) return doc;
      const base = floating ? applyPixelEdit(doc, floating) : doc;
      return commitPixelHistory(base, changes);
    }));
    if (floating) finishFloatingSelection();
    setNotice(`효과를 적용했습니다. 프레임 ${new Set(changes.map(({ frameId }) => frameId)).size}개`);
    closeFxSession();
  }

  function pickFxSourceColor(point) {
    const frame = getFxSourceFrame(activeFrame, fxSession);
    const layer = frame.layers.find((item) => item.id === fxSession.layerId);
    const at = pixelIndexAt(point.x, point.y, frame.width, frame.height, tiled);
    if (!layer || at < 0 || !layer.imageData.data[at * 4 + 3]) return;
    const fromColor = rgbaToHex(layer.imageData.data.subarray(at * 4, at * 4 + 3));
    updateFxSession({ options: { fromColor } });
    setFxPickingColor(false);
  }

  function pasteSelection() {
    if (!activeFrame || !clipboardRef.current) return;
    const previous = floatingSelectionRef.current;
    const previousPosition = previous ?? selection;
    const previousEdit = floatingSelectionEdit();
    const targetLayer = activeFrame.layers.find((layer) => layer.id === activeLayerId) ?? activeFrame.layers[0];
    const baseImage = previousEdit && previousEdit.frameId === activeFrame.frameId && previousEdit.layerId === targetLayer.id
      ? cloneImageData(previousEdit.imageData)
      : cloneImageData(targetLayer.imageData);
    if (previousEdit) {
      setDocuments((current) => current.map((doc) => doc.name === activeName ? applyPixelEdit(doc, previousEdit) : doc));
    }
    const copied = clipboardRef.current;
    const rawX = previousPosition?.x ?? 0;
    const rawY = previousPosition?.y ?? 0;
    setFloatingSelection({
      imageData: cloneImageData(copied.imageData),
      mask: new Uint8Array(copied.mask),
      w: copied.w,
      h: copied.h,
      frameId: activeFrame.frameId,
      layerId: targetLayer.id,
      cut: false,
      before: baseImage,
      base: baseImage,
      x: Math.max(-copied.w + 1, Math.min(activeFrame.width - 1, rawX)),
      y: Math.max(-copied.h + 1, Math.min(activeFrame.height - 1, rawY))
    });
  }

  function cancelTextDraft() {
    setTextDraft(null);
    editorWindowRef.current?.focus({ preventScroll: true });
  }

  function commitTextDraft(draft = textDraft) {
    if (!draft || !activeFrame) {
      setTextDraft(null);
      return;
    }
    const rendered = renderTextFloating(draft, {
      font: textFont, size: textSize, bold: textBold, italic: textItalic, antiAlias: textAntiAlias
    }, foreground);
    setTextDraft(null);
    if (!rendered) return;
    const previousEdit = floatingSelectionEdit();
    const targetLayer = activeFrame.layers.find((layer) => layer.id === activeLayerId) ?? activeFrame.layers[0];
    const baseImage = previousEdit && previousEdit.frameId === activeFrame.frameId && previousEdit.layerId === targetLayer.id
      ? cloneImageData(previousEdit.imageData)
      : cloneImageData(targetLayer.imageData);
    if (previousEdit) {
      setDocuments((current) => current.map((doc) => doc.name === activeName ? applyPixelEdit(doc, previousEdit) : doc));
    }
    setFloatingSelection({
      ...rendered,
      frameId: activeFrame.frameId,
      layerId: targetLayer.id,
      cut: false,
      before: baseImage,
      base: baseImage
    });
    setNotice("텍스트를 배치했습니다. 드래그해 이동하거나 Enter/바깥 클릭으로 확정하세요.");
  }

  function beginFloatingSelection() {
    if (!activeFrame || !selection) return;
    const layer = activeFrame.layers.find((item) => item.id === activeLayerId) ?? activeFrame.layers[0];
    const working = cloneImageData(layer.imageData);
    const copied = captureSelection(layer, working);
    setFloatingSelection({ ...copied, frameId: activeFrame.frameId, layerId: layer.id, cut: true, before: layer.imageData, base: working,
      x: selection.x, y: selection.y });
  }

  function setFloatingSelection(next) {
    const previous = floatingSelectionRef.current;
    const selection = typeof next === "function" ? next(previous) : next;
    floatingSelectionRef.current = selection;
    setFloatingSelectionState(selection);
    if (previous?.base !== selection?.base) requestCanvasRender();
  }

  function floatingSelectionEdit() {
    const floatingSelection = floatingSelectionRef.current;
    if (!activeFrame || !floatingSelection) return null;
    const layer = activeFrame.layers.find((item) => item.id === floatingSelection.layerId);
    if (!layer) return null;
    const working = cloneImageData(floatingSelection.base ?? layer.imageData);
    for (let y = 0; y < floatingSelection.h; y += 1) {
      for (let x = 0; x < floatingSelection.w; x += 1) {
        const source = y * floatingSelection.w + x;
        if (!floatingSelection.mask[source] || floatingSelection.imageData.data[source * 4 + 3] === 0) continue;
        const target = pixelIndexAt(floatingSelection.x + x, floatingSelection.y + y, working.width, working.height, tiled);
        if (target >= 0) blendPixel(working.data, target, floatingSelection.imageData.data.subarray(source * 4, source * 4 + 4));
      }
    }
    return {
      frameIndex,
      frameId: activeFrame.frameId,
      layerId: layer.id,
      imageData: working,
      before: floatingSelection.before
    };
  }

  function clearFloatingSelection() {
    setFloatingSelection(null);
    setSelection(null);
  }

  function finishFloatingSelection() {
    const floating = floatingSelectionRef.current;
    if (!floating || !activeFrame) return;
    const { width, height } = activeFrame;
    setSelection(floatingSelectionMask(floating, width, height, tiled));
    setFloatingSelection(null);
  }

  function commitFloatingSelection() {
    const edit = floatingSelectionEdit();
    if (!edit) return;
    setDocuments((current) => current.map((doc) => doc.name === activeName ? applyPixelEdit(doc, edit) : doc));
    finishFloatingSelection();
  }

  function getAiReferenceImage() {
    if (!activeFrame) return null;
    const edit = floatingSelectionEdit();
    const source = edit ? flattenFrame({
      ...activeFrame,
      layers: activeFrame.layers.map((layer) => layer.id === edit.layerId
        ? { ...layer, imageData: edit.imageData } : layer)
    }) : getComposite(activeFrame);
    const scale = Math.min(1, 256 / Math.max(source.width, source.height));
    const canvas = makeCanvas(Math.max(1, Math.round(source.width * scale)), Math.max(1, Math.round(source.height * scale)));
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let alpha = 3; alpha < pixels.length; alpha += 4) {
      if (pixels[alpha] !== 0) return canvas.toDataURL("image/png");
    }
    return null;
  }

  function moveActiveLayerWithArrow(key) {
    if (!activeFrame) return;
    const before = snapshotFrame();
    const dx = key === "ArrowLeft" ? -1 : key === "ArrowRight" ? 1 : 0;
    const dy = key === "ArrowUp" ? -1 : key === "ArrowDown" ? 1 : 0;
    updateActiveFrame((frame) => ({
      ...frame,
      layers: frame.layers.map((layer) => {
        if (layer.id !== activeLayerId) return layer;
        const moved = new ImageData(layer.imageData.width, layer.imageData.height);
        for (let y = 0; y < moved.height; y += 1) {
          for (let x = 0; x < moved.width; x += 1) {
            const sourceX = x - dx;
            const sourceY = y - dy;
            const source = pixelIndexAt(sourceX, sourceY, moved.width, moved.height, tiled);
            if (source < 0) continue;
            const sourceIndex = source * 4;
            const destIndex = (y * moved.width + x) * 4;
            moved.data[destIndex] = layer.imageData.data[sourceIndex];
            moved.data[destIndex + 1] = layer.imageData.data[sourceIndex + 1];
            moved.data[destIndex + 2] = layer.imageData.data[sourceIndex + 2];
            moved.data[destIndex + 3] = layer.imageData.data[sourceIndex + 3];
          }
        }
        return { ...layer, imageData: moved };
      })
    }));
    pushUndo(before);
  }

  function pixelFromEvent(event, rect = canvasRef.current?.getBoundingClientRect()) {
    if (!rect) return null;
    return {
      x: Math.floor((event.clientX - rect.left - canvasRef.current.clientLeft) / zoom),
      y: Math.floor((event.clientY - rect.top - canvasRef.current.clientTop) / zoom)
    };
  }

  function visitBrushStamp(imageData, x, y, erase, visit) {
    if (pixelIndexAt(x, y, imageData.width, imageData.height, tiled) < 0) return;
    for (const [dx, dy] of stampOffsets) {
      visitSymmetricPixels(imageData, x + dx, y + dy, (px, py) => {
        const index = editableIndex(imageData, px, py);
        if (index >= 0 && (erase || !lockAlpha || imageData.data[index * 4 + 3])) visit(index);
      });
    }
  }

  function applyPixel(imageData, x, y, color, erase = false) {
    visitBrushStamp(imageData, x, y, erase, (index) => writeBrushPixel(imageData, index, color, erase));
  }

  function drawBrushPreview(context) {
    const point = hoverPixelRef.current;
    const brushTool = brushStrokeRef.current?.brushTool ?? tool;
    if (!point || playing || fxSession || resizeKind || pickOrigin || altToolRef.current || spaceRef.current || panRef.current
      || !["pencil", "eraser", "spray"].includes(brushTool)) return;
    if (brushTool === "spray") return drawSprayPreview(context, point);

    const { width, height } = activeFrame;
    const layer = activeFrame.layers.find((item) => item.id === activeLayerId) ?? activeFrame.layers[0];
    const imageData = brushStrokeRef.current?.imageData ?? layer.imageData;
    const erase = brushTool === "eraser";
    const points = new Map();
    const stamp = brushTool === "pencil" ? customBrush : null;
    for (const [dx, dy, color] of stamp ?? stampOffsets) {
      visitSymmetricPixels(activeFrame, point.x + dx, point.y + dy, (x, y) => {
        const index = pixelIndexAt(x, y, width, height, tiled);
        if (index < 0) return;
        if (selectionMask && !selectionMask[index]) return;
        if (!erase && lockAlpha && !imageData.data[index * 4 + 3]) return;
        points.set(index, color);
      });
    }
    return drawPixelFootprint(context, points, width, height, erase);
  }

  function drawSprayPreview(context, point) {
    const { width, height } = activeFrame;
    const radius = sprayRadius * zoom;
    const path = new Path2D();
    const centers = new Set();
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    visitSymmetricPixels(activeFrame, point.x, point.y, (px, py) => {
      const index = pixelIndexAt(px, py, width, height, tiled);
      if (index < 0 || centers.has(index)) return;
      centers.add(index);
      for (const [dx, dy] of [[0, 0], ...repeats]) {
        const x = (index % width + dx * width + 0.5) * zoom;
        const y = (Math.floor(index / width) + dy * height + 0.5) * zoom;
        if (x + radius < 0 || y + radius < 0 || x - radius > width * zoom || y - radius > height * zoom) continue;
        path.moveTo(x + radius, y);
        path.arc(x, y, radius, 0, Math.PI * 2);
        left = Math.min(left, x - radius);
        top = Math.min(top, y - radius);
        right = Math.max(right, x + radius);
        bottom = Math.max(bottom, y + radius);
      }
    });
    if (!centers.size) return;
    context.save();
    context.lineWidth = 3;
    context.strokeStyle = "#111";
    context.stroke(path);
    context.lineWidth = 1;
    context.strokeStyle = "#fff";
    context.setLineDash([4, 3]);
    context.stroke(path);
    context.restore();
    return [left - 2, top - 2, right - left + 4, bottom - top + 4];
  }

  function drawLinePreview(context, line) {
    const layer = activeFrame.layers.find((item) => item.id === activeLayerId) ?? activeFrame.layers[0];
    const points = new Map();
    visitLinePixels(layer.imageData, line.x0, line.y0, line.x1, line.y1, false, (index) => points.set(index));
    drawPixelFootprint(context, points, activeFrame.width, activeFrame.height, false);
  }

  function drawPixelFootprint(context, points, width, height, erase) {
    if (!points.size) return;
    const fill = new Path2D();
    const outline = new Path2D();
    let minX = width * zoom;
    let minY = height * zoom;
    let maxX = 0;
    let maxY = 0;
    for (const [index, color] of points) {
      const x = (index % width) * zoom;
      const y = Math.floor(index / width) * zoom;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + zoom);
      maxY = Math.max(maxY, y + zoom);
      if (color) {
        const [r, g, b, a] = color;
        context.fillStyle = `rgba(${r},${g},${b},${a / 255 * 0.48})`;
        context.fillRect(x, y, zoom, zoom);
      } else {
        fill.rect(x, y, zoom, zoom);
      }
      const left = Math.max(0.25, x);
      const right = Math.min(width * zoom - 0.25, x + zoom);
      const top = Math.max(0.25, y);
      const bottom = Math.min(height * zoom - 0.25, y + zoom);
      if (index % width === 0 || !points.has(index - 1)) { outline.moveTo(left, top); outline.lineTo(left, bottom); }
      if (index % width === width - 1 || !points.has(index + 1)) { outline.moveTo(right, top); outline.lineTo(right, bottom); }
      if (!points.has(index - width)) { outline.moveTo(left, top); outline.lineTo(right, top); }
      if (!points.has(index + width)) { outline.moveTo(left, bottom); outline.lineTo(right, bottom); }
    }
    context.save();
    context.fillStyle = erase ? "rgba(255,73,78,0.12)" : `rgba(${foreground.slice(0, 3).join(",")},0.22)`;
    context.fill(fill);
    context.strokeStyle = "#111";
    context.lineWidth = 3;
    context.setLineDash([]);
    context.stroke(outline);
    context.strokeStyle = "#FFF";
    context.lineWidth = 1;
    context.stroke(outline);
    if (erase) {
      context.strokeStyle = "#FF5158";
      context.setLineDash([3, 2]);
      context.stroke(outline);
    }
    context.restore();
    return [minX - 2, minY - 2, maxX - minX + 4, maxY - minY + 4];
  }

  function visitSymmetricPixels(imageData, x, y, visit) {
    const mirrorX = imageData.width - 1 - x;
    const mirrorY = imageData.height - 1 - y;
    const flipX = (symmetry === "x" || symmetry === "xy") && mirrorX !== x;
    const flipY = (symmetry === "y" || symmetry === "xy") && mirrorY !== y;
    visit(x, y);
    if (flipX) visit(mirrorX, y);
    if (flipY) visit(x, mirrorY);
    if (flipX && flipY) visit(mirrorX, mirrorY);
  }

  function applySymmetricPixel(imageData, x, y, color, erase = false) {
    visitSymmetricPixels(imageData, x, y, (px, py) => setPixel(imageData, px, py, color, erase));
  }

  function editableIndex(image, x, y) {
    const index = pixelIndexAt(x, y, image.width, image.height, tiled);
    return index >= 0 && (!selectionMask || selectionMask[index]) ? index : -1;
  }

  function setPixel(imageData, x, y, color, erase) {
    const index = editableIndex(imageData, x, y);
    if (index < 0) return;
    if (erase || !lockAlpha || imageData.data[index * 4 + 3]) writeBrushPixel(imageData, index, color, erase);
  }

  function writeBrushPixel(imageData, index, color, erase) {
    if (erase) imageData.data.fill(0, index * 4, index * 4 + 4);
    else blendPixel(imageData.data, index, color, blendMode === "replace");
  }

  function visitLinePixels(imageData, x0, y0, x1, y1, erase, visit) {
    walkLine(x0, y0, x1, y1, (x, y) => visitBrushStamp(imageData, x, y, erase, visit));
  }

  function drawLine(imageData, x0, y0, x1, y1, color, erase) {
    visitLinePixels(imageData, x0, y0, x1, y1, erase, (index) => writeBrushPixel(imageData, index, color, erase));
  }

  function updateLinePreview(point, shiftKey) {
    const stroke = strokeRef.current;
    stroke.last = point;
    stroke.shiftKey = shiftKey;
    const snapped = snapLinePoint(stroke.start, point, shiftKey);
    setShapeGhost({ kind: "line", x0: stroke.start.x, y0: stroke.start.y, x1: snapped.x, y1: snapped.y });
  }

  function snapShapePoint(start, point, shiftKey) {
    if (!shiftKey) return point;
    const dx = point.x - start.x;
    const dy = point.y - start.y;
    const signX = dx < 0 ? -1 : 1;
    const signY = dy < 0 ? -1 : 1;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);
    const size = Math.max(absX, absY);
    return { x: start.x + signX * size, y: start.y + signY * size };
  }

  function snapLinePoint(start, point, shiftKey) {
    if (!shiftKey) return point;
    const dx = point.x - start.x;
    const dy = point.y - start.y;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);
    if (absX === 0) return { x: start.x, y: point.y };
    if (absY === 0) return { x: point.x, y: start.y };
    if (absX >= absY * 2) return { x: point.x, y: start.y };
    if (absY >= absX * 2) return { x: start.x, y: point.y };
    if (Math.abs(absX - absY) <= Math.max(2, Math.round(absX * 0.15))) {
      const size = Math.max(absX, absY);
      return {
        x: start.x + (dx < 0 ? -size : size),
        y: start.y + (dy < 0 ? -size : size)
      };
    }
    if (absX >= absY * 1.7) {
      return {
        x: point.x,
        y: start.y + (dy < 0 ? -Math.round(absX / 2) : Math.round(absX / 2))
      };
    }
    return {
      x: start.x + (dx < 0 ? -Math.round(absY / 2) : Math.round(absY / 2)),
      y: point.y
    };
  }

  function drawRectangle(imageData, x0, y0, x1, y1, color, erase, filled) {
    const left = Math.min(x0, x1);
    const right = Math.max(x0, x1);
    const top = Math.min(y0, y1);
    const bottom = Math.max(y0, y1);
    if (filled) {
      for (let y = top; y <= bottom; y += 1) {
        for (let x = left; x <= right; x += 1) applySymmetricPixel(imageData, x, y, color, erase);
      }
      return;
    }
    drawLine(imageData, left, top, right, top, color, erase);
    drawLine(imageData, right, top, right, bottom, color, erase);
    drawLine(imageData, right, bottom, left, bottom, color, erase);
    drawLine(imageData, left, bottom, left, top, color, erase);
  }

  function drawEllipse(imageData, x0, y0, x1, y1, color, erase, filled) {
    const left = Math.min(x0, x1);
    const right = Math.max(x0, x1);
    const top = Math.min(y0, y1);
    const bottom = Math.max(y0, y1);
    const cx = (left + right) / 2;
    const cy = (top + bottom) / 2;
    const rx = Math.max(0, (right - left) / 2);
    const ry = Math.max(0, (bottom - top) / 2);
    const points = new Map();
    if (rx === 0 || ry === 0) {
      drawLine(imageData, left, top, right, bottom, color, erase);
      return;
    }
    const radiusY = ry;
    for (let y = top; y <= bottom; y += 1) {
      for (let x = left; x <= right; x += 1) {
        const dx = (x - cx) / rx;
        const dy = (y - cy) / radiusY;
        const value = dx * dx + dy * dy;
        if (filled) {
          if (value <= 1) points.set(`${x},${y}`, { x, y });
        } else {
          const leftValue = ((x - 0.5 - cx) / rx) ** 2 + (dy) ** 2;
          const rightValue = ((x + 0.5 - cx) / rx) ** 2 + (dy) ** 2;
          const topValue = (dx) ** 2 + ((y - 0.5 - cy) / radiusY) ** 2;
          const bottomValue = (dx) ** 2 + ((y + 0.5 - cy) / radiusY) ** 2;
          if (value <= 1 && (leftValue > 1 || rightValue > 1 || topValue > 1 || bottomValue > 1)) {
            points.set(`${x},${y}`, { x, y });
          }
        }
      }
    }
    for (const point of points.values()) applySymmetricPixel(imageData, point.x, point.y, color, erase);
  }

  function floodFill(imageData, startX, startY, color, contiguousFill = true) {
    const mask = matchingMask(imageData, startX, startY, tolerance, contiguousFill, tiled, selectionMask);
    for (let index = 0; index < mask.length; index += 1) {
      if (mask[index]) setPixel(imageData, index % imageData.width, Math.floor(index / imageData.width), color, false);
    }
  }

  function commitSelectionMask(mask) {
    setSelection(selectionFromMask(mask, activeFrame.width, activeFrame.height));
  }

  function magicWand(imageData, startX, startY) {
    commitSelectionMask(matchingMask(imageData, startX, startY, Math.min(tolerance, 64), contiguous, tiled));
  }

  function updateHover(point) {
    const index = pixelIndexAt(point.x, point.y, activeFrame.width, activeFrame.height, tiled);
    if (index < 0) return;
    const position = `${index % activeFrame.width}, ${Math.floor(index / activeFrame.width)}`;
    if (hoverBadgeRef.current) {
      if (hoverBadgeRef.current.textContent !== position) hoverBadgeRef.current.textContent = position;
      hoverBadgeRef.current.hidden = false;
    }
    if (hoverTextRef.current && hoverTextRef.current.textContent !== position) hoverTextRef.current.textContent = position;
  }

  function beginBrushStroke(event, layer, pixel, brushTool) {
    const imageData = cloneImageData(layer.imageData);
    const stamp = brushTool === "pencil" ? customBrush : null;
    const shading = brushTool === "pencil" && ink === "shading" && !stamp;
    const isPerfect = pixelPerfect && brushTool === "pencil" && brushSize === 1 && !stamp && !shading;
    const stroke = {
      name: activeName, frameIndex, frameId: activeFrame.frameId, layerId: layer.id, brushTool,
      pointerId: event.pointerId, imageData, before: layer.imageData, color: foreground,
      paint: (x, y) => applyPixel(imageData, x, y, stroke.color, brushTool === "eraser")
    };
    if (stamp) {
      stroke.paint = (x, y) => {
        const painted = symmetry !== "off" || tiled !== "off" ? new Set() : null;
        for (const [dx, dy, color] of stamp) {
          visitSymmetricPixels(imageData, x + dx, y + dy, (px, py) => {
            const target = editableIndex(imageData, px, py);
            if (target < 0 || painted?.has(target) || (lockAlpha && !imageData.data[target * 4 + 3])) return;
            painted?.add(target);
            blendPixel(imageData.data, target, color, blendMode === "replace");
          });
        }
      };
    } else if (shading) {
      const visited = new Set();
      stroke.shadeRight = event.button === 2;
      stroke.shadeDirection = stroke.shadeRight || event.shiftKey ? 1 : -1;
      stroke.paint = (x, y) => {
        for (const [dx, dy] of stampOffsets) {
          visitSymmetricPixels(imageData, x + dx, y + dy, (px, py) => {
            const index = editableIndex(imageData, px, py);
            if (index >= 0) shadePixel(imageData.data, index, inkRamp, visited, stroke.shadeDirection);
          });
        }
      };
    } else if (brushTool === "spray") {
      const count = Math.max(1, Math.round(sprayRadius * 2 * sprayDensity / 100));
      stroke.paint = (x, y) => {
        for (let i = 0; i < count; i += 1) {
          const angle = Math.random() * 2 * Math.PI;
          const radius = Math.sqrt(Math.random()) * sprayRadius;
          applySymmetricPixel(imageData, x + Math.round(Math.cos(angle) * radius),
            y + Math.round(Math.sin(angle) * radius), stroke.color);
        }
      };
    } else if (isPerfect) {
      const points = [];
      const coverage = new Map();
      function updateCoverage(point, delta) {
        visitSymmetricPixels(imageData, point.x, point.y, (x, y) => {
          const pixelIndex = editableIndex(imageData, x, y);
          if (pixelIndex < 0) return;
          const index = pixelIndex * 4;
          const previous = coverage.get(index) || 0;
          const count = previous + delta;
          if (count > 0) coverage.set(index, count);
          else coverage.delete(index);
          if (previous === 0) setPixel(imageData, x, y, stroke.color, false);
          else if (count === 0) imageData.data.set(stroke.before.data.subarray(index, index + 4), index);
        });
      }
      stroke.resetPath = () => { points.length = 0; };
      stroke.paint = (x, y) => {
        const point = { x, y };
        while (points.length > 1 && isPixelCorner(points.at(-2), points.at(-1), point)) {
          updateCoverage(points.pop(), -1);
        }
        points.push(point);
        updateCoverage(point, 1);
      };
    }
    brushStrokeRef.current = stroke;
    if (eraseBadgeRef.current) eraseBadgeRef.current.hidden = event.button !== 2 || brushTool !== "eraser";
    const anchor = brushTool === "pencil" && event.shiftKey && !shading ? lastPencilPointRef.current : null;
    lastPointRef.current = null;
    if (anchor && (anchor.x !== pixel.x || anchor.y !== pixel.y)) extendBrushStroke(stroke, anchor);
    extendBrushStroke(stroke, pixel);
    if (brushTool === "pencil") lastPencilPointRef.current = pixel;
    requestCanvasRender();
  }

  function extendBrushStroke(stroke, pixel) {
    const last = lastPointRef.current;
    if (last) {
      if (last.x === pixel.x && last.y === pixel.y) return;
      let skipStart = true;
      walkLine(last.x, last.y, pixel.x, pixel.y, (x, y) => {
        if (skipStart) {
          skipStart = false;
          return;
        }
        stroke.paint(x, y);
      });
    } else {
      stroke.paint(pixel.x, pixel.y);
    }
    lastPointRef.current = pixel;
  }

  function sampleBrushColor(point) {
    const stroke = brushStrokeRef.current;
    if (!stroke || !point) return;
    const sampledColor = samplePixelRef.current?.(point);
    if (!sampledColor) return;
    stroke.sampledColor = sampledColor;
    stroke.color = sampledColor;
  }

  function takeBrushStroke() {
    const stroke = brushStrokeRef.current;
    brushStrokeRef.current = null;
    lastPointRef.current = null;
    if (eraseBadgeRef.current) eraseBadgeRef.current.hidden = true;
    if (stroke?.sampledColor) setForeground(stroke.sampledColor);
    return stroke;
  }

  function appendPathPoint(stroke, point) {
    const last = stroke.points.at(-1);
    if (!last || point.x !== last.x || point.y !== last.y) stroke.points.push(point);
  }

  function snappedGradientPoint(start, end, shiftKey) {
    if (!shiftKey) return end;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const step = gradientSnap * Math.PI / 180;
    const angle = Math.round(Math.atan2(dy, dx) / step) * step;
    const distance = Math.hypot(dx, dy);
    return { x: start.x + Math.cos(angle) * distance, y: start.y + Math.sin(angle) * distance };
  }

  function renderGradient(stroke, point = stroke.last, shiftKey = stroke.shiftKey) {
    const end = snappedGradientPoint(stroke.start, point, shiftKey);
    gradientPixels(stroke.imageData, stroke.before, stroke.start, end, foreground, background, matrix,
      selectionMask, lockAlpha, blendMode === "replace");
    stroke.paintPending = false;
  }

  function getCanvasCursor(point = hoverPixelRef.current) {
    if (playing || resizeKind || (fxSession && !fxPickingColor)) return "default";
    if (fxPickingColor || tool === "picker" || ((altPressed || altToolRef.current) && PICKER_ALT_TOOLS.has(tool))) {
      return EYEDROPPER_CURSOR;
    }
    if (tool === "text") return "text";
    if (activeFrame && SELECTION_MOVE_TOOLS.has(tool)) {
      const floating = floatingSelectionRef.current;
      if (point && floating && isPointInFloating(floating, point.x, point.y, activeFrame.width, activeFrame.height, tiled)) {
        return "move";
      }
      if (point && !floating && selection) {
        const index = pixelIndexAt(point.x, point.y, activeFrame.width, activeFrame.height, tiled);
        if (index >= 0 && selection.mask[index]) return "move";
      }
      if (tool === "move") return "move";
    }
    return "crosshair";
  }

  function handleCanvasPointerDown(event) {
    if (brushStrokeRef.current || strokeRef.current || panRef.current) return;
    if (event.button === 1 || (spaceRef.current && event.button === 0)) {
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture?.(event.pointerId);
      startCanvasPan(event);
      return;
    }
    if (!activeFrame || playing || (event.button !== 0 && event.button !== 2)) return;
    const pixel = pixelFromEvent(event);
    const { width, height } = activeFrame;
    const index = pixel ? pixelIndexAt(pixel.x, pixel.y, width, height, tiled) : -1;
    if (index < 0) return;
    const canonical = { x: index % width, y: Math.floor(index / width) };
    if (resizeKind) return;
    if (fxSession) {
      if (fxPickingColor && event.button === 0) pickFxSourceColor(canonical);
      return;
    }
    if (pickOrigin && event.button === 0) {
      updateOrigin(9, canonical.x, canonical.y);
      setPickOrigin(false);
      return;
    }
    let effectiveTool = event.button === 2 && !(tool === "pencil" && ink === "shading" && !customBrush) ? "eraser" : tool;
    if ((event.altKey || altToolRef.current) && PICKER_ALT_TOOLS.has(effectiveTool)) {
      effectiveTool = "picker";
    }
    if (effectiveTool === "text" && event.button === 0) {
      event.preventDefault();
      if (textDraft) commitTextDraft();
      else commitFloatingSelection();
      setTextDraft({ x: canonical.x, y: canonical.y, value: "" });
      window.setTimeout(() => textInputRef.current?.focus(), 0);
      return;
    }
    if (textDraft) {
      commitTextDraft();
      return;
    }
    event.currentTarget.setPointerCapture?.(event.pointerId);

    const floating = floatingSelectionRef.current;
    if (floating) {
      const insideFloating = isPointInFloating(floating, canonical.x, canonical.y, width, height, tiled);
      if (event.button === 0 && SELECTION_MOVE_TOOLS.has(effectiveTool) && insideFloating) {
        strokeRef.current = { start: pixel, last: pixel, originX: floating.x, originY: floating.y, moved: false, createdHere: false, tool: "move-float" };
        return;
      }
      commitFloatingSelection();
      if (event.button === 0 && (effectiveTool === "marquee" || effectiveTool === "lasso")) {
        const offset = { x: pixel.x - canonical.x, y: pixel.y - canonical.y };
        strokeRef.current = { start: canonical, last: canonical, points: [canonical], tool: effectiveTool, offset, moved: false, clearedFloat: true };
        setSelection(null);
        setShapeGhost(effectiveTool === "lasso"
          ? { kind: "path", points: [canonical], isSelection: true }
          : { kind: "marquee", x: canonical.x, y: canonical.y, width: 1, height: 1, isSelection: true });
      } else {
        setSelection(null);
      }
      return;
    }

    if (effectiveTool === "picker") {
      const flat = framePixels(activeFrame);
      const offset = index * 4;
      const picked = Array.from(flat.data.subarray(offset, offset + 4));
      setForeground(picked);
      return;
    }

    const activeLayer = activeFrame.layers.find((layer) => layer.id === activeLayerId) || activeFrame.layers[0];
    if (event.button === 0 && SELECTION_MOVE_TOOLS.has(effectiveTool) && selection && selection.mask[index]) {
      const before = snapshotFrame();
      beginFloatingSelection();
      const created = floatingSelectionRef.current;
      strokeRef.current = {
        before, start: pixel, last: pixel,
        originX: created?.x ?? selection.x, originY: created?.y ?? selection.y,
        moved: false, createdHere: true, tool: "move-float"
      };
      return;
    }

    if (effectiveTool === "wand") {
      magicWand(activeLayer.imageData, pixel.x, pixel.y);
      return;
    }

    if (["pencil", "eraser", "spray"].includes(effectiveTool)) {
      beginBrushStroke(event, activeLayer, pixel, effectiveTool);
      return;
    }

    const before = snapshotFrame();
    if (effectiveTool === "move") {
      strokeRef.current = {
        before,
        start: pixel,
        last: pixel,
        tool: "move-layer",
        original: cloneImageData(activeLayer.imageData),
        frameIndex, frameId: activeFrame.frameId, layerId: activeLayer.id
      };
      return;
    }
    if (effectiveTool === "marquee" || effectiveTool === "lasso") {
      const offset = { x: pixel.x - canonical.x, y: pixel.y - canonical.y };
      strokeRef.current = { start: canonical, last: canonical, points: [canonical], tool: effectiveTool, offset, moved: false };
      setSelection(null);
      setShapeGhost(effectiveTool === "lasso"
        ? { kind: "path", points: [canonical], isSelection: true }
        : { kind: "marquee", x: canonical.x, y: canonical.y, width: 1, height: 1, isSelection: true });
      return;
    }
    strokeRef.current = { before, last: pixel, start: pixel, tool: effectiveTool,
      frameIndex, frameId: activeFrame.frameId, layerId: activeLayer.id, shiftKey: event.shiftKey };
    if (effectiveTool === "gradient") {
      const stroke = strokeRef.current;
      stroke.start = canonical;
      stroke.last = canonical;
      stroke.offset = { x: pixel.x - canonical.x, y: pixel.y - canonical.y };
      stroke.imageData = cloneImageData(before);
      stroke.paintPending = true;
      requestCanvasRender();
    } else if (effectiveTool === "contour") {
      strokeRef.current.points = [pixel];
      setShapeGhost({ kind: "path", points: strokeRef.current.points });
    } else if (effectiveTool === "fill") {
      const imageData = cloneImageData(activeLayer.imageData);
      floodFill(imageData, pixel.x, pixel.y, foreground, bucketContiguous);
      updateActiveFrame((frame) => ({
        ...frame,
        layers: frame.layers.map((layer) => layer.id === activeLayer.id ? { ...layer, imageData } : layer)
      }));
    } else if (effectiveTool === "line") {
      updateLinePreview(pixel, event.shiftKey);
    } else if (effectiveTool === "rect") {
      setShapeGhost({ kind: "rect", x: pixel.x, y: pixel.y, width: 1, height: 1 });
    } else if (effectiveTool === "ellipse") {
      setShapeGhost({ kind: "ellipse", x: pixel.x, y: pixel.y, width: 1, height: 1 });
    }
  }

  function handleCanvasPointerMove(event) {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect || !activeFrame) return;
    const pixel = pixelFromEvent(event, rect);
    const brush = brushStrokeRef.current;
    const hovered = pixelIndexAt(pixel.x, pixel.y, activeFrame.width, activeFrame.height, tiled) >= 0 ? pixel : null;
    const previousHover = hoverPixelRef.current;
    hoverPixelRef.current = hovered;
    if (brush) {
      if (brush.pointerId !== event.pointerId) return;
      if (event.altKey || altToolRef.current) {
        lastPointRef.current = null;
        brush.resetPath?.();
        if (hovered && (previousHover?.x !== hovered.x || previousHover?.y !== hovered.y)) {
          sampleBrushColor(hovered);
        }
        requestCanvasRender(false);
        return;
      }
      if (brush.shadeDirection) brush.shadeDirection = (event.shiftKey || brush.shadeRight) ? 1 : -1;
      const native = event.nativeEvent;
      const samples = native.getCoalescedEvents ? native.getCoalescedEvents() : [];
      for (const sample of samples) extendBrushStroke(brush, pixelFromEvent(sample, rect));
      extendBrushStroke(brush, pixel);
      requestCanvasRender();
      return;
    }
    if (panRef.current) {
      moveCanvasPan(event);
      return;
    }
    if (!strokeRef.current) {
      if (canvasPositionRef.current) canvasPositionRef.current.style.cursor = getCanvasCursor(hovered);
      if (previousHover?.x !== hovered?.x || previousHover?.y !== hovered?.y) requestCanvasRender(false);
      return;
    }
    const stroke = strokeRef.current;
    const moveTool = stroke.tool;
    const point = stroke.offset ? { x: pixel.x - stroke.offset.x, y: pixel.y - stroke.offset.y } : pixel;
    if (moveTool === "gradient") {
      if (stroke.last.x === point.x && stroke.last.y === point.y && stroke.shiftKey === event.shiftKey) return;
      stroke.last = point;
      stroke.shiftKey = event.shiftKey;
      stroke.paintPending = true;
      requestCanvasRender();
      return;
    }
    if (moveTool === "lasso" || moveTool === "contour") {
      const samples = event.nativeEvent.getCoalescedEvents?.() ?? [];
      for (const sample of samples) {
        const { x, y } = pixelFromEvent(sample, rect);
        appendPathPoint(stroke, stroke.offset ? { x: x - stroke.offset.x, y: y - stroke.offset.y } : { x, y });
      }
      appendPathPoint(stroke, point);
      if (point.x !== stroke.start.x || point.y !== stroke.start.y) stroke.moved = true;
      stroke.last = point;
      setShapeGhost({ kind: "path", points: stroke.points, isSelection: moveTool === "lasso" });
      return;
    }
    if (moveTool === "marquee") {
      const start = stroke.start;
      const clampX = (v) => tiled === "x" || tiled === "xy" ? v : Math.max(0, Math.min(activeFrame.width - 1, v));
      const clampY = (v) => tiled === "y" || tiled === "xy" ? v : Math.max(0, Math.min(activeFrame.height - 1, v));
      const endX = clampX(point.x);
      const endY = clampY(point.y);
      if (endX !== start.x || endY !== start.y) stroke.moved = true;
      stroke.last = { x: endX, y: endY };
      const x = Math.min(start.x, endX);
      const y = Math.min(start.y, endY);
      const width = Math.abs(endX - start.x) + 1;
      const height = Math.abs(endY - start.y) + 1;
      setShapeGhost({ kind: "marquee", x, y, width, height, isSelection: true });
      return;
    }
    if (moveTool === "move-float") {
      const dx = pixel.x - stroke.start.x;
      const dy = pixel.y - stroke.start.y;
      const current = floatingSelectionRef.current;
      if (current) {
        const nextX = Math.max(-current.w + 1, Math.min(activeFrame.width - 1, stroke.originX + dx));
        const nextY = Math.max(-current.h + 1, Math.min(activeFrame.height - 1, stroke.originY + dy));
        if (nextX !== current.x || nextY !== current.y) {
          stroke.moved = true;
          floatingSelectionRef.current = { ...current, x: nextX, y: nextY };
        }
      }
      stroke.last = pixel;
      requestCanvasRender(false);
      return;
    }
    if (moveTool === "move-layer") {
      const stroke = strokeRef.current;
      if (pixel.x === stroke.last.x && pixel.y === stroke.last.y) return;
      stroke.last = pixel;
      const dx = pixel.x - stroke.start.x;
      const dy = pixel.y - stroke.start.y;
      const moved = stroke.imageData ?? new ImageData(stroke.original.width, stroke.original.height);
      moved.data.fill(0);
      for (let y = 0; y < moved.height; y += 1) {
        for (let x = 0; x < moved.width; x += 1) {
          const sourceX = x - dx;
          const sourceY = y - dy;
          const source = pixelIndexAt(sourceX, sourceY, moved.width, moved.height, tiled);
          if (source < 0) continue;
          const sourceIndex = source * 4;
          const destIndex = (y * moved.width + x) * 4;
          moved.data.set(stroke.original.data.subarray(sourceIndex, sourceIndex + 4), destIndex);
        }
      }
      stroke.imageData = moved;
      requestCanvasRender();
      return;
    }
    if (moveTool === "line" || moveTool === "rect" || moveTool === "ellipse") {
      const stroke = strokeRef.current;
      const start = stroke.start;
      stroke.last = pixel;
      stroke.shiftKey = event.shiftKey;
      if (moveTool === "line") {
        updateLinePreview(pixel, event.shiftKey);
      } else {
        const snapped = snapShapePoint(start, pixel, event.shiftKey);
        setShapeGhost({
          kind: moveTool,
          x: Math.min(start.x, snapped.x),
          y: Math.min(start.y, snapped.y),
          width: Math.max(1, Math.abs(snapped.x - start.x) + 1),
          height: Math.max(1, Math.abs(snapped.y - start.y) + 1)
        });
      }
      return;
    }
  }

  function shapeEdit(stroke, point = stroke?.last, shiftKey = stroke?.shiftKey) {
    if (!stroke || !point) return null;
    if (stroke.tool === "gradient") {
      renderGradient(stroke, point, shiftKey);
      return stroke;
    }
    if (stroke.tool === "contour") {
      appendPathPoint(stroke, point);
      if (stroke.points.length < 3) return null;
      const imageData = cloneImageData(stroke.before);
      const { width, height } = imageData;
      const mask = polygonMask(stroke.points, width, height, tiled);
      const targets = new Set();
      for (let index = 0; index < mask.length; index += 1) {
        if (!mask[index]) continue;
        visitSymmetricPixels(imageData, index % width, Math.floor(index / width), (x, y) => {
          const target = editableIndex(imageData, x, y);
          if (target >= 0) targets.add(target);
        });
      }
      for (const target of targets) setPixel(imageData, target % width, Math.floor(target / width), foreground, false);
      return { ...stroke, imageData };
    }
    if (!["line", "rect", "ellipse"].includes(stroke.tool)) return null;
    const imageData = cloneImageData(stroke.before);
    const { start } = stroke;
    if (stroke.tool === "line") {
      const snapped = snapLinePoint(start, point, shiftKey);
      drawLine(imageData, start.x, start.y, snapped.x, snapped.y, foreground, false);
    } else {
      const snapped = snapShapePoint(start, point, shiftKey);
      const draw = stroke.tool === "rect" ? drawRectangle : drawEllipse;
      draw(imageData, start.x, start.y, snapped.x, snapped.y, foreground, false, shapeFilled);
    }
    return { ...stroke, imageData };
  }

  function handleCanvasPointerUp(event) {
    const brush = brushStrokeRef.current;
    if (brush) {
      if (brush.pointerId !== event.pointerId) return;
      const pixel = event.type === "pointerup" ? pixelFromEvent(event) : null;
      if (brush.shadeDirection) brush.shadeDirection = (event.shiftKey || brush.shadeRight) ? 1 : -1;
      if (pixel && !event.altKey && !altToolRef.current) extendBrushStroke(brush, pixel);
      takeBrushStroke();
      setDocuments((current) => current.map((doc) => doc.name === brush.name ? applyPixelEdit(doc, brush) : doc));
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      return;
    }
    if (panRef.current) {
      finishCanvasPan(event);
      return;
    }
    if (!strokeRef.current) {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      return;
    }
    const currentStroke = strokeRef.current;
    const strokeTool = currentStroke.tool;
    const released = event.type === "pointerup" ? pixelFromEvent(event) : null;
    const endPoint = released && currentStroke.offset
      ? { x: released.x - currentStroke.offset.x, y: released.y - currentStroke.offset.y }
      : released;
    if (strokeTool === "marquee" || strokeTool === "lasso") {
      if (event.type === "pointerup") {
        const stroke = strokeRef.current;
        const end = endPoint ?? stroke.last;
        const { width, height } = activeFrame;
        if (stroke.clearedFloat && !stroke.moved) {
          setSelection(null);
        } else if (strokeTool === "marquee") {
          commitSelectionMask(rectangularMask(stroke.start, end, width, height));
        } else {
          appendPathPoint(stroke, end);
          commitSelectionMask(polygonMask(stroke.points, width, height, tiled));
        }
      }
    } else if (strokeTool === "move-float" || strokeTool === "move-layer") {
      const stroke = strokeRef.current;
      if (strokeTool === "move-layer" && stroke.imageData) {
        setDocuments((current) => current.map((doc) => doc.name === activeName ? applyPixelEdit(doc, stroke) : doc));
      } else if (strokeTool === "move-float") {
        if (stroke.createdHere && !stroke.moved) {
          // A plain click inside the selection without dragging leaves the selection intact without lifting pixels.
          setFloatingSelection(null);
        } else {
          setFloatingSelectionState(floatingSelectionRef.current);
        }
      }
    } else {
      const edit = event.type === "pointerup"
        ? shapeEdit(currentStroke, endPoint, event.shiftKey)
        : shapeEdit(strokeRef.current);
      if (edit) {
        setDocuments((current) => current.map((doc) => doc.name === activeName ? applyPixelEdit(doc, edit) : doc));
      } else if (strokeTool === "fill") {
        pushUndo(strokeRef.current.before);
      }
    }
    strokeRef.current = null;
    setShapeGhost(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }

  function startCanvasPan(event) {
    panRef.current = { x: event.clientX - pan.x, y: event.clientY - pan.y, pointerId: event.pointerId, position: pan };
    clearHover();
  }

  function moveCanvasPan(event) {
    const drag = panRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    drag.position = { x: event.clientX - drag.x, y: event.clientY - drag.y };
    requestCanvasRender(false);
  }

  function finishCanvasPan(event) {
    const drag = panRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    panRef.current = null;
    setPan(drag.position);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    requestCanvasRender(false);
  }

  function handleViewportPointerDown(event) {
    if (!brushStrokeRef.current && !strokeRef.current && !panRef.current && (event.button === 1 || (spaceRef.current && event.button === 0))) {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      startCanvasPan(event);
    }
  }

  const hasEditorWindow = Boolean(activeDoc) && !minimized;
  useEffect(() => {
    const root = editorWindowRef.current;
    if (!root || !hasEditorWindow) return;
    const stopWheel = (event) => event.stopPropagation();
    const trackFocus = (event) => {
      focusAreaRef.current = root.contains(event.target) ? "editor" : "inspector";
    };
    root.addEventListener("wheel", stopWheel);
    document.addEventListener("pointerdown", trackFocus, true);
    document.addEventListener("focusin", trackFocus, true);
    return () => {
      root.removeEventListener("wheel", stopWheel);
      document.removeEventListener("pointerdown", trackFocus, true);
      document.removeEventListener("focusin", trackFocus, true);
    };
  }, [hasEditorWindow]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !hasEditorWindow) return;
    function onWheel(event) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.deltaY) return;
      if (event.ctrlKey) resizeBrush(event.deltaY < 0 ? 1 : -1);
      else zoomCanvas(event.deltaY < 0 ? 1 : -1, event);
    }
    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [hasEditorWindow, activeFrame?.width, activeFrame?.height, zoom, pan.x, pan.y]);

  function zoomCanvas(delta, event) {
    if (!activeFrame || panRef.current || brushStrokeRef.current) return;
    const rect = viewportRef.current?.getBoundingClientRect();
    if (!rect) return;
    const mx = event ? event.clientX - rect.left : rect.width / 2;
    const my = event ? event.clientY - rect.top : rect.height / 2;
    const nextZoom = Math.min(maxZoom, Math.max(1, zoom + delta));
    if (nextZoom === zoom) return;
    const worldX = (mx - pan.x) / zoom;
    const worldY = (my - pan.y) / zoom;
    setZoom(nextZoom);
    setPan({ x: mx - worldX * nextZoom, y: my - worldY * nextZoom });
  }

  function fitCanvas() {
    if (!activeFrame || !viewportRef.current) return;
    const rect = viewportRef.current.getBoundingClientRect();
    const columns = tiled === "x" || tiled === "xy" ? 3 : 1;
    const rows = tiled === "y" || tiled === "xy" ? 3 : 1;
    const nextZoom = Math.max(1, Math.min(maxZoom, Math.floor(Math.min(
      (rect.width - 32) / (activeFrame.width * columns),
      (rect.height - 32) / (activeFrame.height * rows)
    ))));
    setZoom(nextZoom);
    setPan({
      x: (rect.width - activeFrame.width * nextZoom) / 2,
      y: (rect.height - activeFrame.height * nextZoom) / 2
    });
  }

  function updateActiveFrameLayers(mutator) {
    setDocuments((current) => current.map((document) => {
      if (document.name !== activeName) return document;
      const frames = document.frames.map((frame, index) => index === frameIndex ? { ...frame, layers: mutator(frame.layers) } : frame);
      return { ...document, frames, dirty: true };
    }));
  }

  function commitLayerChange(build, nextActiveId) {
    if (!activeFrame) return false;
    const frameId = activeFrame.frameId;
    const prevLayerId = activeLayerId;
    const floatingEdit = floatingSelectionEdit();
    const baseLayers = activeFrame.layers.map((layer) => (
      floatingEdit && floatingEdit.frameId === frameId && floatingEdit.layerId === layer.id
        ? { ...layer, imageData: floatingEdit.imageData }
        : layer
    ));
    const afterLayers = build(baseLayers, activeFrame);
    if (!afterLayers || afterLayers === baseLayers) return false;
    if (floatingEdit) finishFloatingSelection();
    const resolvedNextId = typeof nextActiveId === "function"
      ? nextActiveId(baseLayers, afterLayers, prevLayerId)
      : (nextActiveId ?? prevLayerId);
    setDocuments((current) => current.map((doc) => {
      if (doc.name !== activeName) return doc;
      const baseDoc = floatingEdit ? applyPixelEdit(doc, floatingEdit) : doc;
      const targetIndex = baseDoc.frames.findIndex((frame) => frame.frameId === frameId);
      if (targetIndex < 0) return baseDoc;
      const frames = baseDoc.frames.map((frame, index) => index === targetIndex ? { ...frame, layers: afterLayers } : frame);
      const updated = { ...baseDoc, frames, dirty: true };
      return recordLayerHistory(updated, frameId, baseLayers, afterLayers, prevLayerId, resolvedNextId);
    }));
    if (resolvedNextId) setActiveLayerId(resolvedNextId);
    return true;
  }

  function addLayer() {
    if (!activeFrame) return;
    const id = crypto.randomUUID();
    const empty = new ImageData(activeFrame.width, activeFrame.height);
    commitLayerChange(
      (layers) => [...layers, { id, name: nextLayerName(layers), visible: true, opacity: 1, order: layers.length, imageData: empty }],
      id
    );
  }

  function duplicateLayer() {
    if (!activeFrame) return;
    const id = crypto.randomUUID();
    commitLayerChange(
      (layers) => {
        const source = layers.find((layer) => layer.id === activeLayerId);
        if (!source) return layers;
        return [...layers, { ...source, id, name: `${source.name} copy`, imageData: cloneImageData(source.imageData), order: layers.length }];
      },
      id
    );
  }

  function deleteLayer() {
    if (!activeFrame || activeFrame.layers.length <= 1) return;
    commitLayerChange(
      (layers) => {
        if (layers.length <= 1) return layers;
        const remaining = layers.filter((layer) => layer.id !== activeLayerId);
        if (remaining.length === layers.length) return layers;
        return remaining.map((layer, order) => ({ ...layer, order }));
      },
      (before, after) => {
        const oldIndex = before.findIndex((layer) => layer.id === activeLayerId);
        const fallback = after[Math.min(oldIndex, after.length - 1)] ?? after[0];
        return fallback?.id || "";
      }
    );
  }

  function moveLayer(direction) {
    if (!activeFrame) return;
    commitLayerChange((layers) => {
      const index = layers.findIndex((layer) => layer.id === activeLayerId);
      const nextIndex = index + direction;
      if (index < 0 || nextIndex < 0 || nextIndex >= layers.length) return layers;
      const next = [...layers];
      [next[index], next[nextIndex]] = [next[nextIndex], next[index]];
      return next.map((layer, order) => ({ ...layer, order }));
    });
  }

  function mergeDown() {
    if (!activeFrame) return;
    commitLayerChange(
      (layers) => {
        const index = layers.findIndex((layer) => layer.id === activeLayerId);
        if (index <= 0) return layers;
        const lower = layers[index - 1];
        const upper = layers[index];
        const canvas = makeCanvas(activeFrame.width, activeFrame.height);
        const context = canvas.getContext("2d");
        context.clearRect(0, 0, canvas.width, canvas.height);
        if (lower.visible) {
          context.globalAlpha = lower.opacity;
          const lowerCanvas = makeCanvas(canvas.width, canvas.height);
          lowerCanvas.getContext("2d").putImageData(lower.imageData, 0, 0);
          context.drawImage(lowerCanvas, 0, 0);
        }
        if (upper.visible) {
          context.globalAlpha = upper.opacity;
          const upperCanvas = makeCanvas(canvas.width, canvas.height);
          upperCanvas.getContext("2d").putImageData(upper.imageData, 0, 0);
          context.drawImage(upperCanvas, 0, 0);
        }
        context.globalAlpha = 1;
        const merged = { ...lower, name: `${lower.name} + ${upper.name}`, visible: true, opacity: 1, imageData: context.getImageData(0, 0, canvas.width, canvas.height) };
        return [...layers.slice(0, index - 1), merged, ...layers.slice(index + 1)].map((layer, order) => ({ ...layer, order }));
      },
      (before) => {
        const index = before.findIndex((layer) => layer.id === activeLayerId);
        return index > 0 ? before[index - 1].id : activeLayerId;
      }
    );
  }

  async function importImageFiles(fileList) {
    if (!activeFrame || playing || fxSession || resizeKind) return;
    const files = [...(fileList || [])].filter(isImageFile);
    if (!files.length) {
      setNotice("지원하는 이미지 파일(PNG, JPG, WebP, GIF, BMP, SVG 등)을 선택하세요.");
      return;
    }
    try {
      const importedLayers = [];
      for (const file of files) {
        const decoded = await decodeImageFileToCanvas(file);
        const targetWidth = activeFrame.width;
        const targetHeight = activeFrame.height;
        const fitCanvas = makeCanvas(targetWidth, targetHeight);
        const ctx = fitCanvas.getContext("2d", { willReadFrequently: true });
        ctx.clearRect(0, 0, targetWidth, targetHeight);
        const scale = Math.min(1, targetWidth / decoded.width, targetHeight / decoded.height);
        const drawWidth = Math.max(1, Math.round(decoded.width * scale));
        const drawHeight = Math.max(1, Math.round(decoded.height * scale));
        const drawX = Math.floor((targetWidth - drawWidth) / 2);
        const drawY = Math.floor((targetHeight - drawHeight) / 2);
        ctx.imageSmoothingEnabled = scale < 1;
        ctx.drawImage(decoded, 0, 0, decoded.width, decoded.height, drawX, drawY, drawWidth, drawHeight);
        const cleanName = (file.name || "imported").replace(/\.[^.]+$/, "").trim().slice(0, 48) || "Imported Image";
        importedLayers.push({
          id: crypto.randomUUID(),
          name: cleanName,
          visible: true,
          opacity: 1,
          imageData: ctx.getImageData(0, 0, targetWidth, targetHeight)
        });
      }
      if (!importedLayers.length) return;
      if (textDraft) commitTextDraft();
      const lastId = importedLayers.at(-1).id;
      commitLayerChange(
        (layers) => [...layers, ...importedLayers].map((layer, order) => ({ ...layer, order })),
        lastId
      );
      setNotice(importedLayers.length === 1
        ? `"${files[0].name}" 이미지를 PNG로 변환해 새 레이어로 가져왔습니다.`
        : `이미지 ${importedLayers.length}개를 PNG로 변환해 새 레이어로 가져왔습니다.`);
    } catch (error) {
      setNotice(error?.message || "이미지를 가져오지 못했습니다.");
    }
  }

  function handleViewportDragEnter(event) {
    if (!event.dataTransfer?.types?.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragOverImage(true);
  }

  function handleViewportDragOver(event) {
    if (!event.dataTransfer?.types?.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!dragOverImage) setDragOverImage(true);
  }

  function handleViewportDragLeave(event) {
    if (!event.dataTransfer?.types?.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragOverImage(false);
  }

  function handleViewportDrop(event) {
    if (!event.dataTransfer?.files?.length) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = 0;
    setDragOverImage(false);
    void importImageFiles(event.dataTransfer.files);
  }

  function updateProperties(update) {
    setDocuments((current) => current.map((doc) => doc.name === activeName
      ? { ...doc, properties: update(doc.properties), dirty: true }
      : doc));
  }

  function updateOrigin(preset, x, y) {
    updateProperties((current) => ({ ...current, origin: originCoordinates(preset, activeFrame.width,
      activeFrame.height, Math.trunc(x), Math.trunc(y)) }));
  }

  function updateCollision(key, value) {
    const max = key === "left" || key === "right" ? activeFrame.width - 1 : activeFrame.height - 1;
    const next = key === "bboxMode" || key === "collisionKind" ? value : Math.min(max, Math.max(0, Math.trunc(value)));
    updateProperties((current) => ({ ...current, collision: { ...current.collision, [key]: next } }));
  }

  useEffect(() => {
    if (!aiToast) return;
    const timer = window.setTimeout(() => setAiToast(""), 3500);
    return () => window.clearTimeout(timer);
  }, [aiToast]);

  useEffect(() => {
    if (activeDoc?.frames.length && frameIndex >= activeDoc.frames.length) setFrameIndex(activeDoc.frames.length - 1);
  }, [activeDoc?.frames.length, frameIndex]);

  function insertAiFrames(results) {
    if (!activeFrame || !results.length || playing || brushStrokeRef.current || strokeRef.current || resizeKind || fxSession) return;
    const { width, height, frameId, layers } = activeFrame;
    const targetId = (layers.find((layer) => layer.id === activeLayerId) ?? layers[0]).id;
    const added = results.map(({ pixels }) => ({
      frameId: crypto.randomUUID(), width, height,
      layers: layers.map((layer) => ({
        ...layer,
        imageData: layer.id === targetId
          ? new ImageData(resizePixels(pixels.data, pixels.width, pixels.height, width, height, "nearest"), width, height)
          : new ImageData(width, height)
      }))
    }));
    commitFloatingSelection();
    setDocuments((current) => current.map((doc) => doc.name === activeName ? insertFrameHistory(doc, frameId, added) : doc));
    setFrameIndex(frameIndex + 1);
    setActiveLayerId(targetId);
    clearHover();
    setAiToast(`✓ AI 프레임 ${added.length}장을 현재 프레임 다음에 추가했습니다`);
  }

  function changeFrameList(build, nextIndex) {
    setPlaying(false);
    setPickOrigin(false);
    clearHover();
    lastPencilPointRef.current = null;
    commitFloatingSelection();
    setDocuments((current) => current.map((doc) => {
      if (doc.name !== activeName) return doc;
      const { frames, properties = doc.properties } = build(doc);
      return { ...doc, frames, properties, undo: retainFrameHistory(doc.undo, frames),
        redo: retainFrameHistory(doc.redo, frames), dirty: true };
    }));
    setFrameIndex(nextIndex);
  }

  function changeTimeline(action) {
    const length = activeDoc.frames.length;
    if (action === "delete" && length < 2) return;
    const nextIndex = {
      add: frameIndex + 1,
      duplicate: frameIndex + 1,
      delete: Math.min(frameIndex, length - 2),
      left: frameIndex - 1,
      right: frameIndex + 1
    }[action];
    if ((action === "left" || action === "right") && (nextIndex < 0 || nextIndex >= length)) return;
    const newId = action === "add" || action === "duplicate" ? crypto.randomUUID() : null;
    changeFrameList((doc) => {
      const frames = [...doc.frames];
      const frame = frames[frameIndex];
      if (newId) {
        const layers = frame.layers.map((layer) => ({
          ...layer,
          imageData: action === "add" ? new ImageData(frame.width, frame.height) : cloneImageData(layer.imageData)
        }));
        frames.splice(nextIndex, 0, { frameId: newId, width: frame.width, height: frame.height, layers });
      } else {
        frames.splice(frameIndex, 1);
        if (action !== "delete") frames.splice(nextIndex, 0, frame);
      }
      return { frames };
    }, nextIndex);
  }

  function togglePlayback() {
    if (brushStrokeRef.current || strokeRef.current) return;
    if (playing) {
      setPlaying(false);
      return;
    }
    if (activeDoc.frames.length < 2) return;
    commitFloatingSelection();
    setPickOrigin(false);
    clearHover();
    if (fps <= 0) {
      setNotice("재생하려면 FPS를 0보다 크게 설정하세요.");
      return;
    }
    setPlaying(true);
  }

  function selectStrip(file) {
    stripRequestRef.current += 1;
    const match = file?.name.match(/_strip(\d+)\.png$/i);
    setStrip(file ? { file, count: match ? Number(match[1]) : 1 } : null);
  }

  async function importStrip() {
    if (!strip || !activeDoc) return;
    const request = ++stripRequestRef.current;
    let image;
    try {
      const count = Number(strip.count);
      if (!Number.isSafeInteger(count) || count < 1) throw new Error("프레임 수를 양의 정수로 입력하세요.");
      const signature = new Uint8Array(await strip.file.slice(0, 8).arrayBuffer());
      if (signature.join(",") !== "137,80,78,71,13,10,26,10") throw new Error("PNG 파일을 선택하세요.");
      image = await createImageBitmap(strip.file);
      if (request !== stripRequestRef.current) return;
      const width = image.width / count;
      const height = image.height;
      if (!Number.isInteger(width) || width < 1) throw new Error("PNG 너비가 프레임 수로 나누어떨어져야 합니다.");
      if (width > 4096 || height > 4096) throw new Error("프레임 크기는 4096 × 4096 이하여야 합니다.");
      const canvas = makeCanvas(width, height);
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const layer = activeDoc.nativeLayers[0];
      const frames = Array.from({ length: count }, (_, index) => {
        ctx.clearRect(0, 0, width, height);
        ctx.drawImage(image, index * width, 0, width, height, 0, 0, width, height);
        return { frameId: crypto.randomUUID(), width, height, layers: [{
          ...layer, visible: true, opacity: 1, imageData: ctx.getImageData(0, 0, width, height)
        }] };
      });
      changeFrameList((doc) => {
        const { origin, collision } = doc.properties;
        return { frames, properties: { ...doc.properties,
          origin: originCoordinates(origin.preset, width, height, origin.x, origin.y),
          collision: { ...collision, left: Math.min(collision.left, width - 1), right: Math.min(collision.right, width - 1),
            top: Math.min(collision.top, height - 1), bottom: Math.min(collision.bottom, height - 1) }
        } };
      }, 0);
      setActiveLayerId(layer.id);
      setNotice(`PNG에서 프레임 ${count}개를 가져왔습니다.`);
    } catch (error) {
      if (request === stripRequestRef.current) setNotice(error.message);
    } finally {
      image?.close();
    }
  }

  async function downloadSpritePng(frameScope, layerScope) {
    const floating = floatingSelectionEdit();
    const exportDoc = floating ? applyPixelEdit(activeDoc, floating) : activeDoc;
    const layer = activeFrame.layers.find((item) => item.id === activeLayerId) ?? activeFrame.layers[0];
    try {
      const layout = getPngExportLayout(exportDoc.frames, frameIndex, frameScope);
      const canvas = renderPngExport(layout, layerScope, layer.id, getComposite, makeCanvas);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("브라우저에서 이 크기의 PNG를 인코딩할 수 없습니다.");
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${exportDoc.name}.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setCommandPopup((current) => current === commandPopup ? null : current);
    } catch (error) {
      setNotice(error.message);
      setCommandPopup((current) => current === commandPopup ? null : current);
    }
  }

  async function saveDocument(includeStroke = false) {
    if (!activeDoc?.frames?.length || savingRef.current) return false;
    window.clearTimeout(saveNoticeTimer.current);
    const stroke = includeStroke ? strokeRef.current : null;
    const floatingEdit = floatingSelectionEdit();
    const pendingEdit = shapeEdit(stroke) || (stroke?.tool === "move-layer" && stroke.imageData ? stroke : null);
    const edit = includeStroke && brushStrokeRef.current?.name === activeName ? takeBrushStroke() : floatingEdit || pendingEdit;
    if (!edit && !activeDoc.dirty) return;
    const snapshot = edit ? applyPixelEdit(activeDoc, edit) : activeDoc;
    if (edit) setDocuments((current) => current.map((doc) => {
      if (doc.name !== snapshot.name) return doc;
      return doc === activeDoc ? snapshot : applyPixelEdit(doc, edit);
    }));
    if (floatingEdit) finishFloatingSelection();
    if (pendingEdit || (floatingEdit && stroke?.tool === "move-float")) {
      strokeRef.current = null;
      setShapeGhost(null);
    }

    savingRef.current = true;
    setSaving(true);
    setNotice("");
    try {
      const frames = snapshot.frames.map((frame, index) => ({
        index,
        frameId: frame.savedId ?? frame.frameId,
        newFrame: !frame.savedId,
        flattenedPng: getComposite(frame).toDataURL("image/png")
      }));
      const layersData = snapshot.frames.map((frame, index) => ({
        index,
        frameId: frames[index].frameId,
        layers: frame.layers.map(({ imageData, ...layer }) => ({ ...layer, base64: encodeLayer(imageData) }))
      }));
      const native = exportNativeLayers(snapshot.frames, snapshot.nativeLayers);
      native.nativeFrames?.forEach((frame) => { frame.frameId = frames[frame.index].frameId; });
      const { width, height } = snapshot.frames[0];
      const propertiesToSave = snapshot.properties.collision.bboxMode === 0
        ? { ...snapshot.properties, collision: { ...snapshot.properties.collision,
          ...(automaticBounds(snapshot.frames) ?? { left: 0, right: 0, top: 0, bottom: 0 }) } }
        : snapshot.properties;
      const response = await fetch(`/local/sprites/${encodeURIComponent(snapshot.name)}/frames`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ frames, layersData, ...native, width, height,
          baseFrameIds: snapshot.metadata.frameIds, properties: propertiesToSave })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "스프라이트 저장에 실패했습니다.");
      const cacheVersion = Date.now();
      const savedIds = new Map(data.savedFrames.map(({ clientFrameId, frameId }) => [clientFrameId, frameId]));
      setDocuments((current) => current.map((doc) => {
        if (doc.name !== snapshot.name) return doc;
        const unchanged = doc.frames === snapshot.frames && doc.properties === snapshot.properties;
        return { ...doc, dirty: !unchanged, metadata: { ...data.sprite, mtime: cacheVersion },
          properties: unchanged ? { ...doc.properties, origin: data.sprite.origin, collision: data.sprite.collision } : doc.properties,
          frames: doc.frames.map((frame) => {
            const savedId = savedIds.get(frame.savedId ?? frame.frameId);
            return savedId && frame.savedId !== savedId ? { ...frame, savedId } : frame;
          })
        };
      }));
      setNotice("스프라이트를 저장했습니다.");
      saveNoticeTimer.current = window.setTimeout(() => setNotice(""), 1800);
      window.dispatchEvent(new CustomEvent("sprite-saved", { detail: { ...data.sprite, name: snapshot.name, mtime: cacheVersion } }));
      return true;
    } catch (error) {
      setNotice(error.message);
      saveNoticeTimer.current = window.setTimeout(() => setNotice(""), 4000);
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function closeEditor() {
    if (!await flushDocument()) return;
    if (documents.some((doc) => doc.name !== activeName && doc.dirty)
      && !window.confirm("저장하지 않은 스프라이트가 있습니다. 에디터를 닫을까요?")) return;
    if (resizeKind) closeResizeDialog(false);
    if (commandPopup) closeCommandPopup(false);
    if (fxSession) closeFxSession(false);
    else closeFxMenu(false);
    setGridSettingsOpen(false);
    clearFloatingSelection();
    setDocuments([]);
    setActiveName("");
    onCloseRequest?.();
  }

  function startTitleDrag(event) {
    if (maximized || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { x: event.clientX - windowBounds.x, y: event.clientY - windowBounds.y, pointerId: event.pointerId };
  }

  function moveTitleDrag(event) {
    const drag = dragRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    const bounds = fitEditorWindow({
      ...windowBounds, x: event.clientX - drag.x, y: event.clientY - drag.y
    }, getWindowViewport());
    setWindowRect((current) => ({ ...current, x: bounds.x, y: bounds.y }));
  }

  function endTitleDrag(event) {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
  }

  function startResize(event, edge) {
    if (event.button !== 0 || resizeRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeRef.current = { edge, pointerId: event.pointerId, x: event.clientX, y: event.clientY, bounds: windowBounds, next: windowBounds };
    setResizingWindow(true);
  }

  function moveResize(event) {
    const drag = resizeRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    drag.next = resizeEditorWindow(drag.bounds, drag.edge, event.clientX - drag.x, event.clientY - drag.y, getWindowViewport());
    setWindowRect(drag.next);
  }

  function endResize(event) {
    const drag = resizeRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    resizeRef.current = null;
    setResizingWindow(false);
    if (drag.next.width !== drag.bounds.width || drag.next.height !== drag.bounds.height) {
      saveEditorWindowSize(drag.next);
    }
  }

  if (documents.length === 0) return null;

  if (pane && minimized) return null;
  if (minimized) {
    return (
      <div onPointerDownCapture={() => { focusAreaRef.current = "editor"; }} onFocusCapture={() => { focusAreaRef.current = "editor"; }}
        className="fixed bottom-3 right-3 z-[70] flex items-center gap-1 rounded-[4px] border border-[#424242] bg-[#282828] p-1 shadow-2xl">
        {documents.map((document) => (
          <button key={document.name} type="button" onClick={() => { setMinimized(false); selectFrame(document.name === activeName ? frameIndex : 0, document.name); }}
            className="h-8 max-w-[180px] truncate rounded-[3px] border border-[#424242] px-3 text-[11px] text-[#DCDCDC] hover:bg-[#333333]">
            {document.name}{document.dirty ? "*" : ""}
          </button>
        ))}
      </div>
    );
  }

  function focusEditor(event) {
    focusAreaRef.current = "editor";
    if (!event.currentTarget.contains(document.activeElement)
      && !event.target.closest("button, input, textarea, select, [contenteditable]")) {
      event.currentTarget.focus({ preventScroll: true });
    }
  }

  const windowStyle = maximized
    ? { left: 0, top: 0, width: "100vw", height: "100vh" }
    : { left: windowBounds.x, top: windowBounds.y, width: windowBounds.width, height: windowBounds.height,
      userSelect: resizingWindow ? "none" : undefined };

  return (
    <div ref={editorWindowRef} tabIndex={-1} onPointerDownCapture={focusEditor}
      onFocusCapture={() => { focusAreaRef.current = "editor"; }}
      className={pane ? "sprite-pane relative flex-1 min-w-0 h-full overflow-hidden bg-[#222222] text-[#DCDCDC]" : "fixed z-[65] overflow-hidden overscroll-contain rounded-[4px] border border-[#505050] bg-[#222222] outline-none text-[#DCDCDC] shadow-2xl"}
      style={pane ? undefined : windowStyle}>
      {!pane && <header
        className="flex h-10 cursor-move items-center border-b border-[#141414] bg-[#303030] px-2"
        onPointerDown={startTitleDrag}
        onPointerMove={moveTitleDrag}
        onPointerUp={endTitleDrag}
        onPointerCancel={endTitleDrag}
        onLostPointerCapture={endTitleDrag}
      >
        <span className="mr-2 text-[10px] font-bold tracking-[0.14em] text-[#5CD68D]">SPRITE EDITOR</span>
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overscroll-contain">
          {documents.map((document) => (
            <button key={document.name} type="button" onPointerDown={(event) => event.stopPropagation()}
              onClick={() => selectFrame(0, document.name)}
              className={`h-7 max-w-[180px] shrink-0 rounded-[3px] border px-2 text-[10px] ${activeName === document.name ? "border-[#36A364] bg-[#3A3A3A] text-white" : "border-[#424242] bg-[#282828] text-[#9E9E9E]"}`}>
              <span className="block truncate">{document.name}{document.dirty ? "*" : ""}</span>
            </button>
          ))}
        </div>
        <button type="button" onPointerDown={(event) => event.stopPropagation()} onClick={() => {
          if (fxSession) closeFxSession(false); else closeFxMenu(false);
          if (resizeKind) closeResizeDialog(false);
          closeCommandPopup(false);
          focusAreaRef.current = "inspector";
          setMinimized(true);
        }} className="ml-1 grid h-7 w-7 place-items-center rounded-[3px] text-[#9E9E9E] hover:bg-[#424242]" title="최소화"><SpriteEditorIcon name="minimize" /></button>
        <button type="button" onPointerDown={(event) => event.stopPropagation()} onClick={() => setMaximized((value) => !value)} className="grid h-7 w-7 place-items-center rounded-[3px] text-[#9E9E9E] hover:bg-[#424242]" title={maximized ? "복원" : "최대화"}><SpriteEditorIcon name={maximized ? "restore" : "maximize"} /></button>
        <button type="button" onPointerDown={(event) => event.stopPropagation()} onClick={closeEditor}
          className="grid h-7 w-7 place-items-center rounded-[3px] text-[#9E9E9E] hover:bg-[#763535] hover:text-white" title="닫기"><SpriteEditorIcon name="close" /></button>
      </header>}

      {activeDoc ? (
        <div className={pane ? "flex h-full min-h-0" : "flex h-[calc(100%-40px)] min-h-0"}>
          <div className="flex min-w-0 flex-1">
          <aside inert={Boolean(fxSession || resizeKind)} className="w-[150px] shrink-0 overflow-y-auto overscroll-contain border-r border-[#141414] bg-[#282828] p-2">
            <div className="grid grid-cols-[repeat(4,28px)] gap-1">
              {spriteEditorTools.map(([id, label, shortcut]) => (
                <button key={id} type="button" onClick={() => switchTool(id)} title={`${label} (${shortcut})`}
                  aria-label={`${label} (${shortcut})`} aria-pressed={tool === id}
                  className={`grid h-7 w-7 place-items-center rounded-[3px] border ${tool === id ? "border-[#36A364] bg-[#3A3A3A] text-[#DCDCDC]" : "border-[#424242] bg-[#303030] text-[#9E9E9E] hover:bg-[#3D3D3D]"}`}>
                  <SpriteEditorIcon name={id} filled={shapeFilled && (id === "rect" || id === "ellipse")} />
                </button>
              ))}
            </div>

            {(tool === "rect" || tool === "ellipse") && (
              <label className="mt-2 flex items-center gap-1 text-[9px] text-[#9E9E9E]">
                <input type="checkbox" checked={shapeFilled} onChange={(event) => setShapeFilled(event.target.checked)} /> 채우기
              </label>
            )}
            {tool === "fill" && (
              <label className="mt-2 flex items-center gap-1 text-[9px] text-[#9E9E9E]">
                <input type="checkbox" checked={bucketContiguous} onChange={(event) => setBucketContiguous(event.target.checked)} /> Contiguous
              </label>
            )}
            {(tool === "fill" || tool === "wand") && (
              <div className="mt-2">
                <label className="text-[9px] text-[#9E9E9E]">허용 범위 {tolerance}
                  <input type="range" min="0" max="64" value={tolerance} onChange={(event) => setTolerance(Number(event.target.value))} />
                </label>
                {tool === "wand" && (
                  <label className="mt-1 flex items-center gap-1 text-[9px] text-[#9E9E9E]">
                    <input type="checkbox" checked={contiguous} onChange={(event) => setContiguous(event.target.checked)} /> 인접 영역만 선택
                  </label>
                )}
              </div>
            )}

            <div className="mt-3 grid grid-cols-2 gap-1">
              {[["전경색", foreground, setForeground], ["배경색", background, setBackground]].map(([label, color, setColor]) => (
                <label key={label} className="text-[9px] text-[#9E9E9E]">{label}
                  <input type="color" aria-label={label} className="mt-1 h-7 w-full cursor-pointer"
                    value={rgbaToHex(color)} onChange={(event) => setColor(hexToRgba(event.target.value, color[3]))} />
                </label>
              ))}
            </div>
            {["R", "G", "B", "A"].map((label, channel) => (
              <label key={label} className="mt-1 grid grid-cols-[16px_1fr_24px] items-center gap-1 text-[9px] text-[#9E9E9E]">
                <span>{label}</span>
                <input type="range" min="0" max="255" value={foreground[channel]}
                  onChange={(event) => setForeground((color) => color.map((value, index) => index === channel ? Number(event.target.value) : value))} />
                <span className="text-right">{foreground[channel]}</span>
              </label>
            ))}
            <select className="mt-2 h-7 w-full rounded-[3px] border border-[#424242] bg-[#303030] px-1 text-[9px]" value={blendMode} onChange={(event) => setBlendMode(event.target.value)}>
              <option value="blend">Alpha Blend</option><option value="replace">Replace RGBA</option>
            </select>
            <button type="button" title="전경색을 팔레트에 추가" onClick={() => addPaletteColor(foreground)}
              className="mt-2 h-7 w-full rounded-[3px] border border-[#424242] bg-[#303030] text-[9px] text-[#DCDCDC] hover:bg-[#3D3D3D]">현재 색 팔레트에 추가</button>

            <div className="mt-3 grid grid-cols-[repeat(6,18px)] gap-1">
              {palette.slice(0, 48).map((color) => (
                <button key={color.join(",")} type="button" title={`rgba(${color.join(", ")})`}
                  onClick={() => setForeground([...color])}
                  className="palette-swatch h-5 w-5 rounded-[2px] border border-[#555555]"
                  style={{ backgroundColor: `rgba(${color.join(",")})` }} />
              ))}
            </div>
          </aside>

          <div className="flex min-w-0 flex-1 flex-col">
            <div inert={Boolean(fxSession || resizeKind)} className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto overscroll-contain border-b border-[#141414] bg-[#252525] px-2">
              {(tool === "pencil" || tool === "eraser" || tool === "line") && <>
                <EditorOption icon="circleBrush" label="원형 브러시" active={!customBrush && brushShape === "circle"} onClick={() => selectBrushShape("circle")} />
                <EditorOption icon="squareBrush" label="사각 브러시" active={!customBrush && brushShape === "square"} onClick={() => selectBrushShape("square")} />
                <EditorOption icon="minus" label="브러시 크기 감소 ([)" onClick={() => resizeBrush(-1)} />
                <span className="w-8 shrink-0 text-center text-[10px]">{brushSize}px</span>
                <EditorOption icon="plus" label="브러시 크기 증가 (])" onClick={() => resizeBrush(1)} />
              </>}
              {tool === "pencil" && <>
                <label className="flex shrink-0 items-center gap-1 text-[10px] text-[#B8B8B8]">Ink
                  <select title="연필 잉크" value={ink} className="compact-input h-7"
                    onChange={(event) => { setInk(event.target.value); setCustomBrush(null); }}>
                    <option value="simple">Simple</option><option value="shading">Shading</option>
                  </select>
                </label>
                {customBrush && <EditorOption icon="customBrush" label="커스텀 브러시 해제 (Esc)" active onClick={() => setCustomBrush(null)} />}
              </>}
              {tool === "gradient" && <>
                <label className="flex shrink-0 items-center gap-1 text-[10px] text-[#B8B8B8]">디더링
                  <select value={dither} className="compact-input h-7" onChange={(event) => setDither(Number(event.target.value))}>
                    <option value={0}>None</option><option value={2}>Bayer 2×2</option>
                    <option value={4}>Bayer 4×4</option><option value={8}>Bayer 8×8</option>
                  </select>
                </label>
                <label className="flex shrink-0 items-center gap-1 text-[10px] text-[#B8B8B8]">Shift 스냅
                  <select value={gradientSnap} className="compact-input h-7" onChange={(event) => setGradientSnap(Number(event.target.value))}>
                    <option value={15}>15°</option><option value={45}>45°</option>
                  </select>
                </label>
                <button type="button" className="flex h-7 shrink-0 items-center gap-1 rounded border border-[#424242] px-1.5"
                  title="전경색/배경색 교환 (X)" aria-label="전경색/배경색 교환 (X)" onClick={swapInkColors}>
                  <span className="h-3 w-3 rounded-sm border border-[#777]" style={{ backgroundColor: rgbaToHex(foreground) }} />
                  <span className="h-3 w-3 rounded-sm border border-[#777]" style={{ backgroundColor: rgbaToHex(background) }} />
                </button>
                <input type="color" className="h-7 w-7 shrink-0" aria-label="배경색 선택" title="배경색 선택"
                  value={rgbaToHex(background)} onChange={(event) => setBackground(hexToRgba(event.target.value))} />
              </>}
              {tool === "spray" && <>
                <label className="flex shrink-0 items-center gap-1 text-[10px] text-[#B8B8B8]">반경
                  <input type="range" min="1" max="32" className="w-16" value={sprayRadius} onChange={(event) => setSprayRadius(Number(event.target.value))} />
                  {sprayRadius}px
                </label>
                <label className="flex shrink-0 items-center gap-1 text-[10px] text-[#B8B8B8]">밀도
                  <input type="range" min="1" max="100" className="w-16" value={sprayDensity} onChange={(event) => setSprayDensity(Number(event.target.value))} />
                  {sprayDensity}%
                </label>
              </>}
              {tool === "text" && <>
                <label className="flex shrink-0 items-center gap-1 text-[10px] text-[#B8B8B8]">글꼴
                  <select aria-label="텍스트 글꼴" value={textFont} className="compact-input !h-7 !w-28"
                    onChange={(event) => setTextFont(event.target.value)}>
                    {TEXT_FONT_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </label>
                <label className="flex shrink-0 items-center gap-1 text-[10px] text-[#B8B8B8]">크기
                  <input type="number" aria-label="텍스트 크기" min="4" max="256" value={textSize}
                    className="compact-input !h-7 !w-14"
                    onChange={(event) => setTextSize(Math.max(4, Math.min(256, Number(event.target.value) || 4)))} />
                </label>
                <button type="button" aria-pressed={textBold} title="굵게" onClick={() => setTextBold((v) => !v)}
                  className={`h-7 w-7 shrink-0 rounded border text-[11px] font-bold ${textBold ? "border-[#36A364] bg-[#303D36] text-white" : "border-[#424242] bg-[#303030] text-[#B8B8B8]"}`}>B</button>
                <button type="button" aria-pressed={textItalic} title="기울임" onClick={() => setTextItalic((v) => !v)}
                  className={`h-7 w-7 shrink-0 rounded border text-[11px] italic ${textItalic ? "border-[#36A364] bg-[#303D36] text-white" : "border-[#424242] bg-[#303030] text-[#B8B8B8]"}`}>I</button>
                <button type="button" aria-pressed={textAntiAlias} title="안티앨리어싱 (끄면 선명한 픽셀)" onClick={() => setTextAntiAlias((v) => !v)}
                  className={`h-7 shrink-0 rounded border px-1.5 text-[10px] ${textAntiAlias ? "border-[#36A364] bg-[#303D36] text-white" : "border-[#424242] bg-[#303030] text-[#B8B8B8]"}`}>AA</button>
                {textDraft && <>
                  <button type="button" onClick={() => commitTextDraft()}
                    className="h-7 shrink-0 rounded border border-[#36A364] bg-[#2D8A56] px-2 text-[10px] text-white hover:bg-[#36A364]">적용</button>
                  <button type="button" onClick={cancelTextDraft}
                    className="h-7 shrink-0 rounded border border-[#424242] bg-[#303030] px-2 text-[10px] text-[#B8B8B8] hover:bg-[#3D3D3D]">취소</button>
                </>}
              </>}
              {tool === "pencil" && brushSize === 1 && !customBrush && ink === "simple" &&
                <EditorOption icon="pixelPerfect" label="픽셀 퍼펙트" active={pixelPerfect} onClick={() => setPixelPerfect((value) => !value)} />}
              {(tool === "fill" || tool === "wand") &&
                <EditorOption icon="contiguous" label="인접 영역만" active={tool === "fill" ? bucketContiguous : contiguous}
                  onClick={() => tool === "fill" ? setBucketContiguous((value) => !value) : setContiguous((value) => !value)} />}
              {(tool === "rect" || tool === "ellipse") &&
                <EditorOption icon="filled" label="도형 채우기" active={shapeFilled} onClick={() => setShapeFilled((value) => !value)} />}
              {["pencil", "fill", "line", "rect", "ellipse", "gradient", "spray", "contour"].includes(tool) &&
                <EditorOption icon="lockAlpha" label="알파 잠금" active={lockAlpha} onClick={() => setLockAlpha((value) => !value)} />}
              <div className="ml-1 flex shrink-0 gap-1 border-l border-[#424242] pl-1" aria-label="대칭">
                {[["off", "symmetryOff", "대칭 끄기"], ["x", "symmetryX", "X축 대칭"],
                  ["y", "symmetryY", "Y축 대칭"], ["xy", "symmetryBoth", "X+Y 대칭"]].map(([value, icon, label]) =>
                  <EditorOption key={value} icon={icon} label={label} active={symmetry === value} onClick={() => setSymmetry(value)} />)}
              </div>
              {(tool === "wand" || tool === "fill") &&
                <label className="flex shrink-0 items-center gap-1 text-[10px] text-[#B8B8B8]">허용 오차
                  <input type="range" min="0" max="64" className="w-16" value={tolerance}
                    onChange={(event) => setTolerance(Number(event.target.value))} />
                  {tolerance}
                </label>}
            </div>
            <div className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto overscroll-contain border-b border-[#141414] bg-[#282828] px-2">
              <EditorOption icon="undo" label="실행 취소 (Ctrl+Z)" disabled={playing || !activeFrame || Boolean(fxSession || resizeKind)} onClick={undo} />
              <EditorOption icon="redo" label="다시 실행 (Ctrl+Y / Ctrl+Shift+Z)" disabled={playing || !activeFrame || Boolean(fxSession || resizeKind)} onClick={redo} />
              <EditorOption icon="grid" label="픽셀 그리드" active={grid} onClick={() => setGrid((value) => !value)} />
              <EditorOption buttonRef={gridButtonRef} icon="gridSettings" label="그리드 설정" active={gridSettingsOpen} disabled={Boolean(fxSession || resizeKind)} onClick={() => setGridSettingsOpen((value) => !value)} />
              <EditorOption icon="origin" label="원점 표시" active={guides} onClick={() => setGuides((value) => !value)} />
              <EditorOption icon="bounds" label="충돌 영역 표시" active={showBounds} onClick={() => setShowBounds((value) => !value)} />
              <EditorOption icon="fit" label="화면 맞춤 (0)" onClick={fitCanvas} />
              <label className="flex shrink-0 items-center gap-1 text-[10px] text-[#B8B8B8]">
                <SpriteEditorIcon name="tiling" />
                <select aria-label="타일 모드" title="타일 모드" className="compact-input h-7" value={tiled} disabled={Boolean(fxSession || resizeKind)}
                  onChange={(event) => { clearHover(); setTiled(event.target.value); }}>
                  <option value="off">타일 끔</option><option value="x">타일 X</option>
                  <option value="y">타일 Y</option><option value="xy">타일 X+Y</option>
                </select>
              </label>
              <button ref={editButtonRef} type="button" title="편집" aria-haspopup="menu" aria-expanded={commandPopup?.kind === "edit"}
                aria-controls={commandPopup?.kind === "edit" ? "sprite-edit-menu" : undefined}
                disabled={playing || saving || !activeFrame || Boolean(fxSession || resizeKind)} onClick={() => toggleCommandPopup("edit")}
                className="flex h-7 shrink-0 whitespace-nowrap items-center gap-1 rounded border border-[#424242] bg-[#303030] px-1.5 text-[10px] hover:bg-[#3A3A3A] disabled:opacity-40">
                편집 <span aria-hidden="true">▾</span>
              </button>
              <button ref={fxButtonRef} type="button" title="효과" aria-haspopup="menu" aria-expanded={Boolean(fxMenuPosition)}
                aria-controls={fxMenuPosition ? "sprite-effects-menu" : undefined} disabled={playing || !activeFrame || Boolean(resizeKind)}
                onClick={toggleFxMenu} className="flex h-7 shrink-0 whitespace-nowrap items-center gap-1 rounded border border-[#424242] bg-[#303030] px-1.5 text-[10px] hover:bg-[#3A3A3A] disabled:opacity-40">
                 효과 <span aria-hidden="true">▾</span>
              </button>
              <button type="button" title="이미지 가져오기 (PNG로 변환하여 새 레이어 추가)"
                disabled={playing || !activeFrame || Boolean(fxSession || resizeKind)}
                onClick={() => importFileInputRef.current?.click()}
                className="flex h-7 shrink-0 whitespace-nowrap items-center gap-1 rounded border border-[#424242] bg-[#303030] px-1.5 text-[10px] hover:bg-[#3A3A3A] disabled:opacity-40">
                <SpriteEditorIcon name="upload" /> 가져오기
              </button>
              <input ref={importFileInputRef} type="file" accept="image/*" multiple hidden
                onChange={(event) => {
                  void importImageFiles(event.target.files);
                  event.target.value = "";
                }} />
              <button ref={exportButtonRef} type="button" title="PNG 내보내기" aria-haspopup="dialog" aria-expanded={commandPopup?.kind === "export"}
                aria-controls={commandPopup?.kind === "export" ? "sprite-export-panel" : undefined}
                disabled={playing || !activeFrame || Boolean(fxSession || resizeKind)} onClick={() => toggleCommandPopup("export")}
                className="flex h-7 shrink-0 whitespace-nowrap items-center gap-1 rounded border border-[#424242] bg-[#303030] px-1.5 text-[10px] hover:bg-[#3A3A3A] disabled:opacity-40">
                <SpriteEditorIcon name="download" /> 내보내기
              </button>
              <button type="button" aria-pressed={aiOpen} onClick={() => setAiOpen((open) => !open)}
                className={`h-7 shrink-0 whitespace-nowrap rounded border px-1.5 text-[10px] ${aiOpen ? "border-[#5CD68D] bg-[#303D36]" : "border-[#424242] bg-[#303030]"}`}>AI 생성</button>
              <span ref={eraseBadgeRef} hidden className="shrink-0 whitespace-nowrap rounded-[2px] border border-[#763535] bg-[#3A2222] px-2 py-1 text-[9px] text-[#F28B82]">임시 지우개</span>
              <button type="button" title="저장 (Ctrl+S)" onClick={flushDocument}
                disabled={saving || Boolean(fxSession || resizeKind) || !activeDoc.frames.length || (!activeDoc.dirty && !floatingSelection)}
                className="primary-button ml-auto shrink-0 whitespace-nowrap !h-7 !min-h-7 !px-2.5 !py-1 text-[10px]">
                {saving ? "저장 중..." : <><SpriteEditorIcon name="save" /> 저장</>}
              </button>
            </div>

            {commandPopup?.kind === "edit" && <SpriteEditMenu popupRef={commandPopupRef}
              position={commandPopup.position} onSelect={openResizeDialog} />}
            {commandPopup?.kind === "export" && <SpriteExportPanel popupRef={commandPopupRef} position={commandPopup.position}
              frames={activeDoc.frames} frameIndex={frameIndex} name={activeDoc.name} onDownload={downloadSpritePng} />}
            {resizeKind && activeFrame && <SpriteResizeDialog kind={resizeKind} original={activeFrame}
              source={getComposite(getFxSourceFrame(activeFrame, { floatingEdit: floatingSelectionEdit() }))}
              onApply={applyResize} onCancel={() => closeResizeDialog()} />}
            {fxMenuPosition && <SpriteFxMenu menuRef={fxMenuRef} position={fxMenuPosition} onSelect={openFxSession} />}
            {fxSession && <SpriteFxPanel session={fxSession} picking={fxPickingColor}
              onPick={() => setFxPickingColor((current) => !current)} onSession={updateFxSession}
              onConfirm={confirmFxSession} onCancel={() => closeFxSession()} />}

            {gridSettingsOpen && (
              <div ref={gridPopoverRef} className="absolute left-[150px] top-[78px] z-40 w-[260px] rounded-[4px] border border-[#505050] bg-[#282828] p-3 text-[10px] shadow-xl">
                <div className="mb-2 font-bold text-[#5CD68D]">체커보드 배경</div>
                <div className="grid grid-cols-2 gap-2">
                  <label>밝은 칸<input type="color" className="mt-1 h-7 w-full" value={gridSettings.checkerLight} onChange={(event) => setGridSettings((value) => ({ ...value, checkerLight: event.target.value }))} /></label>
                  <label>어두운 칸<input type="color" className="mt-1 h-7 w-full" value={gridSettings.checkerDark} onChange={(event) => setGridSettings((value) => ({ ...value, checkerDark: event.target.value }))} /></label>
                </div>
                <div className="mt-2 flex gap-1">
                  {[["다크 그레이","#232323","#2A2A2A"],["라이트","#D0D0D0","#F0F0F0"],["고대비","#202020","#FFFFFF"]].map(([name, dark, light]) => (
                    <button key={name} type="button" onClick={() => setGridSettings((value) => ({ ...value, checkerDark: dark, checkerLight: light }))} className="h-7 flex-1 rounded-[3px] border border-[#424242] bg-[#303030]">{name}</button>
                  ))}
                </div>
                <label className="mt-2 block">체커 칸 크기
                  <select className="compact-input mt-1" value={gridSettings.checkerSize} onChange={(event) => setGridSettings((value) => ({ ...value, checkerSize: Number(event.target.value) }))}>
                    {[4,8,16].map((size) => <option key={size} value={size}>{size}px</option>)}
                  </select>
                </label>
                <div className="mt-3 border-t border-[#424242] pt-2 font-bold text-[#5CD68D]">픽셀 그리드</div>
                <label className="mt-1 flex items-center gap-2"><input type="checkbox" checked={gridSettings.pixelGrid} onChange={(event) => setGridSettings((value) => ({ ...value, pixelGrid: event.target.checked }))} /> 표시</label>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <label>W<DeferredInput numeric min="1" max="32" className="compact-input mt-1" value={gridSettings.gridWidth} onCommit={(rawValue) => setGridSettings((value) => ({ ...value, gridWidth: Number(rawValue) }))} /></label>
                  <label>H<DeferredInput numeric min="1" max="32" className="compact-input mt-1" value={gridSettings.gridHeight} onCommit={(rawValue) => setGridSettings((value) => ({ ...value, gridHeight: Number(rawValue) }))} /></label>
                </div>
                <label className="mt-2 block">선 색상<input type="color" className="ml-2 h-6 w-10 align-middle" value={gridSettings.gridColor} onChange={(event) => setGridSettings((value) => ({ ...value, gridColor: event.target.value }))} /></label>
                <label className="mt-2 block">불투명도 {gridSettings.gridOpacity}
                  <input type="range" min="0.1" max="1" step="0.05" value={gridSettings.gridOpacity} onChange={(event) => setGridSettings((value) => ({ ...value, gridOpacity: Number(event.target.value) }))} />
                </label>
              </div>
            )}
            <div ref={viewportRef} className="sprite-editor-viewport relative min-h-0 flex-1 touch-none overflow-hidden overscroll-contain bg-[#141414]"
              onPointerDown={handleViewportPointerDown}
              onPointerMove={moveCanvasPan}
              onPointerUp={finishCanvasPan}
              onPointerCancel={finishCanvasPan}
              onDragEnter={handleViewportDragEnter}
              onDragOver={handleViewportDragOver}
              onDragLeave={handleViewportDragLeave}
              onDrop={handleViewportDrop}
              onContextMenu={(event) => event.preventDefault()}>
              {dragOverImage && (
                <div className="pointer-events-none absolute inset-2 z-30 grid place-items-center rounded-[6px] border-2 border-dashed border-[#5CD68D] bg-[#16261E]/85 text-center text-xs text-[#DCEEE4]">
                  <div>
                    <div className="font-semibold text-[#5CD68D]">이미지를 여기에 놓으세요</div>
                    <div className="mt-1 text-[10px] text-[#B8D5C5]">PNG, JPG, WebP, GIF, BMP, SVG 등을 PNG로 변환해 새 레이어로 추가합니다.</div>
                  </div>
                </div>
              )}
              {activeFrame ? (
                <div ref={canvasPositionRef} className="absolute"
                  style={{ left: `${pan.x}px`, top: `${pan.y}px`, cursor: getCanvasCursor() }}
                  onPointerDown={handleCanvasPointerDown} onPointerMove={handleCanvasPointerMove}
                  onPointerLeave={clearHover} onPointerUp={handleCanvasPointerUp}
                  onPointerCancel={handleCanvasPointerUp} onLostPointerCapture={handleCanvasPointerUp}>
                  {repeats.map(([x, y]) => {
                    const key = `${x},${y}`;
                    return <canvas key={key} aria-hidden="true" ref={(element) => {
                      if (element) repeatedTilesRef.current.set(key, element);
                      else repeatedTilesRef.current.delete(key);
                    }} className="absolute opacity-65 outline outline-1 outline-[#777] [image-rendering:pixelated]"
                      style={{ left: 1 + x * activeFrame.width * zoom, top: 1 + y * activeFrame.height * zoom,
                        width: activeFrame.width * zoom, height: activeFrame.height * zoom }} />;
                  })}
                  <canvas ref={canvasRef} className="relative block border border-[#555555] [image-rendering:pixelated]" />
                  <canvas ref={overlayCanvasRef} aria-hidden="true" className="pointer-events-none absolute left-px top-px" />
                  {textDraft && (
                    <textarea ref={textInputRef}
                      aria-label="텍스트 입력"
                      placeholder="텍스트 입력 (Enter 적용, Esc 취소)"
                      value={textDraft.value}
                      onPointerDown={(event) => event.stopPropagation()}
                      onChange={(event) => setTextDraft((current) => current ? { ...current, value: event.target.value } : null)}
                      onKeyDown={(event) => {
                        if (event.nativeEvent.isComposing) return;
                        if (event.key === "Escape") {
                          event.preventDefault();
                          event.stopPropagation();
                          cancelTextDraft();
                        } else if (event.key === "Enter" && !event.shiftKey) {
                          event.preventDefault();
                          event.stopPropagation();
                          commitTextDraft();
                        }
                      }}
                      rows={1}
                      style={{
                        left: `${Math.max(4, Math.min(activeFrame.width * zoom - 4, textDraft.x * zoom))}px`,
                        top: `${Math.max(4, textDraft.y * zoom + (textPreview ? (textPreview.y + textPreview.h - textDraft.y) * zoom + 6 : 0))}px`,
                        minWidth: "180px",
                        minHeight: "28px"
                      }}
                      className="absolute z-20 resize rounded-[3px] border border-[#5CD68D] bg-[#1E1E1E]/95 px-2 py-1 text-[11px] text-[#EFEFEF] shadow-lg outline-none" />
                  )}
                  <div ref={hoverBadgeRef} hidden className="pointer-events-none absolute left-1 top-1 rounded-[2px] bg-[#202020]/90 px-1 text-[9px] text-[#DCDCDC]" />
                </div>
              ) : (
                <div className="grid h-full place-items-center text-xs text-[#9E9E9E]">{activeDoc.loading ? "프레임 불러오는 중..." : "프레임이 없습니다."}</div>
              )}
            </div>

            {activeFrame && <div inert={Boolean(fxSession || resizeKind)}><SpriteEditorTimeline frames={activeDoc.frames} index={frameIndex} playing={playing} fps={fps}
              onSelect={selectFrame} onAction={changeTimeline} onPlay={togglePlayback}
              onFps={(value) => updateProperties((current) => ({ ...current, playbackSpeed: Math.max(0, Math.min(10000, value)), playbackSpeedType: 0 }))}
              getComposite={getComposite} /></div>}
            <footer className="flex h-8 shrink-0 items-center gap-3 border-t border-[#424242] bg-[#282828] px-2 text-[10px] text-[#9E9E9E]">
              <span>좌표 <span ref={hoverTextRef}>-, -</span></span>
              <span>줌 {zoom}x</span>
              {notice && <span role="status" className="ml-auto truncate text-[#5CD68D]" title={notice}>{notice}</span>}
            </footer>
          </div>
          <aside inert={Boolean(fxSession || resizeKind)} className="box-border w-[292px] min-w-0 max-w-[44%] shrink-0 overflow-x-hidden overflow-y-auto overscroll-contain border-l border-[#141414] bg-[#282828] p-2">
            {activeFrame && <>
              <div className="mb-2 grid grid-cols-2 gap-1">
                {[["layers", "레이어"], ["properties", "속성"]].map(([value, label]) => (
                  <button key={value} type="button" aria-pressed={panel === value} onClick={() => setPanel(value)}
                    className={`rounded border px-2 py-1 text-[11px] ${panel === value ? "border-[#5CD68D] bg-[#303D36]" : "border-[#424242]"}`}>{label}</button>
                ))}
              </div>
              {panel === "properties" ? <SpriteEditorProperties key={activeName}
                origin={properties.origin} collision={properties.collision} width={activeFrame.width} height={activeFrame.height}
                onOrigin={updateOrigin} onCollision={updateCollision} showOrigin={guides} onShowOrigin={setGuides}
                pickOrigin={pickOrigin} onPickOrigin={() => { setPlaying(false); setGuides(true); setPickOrigin((value) => !value); }}
                showBounds={showBounds} onShowBounds={setShowBounds} strip={strip} onStripFile={selectStrip}
                onStripCount={(count) => setStrip((current) => ({ ...current, count }))}
                onImportStrip={importStrip} /> : <fieldset className="min-w-0" disabled={playing}>
                <div className="mb-2 flex h-7 items-center">
                  <span className="text-[10px] font-bold text-[#9E9E9E]">LAYERS</span>
                  <button type="button" onClick={addLayer} className="ml-auto grid h-7 w-7 place-items-center rounded-[3px] border border-[#424242] bg-[#303030]" title="레이어 추가">+</button>
                  <button type="button" onClick={duplicateLayer} className="ml-1 h-7 rounded-[3px] border border-[#424242] bg-[#303030] px-1 text-[9px]" title="복제">복제</button>
                </div>
                <div className="max-h-[260px] space-y-1 overflow-y-auto overscroll-contain">
                  {[...(activeFrame?.layers || [])].reverse().map((layer) => (
                    <div key={layer.id} onClick={() => selectLayer(layer.id)}
                      className={`rounded-[3px] border p-1.5 ${activeLayerId === layer.id ? "border-[#36A364] bg-[#303D36]" : "border-[#424242] bg-[#303030]"}`}>
                      <div className="flex items-center gap-1">
                        <SpriteLayerThumbnail imageData={layer.imageData} />
                        <input
                          defaultValue={layer.name}
                          onDoubleClick={(event) => event.currentTarget.select()}
                          onBlur={(event) => {
                            const name = event.target.value.trim();
                            if (!name) return;
                            updateActiveFrameLayers((layers) => layers.map((item) => item.id === layer.id ? { ...item, name } : item));
                          }}
                          className="h-6 min-w-0 flex-1 rounded-[2px] border border-[#424242] bg-[#262626] px-1 text-[10px]"
                        />
                        <button type="button" onClick={(event) => {
                          event.stopPropagation();
                          selectLayer(layer.id);
                          updateActiveFrameLayers((layers) => layers.map((item) => item.id === layer.id ? { ...item, visible: !item.visible } : item));
                        }} className="grid h-6 w-6 shrink-0 place-items-center rounded text-[#BEBEBE] hover:bg-[#454545]"
                          title={layer.visible ? "레이어 숨기기" : "레이어 표시"} aria-label={layer.visible ? "레이어 숨기기" : "레이어 표시"}
                          aria-pressed={layer.visible}>
                          <SpriteEditorIcon name={layer.visible ? "eye" : "eyeOff"} />
                        </button>
                      </div>
                      <label className="mt-1 block text-[9px] text-[#9E9E9E]">불투명도 {Math.round(layer.opacity * 100)}%
                        <input type="range" min="0" max="100" value={Math.round(layer.opacity * 100)}
                          onChange={(event) => {
                            const opacity = Number(event.target.value) / 100;
                            selectLayer(layer.id);
                            updateActiveFrameLayers((layers) => layers.map((item) => item.id === layer.id ? { ...item, opacity } : item));
                          }} />
                      </label>
                    </div>
                  ))}
                </div>
                <div className="mt-2 grid grid-cols-4 gap-1">
                  <button type="button" onClick={() => moveLayer(1)} className="h-7 min-w-0 whitespace-nowrap rounded-[3px] border border-[#424242] bg-[#303030] px-0.5 text-[10px]" title="위로">위</button>
                  <button type="button" onClick={() => moveLayer(-1)} className="h-7 min-w-0 whitespace-nowrap rounded-[3px] border border-[#424242] bg-[#303030] px-0.5 text-[10px]" title="아래로">아래</button>
                  <button type="button" onClick={mergeDown} className="h-7 min-w-0 whitespace-nowrap rounded-[3px] border border-[#424242] bg-[#303030] px-0.5 text-[10px]" title="아래 레이어 병합">병합</button>
                  <button type="button" onClick={deleteLayer} disabled={(activeFrame?.layers?.length || 0) <= 1} className="h-7 min-w-0 whitespace-nowrap rounded-[3px] border border-[#424242] bg-[#303030] px-0.5 text-[10px] disabled:opacity-40" title="삭제">삭제</button>
                </div>
              </fieldset>}
            </>}
          </aside>
          </div>
          {activeDoc.frames.length > 0 && <SpriteAiPanel key={activeName} open={aiOpen} baseUrl={baseUrl} apiKey={apiKey}
            width={activeDoc.frames[0].width} height={activeDoc.frames[0].height} onInsert={insertAiFrames}
            getReferenceImage={getAiReferenceImage}
            fps={fps} blocked={playing || !activeFrame || Boolean(fxSession || resizeKind || saving)} />}
          {aiToast && <div role="status" className="pointer-events-none absolute bottom-9 right-4 z-40 rounded border border-[#5CD68D] bg-[#263B30] px-3 py-2 text-xs">{aiToast}</div>}
        </div>
      ) : (
        <div className="grid h-[calc(100%-40px)] place-items-center text-xs text-[#9E9E9E]">스프라이트를 여는 중...</div>
      )}

      {!pane && !maximized && WINDOW_RESIZE_HANDLES.map(([edge, classes]) => (
        <div key={edge} aria-hidden="true"
          className={`absolute z-50 touch-none select-none ${classes}`}
          onPointerDown={(event) => startResize(event, edge)}
          onPointerMove={moveResize}
          onPointerUp={endResize}
          onPointerCancel={endResize}
          onLostPointerCapture={endResize}>
          {edge === "se" && <svg viewBox="0 0 16 16" width="16" height="16"
            className="pointer-events-none text-[#B8B8B8]" fill="none" stroke="currentColor">
            <path d="M4 13l9-9M8 13l5-5m-1 5 1-1" />
          </svg>}
        </div>
      ))}
    </div>
  );
}

export default memo(SpriteEditorWindow);
