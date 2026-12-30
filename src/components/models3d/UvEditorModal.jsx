import { useEffect, useMemo, useRef, useState } from "react";
import {
  FlipHorizontal2,
  FlipVertical2,
  Focus,
  Grid3x3,
  ImagePlus,
  LayoutGrid,
  Maximize2,
  RotateCcw,
  RotateCw,
  X
} from "lucide-react";
import ResourceTreePicker from "../ResourceTreePicker";
import { mapping } from "./geometry";
import {
  applyFaceUvsToPart,
  autoPackPartUvs,
  boundsOfUvs,
  boxProjectPartUvs,
  clearFaceUvsFromPart,
  cloneUvs,
  extractPartFaceUvs,
  pointInPolygon
} from "./uvMap";

const cornerKey = (f, c) => `${f}:${c}`;
const uvQuantKey = (u, v) => `${Math.round(u * 10000)},${Math.round(v * 10000)}`;
const edgeKey = (f, a, b) => `${f}:${Math.min(a, b)}:${Math.max(a, b)}`;

function extractImportedUvs(geometry) {
  const uv = geometry?.attributes?.uv;
  if (!uv) return [];
  const faces = [];
  for (let i = 0; i + 2 < uv.count; i += 3) {
    faces.push([
      [uv.getX(i), uv.getY(i)],
      [uv.getX(i + 1), uv.getY(i + 1)],
      [uv.getX(i + 2), uv.getY(i + 2)]
    ]);
  }
  return faces;
}

function drawChecker(ctx, x, y, w, h, step = 12) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = "#26292e";
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = "#31353b";
  for (let row = 0; row * step < h; row++) {
    for (let col = 0; col * step < w; col++) {
      if ((row + col) % 2 === 0) {
        ctx.fillRect(x + col * step, y + row * step, step, step);
      }
    }
  }
  ctx.restore();
}

function pointToSegmentDist(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-12) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / lenSq));
  return Math.hypot(px - (ax + vx * t), py - (ay + vy * t));
}

function parseEdgeKey(key) {
  const [f, a, b] = key.split(":").map(Number);
  return { f, a, b };
}

function parseCornerKey(key) {
  const [f, c] = key.split(":").map(Number);
  return { f, c };
}

function collectCorners(uvs, kind, sel) {
  const out = new Map();
  const add = (f, c) => {
    if (!uvs[f]?.[c]) return;
    out.set(cornerKey(f, c), { f, c });
  };
  if (kind === "Vertex") {
    for (const key of sel.vertices) {
      const { f, c } = parseCornerKey(key);
      add(f, c);
    }
  } else if (kind === "Edge") {
    for (const key of sel.edges) {
      const { f, a, b } = parseEdgeKey(key);
      add(f, a);
      add(f, b);
    }
  } else {
    for (const f of sel.faces) {
      const poly = uvs[f];
      if (!poly) continue;
      for (let c = 0; c < poly.length; c++) add(f, c);
    }
  }
  return [...out.values()];
}

function allCornersOf(uvs) {
  const out = [];
  for (let f = 0; f < uvs.length; f++) {
    const poly = uvs[f];
    if (!poly) continue;
    for (let c = 0; c < poly.length; c++) out.push({ f, c });
  }
  return out;
}

function cornerBounds(uvs, corners) {
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const { f, c } of corners) {
    const pt = uvs[f]?.[c];
    if (!pt) continue;
    minU = Math.min(minU, pt[0]); maxU = Math.max(maxU, pt[0]);
    minV = Math.min(minV, pt[1]); maxV = Math.max(maxV, pt[1]);
  }
  if (!Number.isFinite(minU)) return null;
  return {
    minU, maxU, minV, maxV,
    cx: (minU + maxU) * 0.5,
    cy: (minV + maxV) * 0.5,
    w: maxU - minU,
    h: maxV - minV
  };
}

function findCoincidentCorners(uvs, f0, c0) {
  const pt = uvs[f0]?.[c0];
  if (!pt) return [];
  const q = uvQuantKey(pt[0], pt[1]);
  const out = [];
  for (let f = 0; f < uvs.length; f++) {
    const poly = uvs[f];
    if (!poly) continue;
    for (let c = 0; c < poly.length; c++) {
      if (uvQuantKey(poly[c][0], poly[c][1]) === q) out.push(cornerKey(f, c));
    }
  }
  return out;
}

function findCoincidentEdges(uvs, f0, a0, b0) {
  const pa = uvs[f0]?.[a0], pb = uvs[f0]?.[b0];
  if (!pa || !pb) return [];
  const qa = uvQuantKey(pa[0], pa[1]);
  const qb = uvQuantKey(pb[0], pb[1]);
  const target = qa < qb ? `${qa}|${qb}` : `${qb}|${qa}`;
  const out = [];
  for (let f = 0; f < uvs.length; f++) {
    const poly = uvs[f];
    if (!poly) continue;
    for (let i = 0; i < poly.length; i++) {
      const j = (i + 1) % poly.length;
      const q1 = uvQuantKey(poly[i][0], poly[i][1]);
      const q2 = uvQuantKey(poly[j][0], poly[j][1]);
      const sig = q1 < q2 ? `${q1}|${q2}` : `${q2}|${q1}`;
      if (sig === target) out.push(edgeKey(f, i, j));
    }
  }
  return out;
}

const emptySel = () => ({ vertices: [], edges: [], faces: [] });

export default function UvEditorModal({
  open,
  onClose,
  model,
  meshes,
  sprites,
  spriteFolders = [],
  partIndex,
  onSelectPart,
  onChange,
  onUndo,
  onRedo,
  onSave,
  uploadTexture
}) {
  const isBlock = model?.mode === "block";
  const [targetIdx, setTargetIdx] = useState(0);
  const [uvKind, setUvKind] = useState("Face"); // Vertex | Edge | Face
  const [sel, setSel] = useState(emptySel);
  const [snapMode, setSnapMode] = useState("off"); // off | 16 | pixel
  const [showTile, setShowTile] = useState(false);
  const [cursorUv, setCursorUv] = useState(null);
  const [dragOver, setDragOver] = useState(false);
  const [draftUvs, setDraftUvs] = useState(null);
  const [hudText, setHudText] = useState("");

  const canvasRef = useRef(null);
  const hostRef = useRef(null);
  const fileInputRef = useRef(null);
  const sizeRef = useRef({ width: 640, height: 420 });
  const viewRef = useRef({ cx: 0.5, cy: 0.5, zoom: 320 });
  const rafRef = useRef(0);
  const dragRef = useRef(null);
  const modalRef = useRef(null);
  const mouseUvRef = useRef([0.5, 0.5]);
  const imgRef = useRef({ url: "", image: null });
  const stateRef = useRef({});
  const commitUvsRef = useRef(null);
  const fitViewRef = useRef(null);
  const startModalRef = useRef(null);
  const computeModalRef = useRef(null);
  const finishModalRef = useRef(null);
  const onCloseRef = useRef(onClose);
  const onUndoRef = useRef(onUndo);
  const onRedoRef = useRef(onRedo);
  const onSaveRef = useRef(onSave);
  onCloseRef.current = onClose;
  onUndoRef.current = onUndo;
  onRedoRef.current = onRedo;
  onSaveRef.current = onSave;

  useEffect(() => {
    if (!open) return;
    if (isBlock) {
      const next = partIndex >= 0 && partIndex < (model?.parts?.length ?? 0) ? partIndex : 0;
      setTargetIdx(next);
    } else {
      setTargetIdx(0);
    }
    setSel(emptySel());
    setDraftUvs(null);
    modalRef.current = null;
    setHudText("");
  }, [open, model?.name]);

  const activePart = isBlock ? model?.parts?.[targetIdx] : null;
  const activeMesh = !isBlock ? meshes?.[targetIdx] : null;

  const baseUvs = useMemo(() => {
    if (!open || !model) return [];
    if (isBlock && activePart) return extractPartFaceUvs(activePart);
    if (!isBlock && activeMesh) return extractImportedUvs(activeMesh.geometry);
    return [];
  }, [open, model, isBlock, activePart, activeMesh]);

  const uvs = draftUvs ?? baseUvs;

  const selectedCorners = useMemo(() => collectCorners(uvs, uvKind, sel), [uvs, uvKind, sel]);
  const selectedCount = uvKind === "Vertex" ? sel.vertices.length : uvKind === "Edge" ? sel.edges.length : sel.faces.length;

  const activeSlotKey = useMemo(() => {
    if (!model) return "";
    if (!isBlock) return activeMesh?.key || "";
    if (!activePart) return "";
    const firstFace = sel.faces.length && activePart.editableMesh?.faces?.[sel.faces.at(-1)];
    const slot = firstFace ? firstFace.materialSlot : activePart.materialSlot;
    return "slot" + slot;
  }, [model, isBlock, activePart, activeMesh, sel.faces]);

  const matInfo = useMemo(() => {
    if (!model || !activeSlotKey) return { spriteName: "", subimg: 0, texRepeat: false };
    return mapping(model.materials, { key: activeSlotKey, repeat: isBlock ? !!activePart?.texRepeat : !!activeMesh?.repeat });
  }, [model, activeSlotKey, isBlock, activePart, activeMesh]);

  const activeSprite = matInfo.spriteName ? sprites.get(matInfo.spriteName) : null;
  const spriteUrl = activeSprite
    ? `/local/sprites/${encodeURIComponent(activeSprite.name)}/frame/${matInfo.subimg}?v=${activeSprite.mtime}`
    : "";
  const spriteList = useMemo(() => [...sprites.values()], [sprites]);

  useEffect(() => {
    if (open) setShowTile(!!matInfo.texRepeat);
  }, [open, activeSlotKey, matInfo.texRepeat]);

  const snapValue = value => {
    const curSnap = stateRef.current.snapMode ?? snapMode;
    const curSprite = stateRef.current.activeSprite ?? activeSprite;
    if (curSnap === "off") return value;
    const step = curSnap === "pixel" && curSprite?.width > 0 ? 1 / curSprite.width : 1 / 16;
    return Math.round(value / step) * step;
  };
  const snapPair = ([u, v]) => {
    const curSnap = stateRef.current.snapMode ?? snapMode;
    const curSprite = stateRef.current.activeSprite ?? activeSprite;
    if (curSnap === "off") return [u, v];
    const stepU = curSnap === "pixel" && curSprite?.width > 0 ? 1 / curSprite.width : 1 / 16;
    const stepV = curSnap === "pixel" && curSprite?.height > 0 ? 1 / curSprite.height : 1 / 16;
    return [Math.round(u / stepU) * stepU, Math.round(v / stepV) * stepV];
  };

  const toScreen = (u, v) => {
    const { width, height } = sizeRef.current;
    const { cx, cy, zoom } = viewRef.current;
    return [width * 0.5 + (u - cx) * zoom, height * 0.5 + (v - cy) * zoom];
  };
  const toUv = (sx, sy) => {
    const { width, height } = sizeRef.current;
    const { cx, cy, zoom } = viewRef.current;
    return [(sx - width * 0.5) / zoom + cx, (sy - height * 0.5) / zoom + cy];
  };

  const requestDraw = () => {
    if (!rafRef.current) rafRef.current = requestAnimationFrame(draw);
  };

  const fitView = () => {
    const { width, height } = sizeRef.current;
    const pad = 0.82;
    const curUvs = stateRef.current.uvs ?? [];
    const bounds = curUvs.length ? boundsOfUvs(curUvs, curUvs.map((_, i) => i)) : null;
    const minU = Math.min(0, bounds?.minU ?? 0);
    const maxU = Math.max(1, bounds?.maxU ?? 1);
    const minV = Math.min(0, bounds?.minV ?? 0);
    const maxV = Math.max(1, bounds?.maxV ?? 1);
    const spanU = Math.max(1, maxU - minU);
    const spanV = Math.max(1, maxV - minV);
    const zoom = Math.max(40, Math.min((width * pad) / spanU, (height * pad) / spanV));
    viewRef.current = { cx: (minU + maxU) * 0.5, cy: (minV + maxV) * 0.5, zoom };
    requestDraw();
  };
  fitViewRef.current = fitView;

  const commitUvs = nextUvs => {
    if (!isBlock || !activePart) return;
    const nextPart = applyFaceUvsToPart(activePart, nextUvs);
    const nextParts = model.parts.map((p, i) => (i === targetIdx ? nextPart : p));
    onChange({ parts: nextParts });
  };
  commitUvsRef.current = commitUvs;

  const computeModalUvs = (m, [mu, mv], shiftKey = false) => {
    const next = cloneUvs(m.start);
    const [px, py] = m.pivot;
    const hasNumeric = m.numeric !== "" && m.numeric !== "-" && m.numeric !== "." && m.numeric !== "-.";
    const numVal = hasNumeric ? Number(m.numeric) : NaN;
    let label = "";

    if (m.mode === "g") {
      let du = mu - m.startMouse[0];
      let dv = mv - m.startMouse[1];
      if (shiftKey && !hasNumeric) { du *= 0.2; dv *= 0.2; }
      if (hasNumeric && Number.isFinite(numVal)) {
        if (m.axis === "y") { du = 0; dv = numVal; }
        else { du = numVal; dv = 0; }
      } else {
        if (m.axis === "x") dv = 0;
        if (m.axis === "y") du = 0;
        du = snapValue(du);
        dv = snapValue(dv);
      }
      for (const { f, c } of m.corners) {
        next[f][c] = [m.start[f][c][0] + du, m.start[f][c][1] + dv];
      }
      label = `Move${m.axis ? " " + m.axis.toUpperCase() : ""} · ΔU ${du.toFixed(3)}, ΔV ${dv.toFixed(3)}`;
    } else if (m.mode === "r") {
      let deg;
      if (hasNumeric && Number.isFinite(numVal)) {
        deg = numVal;
      } else {
        const a0 = Math.atan2(m.startMouse[1] - py, m.startMouse[0] - px);
        const a1 = Math.atan2(mv - py, mu - px);
        let diff = ((a1 - a0) * 180) / Math.PI;
        if (diff > 180) diff -= 360;
        if (diff < -180) diff += 360;
        if (shiftKey) diff *= 0.1;
        deg = diff;
      }
      const rad = (deg * Math.PI) / 180;
      const cos = Math.cos(rad), sin = Math.sin(rad);
      for (const { f, c } of m.corners) {
        const dx = m.start[f][c][0] - px;
        const dy = m.start[f][c][1] - py;
        next[f][c] = [px + dx * cos - dy * sin, py + dx * sin + dy * cos];
      }
      label = `Rotate · ${deg.toFixed(1)}°`;
    } else if (m.mode === "s") {
      let factor;
      if (hasNumeric && Number.isFinite(numVal)) {
        factor = numVal;
      } else {
        const d0 = Math.max(1e-4, Math.hypot(m.startMouse[0] - px, m.startMouse[1] - py));
        const d1 = Math.hypot(mu - px, mv - py);
        factor = d1 / d0;
        if (shiftKey) factor = 1 + (factor - 1) * 0.2;
      }
      const sx = m.axis === "y" ? 1 : factor;
      const sy = m.axis === "x" ? 1 : factor;
      for (const { f, c } of m.corners) {
        next[f][c] = [px + (m.start[f][c][0] - px) * sx, py + (m.start[f][c][1] - py) * sy];
      }
      label = `Scale${m.axis ? " " + m.axis.toUpperCase() : ""} · ${factor.toFixed(3)}×`;
    }

    if (m.numeric) label += `  [입력: ${m.numeric}]`;
    return { next, label };
  };
  computeModalRef.current = computeModalUvs;

  const startModalTransform = mode => {
    if (!isBlock || modalRef.current) return;
    const curUvs = stateRef.current.uvs ?? [];
    const curKind = stateRef.current.uvKind;
    const curSel = stateRef.current.sel;
    const corners = collectCorners(curUvs, curKind, curSel);
    if (!corners.length) return;
    const box = cornerBounds(curUvs, corners);
    if (!box) return;
    dragRef.current = null;
    const startMouse = [...mouseUvRef.current];
    if (mode !== "g" && Math.hypot(startMouse[0] - box.cx, startMouse[1] - box.cy) < 1e-4) {
      startMouse[0] = box.cx + 0.1;
    }
    const m = {
      mode,
      start: cloneUvs(curUvs),
      corners,
      pivot: [box.cx, box.cy],
      startMouse,
      axis: null,
      numeric: "",
      current: cloneUvs(curUvs)
    };
    modalRef.current = m;
    const { next, label } = computeModalUvs(m, mouseUvRef.current, false);
    m.current = next;
    setDraftUvs(next);
    setHudText(label);
  };
  startModalRef.current = startModalTransform;

  const finishModalTransform = commit => {
    const m = modalRef.current;
    if (!m) return;
    modalRef.current = null;
    setHudText("");
    if (commit && m.current) {
      commitUvsRef.current?.(m.current);
    }
    setDraftUvs(null);
  };
  finishModalRef.current = finishModalTransform;

  const draw = () => {
    rafRef.current = 0;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { width, height } = sizeRef.current;
    if (width <= 0 || height <= 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const bw = Math.max(1, Math.round(width * dpr));
    const bh = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#181a1d";
    ctx.fillRect(0, 0, width, height);

    const { zoom } = viewRef.current;
    const [x0, y0] = toScreen(0, 0);
    const [x1, y1] = toScreen(1, 1);
    const unitW = x1 - x0;
    const unitH = y1 - y0;

    const [uMin, vMin] = toUv(0, 0);
    const [uMax, vMax] = toUv(width, height);
    const iMin = Math.floor(uMin);
    const iMax = Math.ceil(uMax);
    const jMin = Math.floor(vMin);
    const jMax = Math.ceil(vMax);

    drawChecker(ctx, x0, y0, unitW, unitH, Math.max(6, Math.min(18, unitW / 16)));

    const img = imgRef.current.image;
    if (img && img.complete && img.naturalWidth > 0) {
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      if (stateRef.current.showTile) {
        ctx.globalAlpha = 0.35;
        for (let ty = jMin; ty < jMax; ty++) {
          for (let tx = iMin; tx < iMax; tx++) {
            if (tx === 0 && ty === 0) continue;
            const [sx, sy] = toScreen(tx, ty);
            ctx.drawImage(img, sx, sy, unitW, unitH);
          }
        }
      }
      ctx.globalAlpha = 0.92;
      ctx.drawImage(img, x0, y0, unitW, unitH);
      ctx.restore();
    }

    // Sub-grid inside [0, 1]
    ctx.strokeStyle = "rgba(255,255,255,0.08)";
    ctx.lineWidth = 1;
    const divs = snapMode === "pixel" && activeSprite?.width > 0 && activeSprite.width <= 64
      ? activeSprite.width
      : 8;
    ctx.beginPath();
    for (let i = 1; i < divs; i++) {
      const f = i / divs;
      const [sx] = toScreen(f, 0);
      const [, sy] = toScreen(0, f);
      ctx.moveTo(sx, y0); ctx.lineTo(sx, y1);
      ctx.moveTo(x0, sy); ctx.lineTo(x1, sy);
    }
    ctx.stroke();

    // Unit border
    ctx.strokeStyle = "#61c786";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x0, y0, unitW, unitH);

    // Tile grid
    ctx.strokeStyle = "rgba(255,255,255,0.12)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = iMin; i <= iMax; i++) {
      if (i === 0 || i === 1) continue;
      const [sx] = toScreen(i, 0);
      ctx.moveTo(sx, 0); ctx.lineTo(sx, height);
    }
    for (let j = jMin; j <= jMax; j++) {
      if (j === 0 || j === 1) continue;
      const [, sy] = toScreen(0, j);
      ctx.moveTo(0, sy); ctx.lineTo(width, sy);
    }
    ctx.stroke();

    const list = stateRef.current.uvs || [];
    const curKind = stateRef.current.uvKind;
    const curSel = stateRef.current.sel || emptySel();
    const selFaces = new Set(curKind === "Face" ? curSel.faces : []);
    const selEdges = new Set(curKind === "Edge" ? curSel.edges : []);
    const selVerts = new Set(curKind === "Vertex" ? curSel.vertices : []);

    // Faces & edges base wireframe
    for (let id = 0; id < list.length; id++) {
      const poly = list[id];
      if (!poly || poly.length < 3) continue;
      const isSel = selFaces.has(id);
      ctx.beginPath();
      poly.forEach(([u, v], idx) => {
        const [sx, sy] = toScreen(u, v);
        if (idx === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.closePath();
      ctx.fillStyle = isSel ? "rgba(80, 183, 122, 0.28)" : "rgba(255, 255, 255, 0.08)";
      ctx.fill();
      ctx.strokeStyle = isSel ? "#7ef0aa" : "rgba(255, 255, 255, 0.6)";
      ctx.lineWidth = isSel ? 1.8 : 1;
      ctx.stroke();
    }

    // Highlight selected edges in Edge mode
    if (stateRef.current.isBlock && curKind === "Edge" && selEdges.size > 0) {
      ctx.save();
      ctx.strokeStyle = "#ffc77b";
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      for (const key of selEdges) {
        const { f, a, b } = parseEdgeKey(key);
        const pa = list[f]?.[a], pb = list[f]?.[b];
        if (!pa || !pb) continue;
        const [ax, ay] = toScreen(pa[0], pa[1]);
        const [bx, by] = toScreen(pb[0], pb[1]);
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Draw vertices in Vertex mode (all small dots, selected bright)
    if (stateRef.current.isBlock && curKind === "Vertex") {
      for (let f = 0; f < list.length; f++) {
        const poly = list[f];
        if (!poly) continue;
        for (let c = 0; c < poly.length; c++) {
          const isSel = selVerts.has(cornerKey(f, c));
          const [sx, sy] = toScreen(poly[c][0], poly[c][1]);
          ctx.beginPath();
          ctx.arc(sx, sy, isSel ? 4.4 : 2.8, 0, Math.PI * 2);
          ctx.fillStyle = isSel ? "#ffc77b" : "rgba(255,255,255,0.75)";
          ctx.fill();
          ctx.strokeStyle = "#141916";
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
    }

    // Draw modal transform pivot & axis guide
    const modal = modalRef.current;
    if (modal) {
      const [px, py] = toScreen(modal.pivot[0], modal.pivot[1]);
      if (modal.axis === "x") {
        ctx.strokeStyle = "#ff6161";
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(0, py); ctx.lineTo(width, py); ctx.stroke();
      } else if (modal.axis === "y") {
        ctx.strokeStyle = "#5be28c";
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, height); ctx.stroke();
      }
      ctx.strokeStyle = "#ffc77b";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(px - 6, py); ctx.lineTo(px + 6, py);
      ctx.moveTo(px, py - 6); ctx.lineTo(px, py + 6);
      ctx.stroke();
    }

    // Draw bounding-box corner scale handles & face vertex handles when not in modal G/R/S
    if (stateRef.current.isBlock && !modal) {
      const corners = collectCorners(list, curKind, curSel);
      if (corners.length > 0 && zoom > 0) {
        const box = cornerBounds(list, corners);
        if (box && (box.w > 1e-6 || box.h > 1e-6)) {
          const [bx0, by0] = toScreen(box.minU, box.minV);
          const [bx1, by1] = toScreen(box.maxU, box.maxV);
          ctx.save();
          ctx.setLineDash([4, 3]);
          ctx.strokeStyle = "rgba(255, 199, 123, 0.85)";
          ctx.lineWidth = 1;
          ctx.strokeRect(bx0, by0, bx1 - bx0, by1 - by0);
          ctx.restore();
          for (const [hx, hy] of [[bx0, by0], [bx1, by0], [bx1, by1], [bx0, by1]]) {
            ctx.fillStyle = "#ffc77b";
            ctx.strokeStyle = "#15171a";
            ctx.lineWidth = 1;
            ctx.fillRect(hx - 4, hy - 4, 8, 8);
            ctx.strokeRect(hx - 4, hy - 4, 8, 8);
          }
        }
        if (curKind === "Face") {
          for (const { f, c } of corners) {
            const [sx, sy] = toScreen(list[f][c][0], list[f][c][1]);
            ctx.beginPath();
            ctx.arc(sx, sy, 3.6, 0, Math.PI * 2);
            ctx.fillStyle = "#7ef0aa";
            ctx.fill();
            ctx.strokeStyle = "#141916";
            ctx.lineWidth = 1;
            ctx.stroke();
          }
        }
      }
    }

    ctx.font = "10px monospace";
    ctx.fillStyle = "rgba(220, 226, 232, 0.7)";
    ctx.fillText("(0,0)", x0 + 3, y0 - 4);
    ctx.fillText("(1,1)", x1 - 30, y1 + 12);
  };

  stateRef.current = { uvs, uvKind, sel, isBlock, showTile, snapMode, activeSprite };

  useEffect(() => {
    if (!open) return;
    if (imgRef.current.url !== spriteUrl) {
      if (!spriteUrl) {
        imgRef.current = { url: "", image: null };
        requestDraw();
      } else {
        const image = new Image();
        imgRef.current = { url: spriteUrl, image };
        image.onload = () => requestDraw();
        image.src = spriteUrl;
      }
    }
    requestDraw();
  }, [open, spriteUrl, uvs, uvKind, sel, showTile, snapMode]);

  useEffect(() => {
    if (!open) return;
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    canvas.focus({ preventScroll: true });
    const observer = new ResizeObserver(([entry]) => {
      sizeRef.current = { width: entry.contentRect.width, height: entry.contentRect.height };
      requestDraw();
    });
    observer.observe(host);
    const rect = host.getBoundingClientRect();
    sizeRef.current = { width: rect.width, height: rect.height };
    fitView();

    const onWheel = event => {
      event.preventDefault();
      event.stopPropagation();
      const box = canvas.getBoundingClientRect();
      const sx = event.clientX - box.left;
      const sy = event.clientY - box.top;
      const [u0, v0] = toUv(sx, sy);
      const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
      viewRef.current.zoom = Math.max(24, Math.min(8000, viewRef.current.zoom * factor));
      const { width, height } = sizeRef.current;
      const { zoom } = viewRef.current;
      viewRef.current.cx = u0 - (sx - width * 0.5) / zoom;
      viewRef.current.cy = v0 - (sy - height * 0.5) / zoom;
      mouseUvRef.current = toUv(sx, sy);
      requestDraw();
    };
    const onBlur = () => {
      dragRef.current = null;
      if (modalRef.current) finishModalRef.current?.(false);
      else setDraftUvs(null);
    };
    const keyNameOf = event => (event.code?.startsWith("Key") ? event.code.slice(3).toLowerCase() : event.key.toLowerCase());
    const onKey = event => {
      if (event.isComposing) return;
      const m = modalRef.current;
      if (m) {
        const k = keyNameOf(event);
        if (k === "escape" || k === "enter") {
          event.preventDefault();
          event.stopImmediatePropagation();
          finishModalRef.current?.(k === "enter");
          return;
        }
        if ((k === "x" || k === "y") && !event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault();
          event.stopImmediatePropagation();
          m.axis = m.axis === k ? null : k;
          const res = computeModalRef.current?.(m, mouseUvRef.current, event.shiftKey);
          if (res) {
            m.current = res.next;
            setDraftUvs(res.next);
            setHudText(res.label);
          }
          return;
        }
        if (k === "backspace") {
          event.preventDefault();
          event.stopImmediatePropagation();
          m.numeric = m.numeric.slice(0, -1);
          const res = computeModalRef.current?.(m, mouseUvRef.current, event.shiftKey);
          if (res) {
            m.current = res.next;
            setDraftUvs(res.next);
            setHudText(res.label);
          }
          return;
        }
        if (/^[0-9.-]$/.test(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault();
          event.stopImmediatePropagation();
          if (event.key === "-" && m.numeric.length > 0) m.numeric = m.numeric.startsWith("-") ? m.numeric.slice(1) : "-" + m.numeric;
          else if (event.key === "." && m.numeric.includes(".")) return;
          else m.numeric += event.key;
          const res = computeModalRef.current?.(m, mouseUvRef.current, event.shiftKey);
          if (res) {
            m.current = res.next;
            setDraftUvs(res.next);
            setHudText(res.label);
          }
          return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }

      if (event.key === "Escape") {
        // Let nested ResourceTreePicker popovers close before dismissing the UV modal.
        if (document.querySelector('[role="listbox"]')) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        onCloseRef.current?.();
        return;
      }
      if (event.target instanceof HTMLElement && event.target.closest("input,textarea,select,[contenteditable=true]")) return;
      const key = keyNameOf(event);
      const ctrl = event.ctrlKey || event.metaKey;
      if (ctrl && !event.altKey) {
        if (key === "z" || key === "y") {
          event.preventDefault();
          event.stopImmediatePropagation();
          if (key === "y" || event.shiftKey) onRedoRef.current?.();
          else onUndoRef.current?.();
          return;
        }
        if (key === "s") {
          event.preventDefault();
          event.stopImmediatePropagation();
          onSaveRef.current?.();
          return;
        }
        if (key === "x") {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        return;
      }
      if (event.altKey) return;
      if (key === "f") {
        event.preventDefault();
        event.stopImmediatePropagation();
        fitViewRef.current?.();
        return;
      }
      if (!stateRef.current.isBlock) {
        if (["tab", "g", "r", "s", "a", "e", "i", "b", "j", "m", "x", "delete", "1", "2", "3"].includes(key)) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        return;
      }
      if (key === "1" || key === "2" || key === "3") {
        event.preventDefault();
        event.stopImmediatePropagation();
        setUvKind(["Vertex", "Edge", "Face"][Number(key) - 1]);
        return;
      }
      if (key === "a" && !event.shiftKey) {
        event.preventDefault();
        event.stopImmediatePropagation();
        const curUvs = stateRef.current.uvs ?? [];
        const curKind = stateRef.current.uvKind;
        setSel(prev => {
          if (curKind === "Vertex") {
            const all = allCornersOf(curUvs).map(({ f, c }) => cornerKey(f, c));
            return { ...prev, vertices: prev.vertices.length === all.length ? [] : all };
          }
          if (curKind === "Edge") {
            const all = [];
            for (let f = 0; f < curUvs.length; f++) {
              const poly = curUvs[f];
              if (!poly) continue;
              for (let i = 0; i < poly.length; i++) all.push(edgeKey(f, i, (i + 1) % poly.length));
            }
            return { ...prev, edges: prev.edges.length === all.length ? [] : all };
          }
          return { ...prev, faces: prev.faces.length === curUvs.length ? [] : curUvs.map((_, i) => i) };
        });
        return;
      }
      if (key === "g" || key === "r" || key === "s") {
        event.preventDefault();
        event.stopImmediatePropagation();
        startModalRef.current?.(key);
        return;
      }
      if (["tab", "a", "e", "i", "b", "j", "m", "x", "delete"].includes(key)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
    return () => {
      observer.disconnect();
      canvas.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onBlur);
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      dragRef.current = null;
      modalRef.current = null;
      if (previousFocus && previousFocus.isConnected) {
        previousFocus.focus({ preventScroll: true });
      }
    };
  }, [open]);

  if (!open || !model) return null;

  const transformSelection = mode => {
    if (!isBlock || !activePart) return;
    const corners = selectedCorners.length ? selectedCorners : allCornersOf(uvs);
    const box = cornerBounds(uvs, corners);
    if (!box) return;
    const next = cloneUvs(uvs);
    const padding = 0.02;
    for (const { f, c } of corners) {
      const [u, v] = next[f][c];
      const dx = u - box.cx;
      const dy = v - box.cy;
      if (mode === "rot90") next[f][c] = [box.cx - dy, box.cy + dx];
      else if (mode === "flipU") next[f][c] = [box.cx - dx, v];
      else if (mode === "flipV") next[f][c] = [u, box.cy - dy];
      else if (mode === "fit") {
        const span = Math.max(1e-4, box.w, box.h);
        const usable = Math.max(0.1, 1 - padding * 2);
        const ox = padding + (usable - (box.w / span) * usable) * 0.5;
        const oy = padding + (usable - (box.h / span) * usable) * 0.5;
        next[f][c] = [ox + ((u - box.minU) / span) * usable, oy + ((v - box.minV) / span) * usable];
      }
    }
    commitUvs(next);
  };

  const assignSpriteToSlot = spriteName => {
    if (!activeSlotKey) return;
    const nextMaterials = {
      ...model.materials,
      [activeSlotKey]: { ...matInfo, spriteName: spriteName || "", subimg: 0 }
    };
    onChange({ materials: nextMaterials });
  };

  const handleUploadFile = file => {
    if (!file || !activeSlotKey) return;
    uploadTexture?.(file, (current, spriteName) => ({
      materials: {
        ...current.materials,
        [activeSlotKey]: { ...matInfo, spriteName, subimg: 0 }
      }
    }));
  };

  const onPointerDown = event => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.focus({ preventScroll: true });
    const rect = canvas.getBoundingClientRect();
    const sx = event.clientX - rect.left;
    const sy = event.clientY - rect.top;
    const [u, v] = toUv(sx, sy);
    mouseUvRef.current = [u, v];

    if (modalRef.current) {
      event.preventDefault();
      if (event.button === 0) finishModalTransform(true);
      else if (event.button === 2) finishModalTransform(false);
      return;
    }

    if (event.button === 1 || event.button === 2 || event.altKey) {
      event.preventDefault();
      canvas.setPointerCapture(event.pointerId);
      dragRef.current = { mode: "pan", sx, sy, cx: viewRef.current.cx, cy: viewRef.current.cy };
      return;
    }
    if (event.button !== 0 || !isBlock) return;

    // 1. Scale corner handles on current selection bounds
    if (selectedCorners.length > 0) {
      const box = cornerBounds(uvs, selectedCorners);
      if (box && (box.w > 1e-6 || box.h > 1e-6)) {
        const corners = [
          { u: box.minU, v: box.minV, anchorU: box.maxU, anchorV: box.maxV },
          { u: box.maxU, v: box.minV, anchorU: box.minU, anchorV: box.maxV },
          { u: box.maxU, v: box.maxV, anchorU: box.minU, anchorV: box.minV },
          { u: box.minU, v: box.maxV, anchorU: box.maxU, anchorV: box.minV }
        ];
        for (const corner of corners) {
          const [hx, hy] = toScreen(corner.u, corner.v);
          if (Math.abs(sx - hx) <= 8 && Math.abs(sy - hy) <= 8) {
            canvas.setPointerCapture(event.pointerId);
            dragRef.current = {
              mode: "scale",
              corners: selectedCorners,
              anchorU: corner.anchorU,
              anchorV: corner.anchorV,
              startU: corner.u,
              startV: corner.v,
              start: cloneUvs(uvs)
            };
            return;
          }
        }
      }
    }

    // 2. Mode-specific hit test
    if (uvKind === "Vertex") {
      let hit = null, bestDist = 9;
      for (let f = uvs.length - 1; f >= 0; f--) {
        const poly = uvs[f];
        if (!poly) continue;
        for (let c = 0; c < poly.length; c++) {
          const [hx, hy] = toScreen(poly[c][0], poly[c][1]);
          const d = Math.hypot(sx - hx, sy - hy);
          if (d <= bestDist) { bestDist = d; hit = { f, c }; }
        }
      }
      if (hit) {
        const group = findCoincidentCorners(uvs, hit.f, hit.c);
        const already = group.some(k => sel.vertices.includes(k));
        let nextVerts;
        if (event.shiftKey) {
          const set = new Set(sel.vertices);
          if (already) group.forEach(k => set.delete(k));
          else group.forEach(k => set.add(k));
          nextVerts = [...set];
          setSel(prev => ({ ...prev, vertices: nextVerts }));
          return;
        }
        nextVerts = already ? sel.vertices : group;
        setSel(prev => ({ ...prev, vertices: nextVerts }));
        canvas.setPointerCapture(event.pointerId);
        dragRef.current = {
          mode: "move",
          corners: nextVerts.map(parseCornerKey),
          u0: u,
          v0: v,
          start: cloneUvs(uvs)
        };
      } else if (!event.shiftKey) {
        setSel(prev => ({ ...prev, vertices: [] }));
      }
      return;
    }

    if (uvKind === "Edge") {
      let hit = null, bestDist = 8;
      for (let f = uvs.length - 1; f >= 0; f--) {
        const poly = uvs[f];
        if (!poly) continue;
        for (let i = 0; i < poly.length; i++) {
          const j = (i + 1) % poly.length;
          const [ax, ay] = toScreen(poly[i][0], poly[i][1]);
          const [bx, by] = toScreen(poly[j][0], poly[j][1]);
          const d = pointToSegmentDist(sx, sy, ax, ay, bx, by);
          if (d <= bestDist) { bestDist = d; hit = { f, a: i, b: j }; }
        }
      }
      if (hit) {
        const group = findCoincidentEdges(uvs, hit.f, hit.a, hit.b);
        const already = group.some(k => sel.edges.includes(k));
        let nextEdges;
        if (event.shiftKey) {
          const set = new Set(sel.edges);
          if (already) group.forEach(k => set.delete(k));
          else group.forEach(k => set.add(k));
          nextEdges = [...set];
          setSel(prev => ({ ...prev, edges: nextEdges }));
          return;
        }
        nextEdges = already ? sel.edges : group;
        setSel(prev => ({ ...prev, edges: nextEdges }));
        canvas.setPointerCapture(event.pointerId);
        dragRef.current = {
          mode: "move",
          corners: collectCorners(uvs, "Edge", { ...sel, edges: nextEdges }),
          u0: u,
          v0: v,
          start: cloneUvs(uvs)
        };
      } else if (!event.shiftKey) {
        setSel(prev => ({ ...prev, edges: [] }));
      }
      return;
    }

    // Face mode: check selected corner handle first for direct vertex tweak
    for (const f of sel.faces) {
      const poly = uvs[f];
      if (!poly) continue;
      for (let c = 0; c < poly.length; c++) {
        const [hx, hy] = toScreen(poly[c][0], poly[c][1]);
        if (Math.hypot(sx - hx, sy - hy) <= 8) {
          canvas.setPointerCapture(event.pointerId);
          dragRef.current = {
            mode: "move",
            corners: [{ f, c }],
            u0: u,
            v0: v,
            start: cloneUvs(uvs)
          };
          return;
        }
      }
    }

    let hit = -1;
    for (let id = uvs.length - 1; id >= 0; id--) {
      if (pointInPolygon(u, v, uvs[id])) { hit = id; break; }
    }
    if (hit >= 0) {
      if (event.shiftKey) {
        const nextFaces = sel.faces.includes(hit) ? sel.faces.filter(i => i !== hit) : [...sel.faces, hit];
        setSel(prev => ({ ...prev, faces: nextFaces }));
        return;
      }
      const nextFaces = sel.faces.includes(hit) ? sel.faces : [hit];
      setSel(prev => ({ ...prev, faces: nextFaces }));
      canvas.setPointerCapture(event.pointerId);
      dragRef.current = {
        mode: "move",
        corners: collectCorners(uvs, "Face", { ...sel, faces: nextFaces }),
        u0: u,
        v0: v,
        start: cloneUvs(uvs)
      };
    } else if (!event.shiftKey) {
      setSel(prev => ({ ...prev, faces: [] }));
    }
  };

  const onPointerMove = event => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const sx = event.clientX - rect.left;
    const sy = event.clientY - rect.top;
    const [u, v] = toUv(sx, sy);
    mouseUvRef.current = [u, v];
    setCursorUv([u, v]);

    const modal = modalRef.current;
    if (modal) {
      const { next, label } = computeModalUvs(modal, [u, v], event.shiftKey);
      modal.current = next;
      setDraftUvs(next);
      setHudText(label);
      return;
    }

    const drag = dragRef.current;
    if (!drag) return;
    if (drag.mode === "pan") {
      const { zoom } = viewRef.current;
      viewRef.current.cx = drag.cx - (sx - drag.sx) / zoom;
      viewRef.current.cy = drag.cy - (sy - drag.sy) / zoom;
      requestDraw();
      return;
    }
    const next = cloneUvs(drag.start);
    if (drag.mode === "move") {
      const du = snapValue(u - drag.u0);
      const dv = snapValue(v - drag.v0);
      for (const { f, c } of drag.corners) {
        next[f][c] = drag.corners.length === 1
          ? snapPair([drag.start[f][c][0] + (u - drag.u0), drag.start[f][c][1] + (v - drag.v0)])
          : [drag.start[f][c][0] + du, drag.start[f][c][1] + dv];
      }
    } else if (drag.mode === "scale") {
      const du0 = drag.startU - drag.anchorU;
      const dv0 = drag.startV - drag.anchorV;
      const su = Math.abs(du0) > 1e-4 ? (snapValue(u) - drag.anchorU) / du0 : 1;
      const sv = Math.abs(dv0) > 1e-4 ? (snapValue(v) - drag.anchorV) / dv0 : 1;
      for (const { f, c } of drag.corners) {
        next[f][c] = [
          drag.anchorU + (drag.start[f][c][0] - drag.anchorU) * su,
          drag.anchorV + (drag.start[f][c][1] - drag.anchorV) * sv
        ];
      }
    }
    drag.current = next;
    setDraftUvs(next);
  };

  const onPointerUp = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag || drag.mode === "pan") return;
    if (drag.current) {
      commitUvs(drag.current);
      setDraftUvs(null);
    }
  };

  const items = isBlock ? (model.parts ?? []) : (meshes ?? []);

  return (
    <div
      className="m3-uv-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="UV Map 에디터"
      onClick={e => { if (e.target === e.currentTarget && !modalRef.current) onClose(); }}
      onDragOver={e => { if (e.dataTransfer?.types?.includes("Files")) { e.preventDefault(); e.stopPropagation(); } }}
      onDrop={e => { e.preventDefault(); e.stopPropagation(); }}
    >
      <div className="m3-uv-dialog">
        <header className="m3-uv-head m3-line">
          <LayoutGrid size={15} />
          <strong>UV Map</strong>
          <small className="m3-muted">{model.name}</small>
          <select
            className="m3-input m3-uv-select"
            aria-label="대상 선택"
            value={targetIdx}
            onChange={e => {
              const next = Number(e.target.value);
              setTargetIdx(next);
              setSel(emptySel());
              setDraftUvs(null);
              finishModalTransform(false);
              if (isBlock) onSelectPart?.(next);
            }}
          >
            {items.map((item, i) => (
              <option key={i} value={i}>
                {isBlock ? `${item.name || item.type} (#${item.materialSlot})` : item.name}
              </option>
            ))}
          </select>
          <div className="m3-uv-sprite">
            <ResourceTreePicker
              kind="sprite"
              items={spriteList}
              folders={spriteFolders}
              selectedName={matInfo.spriteName || null}
              defaultLabel="Sprite 없음"
              placeholder="UV 위에 표시할 스프라이트 선택"
              onChange={name => assignSpriteToSlot(name || "")}
            />
          </div>
          <button
            type="button"
            title="PNG/JPG 이미지를 스프라이트로 만들어 UV 위에 바로 적용"
            onClick={() => fileInputRef.current?.click()}
          >
            <ImagePlus />이미지
          </button>
          <input
            ref={fileInputRef}
            hidden
            type="file"
            accept="image/png,image/jpeg,image/webp,image/bmp,image/gif"
            onChange={e => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) handleUploadFile(file);
            }}
          />
          <button type="button" className="ml-auto" title="닫기 (Esc)" onClick={() => { finishModalTransform(false); onClose(); }}>
            <X />
          </button>
        </header>

        <div className="m3-uv-bar m3-line">
          {isBlock ? (
            <>
              <div className="m3-segment" role="group" aria-label="UV 요소 선택">
                {["Vertex", "Edge", "Face"].map((name, i) => (
                  <button
                    key={name}
                    type="button"
                    title={`${name} (${i + 1})`}
                    aria-pressed={uvKind === name}
                    onClick={() => setUvKind(name)}
                  >
                    <small>{i + 1}</small>{name}
                  </button>
                ))}
              </div>
              <div className="m3-segment" role="group" aria-label="UV 변환">
                {[["g", "Move"], ["r", "Rotate"], ["s", "Scale"]].map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    disabled={!selectedCount}
                    title={`${label} (${k.toUpperCase()})`}
                    onClick={() => startModalTransform(k)}
                  >
                    <small>{k.toUpperCase()}</small>{label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="m3-primary"
                title="선택(또는 전체) 면을 겹치지 않게 0~1 영역에 자동 배치"
                onClick={() => {
                  if (!activePart) return;
                  const ids = uvKind === "Face" && sel.faces.length ? sel.faces : null;
                  commitUvs(autoPackPartUvs(activePart, ids));
                }}
              >
                <LayoutGrid />자동 패킹
              </button>
              <button
                type="button"
                title="면 법선 기준 X/Y/Z 박스 자동 투영"
                onClick={() => {
                  if (!activePart) return;
                  const ids = uvKind === "Face" && sel.faces.length ? sel.faces : null;
                  commitUvs(boxProjectPartUvs(activePart, ids));
                }}
              >
                <Grid3x3 />박스 투영
              </button>
              <button type="button" title="선택 UV를 0~1 범위에 맞춤" onClick={() => transformSelection("fit")}>
                <Maximize2 />맞춤
              </button>
              <button type="button" title="90° 회전" onClick={() => transformSelection("rot90")}>
                <RotateCw />
              </button>
              <button type="button" title="좌우 반전" onClick={() => transformSelection("flipU")}>
                <FlipHorizontal2 />
              </button>
              <button type="button" title="상하 반전" onClick={() => transformSelection("flipV")}>
                <FlipVertical2 />
              </button>
              <button
                type="button"
                title="사용자 정의 UV를 지우고 기본 자동 투영으로 복원"
                onClick={() => {
                  if (!activePart) return;
                  const nextParts = model.parts.map((p, i) => (i === targetIdx ? clearFaceUvsFromPart(p) : p));
                  onChange({ parts: nextParts });
                  setDraftUvs(null);
                }}
              >
                <RotateCcw />초기화
              </button>
              <label className="m3-uv-inline">
                스냅
                <select className="m3-input" value={snapMode} onChange={e => setSnapMode(e.target.value)}>
                  <option value="off">없음</option>
                  <option value="16">1/16</option>
                  <option value="pixel">픽셀</option>
                </select>
              </label>
            </>
          ) : (
            <small className="m3-muted">가져온 모델은 UV 보기 및 스프라이트 연결만 지원합니다. (블록 모델로 변환하면 편집 가능)</small>
          )}
          <label className="m3-check ml-auto">
            <input type="checkbox" checked={showTile} onChange={e => setShowTile(e.target.checked)} />
            타일
          </label>
          <button type="button" title="뷰 맞추기 (F)" onClick={fitView}>
            <Focus />F
          </button>
        </div>

        <div
          ref={hostRef}
          className={"m3-uv-stage" + (dragOver ? " is-drag" : "")}
          onDragOver={e => {
            if (e.dataTransfer?.types?.includes("Files")) {
              e.preventDefault();
              e.stopPropagation();
              setDragOver(true);
            }
          }}
          onDragLeave={e => {
            if (!e.currentTarget.contains(e.relatedTarget)) setDragOver(false);
          }}
          onDrop={e => {
            const file = e.dataTransfer?.files?.[0];
            setDragOver(false);
            if (!file) return;
            e.preventDefault();
            e.stopPropagation();
            handleUploadFile(file);
          }}
        >
          <canvas
            ref={canvasRef}
            tabIndex={-1}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onLostPointerCapture={onPointerUp}
            onContextMenu={e => e.preventDefault()}
          />
          {hudText && (
            <output className="m3-uv-hud">
              {hudText}
              <span>X/Y 축 · 숫자 입력 · Enter/좌클릭 확정 · Esc/우클릭 취소</span>
            </output>
          )}
          {dragOver && <div className="m3-uv-drop">놓아서 스프라이트 생성 및 UV에 입히기</div>}
        </div>

        <footer className="m3-uv-foot m3-line">
          <span>
            {uvs.length} faces · {uvKind} {selectedCount}
            {activeSprite ? ` · ${activeSprite.name} (${activeSprite.width}×${activeSprite.height})` : " · Sprite 없음"}
            {cursorUv ? ` · UV (${cursorUv[0].toFixed(3)}, ${cursorUv[1].toFixed(3)})` : ""}
          </span>
          <span className="m3-muted">
            {isBlock
              ? "1/2/3 점·선·면 · A 전체 · G/R/S 변환 · Shift 다중 · 휠 줌 · 우/휠드래그 이동"
              : "이미지 드롭으로 스프라이트 교체 · 휠 줌 · 우/휠드래그 이동"}
          </span>
        </footer>
      </div>
    </div>
  );
}
