import { useAgentResource } from "../utils/agentChanges";
import { resourceItems } from "../utils/resourceItems";
import { hasEditingFocus } from "../utils/editorKeys";
import { DeferredInput } from "./DeferredInput";
import { useWorkspaceSave } from "../utils/useAutoSaveResource";
import { useTabEffect } from "../utils/tabActivity";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Grid3X3,
  Image as ImageIcon,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  X
} from "lucide-react";
import ResourceExplorerTree, { resourceNameError } from "./ResourceExplorerTree";
import TileDrawToolsPanel from "./TileDrawToolsPanel";
import {
  createExplorerFolder,
  deleteExplorerFolder,
  explorerRequest,
  moveExplorerResource,
  readFolderContents
} from "./resourceExplorerApi";
import {
  calculateTileGrid,
  tileCellToIndex,
  tileIndexToSource
} from "../utils/tileIndex";
import {
  BLOB_47_TEMPLATE,
  CORNER_16_TEMPLATE,
  assignAutoTileSlot as assignAutoTileSlotState,
  applyAutoTile16,
  compileAutoTile3To47,
  compileAutoTile9To47,
  extractAutoTile3From47,
  extractAutoTile9From47,
  resolveAutoTile47,
  BLOB_N,
  BLOB_NE,
  BLOB_E,
  BLOB_SE,
  BLOB_S,
  BLOB_SW,
  BLOB_W,
  BLOB_NW
} from "../utils/autotileRules";

const readTilesetFolderContents = (folderPath) =>
  readFolderContents("tileset", folderPath);

function finiteNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function draftSignature(draft) {
  if (!draft) return "";
  return JSON.stringify({
    spriteId: draft.spriteId,
    tileWidth: draft.tileWidth,
    tileHeight: draft.tileHeight,
    tilexoff: draft.tilexoff,
    tileyoff: draft.tileyoff,
    tilehsep: draft.tilehsep,
    tilevsep: draft.tilevsep,
    outColumns: draft.outColumns,
    tilehborder: draft.tilehborder,
    tilevborder: draft.tilevborder,
    spriteNoExport: draft.spriteNoExport,
    tileAnimationFrames: draft.tileAnimationFrames,
    tileAnimationSpeed: draft.tileAnimationSpeed,
    tileAnimation: draft.tileAnimation,
    animations: draft.animations,
    autoTileSets: draft.autoTileSets,
    autoTileMeta: draft.autoTileMeta
  });
}

function normalizeDraft(data) {
  const rawFrames = Array.isArray(data.tileAnimationFrames) ? data.tileAnimationFrames : [];
  const rawAnimation = data.tileAnimation && typeof data.tileAnimation === "object"
    ? clone(data.tileAnimation)
    : null;
  const rawAnimations = Array.isArray(rawAnimation?.animations) ? rawAnimation.animations : null;
  const animations = rawAnimations?.length
    ? rawAnimations.map((animation, index) => ({
        name: typeof animation?.name === "string" ? animation.name : `Animation ${index + 1}`,
        frames: Array.isArray(animation?.frames) ? clone(animation.frames) : []
      }))
    : [{
        name: "Animation 1",
        frames: clone(rawFrames)
      }];
  if (animations.length) animations[0].frames = clone(rawFrames);
  return {
    spriteId: data.spriteId && typeof data.spriteId === "object" ? clone(data.spriteId) : null,
    tileWidth: Math.max(1, finiteNumber(data.tileWidth, 32)),
    tileHeight: Math.max(1, finiteNumber(data.tileHeight, 32)),
    tilexoff: Math.max(0, finiteNumber(data.tilexoff, 0)),
    tileyoff: Math.max(0, finiteNumber(data.tileyoff, 0)),
    tilehsep: Math.max(0, finiteNumber(data.tilehsep, 0)),
    tilevsep: Math.max(0, finiteNumber(data.tilevsep, 0)),
    outColumns: Math.max(1, finiteNumber(
      data.out_columns,
      data.tile_count > 0 ? Math.floor(Math.sqrt(data.tile_count)) : 1
    )),
    tilehborder: Math.max(0, finiteNumber(data.tilehborder ?? data.out_tilehborder, 2)),
    tilevborder: Math.max(0, finiteNumber(data.tilevborder ?? data.out_tilevborder, 2)),
    spriteNoExport: data.spriteNoExport === true,
    tileAnimationFrames: clone(rawFrames),
    tileAnimationSpeed: Math.max(0, finiteNumber(data.tileAnimationSpeed, 15)),
    tileAnimation: rawAnimation,
    autoTileSets: Array.isArray(data.autoTileSets)
      ? data.autoTileSets.map((entry, index) => ({
          "$GMAutoTileSet": "",
          "%Name": typeof entry?.["%Name"] === "string" ? entry["%Name"] : (typeof entry?.name === "string" ? entry.name : `Auto Tile ${index + 1}`),
          closed_edge: entry?.closed_edge === true,
          name: typeof entry?.name === "string" ? entry.name : (typeof entry?.["%Name"] === "string" ? entry["%Name"] : `Auto Tile ${index + 1}`),
          resourceType: "GMAutoTileSet",
          resourceVersion: "2.0",
          tiles: Array.isArray(entry?.tiles) ? clone(entry.tiles) : []
        }))
      : [],
    autoTileMeta: data.autoTileMeta && typeof data.autoTileMeta === "object"
      ? clone(data.autoTileMeta)
      : {},
    animations
  };
}

function frameIndex(frame) {
  if (typeof frame === "number") return Math.max(0, Math.round(frame));
  if (frame && typeof frame === "object") {
    for (const key of ["tileIndex", "index", "frame", "tile", "Tile", "Index"]) {
      if (typeof frame[key] === "number") return Math.max(0, Math.round(frame[key]));
      if (typeof frame[key] === "string" && /^\d+$/.test(frame[key])) return Math.max(0, Number(frame[key]));
    }
  }
  return null;
}

function nameError(name, items) {
  if (!name) return "";
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) return "영문자 또는 _로 시작하고 영문자, 숫자, _만 사용할 수 있습니다.";
  if (items.some((item) => item.name.toLowerCase() === name.toLowerCase())) return "이미 존재하는 타일셋 이름입니다.";
  return "";
}

function tileGrid(draft, spriteWidth, spriteHeight) {
  return calculateTileGrid(draft, finiteNumber(spriteWidth, 0), finiteNumber(spriteHeight, 0));
}

function TileThumbCanvas({
  tileIndex,
  grid,
  spriteWidth,
  spriteHeight,
  spriteImage,
  size = 64,
  className = "",
  title = ""
}) {
  const canvasRef = useRef(null);

  useTabEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const pixelSize = Math.round(size * dpr);
    canvas.width = pixelSize;
    canvas.height = pixelSize;
    canvas.style.width = `${size}px`;
    canvas.style.height = `${size}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;

    if (!spriteImage || !tileIndex) return;
    const source = tileIndexToSource(tileIndex, grid, spriteWidth, spriteHeight);
    if (!source) return;
    const scale = Math.min(
      size / Math.max(1, grid.tileWidth),
      size / Math.max(1, grid.tileHeight)
    );
    const drawWidth = grid.tileWidth * scale;
    const drawHeight = grid.tileHeight * scale;
    ctx.drawImage(
      spriteImage,
      source.sx,
      source.sy,
      grid.tileWidth,
      grid.tileHeight,
      (size - drawWidth) / 2,
      (size - drawHeight) / 2,
      drawWidth,
      drawHeight
    );
  }, [tileIndex, grid, spriteWidth, spriteHeight, spriteImage, size]);

  return (
    <canvas
      ref={canvasRef}
      className={`block ${className}`}
      style={{ imageRendering: "pixelated" }}
      title={title}
    />
  );
}

function AutoTestCanvas({
  tileIndices,
  grid,
  spriteWidth,
  spriteHeight,
  spriteImage,
  onPaint
}) {
  const canvasRef = useRef(null);
  const sizeRef = useRef({ width: 512, height: 384 });

  useTabEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const render = () => {
      const cssWidth = Math.max(1, sizeRef.current.width);
      const cssHeight = Math.max(1, sizeRef.current.height);
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      const pixelWidth = Math.round(cssWidth * dpr);
      const pixelHeight = Math.round(cssHeight * dpr);
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      canvas.style.width = "100%";
      canvas.style.height = "auto";
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.imageSmoothingEnabled = false;

      const cellWidth = cssWidth / 8;
      const cellHeight = cssHeight / 6;
      ctx.fillStyle = "#26352A";
      ctx.fillRect(0, 0, cssWidth, cssHeight);

      tileIndices.forEach((tileIndex, index) => {
        if (!tileIndex || !spriteImage) return;
        const source = tileIndexToSource(tileIndex, grid, spriteWidth, spriteHeight);
        if (!source) return;
        const col = index % 8;
        const row = Math.floor(index / 8);
        ctx.drawImage(
          spriteImage,
          source.sx,
          source.sy,
          grid.tileWidth,
          grid.tileHeight,
          col * cellWidth,
          row * cellHeight,
          cellWidth,
          cellHeight
        );
      });

      ctx.strokeStyle = "rgba(150, 170, 155, 0.12)";
      ctx.lineWidth = 1;
      tileIndices.forEach((tileIndex, index) => {
        if (tileIndex) return;
        const col = index % 8;
        const row = Math.floor(index / 8);
        ctx.strokeRect(col * cellWidth + 0.5, row * cellHeight + 0.5, cellWidth - 1, cellHeight - 1);
      });
    };

    let frameId = 0;
    const schedule = () => {
      if (frameId) cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(() => { frameId = 0; render(); });
    };
    const rect = canvas.getBoundingClientRect();
    sizeRef.current = { width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) };
    schedule();
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect;
      sizeRef.current = { width: Math.max(1, Math.round(next?.width || canvas.clientWidth)), height: Math.max(1, Math.round(next?.height || canvas.clientHeight)) };
      schedule();
    });
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      if (frameId) cancelAnimationFrame(frameId);
    };
  }, [tileIndices, grid, spriteWidth, spriteHeight, spriteImage]);

  const paintAtEvent = (event) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const col = Math.max(0, Math.min(7, Math.floor((event.clientX - rect.left) / rect.width * 8)));
    const row = Math.max(0, Math.min(5, Math.floor((event.clientY - rect.top) / rect.height * 6)));
    onPaint(row * 8 + col, event.buttons === 2 || event.button === 2);
  };

  return (
    <canvas
      ref={canvasRef}
      className="block aspect-[8/6] w-full max-w-[512px] max-h-[384px] cursor-crosshair"
      style={{ imageRendering: "pixelated" }}
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        event.preventDefault();
        canvasRef.current?.setPointerCapture?.(event.pointerId);
        paintAtEvent(event);
      }}
      onPointerMove={(event) => {
        if (!event.buttons) return;
        paintAtEvent(event);
      }}
      onPointerUp={(event) => canvasRef.current?.releasePointerCapture?.(event.pointerId)}
      onPointerCancel={(event) => canvasRef.current?.releasePointerCapture?.(event.pointerId)}
    />
  );
}

function BrushPaletteCanvas({
  data,
  grid,
  spriteWidth,
  spriteHeight,
  spriteImage,
  brushStamp,
  brushSize,
  brushTool,
  brushMirror,
  brushFlip,
  brushRotate,
  autoTileSet,
  onChangeCells,
  onSelectStamp,
  onCommitHistory,
  onClear,
  onPickTile
}) {
  const canvasRef = useRef(null);
  const sizeRef = useRef({ width: 1, height: 1 });
  const viewRef = useRef({ x: 0, y: 0, zoom: 24 });
  const panRef = useRef(null);
  const actionRef = useRef(null);
  const ghostRef = useRef([]);
  const spacePressedRef = useRef(false);
  const [, forceRender] = useState(0);
  const [showGrid, setShowGrid] = useState(true);

  const toMap = useCallback(() => {
    const map = new Map();
    (Array.isArray(data?.cells) ? data.cells : []).forEach((cell) => {
      if (!cell) return;
      const x = Number(cell.x);
      const y = Number(cell.y);
      const tile = Number(cell.tile ?? cell.index) >>> 0;
      if (Number.isSafeInteger(x) && Number.isSafeInteger(y) && tile !== 0) map.set(`${x},${y}`, tile);
    });
    (Array.isArray(data?.brushes) ? data.brushes : []).forEach((brush) => {
      if (!Array.isArray(brush?.cells)) return;
      if (brush.cells.some((value) => value && typeof value === "object" && !Array.isArray(value))) {
        brush.cells.forEach((cell) => {
          const x = Number(cell.x);
          const y = Number(cell.y);
          const tile = Number(cell.tile ?? cell.index) >>> 0;
          if (Number.isSafeInteger(x) && Number.isSafeInteger(y) && tile !== 0) map.set(`${x},${y}`, tile);
        });
      } else {
        brush.cells.forEach((row, ry) => {
          if (!Array.isArray(row)) return;
          row.forEach((value, rx) => {
            const tile = Number(value) >>> 0;
            if (tile !== 0) map.set(`${Number(brush.x || 0) + rx},${Number(brush.y || 0) + ry}`, tile);
          });
        });
      }
    });
    return map;
  }, [data]);

  const snapshot = useCallback(() => {
    const cells = [];
    toMap().forEach((tile, key) => {
      const separator = key.indexOf(",");
      cells.push({ x: Number(key.slice(0, separator)), y: Number(key.slice(separator + 1)), tile });
    });
    return cells;
  }, [toMap]);

  const publish = useCallback((map) => {
    const cells = [];
    map.forEach((tile, key) => {
      const separator = key.indexOf(",");
      cells.push({ x: Number(key.slice(0, separator)), y: Number(key.slice(separator + 1)), tile });
    });
    onChangeCells(cells);
  }, [onChangeCells]);

  const transformedStamp = useCallback(() => {
    let rows = (Array.isArray(brushStamp) && brushStamp.length ? brushStamp : [[0]]).map((row) =>
      Array.isArray(row) ? row.map((value) => Number(value) >>> 0) : [0]);
    if (brushRotate) {
      const height = rows.length;
      const width = Math.max(1, ...rows.map((row) => row.length));
      const next = Array.from({ length: width }, () => Array(height).fill(0));
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) next[width - 1 - x][y] = rows[y]?.[x] || 0;
      }
      rows = next;
    }
    if (brushMirror) rows = rows.map((row) => [...row].reverse());
    if (brushFlip) rows = [...rows].reverse();
    if (brushSize <= 1) return rows;
    const tile = rows[0]?.[0] || 0;
    return Array.from({ length: brushSize }, () => Array(brushSize).fill(tile));
  }, [brushStamp, brushSize, brushMirror, brushFlip, brushRotate]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const cssWidth = Math.max(1, sizeRef.current.width);
    const cssHeight = Math.max(1, sizeRef.current.height);
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const targetW = Math.max(1, Math.round(cssWidth * dpr));
    const targetH = Math.max(1, Math.round(cssHeight * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = "#1E1E1E";
    ctx.fillRect(0, 0, cssWidth, cssHeight);
    const view = viewRef.current;
    const cellSize = view.zoom;
    const minCol = Math.floor((0 - view.x) / cellSize);
    const maxCol = Math.floor((cssWidth - view.x) / cellSize);
    const minRow = Math.floor((0 - view.y) / cellSize);
    const maxRow = Math.floor((cssHeight - view.y) / cellSize);
    for (let row = minRow; row <= maxRow; row += 1) {
      for (let col = minCol; col <= maxCol; col += 1) {
        ctx.fillStyle = ((col + row) & 1) === 0 ? "#242624" : "#202220";
        ctx.fillRect(view.x + col * cellSize, view.y + row * cellSize, cellSize, cellSize);
      }
    }
    if (showGrid && cellSize >= 8) {
      ctx.strokeStyle = "rgba(255,255,255,.10)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let col = minCol; col <= maxCol + 1; col += 1) {
        const x = Math.round(view.x + col * cellSize) + 0.5;
        ctx.moveTo(x, 0); ctx.lineTo(x, cssHeight);
      }
      for (let row = minRow; row <= maxRow + 1; row += 1) {
        const y = Math.round(view.y + row * cellSize) + 0.5;
        ctx.moveTo(0, y); ctx.lineTo(cssWidth, y);
      }
      ctx.stroke();
    }
    ctx.strokeStyle = "rgba(185,210,195,.18)";
    ctx.beginPath();
    ctx.moveTo(Math.round(view.x) + 0.5, 0); ctx.lineTo(Math.round(view.x) + 0.5, cssHeight);
    ctx.moveTo(0, Math.round(view.y) + 0.5); ctx.lineTo(cssWidth, Math.round(view.y) + 0.5);
    ctx.stroke();
    toMap().forEach((tileIndex, key) => {
      const separator = key.indexOf(",");
      const col = Number(key.slice(0, separator));
      const row = Number(key.slice(separator + 1));
      if (col < minCol - 1 || col > maxCol + 1 || row < minRow - 1 || row > maxRow + 1) return;
      if (!tileIndex || !spriteImage) return;
      const source = tileIndexToSource(tileIndex, grid, spriteWidth, spriteHeight);
      if (!source) return;
      ctx.drawImage(spriteImage, source.sx, source.sy, grid.tileWidth, grid.tileHeight,
        view.x + col * cellSize, view.y + row * cellSize, cellSize, cellSize);
    });
    if (ghostRef.current.length) {
      ctx.fillStyle = "rgba(101,214,160,.20)";
      ctx.strokeStyle = "#65D6A0";
      ghostRef.current.forEach(({ col, row }) => {
        ctx.fillRect(view.x + col * cellSize, view.y + row * cellSize, cellSize, cellSize);
        ctx.strokeRect(view.x + col * cellSize + 0.5, view.y + row * cellSize + 0.5, cellSize - 1, cellSize - 1);
      });
    }
  }, [data, grid, spriteWidth, spriteHeight, spriteImage, showGrid, toMap]);

  useTabEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let frameId = 0;
    const schedule = () => {
      if (frameId) cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(() => { frameId = 0; draw(); });
    };
    const observer = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver((entries) => {
          const rect = entries[0]?.contentRect;
          sizeRef.current = { width: Math.max(1, Math.round(rect?.width || canvas.clientWidth)), height: Math.max(1, Math.round(rect?.height || canvas.clientHeight)) };
          schedule();
        })
      : null;
    observer?.observe(canvas);
    schedule();
    return () => { observer?.disconnect(); if (frameId) cancelAnimationFrame(frameId); };
  }, [draw]);

  const cellAtEvent = useCallback((event) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const view = viewRef.current;
    return { col: Math.floor((event.clientX - rect.left - view.x) / view.zoom), row: Math.floor((event.clientY - rect.top - view.y) / view.zoom) };
  }, []);

  const applyStamp = useCallback((map, col, row, erase) => {
    if (brushTool === "autotile" && Array.isArray(autoTileSet?.tiles) && autoTileSet.tiles.length === 47) {
      const representative = autoTileSet.tiles.find((value) => Number(value) > 0) || 0;
      if (erase) map.delete(`${col},${row}`);
      else if (representative !== 0) map.set(`${col},${row}`, representative);
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const x = col + dx;
          const y = row + dy;
          const n = (map.get(`${x},${y - 1}`) || 0) !== 0;
          const e = (map.get(`${x + 1},${y}`) || 0) !== 0;
          const s = (map.get(`${x},${y + 1}`) || 0) !== 0;
          const w = (map.get(`${x - 1},${y}`) || 0) !== 0;
          const ne = (map.get(`${x + 1},${y - 1}`) || 0) !== 0;
          const se = (map.get(`${x + 1},${y + 1}`) || 0) !== 0;
          const sw = (map.get(`${x - 1},${y + 1}`) || 0) !== 0;
          const nw = (map.get(`${x - 1},${y - 1}`) || 0) !== 0;
          let mask = 0;
          if (n) mask |= BLOB_N;
          if (e) mask |= BLOB_E;
          if (s) mask |= BLOB_S;
          if (w) mask |= BLOB_W;
          if (ne) mask |= BLOB_NE;
          if (se) mask |= BLOB_SE;
          if (sw) mask |= BLOB_SW;
          if (nw) mask |= BLOB_NW;
          const slot = BLOB_47_TEMPLATE.find((item) => item.mask8 === mask);
          if (!slot) continue;
          const tile = Number(autoTileSet.tiles[slot.slotIndex]) || 0;
          if (tile !== 0) map.set(`${x},${y}`, tile);
          else map.delete(`${x},${y}`);
        }
      }
      return;
    }
    if (erase) {
      for (let y = 0; y < brushSize; y += 1) for (let x = 0; x < brushSize; x += 1) map.delete(`${col + x},${row + y}`);
      return;
    }
    transformedStamp().forEach((stampRow, ry) => stampRow.forEach((tile, rx) => {
      if (tile === 0) map.delete(`${col + rx},${row + ry}`);
      else map.set(`${col + rx},${row + ry}`, tile);
    }));
  }, [brushSize, transformedStamp, brushTool, autoTileSet]);

  const onPointerDown = (event) => {
    event.preventDefault();
    canvasRef.current?.setPointerCapture?.(event.pointerId);
    if (event.button === 1 || spacePressedRef.current) {
      panRef.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, viewX: viewRef.current.x, viewY: viewRef.current.y };
      return;
    }
    const cell = cellAtEvent(event);
    if (!cell) return;
    const before = snapshot();
    if (brushTool === "brush" || brushTool === "eraser" || brushTool === "autotile") {
      actionRef.current = { type: brushTool === "eraser" ? "erase" : "paint", before, pointerId: event.pointerId };
      const map = toMap();
      applyStamp(map, cell.col, cell.row, event.button === 2 || brushTool === "eraser");
      publish(map);
      return;
    }
    if (brushTool === "fill") {
      const map = toMap();
      const target = map.get(`${cell.col},${cell.row}`) || 0;
      const replacement = transformedStamp()[0]?.[0] || 0;
      if (target !== replacement) {
        const rect = canvasRef.current.getBoundingClientRect();
        const view = viewRef.current;
        const visibleMinCol = Math.floor((0 - view.x) / view.zoom);
        const visibleMaxCol = Math.floor((rect.width - view.x) / view.zoom);
        const visibleMinRow = Math.floor((0 - view.y) / view.zoom);
        const visibleMaxRow = Math.floor((rect.height - view.y) / view.zoom);
        let lowCol = visibleMinCol - 2;
        let highCol = visibleMaxCol + 2;
        let lowRow = visibleMinRow - 2;
        let highRow = visibleMaxRow + 2;
        map.forEach((tile, key) => {
          const separator = key.indexOf(",");
          const x = Number(key.slice(0, separator));
          const y = Number(key.slice(separator + 1));
          lowCol = Math.min(lowCol, x - 2); highCol = Math.max(highCol, x + 2);
          lowRow = Math.min(lowRow, y - 2); highRow = Math.max(highRow, y + 2);
        });
        const queue = [[cell.col, cell.row]];
        const visited = new Set();
        while (queue.length) {
          const [x, y] = queue.shift();
          if (x < lowCol || x > highCol || y < lowRow || y > highRow) continue;
          const key = `${x},${y}`;
          if (visited.has(key) || (map.get(key) || 0) !== target) continue;
          visited.add(key);
          if (replacement === 0) map.delete(key);
          else map.set(key, replacement);
          queue.push([x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]);
        }
        publish(map);
        onCommitHistory(before, snapshot());
      }
      return;
    }
    if (brushTool === "picker") {
      const map = toMap();
      const tile = map.get(`${cell.col},${cell.row}`) || 0;
      if (tile !== 0) {
        onPickTile?.(tile);
      }
      return;
    }
    actionRef.current = { type: brushTool, before, start: cell, end: cell, pointerId: event.pointerId };
  };

  const onPointerMove = (event) => {
    if (panRef.current?.pointerId === event.pointerId) {
      viewRef.current.x = panRef.current.viewX + event.clientX - panRef.current.startX;
      viewRef.current.y = panRef.current.viewY + event.clientY - panRef.current.startY;
      draw();
      return;
    }
    const action = actionRef.current;
    const cell = cellAtEvent(event);
    if (!action || !cell || action.pointerId !== event.pointerId) return;
    if (action.type === "paint" || action.type === "erase") {
      if (event.buttons === 0) return;
      const map = toMap();
      applyStamp(map, cell.col, cell.row, event.button === 2 || action.type === "erase");
      publish(map);
      return;
    }
    action.end = cell;
    const minCol = Math.min(action.start.col, cell.col);
    const maxCol = Math.max(action.start.col, cell.col);
    const minRow = Math.min(action.start.row, cell.row);
    const maxRow = Math.max(action.start.row, cell.row);
    ghostRef.current = [];
    if (action.type === "select" || action.type === "rectangle") {
      for (let y = minRow; y <= maxRow; y += 1) {
        for (let x = minCol; x <= maxCol; x += 1) {
          if (action.type === "rectangle" && x !== minCol && x !== maxCol && y !== minRow && y !== maxRow) continue;
          ghostRef.current.push({ col: x, row: y });
        }
      }
    } else if (action.type === "line") {
      let x0 = action.start.col;
      let y0 = action.start.row;
      const x1 = cell.col;
      const y1 = cell.row;
      const dx = Math.abs(x1 - x0);
      const sx = x0 < x1 ? 1 : -1;
      const dy = -Math.abs(y1 - y0);
      const sy = y0 < y1 ? 1 : -1;
      let error = dx + dy;
      while (true) {
        ghostRef.current.push({ col: x0, row: y0 });
        if (x0 === x1 && y0 === y1) break;
        const twice = 2 * error;
        if (twice >= dy) { error += dy; x0 += sx; }
        if (twice <= dx) { error += dx; y0 += sy; }
      }
    }
    draw();
  };

  const onPointerUp = (event) => {
    if (panRef.current?.pointerId === event.pointerId) panRef.current = null;
    const action = actionRef.current;
    if (!action || action.pointerId !== event.pointerId) return;
    if (action.type === "paint" || action.type === "erase") {
      onCommitHistory(action.before, snapshot());
      actionRef.current = null;
      return;
    }
    if (!action.start) return;
    const cell = cellAtEvent(event) || action.end || action.start;
    const minCol = Math.min(action.start.col, cell.col);
    const maxCol = Math.max(action.start.col, cell.col);
    const minRow = Math.min(action.start.row, cell.row);
    const maxRow = Math.max(action.start.row, cell.row);
    if (action.type === "select") {
      const map = toMap();
      const stamp = [];
      for (let y = minRow; y <= maxRow; y += 1) {
        const row = [];
        for (let x = minCol; x <= maxCol; x += 1) row.push(map.get(`${x},${y}`) || 0);
        stamp.push(row);
      }
      onSelectStamp(stamp);
    } else if (action.type === "line" || action.type === "rectangle") {
      const map = toMap();
      ghostRef.current.forEach(({ col, row }) => applyStamp(map, col, row, event.button === 2));
      publish(map);
      onCommitHistory(action.before, snapshot());
    }
    ghostRef.current = [];
    actionRef.current = null;
    draw();
  };

  const onWheel = (event) => {
    event.preventDefault();
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;
    const view = viewRef.current;
    const worldX = (px - view.x) / view.zoom;
    const worldY = (py - view.y) / view.zoom;
    const zoom = Math.max(8, Math.min(96, view.zoom * (event.deltaY > 0 ? 0.9 : 1.1)));
    viewRef.current = { x: px - worldX * zoom, y: py - worldY * zoom, zoom };
    draw();
  };

  useTabEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [onWheel]);

  useTabEffect(() => {
    const onKeyDown = (event) => {
      if (hasEditingFocus(event)) return;
      if (event.code === "Space" && !(event.target instanceof HTMLInputElement)
        && !(event.target instanceof HTMLTextAreaElement)) {
        spacePressedRef.current = true;
      }
    };
    const onKeyUp = (event) => {
      if (event.code === "Space") spacePressedRef.current = false;
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, []);

  const zoomBy = (factor) => {
    const view = viewRef.current;
    const cx = sizeRef.current.width / 2;
    const cy = sizeRef.current.height / 2;
    const worldX = (cx - view.x) / view.zoom;
    const worldY = (cy - view.y) / view.zoom;
    const zoom = Math.max(8, Math.min(96, view.zoom * factor));
    viewRef.current = { x: cx - worldX * zoom, y: cy - worldY * zoom, zoom };
    draw();
  };

  const fitPalette = () => {
    const map = toMap();
    if (!map.size) {
      viewRef.current = { x: sizeRef.current.width / 2 - 12, y: sizeRef.current.height / 2 - 12, zoom: 24 };
      draw();
      return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    map.forEach((tile, key) => {
      const separator = key.indexOf(",");
      const x = Number(key.slice(0, separator));
      const y = Number(key.slice(separator + 1));
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    });
    const width = maxX - minX + 1;
    const height = maxY - minY + 1;
    const zoom = Math.max(8, Math.min(64, (sizeRef.current.width - 32) / width, (sizeRef.current.height - 32) / height));
    viewRef.current = { zoom, x: (sizeRef.current.width - width * zoom) / 2 - minX * zoom, y: (sizeRef.current.height - height * zoom) / 2 - minY * zoom };
    draw();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1">
      <div className="flex h-7 shrink-0 items-center gap-1 overflow-x-auto whitespace-nowrap">
        <span className="min-w-0 flex-1 text-[9px] font-bold text-[#AAA]">Brush Palette</span>
        <button type="button" className="secondary-button h-6 min-h-6 whitespace-nowrap px-2 text-[9px]" onClick={onClear}>전체 지우기</button>
        <button type="button" className={`secondary-button h-6 min-h-6 px-2 text-[9px] ${showGrid ? "!text-[#CDEBD5]" : ""}`} onClick={() => setShowGrid((value) => !value)}>격자</button>
        <button type="button" className="secondary-button h-6 min-h-6 px-2 text-[9px]" onClick={() => zoomBy(0.8)}>-</button>
        <button type="button" className="secondary-button h-6 min-h-6 px-2 text-[9px]" onClick={() => zoomBy(1.25)}>+</button>
        <button type="button" className="secondary-button h-6 min-h-6 px-2 text-[9px]" onClick={fitPalette}>Fit</button>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden border border-[#454545] bg-[#1E1E1E]">
        <canvas
          ref={canvasRef}
          className="block h-full w-full"
          style={{ width: "100%", height: "100%", display: "block", imageRendering: "pixelated", touchAction: "none" }}
          onContextMenu={(event) => event.preventDefault()}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => {
            panRef.current = null;
            actionRef.current = null;
            ghostRef.current = [];
            forceRender((value) => value + 1);
          }}
        />
      </div>
    </div>
  );
}

function BlobGuideOverlay({ mask8 }) {
  const north = (mask8 & 1) !== 0;
  const northeast = (mask8 & 2) !== 0;
  const east = (mask8 & 4) !== 0;
  const southeast = (mask8 & 8) !== 0;
  const south = (mask8 & 16) !== 0;
  const southwest = (mask8 & 32) !== 0;
  const west = (mask8 & 64) !== 0;
  const northwest = (mask8 & 128) !== 0;
  const notch = "absolute h-[4px] w-[4px] bg-white/45";

  return (
    <span className="pointer-events-none absolute inset-0">
      {!north && <span className="absolute left-0 right-0 top-0 h-[3px] bg-white/55" />}
      {!south && <span className="absolute bottom-0 left-0 right-0 h-[3px] bg-white/55" />}
      {!west && <span className="absolute bottom-0 left-0 top-0 w-[3px] bg-white/55" />}
      {!east && <span className="absolute bottom-0 right-0 top-0 w-[3px] bg-white/55" />}
      {north && west && !northwest && <span className={`${notch} left-0 top-0`} />}
      {north && east && !northeast && <span className={`${notch} right-0 top-0`} />}
      {south && east && !southeast && <span className={`${notch} bottom-0 right-0`} />}
      {south && west && !southwest && <span className={`${notch} bottom-0 left-0`} />}
    </span>
  );
}

function CornerGuideOverlay({ cornerMask }) {
  return (
    <span className="pointer-events-none absolute inset-0 grid grid-cols-2 grid-rows-2">
      {[1, 2, 4, 8].map((bit, index) => (
        <span
          key={bit}
          className={(cornerMask & bit) !== 0 ? "bg-white/28" : "bg-transparent"}
          style={{ gridColumn: (index % 2) + 1, gridRow: Math.floor(index / 2) + 1 }}
        />
      ))}
    </span>
  );
}

const renderItemIcon = (item) => (
  item.spriteId?.name
    ? <img src={`/local/sprites/${encodeURIComponent(item.spriteId.name)}/frame/0`} alt="" className="h-6 w-6 shrink-0 object-contain [image-rendering:pixelated]" />
    : <Grid3X3 size={14} className="shrink-0 text-[#98A4B8]" />
);
const renderItemMeta = (item) => (
  <span className="mr-2 shrink-0 text-[9px] text-[#8E8E8E]">
    {Number(item.tileWidth) || 0}×{Number(item.tileHeight) || 0} · {Number(item.tile_count) || 0}타일
  </span>
);

export default function TilesetsTab({ active }) {
  const [items, setItems] = useState([]);
  const [folders, setFolders] = useState([]);
  const [selectedName, setSelectedName] = useState("");
  const [detail, setDetail] = useState(null);
  const [draft, setDraft] = useState(null);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [autoSaveStatus, setAutoSaveStatus] = useState("saved");
  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createFolderPath, setCreateFolderPath] = useState("");
  const [creating, setCreating] = useState(false);
  const [spriteItems, setSpriteItems] = useState([]);
  const [spriteSearch, setSpriteSearch] = useState("");
  const [showIndex, setShowIndex] = useState(true);
  const [animationMode, setAnimationMode] = useState(true);
  const [workspaceMode, setWorkspaceMode] = useState("basic");
  const [showAutoGuide, setShowAutoGuide] = useState(false);
  const [selectedAutoIndex, setSelectedAutoIndex] = useState(-1);
  const [selectedAutoSlot, setSelectedAutoSlot] = useState(0);
  const [selectedSheetTile, setSelectedSheetTile] = useState(0);
  const [autoTestGrid, setAutoTestGrid] = useState(() => Array(48).fill(0));
  const [autoTestOpen, setAutoTestOpen] = useState(true);
  const [brushBuilderData, setBrushBuilderData] = useState({
    grid: { cols: 8, rows: 8 },
    cells: [],
    brushes: [],
    selectedBrushId: null
  });
  const [brushSheetSelection, setBrushSheetSelection] = useState(null);
  const [brushStamp, setBrushStamp] = useState([[1]]);
  const [brushSize, setBrushSize] = useState(1);
  const [brushTool, setBrushTool] = useState("brush");
  const [brushMirror, setBrushMirror] = useState(false);
  const [brushFlip, setBrushFlip] = useState(false);
  const [brushRotate, setBrushRotate] = useState(false);
  const [libraryNameDrafts, setLibraryNameDrafts] = useState({});
  const [leftPanelWidth, setLeftPanelWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_tileset_autotile_left_width"));
      return Number.isFinite(saved) ? Math.min(720, Math.max(180, saved)) : 420;
    } catch {
      return 420;
    }
  });
  const [libraryPanelWidth, setLibraryPanelWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_tileset_autotile_library_width"));
      return Number.isFinite(saved) ? Math.min(420, Math.max(180, saved)) : 240;
    } catch {
      return 240;
    }
  });
  const [activeAnimation, setActiveAnimation] = useState(0);
  const [previewPlaying, setPreviewPlaying] = useState(true);
  const [previewFrame, setPreviewFrame] = useState(0);
  const [hoverStatus, setHoverStatus] = useState("");
  const [canvasSize, setCanvasSize] = useState({ width: 800, height: 600 });
  const [view, setView] = useState({ x: 20, y: 20, zoom: 1 });
  const [spriteImage, setSpriteImage] = useState(null);
  const [explorerWidth, setExplorerWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_tileset_explorer_width"));
      return Number.isFinite(saved) ? Math.min(480, Math.max(180, saved)) : 260;
    } catch {
      return 260;
    }
  });

  const explorerRef = useRef(null);
  const canvasWrapperRef = useRef(null);
  const canvasRef = useRef(null);
  const previewRef = useRef(null);
  const canvasObserverRef = useRef(null);
  const canvasSizeRef = useRef({ width: 800, height: 600 });
  const drawCanvasRef = useRef(null);
  const wheelCleanupRef = useRef(null);
  const brushSheetDragRef = useRef(null);
  const spriteImageRef = useRef(null);
  const spriteImageNameRef = useRef("");
  const detailRequestRef = useRef(0);
  const selectedNameRef = useRef("");
  const draftRef = useRef(null);
  const lastSavedSnapshotRef = useRef(new Map());
  const debounceTimerRef = useRef(null);
  const brushDebounceTimerRef = useRef(null);
  const loadedBrushName = useRef("");
  const brushSavedSnapshotRef = useRef(new Map());
  const brushBuilderRef = useRef({
    grid: { cols: 8, rows: 8 },
    cells: [],
    brushes: [],
    selectedBrushId: null
  });
  const savingNamesRef = useRef(new Set());
  const activeSavePromisesRef = useRef(new Map());
  const deletingNamesRef = useRef(new Set());
  const noticeTimerRef = useRef(null);
  const cancelingLibraryNameRef = useRef(new Set());
  const panRef = useRef(null);
  const spacePressedRef = useRef(false);
  const [spacePressed, setSpacePressed] = useState(false);
  const brushUndoRef = useRef([]);
  const brushRedoRef = useRef([]);

  const showNotice = useCallback((message) => {
    window.clearTimeout(noticeTimerRef.current);
    setNotice(message);
    noticeTimerRef.current = window.setTimeout(() => setNotice(""), 3000);
  }, []);

  const listVersion = useRef(0);
  const reload = useCallback(async (options = {}) => {
    const version = ++listVersion.current;
    if (!options.silent) setLoading(true);
    setLoadError("");
    try {
      const data = await explorerRequest("/local/tilesets");
      if (version !== listVersion.current) return;
      const nextItems = resourceItems(data.items);
      setItems(nextItems);
      setFolders(Array.isArray(data.folders) ? data.folders : []);
      setSelectedName((current) => nextItems.some((item) => item.name === current) ? current : "");
    } catch (error) {
      if (version !== listVersion.current) return;
      setLoadError(error instanceof Error ? error.message : "타일셋 목록을 불러오지 못했습니다.");
    } finally {
      if (version === listVersion.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) void reload();
  }, [active, reload]);

  const agentRevision = useAgentResource("tilesets", selectedName, reload,
    () => autoSaveStatus !== "saved", showNotice);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        let offset = 0;
        const collected = [];
        while (true) {
          const response = await fetch(`/local/sprites?offset=${offset}&limit=120`, { cache: "no-store" });
          const data = await response.json();
          if (!response.ok) break;
          collected.push(...resourceItems(data.items));
          if (!data.hasMore) break;
          offset += 120;
        }
        if (!cancelled) setSpriteItems(collected);
      } catch {
        if (!cancelled) setSpriteItems([]);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    loadedBrushName.current = "";
    window.clearTimeout(brushDebounceTimerRef.current);
    brushUndoRef.current = [];
    brushRedoRef.current = [];
    if (!selectedName) {
      detailRequestRef.current++;
      setDetailLoading(false);
      window.clearTimeout(debounceTimerRef.current);
      selectedNameRef.current = "";
      draftRef.current = null;
      setDetail(null);
      setDraft(null);
      setAutoSaveStatus("saved");
      return;
    }
    selectedNameRef.current = selectedName;
    window.clearTimeout(debounceTimerRef.current);
    setDetailLoading(true);
    draftRef.current = null;
    setDraft(null);
    const request = ++detailRequestRef.current;
    fetch(`/local/tilesets/${encodeURIComponent(selectedName)}?v=${Date.now()}`, { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "타일셋 정보를 불러오지 못했습니다.");
        if (request !== detailRequestRef.current) return;
        const nextDraft = normalizeDraft(data);
        draftRef.current = nextDraft;
        setDetail(data);
        setDraft(nextDraft);
        const nextBrushBuilder = data.brushBuilder && typeof data.brushBuilder === "object"
          ? data.brushBuilder
          : { grid: { cols: 8, rows: 8 }, cells: [], brushes: [], selectedBrushId: null };
        const normalizedBrushBuilder = {
          grid: {
            cols: Math.max(1, Number(nextBrushBuilder.grid?.cols) || 8),
            rows: Math.max(1, Number(nextBrushBuilder.grid?.rows) || 8)
          },
          cells: Array.isArray(nextBrushBuilder.cells)
            ? nextBrushBuilder.cells
                .filter((cell) => cell && Number.isSafeInteger(Number(cell.x)) && Number.isSafeInteger(Number(cell.y)))
                .map((cell) => ({ x: Number(cell.x), y: Number(cell.y), tile: Number(cell.tile ?? cell.index) >>> 0 }))
                .filter((cell) => cell.tile !== 0)
            : [],
          brushes: Array.isArray(nextBrushBuilder.brushes) ? clone(nextBrushBuilder.brushes) : [],
          selectedBrushId: typeof nextBrushBuilder.selectedBrushId === "string"
            ? nextBrushBuilder.selectedBrushId
            : null
        };
        loadedBrushName.current = selectedName;
        brushBuilderRef.current = normalizedBrushBuilder;
        setBrushBuilderData(normalizedBrushBuilder);
        brushSavedSnapshotRef.current.set(selectedName, JSON.stringify(normalizedBrushBuilder));
        setActiveAnimation(0);
        setPreviewFrame(0);
        lastSavedSnapshotRef.current.set(selectedName, draftSignature(nextDraft));
        setAutoSaveStatus("saved");
      })
      .catch((error) => {
        if (request === detailRequestRef.current) {
          window.clearTimeout(debounceTimerRef.current);
          draftRef.current = null;
          setDetail(null);
          setDraft(null);
          showNotice(error instanceof Error ? error.message : "타일셋 정보를 불러오지 못했습니다.");
        }
      })
      .finally(() => {
        if (request === detailRequestRef.current) setDetailLoading(false);
      });
  }, [selectedName, showNotice, agentRevision]);

  const saveNow = useCallback((name = selectedNameRef.current, snapshotOverride = null, keepalive = false) => {
    if (!name || deletingNamesRef.current.has(name)) return Promise.resolve(false);
    const snapshot = snapshotOverride || (draftRef.current ? draftSignature(draftRef.current) : "");
    if (!snapshot) return Promise.resolve(false);
    if (lastSavedSnapshotRef.current.get(name) === snapshot) {
      if (selectedNameRef.current === name) setAutoSaveStatus("saved");
      return Promise.resolve(true);
    }
    if (activeSavePromisesRef.current.has(name)) {
      if (selectedNameRef.current === name) setAutoSaveStatus("saving");
      return activeSavePromisesRef.current.get(name);
    }
    if (selectedNameRef.current === name) setAutoSaveStatus("saving");
    savingNamesRef.current.add(name);
    const currentDraft = JSON.parse(snapshot);
    const animations = Array.isArray(currentDraft.animations) ? currentDraft.animations : [];
    const firstFrames = Array.isArray(animations[0]?.frames)
      ? animations[0].frames
      : (Array.isArray(currentDraft.tileAnimationFrames) ? currentDraft.tileAnimationFrames : []);
    const payload = {
      spriteId: currentDraft.spriteId,
      tileWidth: currentDraft.tileWidth,
      tileHeight: currentDraft.tileHeight,
      tilexoff: currentDraft.tilexoff,
      tileyoff: currentDraft.tileyoff,
      tilehsep: currentDraft.tilehsep,
      tilevsep: currentDraft.tilevsep,
      out_columns: currentDraft.outColumns,
      tilehborder: currentDraft.tilehborder,
      tilevborder: currentDraft.tilevborder,
      spriteNoExport: currentDraft.spriteNoExport,
      tileAnimationFrames: firstFrames,
      tileAnimationSpeed: currentDraft.tileAnimationSpeed,
      tileAnimation: currentDraft.tileAnimation && typeof currentDraft.tileAnimation === "object"
        ? {
            ...currentDraft.tileAnimation,
            animations: animations.map((animation) => ({
              name: animation.name,
              frames: Array.isArray(animation.frames) ? animation.frames : []
            }))
          }
        : {
            animations: animations.map((animation) => ({
              name: animation.name,
              frames: Array.isArray(animation.frames) ? animation.frames : []
            }))
          },
      autoTileSets: Array.isArray(currentDraft.autoTileSets) ? currentDraft.autoTileSets : [],
      autoTileMeta: currentDraft.autoTileMeta && typeof currentDraft.autoTileMeta === "object"
        ? currentDraft.autoTileMeta
        : {}
    };
    const promise = (async () => {
      try {
        const response = await fetch(`/local/tilesets/${encodeURIComponent(name)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          ...(keepalive ? { keepalive: true } : {})
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "타일셋을 저장하지 못했습니다.");
        lastSavedSnapshotRef.current.set(name, snapshot);
        if (selectedNameRef.current === name) {
          const latestSnapshot = draftRef.current ? draftSignature(draftRef.current) : "";
          const brushClean = loadedBrushName.current !== name ||
            brushSavedSnapshotRef.current.get(name) === JSON.stringify(brushBuilderRef.current);
          if (latestSnapshot === snapshot && brushClean && !brushWrites.current.has(name)) setAutoSaveStatus("saved");
          else setAutoSaveStatus("dirty");
          setDetail((current) => current ? { ...current, ...payload } : current);
          setItems((current) => current.map((item) => item.name === name
            ? { ...item, ...data.path }
            : item));
        }
        return true;
      } catch (error) {
        if (selectedNameRef.current === name) setAutoSaveStatus("error");
        showNotice(error instanceof Error ? error.message : "타일셋을 저장하지 못했습니다.");
        return false;
      } finally {
        savingNamesRef.current.delete(name);
        activeSavePromisesRef.current.delete(name);
      }
    })();
    activeSavePromisesRef.current.set(name, promise);
    return promise;
  }, [showNotice]);

  const brushWrites = useRef(new Map());
  const saveBrushBuilderNow = useCallback(async (name = selectedNameRef.current, keepalive = false) => {
    if (!name || deletingNamesRef.current.has(name)) return Promise.resolve(false);
    while (brushWrites.current.has(name)) {
      if (!await brushWrites.current.get(name)) return false;
    }
    if (selectedNameRef.current !== name) return false;
    if (loadedBrushName.current !== name || !draftRef.current) return true;
    const snapshot = JSON.stringify(brushBuilderRef.current);
    if (brushSavedSnapshotRef.current.get(name) === snapshot) return true;
    window.clearTimeout(brushDebounceTimerRef.current);
    setAutoSaveStatus("saving");
    const pending = fetch(`/local/tilesets/${encodeURIComponent(name)}/brushes`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: snapshot,
      ...(keepalive ? { keepalive: true } : {})
    }).then(async (response) => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "브러시 팔레트를 저장하지 못했습니다.");
      brushSavedSnapshotRef.current.set(name, snapshot);
      if (selectedNameRef.current === name && !savingNamesRef.current.has(name)) {
        const clean = JSON.stringify(brushBuilderRef.current) === snapshot &&
          draftRef.current && lastSavedSnapshotRef.current.get(name) === draftSignature(draftRef.current);
        setAutoSaveStatus(clean ? "saved" : "dirty");
      }
      return true;
    }).catch((error) => {
      if (selectedNameRef.current === name) setAutoSaveStatus("error");
      showNotice(error instanceof Error ? error.message : "브러시 팔레트를 저장하지 못했습니다.");
      return false;
    }).finally(() => brushWrites.current.delete(name));
    brushWrites.current.set(name, pending);
    return pending;
  }, [showNotice]);

  const updateBrushBuilder = useCallback((updater) => {
    setBrushBuilderData((current) => {
      const next = typeof updater === "function" ? updater(clone(current)) : clone(updater);
      brushBuilderRef.current = next;
      return next;
    });
  }, []);

  const updateBrushBuilderCells = useCallback((cells) => {
    updateBrushBuilder((current) => ({
      ...current,
      cells: cells
        .filter((cell) => cell && Number.isSafeInteger(Number(cell.x)) && Number.isSafeInteger(Number(cell.y)) && Number(cell.tile) !== 0)
        .map((cell) => ({ x: Number(cell.x), y: Number(cell.y), tile: Number(cell.tile) >>> 0 }))
    }));
  }, [updateBrushBuilder]);

  const commitBrushHistory = useCallback((before, after) => {
    const beforeCells = Array.isArray(before) ? before : (Array.isArray(before?.cells) ? before.cells : []);
    const afterCells = Array.isArray(after) ? after : (Array.isArray(after?.cells) ? after.cells : []);
    if (JSON.stringify(beforeCells) === JSON.stringify(afterCells)) return;
    brushUndoRef.current.push(clone(beforeCells));
    if (brushUndoRef.current.length > 100) brushUndoRef.current.shift();
    brushRedoRef.current = [];
  }, []);

  const undoBrushBuilder = useCallback(() => {
    const beforeCells = clone(Array.isArray(brushBuilderRef.current?.cells) ? brushBuilderRef.current.cells : []);
    const previous = brushUndoRef.current.pop();
    if (!previous) return;
    brushRedoRef.current.push(beforeCells);
    if (Array.isArray(previous)) updateBrushBuilderCells(previous);
    else updateBrushBuilder(previous);
  }, [updateBrushBuilder, updateBrushBuilderCells]);

  const redoBrushBuilder = useCallback(() => {
    const beforeCells = clone(Array.isArray(brushBuilderRef.current?.cells) ? brushBuilderRef.current.cells : []);
    const next = brushRedoRef.current.pop();
    if (!next) return;
    brushUndoRef.current.push(beforeCells);
    if (Array.isArray(next)) updateBrushBuilderCells(next);
    else updateBrushBuilder(next);
  }, [updateBrushBuilder, updateBrushBuilderCells]);

  useEffect(() => {
    if (!selectedName || !active || selectedName !== loadedBrushName.current) return;
    const snapshot = JSON.stringify(brushBuilderData);
    if (snapshot === brushSavedSnapshotRef.current.get(selectedName)) return;
    window.clearTimeout(brushDebounceTimerRef.current);
    setAutoSaveStatus("dirty");
    brushDebounceTimerRef.current = window.setTimeout(() => {
      void saveBrushBuilderNow(selectedName);
    }, 700);
    return () => window.clearTimeout(brushDebounceTimerRef.current);
  }, [brushBuilderData, selectedName, active, saveBrushBuilderNow]);

  useEffect(() => {
    // Selection effects run before this effect. During a switch the rendered
    // draft may still belong to the previous item until the next render.
    if (!selectedName || !draft || !draftRef.current) return;
    draftRef.current = draft;
    if (!active) {
      window.clearTimeout(debounceTimerRef.current);
      return;
    }
    const snapshot = draftSignature(draft);
    const savedSnapshot = lastSavedSnapshotRef.current.get(selectedName) || "";
    window.clearTimeout(debounceTimerRef.current);
    if (snapshot === savedSnapshot) {
      if (!savingNamesRef.current.has(selectedName)) setAutoSaveStatus("saved");
      return;
    }
    setAutoSaveStatus("dirty");
    debounceTimerRef.current = window.setTimeout(() => {
      const latestSnapshot = draftRef.current ? draftSignature(draftRef.current) : "";
      if (selectedNameRef.current === selectedName && latestSnapshot && latestSnapshot !== lastSavedSnapshotRef.current.get(selectedName)) {
        void saveNow(selectedName, latestSnapshot);
      }
    }, 700);
  }, [draft, selectedName, active, saveNow]);

  const flushCurrent = useCallback(() => {
    const name = selectedNameRef.current;
    const snapshot = draftRef.current ? draftSignature(draftRef.current) : "";
    if (!name || deletingNamesRef.current.has(name)) return;
    window.clearTimeout(debounceTimerRef.current);
    window.clearTimeout(brushDebounceTimerRef.current);
    if (snapshot && snapshot !== lastSavedSnapshotRef.current.get(name)) {
      void saveNow(name, snapshot, true);
    }
    void saveBrushBuilderNow(name, true);
  }, [saveNow, saveBrushBuilderNow]);

  useEffect(() => {
    if (!active) flushCurrent();
  }, [active, flushCurrent]);

  useEffect(() => () => {
    detailRequestRef.current++;
    listVersion.current++;
    window.clearTimeout(noticeTimerRef.current);
    window.clearTimeout(debounceTimerRef.current);
    window.clearTimeout(brushDebounceTimerRef.current);
  }, []);

  useEffect(() => {
    const handleBeforeUnload = (event) => {
      const name = selectedNameRef.current;
      if (!name || deletingNamesRef.current.has(name)) return;
      const snapshot = draftRef.current ? draftSignature(draftRef.current) : "";
      const tilesetDirty = Boolean(snapshot && snapshot !== lastSavedSnapshotRef.current.get(name));
      const brushPayload = brushBuilderRef.current ? JSON.stringify(brushBuilderRef.current) : "";
      const brushDirty = Boolean(
        loadedBrushName.current === name &&
        brushPayload &&
        brushPayload !== brushSavedSnapshotRef.current.get(name)
      );
      if (!tilesetDirty && !brushDirty && !savingNamesRef.current.has(name) && !brushWrites.current.has(name)) return;
      if (savingNamesRef.current.has(name) || brushWrites.current.has(name) ||
          new Blob([snapshot]).size + new Blob([brushPayload]).size > 60_000) {
        event.preventDefault();
        return;
      }
      flushCurrent();
    };
    const flushBeforeUnload = () => flushCurrent();
    window.addEventListener("beforeunload", handleBeforeUnload);
    window.addEventListener("pagehide", flushBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      window.removeEventListener("pagehide", flushBeforeUnload);
    };
  }, [flushCurrent]);

  useTabEffect(() => {
    const onKeyDown = (event) => {
      if (hasEditingFocus(event)) return;
      const target = event.target;
      const isEditable = target instanceof HTMLInputElement
        || target instanceof HTMLTextAreaElement
        || target instanceof HTMLSelectElement
        || target?.isContentEditable;
      if (active && !isEditable && event.key.toLowerCase() === "g" && !event.repeat) {
        event.preventDefault();
        setShowAutoGuide((value) => !value);
      }
      if (active && workspaceMode === "brush" && !isEditable) {
        const key = event.key.toLowerCase();
        if ((event.ctrlKey || event.metaKey) && key === "z") {
          event.preventDefault();
          if (event.shiftKey) redoBrushBuilder();
          else undoBrushBuilder();
          return;
        }
        if ((event.ctrlKey || event.metaKey) && key === "y") {
          event.preventDefault();
          redoBrushBuilder();
          return;
        }
        const toolKeys = { b: "brush", e: "eraser", f: "fill", l: "line", r: "rectangle", s: "select", i: "picker", a: "autotile" };
        if (!event.ctrlKey && !event.metaKey && !event.altKey && toolKeys[key]) {
          event.preventDefault();
          setBrushTool(toolKeys[key]);
        } else if (!event.ctrlKey && !event.metaKey && !event.altKey && key === "x") {
          event.preventDefault();
          setBrushMirror((value) => !value);
        } else if (!event.ctrlKey && !event.metaKey && !event.altKey && key === "y") {
          event.preventDefault();
          setBrushFlip((value) => !value);
        } else if (!event.ctrlKey && !event.metaKey && !event.altKey && key === "z") {
          event.preventDefault();
          setBrushRotate((value) => !value);
        }
      }
      if (active && !isEditable && event.code === "Space" && !event.repeat) {
        spacePressedRef.current = true;
        setSpacePressed(true);
      }
      if (active && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        window.clearTimeout(debounceTimerRef.current);
        window.clearTimeout(brushDebounceTimerRef.current);
        void saveNow(selectedNameRef.current);
        void saveBrushBuilderNow(selectedNameRef.current);
      }
    };
    const onKeyUp = (event) => {
      if (event.code === "Space") {
        spacePressedRef.current = false;
        setSpacePressed(false);
      }
    };
    const onBlur = () => {
      spacePressedRef.current = false;
      setSpacePressed(false);
      panRef.current = null;
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [active, saveNow, saveBrushBuilderNow, workspaceMode, undoBrushBuilder, redoBrushBuilder]);

  useWorkspaceSave(async () => {
    const name = selectedNameRef.current;
    if (!name || !draftRef.current) return true;
    window.clearTimeout(debounceTimerRef.current);
    const writing = activeSavePromisesRef.current.get(name);
    if (writing && !await writing) return false;
    while (draftRef.current && name === selectedNameRef.current) {
      const snapshot = draftSignature(draftRef.current);
      if (lastSavedSnapshotRef.current.get(name) === snapshot) break;
      if (!await saveNow(name, snapshot)) return false;
    }
    while (name === selectedNameRef.current && loadedBrushName.current === name) {
      const snapshot = brushBuilderRef.current;
      if (!await saveBrushBuilderNow(name)) return false;
      if (snapshot === brushBuilderRef.current) break;
    }
    return name === selectedNameRef.current;
  }, draft ? autoSaveStatus : "idle");

  const switchToTileset = useCallback(async (nextName) => {
    if (!nextName || nextName === selectedNameRef.current) return;
    const previousName = selectedNameRef.current;
    window.clearTimeout(debounceTimerRef.current);
    if (previousName) {
      const previousSnapshot = draftRef.current ? draftSignature(draftRef.current) : "";
      const savedSnapshot = lastSavedSnapshotRef.current.get(previousName) || "";
      if (previousSnapshot && previousSnapshot !== savedSnapshot) {
        if (!await saveNow(previousName, previousSnapshot)) return;
      }
      if (!await saveBrushBuilderNow(previousName)) return;
    }
    selectedNameRef.current = nextName;
    setSelectedName(nextName);
  }, [saveNow, saveBrushBuilderNow]);

  const changeExplorerWidth = useCallback((width) => {
    setExplorerWidth(width);
    try {
      localStorage.setItem("gm_tileset_explorer_width", String(width));
    } catch {}
  }, []);

  const savePanelWidth = useCallback((kind, width) => {
    try {
      localStorage.setItem(
        kind === "left" ? "gm_tileset_autotile_left_width" : "gm_tileset_autotile_library_width",
        String(width)
      );
    } catch {}
  }, []);

  const finishPanelResize = useRef(null);
  useTabEffect(() => () => finishPanelResize.current?.(), []);

  const beginPanelResize = useCallback((kind, event) => {
    if (workspaceMode !== "autotile" && workspaceMode !== "brush") return;
    event.preventDefault();
    const row = event.currentTarget.parentElement;
    const startX = event.clientX;
    const startLeft = leftPanelWidth;
    const startRight = libraryPanelWidth;
    const previousUserSelect = document.body.style.userSelect;
    const previousCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";

    const onMove = (moveEvent) => {
      if (!row) return;
      const rect = row.getBoundingClientRect();
      if (kind === "left") {
        const maxLeft = Math.min(rect.width * 0.6, rect.width - startRight - 240 - 16);
        const next = Math.round(Math.max(180, Math.min(maxLeft, startLeft + moveEvent.clientX - startX)));
        setLeftPanelWidth(next);
      } else {
        const maxRight = Math.min(420, rect.width - startLeft - 240 - 16);
        const next = Math.round(Math.max(180, Math.min(maxRight, startRight - (moveEvent.clientX - startX))));
        setLibraryPanelWidth(next);
      }
    };

    const onUp = () => {
      finishPanelResize.current = null;
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.userSelect = previousUserSelect;
      document.body.style.cursor = previousCursor;
      const rowWidth = row?.getBoundingClientRect().width || 0;
      if (kind === "left") {
        setLeftPanelWidth((width) => {
          const next = Math.round(Math.max(180, Math.min(rowWidth ? rowWidth * 0.6 : 720, width)));
          savePanelWidth("left", next);
          return next;
        });
      } else {
        setLibraryPanelWidth((width) => {
          const next = Math.round(Math.max(180, Math.min(420, width)));
          savePanelWidth("right", next);
          return next;
        });
      }
    };

    finishPanelResize.current = onUp;
    window.addEventListener("pointercancel", onUp, { once: true });
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
  }, [workspaceMode, leftPanelWidth, libraryPanelWidth, savePanelWidth]);

  const resetPanelWidth = useCallback((kind) => {
    if (kind === "left") {
      setLeftPanelWidth(420);
      savePanelWidth("left", 420);
    } else {
      setLibraryPanelWidth(240);
      savePanelWidth("right", 240);
    }
  }, [savePanelWidth]);

  const createTileSet = useCallback(async (event) => {
    event.preventDefault();
    if (!createName) return;
    setCreating(true);
    try {
      const data = await explorerRequest("/local/tilesets", {
        name: createName,
        folderPath: createFolderPath,
        spriteId: null
      });
      await reload({ silent: true });
      explorerRef.current?.expandFolderPath(createFolderPath);
      setCreateOpen(false);
      setSelectedName(createName);
      showNotice(data.path ? `${createName} 타일셋을 만들었습니다.` : "타일셋을 만들었습니다.");
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "타일셋을 만들지 못했습니다.");
    } finally {
      setCreating(false);
    }
  }, [createName, createFolderPath, reload, showNotice]);

  const createFolder = useCallback((name, parentFolderPath) =>
    createExplorerFolder(name, parentFolderPath), []);
  const deleteFolder = useCallback((folderPath, deleteContainedResources) =>
    deleteExplorerFolder("tileset", folderPath, deleteContainedResources), []);
  const moveTileset = useCallback((item, targetFolderPath) =>
    moveExplorerResource({ ...item, itemType: "tileset" }, targetFolderPath), []);

  const duplicateTileSet = useCallback(async (item, newName) => {
    const data = await explorerRequest("/local/tilesets/duplicate", {
      sourceName: item.name,
      newName
    });
    await reload({ silent: true });
    selectedNameRef.current = data.name;
    setSelectedName(data.name);
    showNotice(`"${data.name}" 타일셋을 복제했습니다.`);
  }, [reload, showNotice]);

  const deleteTileSet = useCallback(async (item) => {
    const name = item.name;
    deletingNamesRef.current.add(name);
    try {
      const response = await fetch(`/local/tilesets/${encodeURIComponent(name)}`, { method: "DELETE" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "타일셋을 삭제하지 못했습니다.");
      lastSavedSnapshotRef.current.delete(name);
      brushSavedSnapshotRef.current.delete(name);
      await reload({ silent: true });
      if (selectedNameRef.current === name) setSelectedName("");
      showNotice(`${name} 타일셋을 삭제했습니다.`);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "타일셋을 삭제하지 못했습니다.");
    } finally {
      deletingNamesRef.current.delete(name);
    }
  }, [reload, showNotice]);

  const updateDraft = useCallback((updater) => {
    setDraft((current) => {
      if (!current) return current;
      const next = typeof updater === "function" ? updater(clone(current)) : updater;
      draftRef.current = next;
      return next;
    });
  }, []);

  const assignAutoTileSlot = useCallback((slotIndex, tileIndex) => {
    updateDraft((current) => {
      const autoTileSets = Array.isArray(current.autoTileSets) ? clone(current.autoTileSets) : [];
      const autoTile = autoTileSets[selectedAutoIndex];
      if (!autoTile) return current;
      const result = assignAutoTileSlotState(
        autoTile,
        current.autoTileMeta && typeof current.autoTileMeta === "object" ? current.autoTileMeta : {},
        slotIndex,
        tileIndex
      );
      autoTileSets[selectedAutoIndex] = result.autoTile;
      current.autoTileSets = autoTileSets;
      current.autoTileMeta = result.autoTileMeta;
      setSelectedAutoSlot(result.nextSlot);
      return current;
    });
  }, [selectedAutoIndex, updateDraft]);

  const updateNumber = useCallback((field, minimum, value) => {
    const number = Number(value);
    if (!Number.isFinite(number)) return;
    updateDraft((current) => ({ ...current, [field]: Math.max(minimum, Math.round(number)) }));
  }, [updateDraft]);

  const spriteWidth = finiteNumber(detail?.spriteWidth, 0);
  const spriteHeight = finiteNumber(detail?.spriteHeight, 0);
  const grid = useMemo(
    () => tileGrid(draft, spriteWidth, spriteHeight),
    [draft, spriteWidth, spriteHeight]
  );

  const resolvedAutoTestGrid = useMemo(() => {
    const autoTile = draft?.autoTileSets?.[selectedAutoIndex];
    if (!autoTile || !Array.isArray(autoTile.tiles)) return Array(48).fill(0);
    const tiles = autoTile.tiles;
    const representative = tiles.find((value) => Number.isInteger(value) && value > 0) || 0;
    const normalized = autoTestGrid.map((value) => value > 0 ? representative : 0);
    if (tiles.length === 16) {
      const paintedPositions = normalized.flatMap((value, index) =>
        value > 0 ? [{ col: index % 8, row: Math.floor(index / 8) }] : []
      );
      return applyAutoTile16(
        { width: 8, height: 6, data: normalized },
        paintedPositions,
        autoTile
      ).data;
    }
    if (tiles.length === 47) {
      return normalized.map((value, index) => {
        if (value === 0) return 0;
        const col = index % 8;
        const row = Math.floor(index / 8);
        const slotIndex = resolveAutoTile47(
          col,
          row,
          8,
          6,
          normalized,
          tiles,
          autoTile.closed_edge === true
        );
        return tiles[slotIndex] || 0;
      });
    }
    return Array(48).fill(0);
  }, [draft, selectedAutoIndex, autoTestGrid]);

  useEffect(() => {
    const spriteName = draft?.spriteId?.name || "";
    if (!spriteName) {
      spriteImageRef.current = null;
      spriteImageNameRef.current = "";
      setSpriteImage(null);
      return;
    }
    if (spriteImageNameRef.current === spriteName && spriteImageRef.current) return;
    spriteImageNameRef.current = spriteName;
    spriteImageRef.current = null;
    setSpriteImage(null);
    const image = new Image();
    image.decoding = "async";
    image.onload = () => {
      spriteImageRef.current = image;
      setSpriteImage(image);
      setCanvasSize((current) => ({ ...current }));
    };
    image.onerror = () => {
      spriteImageRef.current = null;
      setSpriteImage(null);
    };
    image.src = `/local/sprites/${encodeURIComponent(spriteName)}/frame/0?v=${detail?.mtime || Date.now()}`;
  }, [draft?.spriteId?.name, detail?.mtime]);

  const worldToScreen = useCallback((x, y) => ({
    x: x * view.zoom + view.x,
    y: y * view.zoom + view.y
  }), [view]);

  const screenToWorld = useCallback((clientX, clientY) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: (clientX - rect.left - view.x) / view.zoom,
      y: (clientY - rect.top - view.y) / view.zoom
    };
  }, [view]);

  const fitView = useCallback(() => {
    const currentSize = canvasSizeRef.current;
    if (!spriteWidth || !spriteHeight) {
      setView({ x: currentSize.width / 2, y: currentSize.height / 2, zoom: 1 });
      return;
    }
    const zoom = Math.max(0.05, Math.min(
      (currentSize.width - 48) / spriteWidth,
      (currentSize.height - 48) / spriteHeight,
      8
    ));
    setView({
      x: (currentSize.width - spriteWidth * zoom) / 2,
      y: (currentSize.height - spriteHeight * zoom) / 2,
      zoom
    });
  }, [spriteWidth, spriteHeight]);

  const resetView = useCallback(() => {
    setView({ x: 20, y: 20, zoom: 1 });
  }, []);

  const setCanvasRef = useCallback((canvas) => {
    if (wheelCleanupRef.current) {
      wheelCleanupRef.current();
      wheelCleanupRef.current = null;
    }
    canvasRef.current = canvas;
  }, []);

  useTabEffect(() => {
    const wrapper = canvasWrapperRef.current;
    const canvas = canvasRef.current;
    if (!wrapper || !canvas) return;

    let frameId = 0;
    const updateSize = () => {
      const rect = wrapper.getBoundingClientRect();
      const cssW = Math.max(1, Math.round(rect.width));
      const cssH = Math.max(1, Math.round(rect.height));
      canvasSizeRef.current = { width: cssW, height: cssH };
      if (frameId) cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(() => {
        frameId = 0;
        drawCanvasRef.current?.();
      });
    };

    updateSize();
    const observer = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(updateSize)
      : null;
    observer?.observe(wrapper);
    canvasObserverRef.current = observer;
    return () => {
      observer?.disconnect();
      if (canvasObserverRef.current === observer) canvasObserverRef.current = null;
    };
  }, [workspaceMode, selectedName, draft?.spriteId?.name]);

  useTabEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (event) => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      setView((current) => {
        const factor = event.deltaY > 0 ? 0.9 : 1.1;
        const nextZoom = Math.max(0.05, Math.min(16, current.zoom * factor));
        const worldX = (px - current.x) / current.zoom;
        const worldY = (py - current.y) / current.zoom;
        return {
          x: px - worldX * nextZoom,
          y: py - worldY * nextZoom,
          zoom: nextZoom
        };
      });
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    wheelCleanupRef.current = () => canvas.removeEventListener("wheel", onWheel);
    return () => {
      canvas.removeEventListener("wheel", onWheel);
      wheelCleanupRef.current = null;
    };
  }, [workspaceMode, selectedName]);

  useTabEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const draw = () => {
      const cssSize = canvasSizeRef.current;
      const cssWidth = Math.max(1, cssSize.width);
      const cssHeight = Math.max(1, cssSize.height);
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      const targetW = Math.max(1, Math.round(cssWidth * dpr));
      const targetH = Math.max(1, Math.round(cssHeight * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = "#202020";
      ctx.fillRect(0, 0, cssWidth, cssHeight);

    for (let y = 0; y < cssHeight; y += 16) {
      for (let x = 0; x < cssWidth; x += 16) {
        if ((Math.floor(x / 16) + Math.floor(y / 16)) % 2 === 0) {
          ctx.fillStyle = "#252525";
          ctx.fillRect(x, y, 16, 16);
        }
      }
    }

    if (!draft || !detail?.spriteId?.name) return;
    const image = spriteImageRef.current;
    if (image) {
      const topLeft = worldToScreen(0, 0);
      ctx.drawImage(
        image,
        topLeft.x,
        topLeft.y,
        Math.max(1, spriteWidth * view.zoom),
        Math.max(1, spriteHeight * view.zoom)
      );
    } else {
      const topLeft = worldToScreen(0, 0);
      ctx.fillStyle = "#3A2E2E";
      ctx.fillRect(topLeft.x, topLeft.y, Math.max(1, spriteWidth * view.zoom), Math.max(1, spriteHeight * view.zoom));
      ctx.strokeStyle = "#A85B5B";
      ctx.strokeRect(topLeft.x + 0.5, topLeft.y + 0.5,
        Math.max(1, spriteWidth * view.zoom) - 1,
        Math.max(1, spriteHeight * view.zoom) - 1);
    }

    ctx.fillStyle = "rgba(0,0,0,.12)";
    if (grid.tilexoff > 0) {
      const left = worldToScreen(0, 0);
      ctx.fillRect(left.x, left.y, grid.tilexoff * view.zoom, spriteHeight * view.zoom);
    }
    if (grid.tileyoff > 0) {
      const top = worldToScreen(0, 0);
      ctx.fillRect(top.x, top.y, spriteWidth * view.zoom, grid.tileyoff * view.zoom);
    }

    const animationFrames = draft.animations?.[activeAnimation]?.frames
      ?? draft.tileAnimationFrames
      ?? [];
    const highlighted = new Set(animationFrames.map(frameIndex).filter((value) => value != null));

    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(220,220,220,.75)";
    for (let row = 0; row < grid.rows; row += 1) {
      for (let column = 0; column < grid.cols; column += 1) {
        const sx = grid.tilexoff + column * (grid.tileWidth + grid.tilehsep);
        const sy = grid.tileyoff + row * (grid.tileHeight + grid.tilevsep);
        const screen = worldToScreen(sx, sy);
        const width = grid.tileWidth * view.zoom;
        const height = grid.tileHeight * view.zoom;
        ctx.strokeRect(Math.round(screen.x) + 0.5, Math.round(screen.y) + 0.5,
          Math.max(1, width), Math.max(1, height));

        const tileIndex = tileCellToIndex(column, row, grid.sheetCols);
        if (highlighted.has(tileIndex) && animationMode) {
          ctx.strokeStyle = "#60D394";
          ctx.lineWidth = 2;
          ctx.strokeRect(Math.round(screen.x) + 1, Math.round(screen.y) + 1,
            Math.max(1, width - 2), Math.max(1, height - 2));
          ctx.lineWidth = 1;
          ctx.strokeStyle = "rgba(220,220,220,.75)";
        }
        if (showIndex && view.zoom >= 0.55) {
          ctx.font = `${view.zoom >= 1 ? 10 : 8}px sans-serif`;
          ctx.fillStyle = "rgba(12,12,12,.72)";
          const label = `#${tileIndex}`;
          const textWidth = ctx.measureText(label).width;
          ctx.fillRect(screen.x + 3, screen.y + 3, textWidth + 6, 14);
          ctx.fillStyle = "#F2F2F2";
          ctx.fillText(label, screen.x + 6, screen.y + 14);
        }
      }
    }
    if (workspaceMode === "brush" && brushSheetSelection) {
      const sx = grid.tilexoff + brushSheetSelection.startCol * (grid.tileWidth + grid.tilehsep);
      const sy = grid.tileyoff + brushSheetSelection.startRow * (grid.tileHeight + grid.tilevsep);
      const endCol = brushSheetSelection.endCol;
      const endRow = brushSheetSelection.endRow;
      const width = (endCol - brushSheetSelection.startCol + 1) * grid.tileWidth +
        Math.max(0, endCol - brushSheetSelection.startCol) * grid.tilehsep;
      const height = (endRow - brushSheetSelection.startRow + 1) * grid.tileHeight +
        Math.max(0, endRow - brushSheetSelection.startRow) * grid.tilevsep;
      const screen = worldToScreen(sx, sy);
      ctx.fillStyle = "rgba(101,214,160,.12)";
      ctx.fillRect(screen.x, screen.y, width * view.zoom, height * view.zoom);
      ctx.strokeStyle = "#65D6A0";
      ctx.lineWidth = 2;
      ctx.strokeRect(screen.x + 1, screen.y + 1,
        Math.max(1, width * view.zoom - 2), Math.max(1, height * view.zoom - 2));
    }
    };
    drawCanvasRef.current = draw;
    draw();
  }, [canvasSize, draft, detail, grid, spriteWidth, spriteHeight, view, worldToScreen, showIndex, animationMode, activeAnimation, spriteImage, workspaceMode, brushSheetSelection]);

  useTabEffect(() => {
    if (!draft || !spriteImageRef.current || !previewRef.current) return;
    const canvas = previewRef.current;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    ctx.fillStyle = "#202020";
    ctx.fillRect(0, 0, width, height);
    for (let y = 0; y < height; y += 10) {
      for (let x = 0; x < width; x += 10) {
        if ((Math.floor(x / 10) + Math.floor(y / 10)) % 2 === 0) {
          ctx.fillStyle = "#2A2A2A";
          ctx.fillRect(x, y, 10, 10);
        }
      }
    }
    const frames = draft.animations?.[activeAnimation]?.frames
      ?? draft.tileAnimationFrames
      ?? [];
    const index = frameIndex(frames[previewFrame]) ?? 1;
    const tileIndex = Math.max(0, index);
    const source = tileIndexToSource(tileIndex, {
      tileWidth: grid.tileWidth,
      tileHeight: grid.tileHeight,
      tilexoff: grid.tilexoff,
      tileyoff: grid.tileyoff,
      tilehsep: grid.tilehsep,
      tilevsep: grid.tilevsep
    }, detail?.spriteWidth, detail?.spriteHeight);
    if (!source) return;
    const sx = source.sx;
    const sy = source.sy;
    const zoom = Math.min(
      (width - 20) / Math.max(1, grid.tileWidth),
      (height - 20) / Math.max(1, grid.tileHeight),
      8
    );
    const drawWidth = grid.tileWidth * zoom;
    const drawHeight = grid.tileHeight * zoom;
    ctx.drawImage(
      spriteImageRef.current,
      sx,
      sy,
      grid.tileWidth,
      grid.tileHeight,
      (width - drawWidth) / 2,
      (height - drawHeight) / 2,
      drawWidth,
      drawHeight
    );
  }, [draft, grid, activeAnimation, previewFrame]);

  useTabEffect(() => {
    if (!previewPlaying) return;
    const frames = draft?.animations?.[activeAnimation]?.frames
      ?? draft?.tileAnimationFrames
      ?? [];
    if (frames.length < 2) return;
    const fps = Math.max(1, finiteNumber(draft?.tileAnimationSpeed, 15));
    const timer = window.setInterval(() => {
      setPreviewFrame((current) => (current + 1) % frames.length);
    }, 1000 / fps);
    return () => window.clearInterval(timer);
  }, [previewPlaying, draft?.animations, draft?.tileAnimationFrames, draft?.tileAnimationSpeed, activeAnimation]);

  const onCanvasPointerDown = useCallback((event) => {
    if (event.button === 1 || spacePressedRef.current) {
      event.preventDefault();
      panRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        viewX: view.x,
        viewY: view.y
      };
      canvasRef.current?.setPointerCapture?.(event.pointerId);
      return;
    }
    if (event.button !== 0 || !draft || !detail?.spriteId?.name) return;
    const world = screenToWorld(event.clientX, event.clientY);
    for (let row = 0; row < grid.rows; row += 1) {
      for (let column = 0; column < grid.cols; column += 1) {
        const sx = grid.tilexoff + column * (grid.tileWidth + grid.tilehsep);
        const sy = grid.tileyoff + row * (grid.tileHeight + grid.tilevsep);
        if (world.x >= sx && world.x < sx + grid.tileWidth &&
            world.y >= sy && world.y < sy + grid.tileHeight) {
          const tileIndex = tileCellToIndex(column, row, grid.sheetCols);
          if (workspaceMode === "brush") {
            brushSheetDragRef.current = {
              pointerId: event.pointerId,
              startCol: column,
              startRow: row,
              endCol: column,
              endRow: row
            };
            setBrushSheetSelection({
              startCol: column,
              startRow: row,
              endCol: column,
              endRow: row
            });
            setBrushStamp([[tileIndex]]);
            setHoverStatus(`타일 #${tileIndex} · 영역 선택 드래그`);
            canvasRef.current?.setPointerCapture?.(event.pointerId);
            return;
          }
          if (workspaceMode === "autotile") {
            setSelectedSheetTile(tileIndex);
            setHoverStatus(`타일 #${tileIndex} (행 ${row + 1}, 열 ${column + 1}) · 소스 (${sx}, ${sy}, ${grid.tileWidth}×${grid.tileHeight})`);
            if (selectedAutoIndex >= 0) {
              assignAutoTileSlot(selectedAutoSlot, tileIndex);
            }
            return;
          }
          if (!animationMode) return;
          updateDraft((current) => {
            const animations = Array.isArray(current.animations) ? clone(current.animations) : [];
            const index = Math.min(activeAnimation, Math.max(0, animations.length - 1));
            const animation = animations[index] || { name: "Animation 1", frames: [] };
            animation.frames = [...(Array.isArray(animation.frames) ? animation.frames : []), tileIndex];
            animations[index] = animation;
            current.animations = animations;
            if (index === 0) current.tileAnimationFrames = clone(animation.frames);
            return current;
          });
          setPreviewFrame(0);
          return;
        }
      }
    }
  }, [draft, detail, animationMode, workspaceMode, selectedAutoIndex, selectedAutoSlot, grid, activeAnimation, screenToWorld, updateDraft, assignAutoTileSlot, view]);

  const onCanvasPointerMove = useCallback((event) => {
    const pan = panRef.current;
    if (pan && pan.pointerId === event.pointerId) {
      const dx = event.clientX - pan.startX;
      const dy = event.clientY - pan.startY;
      setView((current) => ({ ...current, x: pan.viewX + dx, y: pan.viewY + dy }));
      return;
    }
    if (!draft || !detail?.spriteId?.name) {
      setHoverStatus("");
      return;
    }
    const world = screenToWorld(event.clientX, event.clientY);
    for (let row = 0; row < grid.rows; row += 1) {
      for (let column = 0; column < grid.cols; column += 1) {
        const sx = grid.tilexoff + column * (grid.tileWidth + grid.tilehsep);
        const sy = grid.tileyoff + row * (grid.tileHeight + grid.tilevsep);
        if (world.x >= sx && world.x < sx + grid.tileWidth &&
            world.y >= sy && world.y < sy + grid.tileHeight) {
          const tileIndex = tileCellToIndex(column, row, grid.sheetCols);
          if (workspaceMode === "brush" && brushSheetDragRef.current?.pointerId === event.pointerId) {
            brushSheetDragRef.current.endCol = column;
            brushSheetDragRef.current.endRow = row;
            const startCol = Math.min(brushSheetDragRef.current.startCol, column);
            const endCol = Math.max(brushSheetDragRef.current.startCol, column);
            const startRow = Math.min(brushSheetDragRef.current.startRow, row);
            const endRow = Math.max(brushSheetDragRef.current.startRow, row);
            setBrushSheetSelection({ startCol, startRow, endCol, endRow });
          }
          setHoverStatus(`타일 #${tileIndex} (행 ${row + 1}, 열 ${column + 1}) · 소스 (${sx}, ${sy}, ${grid.tileWidth}×${grid.tileHeight})`);
          return;
        }
      }
    }
    setHoverStatus("");
  }, [draft, detail, grid, screenToWorld, workspaceMode]);

  const onCanvasPointerUp = useCallback((event) => {
    const pan = panRef.current;
    if (pan && pan.pointerId === event.pointerId) {
      panRef.current = null;
      if (canvasRef.current?.hasPointerCapture?.(event.pointerId)) {
        canvasRef.current.releasePointerCapture(event.pointerId);
      }
    }
    const drag = brushSheetDragRef.current;
    if (drag && drag.pointerId === event.pointerId) {
      const startCol = Math.min(drag.startCol, drag.endCol);
      const endCol = Math.max(drag.startCol, drag.endCol);
      const startRow = Math.min(drag.startRow, drag.endRow);
      const endRow = Math.max(drag.startRow, drag.endRow);
      const stamp = [];
      for (let row = startRow; row <= endRow; row += 1) {
        const rowIndices = [];
        for (let col = startCol; col <= endCol; col += 1) {
          rowIndices.push(tileCellToIndex(col, row, grid.sheetCols));
        }
        stamp.push(rowIndices);
      }
      setBrushStamp(stamp);
      setBrushSheetSelection({ startCol, startRow, endCol, endRow });
      setHoverStatus(`Selected Tiles: ${stamp.length * stamp[0].length}`);
      brushSheetDragRef.current = null;
      if (canvasRef.current?.hasPointerCapture?.(event.pointerId)) {
        canvasRef.current.releasePointerCapture(event.pointerId);
      }
    }
  }, [grid]);

  useTabEffect(() => {
    const stopPointer = (event) => {
      if (panRef.current && (!event.pointerId || panRef.current.pointerId === event.pointerId)) {
        panRef.current = null;
      }
    };
    window.addEventListener("pointerup", stopPointer);
    window.addEventListener("pointercancel", stopPointer);
    return () => {
      window.removeEventListener("pointerup", stopPointer);
      window.removeEventListener("pointercancel", stopPointer);
      panRef.current = null;
      window.clearTimeout(debounceTimerRef.current);
      if (wheelCleanupRef.current) wheelCleanupRef.current();
      if (canvasObserverRef.current) canvasObserverRef.current.disconnect();
    };
  }, []);

  const filteredSprites = useMemo(() => {
    const query = spriteSearch.trim().toLocaleLowerCase();
    if (!query) return spriteItems;
    return spriteItems.filter((item) =>
      item.name.toLocaleLowerCase().includes(query) ||
      String(item.folderPath || item.folder || "").toLocaleLowerCase().includes(query)
    );
  }, [spriteItems, spriteSearch]);

  const activeFrames = draft?.animations?.[activeAnimation]?.frames
    ?? draft?.tileAnimationFrames
    ?? [];

  const createError = nameError(createName, items);

  return (
    <div className="h-full min-h-0">
      <ResourceExplorerTree
        ref={explorerRef}
        storageKey="gm-tileset-expanded-folders"
        resourceType="tileset"
        resourceLabel="타일셋"
        createActionLabel="새 타일셋"
        items={items}
        folders={folders}
        selectedName={selectedName}
        renderItemIcon={renderItemIcon}
        renderItemMeta={renderItemMeta}
        onSelect={(item) => void switchToTileset(item.name)}
        onOpenCreateModal={(folderPath) => {
          setCreateName("");
          setCreateFolderPath(folderPath);
          setCreateOpen(true);
        }}
        onDuplicate={duplicateTileSet}
        onDelete={deleteTileSet}
        onCreateFolder={createFolder}
        onDeleteFolder={deleteFolder}
        onLoadFolderContents={readTilesetFolderContents}
        onMove={moveTileset}
        onNotice={showNotice}
        emptyMessage={loadError || "아직 타일셋이 없습니다. '+ 새 타일셋'으로 만들어 주세요."}
        loading={loading}
        toolbar={<button type="button" onClick={() => reload()} className="secondary-button ml-auto !min-h-8 !px-2" title="새로고침"><RefreshCw size={14} /> 새로고침</button>}
        splitPanelWidth={explorerWidth}
        splitPanelDefaultWidth={260}
        splitPanelMinWidth={180}
        splitPanelMaxWidth={480}
        splitPanelReserveWidth={0}
        splitPanelLabel="타일셋 탐색기 너비 조절"
        onSplitPanelWidthChange={changeExplorerWidth}
      >
        <section className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {selectedName && draft ? (
            <>
              <header className="flex h-12 shrink-0 items-center gap-2 overflow-hidden whitespace-nowrap border-b border-[#141414] bg-[#292929] px-3">
                <div className="min-w-[140px] max-w-[280px] flex-1">
                  <div className="truncate text-[12px] font-bold text-[#EFEFEF]">{selectedName}</div>
                  <div className="mt-0.5 truncate text-[9px] text-[#8E8E8E]">
                    {detailLoading ? "정보 불러오는 중..." : `${grid.cols} × ${grid.rows} (총 ${grid.cols * grid.rows}타일)`}
                  </div>
                </div>
                <div className="flex shrink-0 gap-1 rounded-[4px] border border-[#454545] bg-[#202020] p-0.5">
                  {[
                    ["basic", "기본"],
                    ["animation", "애니메이션"],
                    ["autotile", "오토타일링"],
                    ["brush", "브러시 빌더"]
                  ].map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => {
                        setWorkspaceMode(mode);
                        setAnimationMode(mode === "animation");
                      }}
                      className={`h-7 min-h-7 whitespace-nowrap rounded-[3px] px-2 text-[9px] ${
                        ((workspaceMode === "autotile" && mode === "autotile")
                        || (workspaceMode === "brush" && mode === "brush")
                        || (!["autotile", "brush"].includes(workspaceMode) && mode === "basic" && !animationMode)
                        || (!["autotile", "brush"].includes(workspaceMode) && mode === "animation" && animationMode))
                          ? "border border-[#65A879] bg-[#365942] text-[#CDEBD5]"
                          : "text-[#AAAAAA]"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <button type="button" onClick={() => setShowIndex((value) => !value)}
                  className={`secondary-button !h-8 !min-h-8 shrink-0 whitespace-nowrap px-2 ${showIndex ? "text-[#70D697]" : ""}`}>
                  # 인덱스
                </button>
                <button type="button" onClick={fitView}
                  className="secondary-button !h-8 !min-h-8 shrink-0 whitespace-nowrap px-2">
                  Fit
                </button>
                <button type="button" onClick={resetView}
                  className="secondary-button !h-8 !min-h-8 shrink-0 whitespace-nowrap px-2">
                  100%
                </button>
                {autoSaveStatus === "dirty" && <span className="shrink-0 rounded-[2px] border border-[#A67C32] bg-[#4B4027] px-2 text-[9px] font-bold text-[#F1C66D]">수정됨</span>}
                {autoSaveStatus === "saving" && <span className="shrink-0 rounded-[2px] border border-[#4B7188] bg-[#2A4352] px-2 text-[9px] font-bold text-[#87C8EA]">저장 중...</span>}
                {autoSaveStatus === "saved" && <span className="shrink-0 rounded-[2px] border border-[#4B694F] bg-[#2E3B31] px-2 text-[9px] font-bold text-[#91C69B]">저장됨</span>}
                {autoSaveStatus === "error" && (
                  <>
                    <span className="shrink-0 rounded-[2px] border border-[#8A5050] bg-[#4B3030] px-2 text-[9px] font-bold text-[#F0A8A8]">저장 실패</span>
                    <button type="button" onClick={() => {
                      window.clearTimeout(debounceTimerRef.current);
                      void saveNow(selectedNameRef.current);
                    }} className="secondary-button !h-8 !min-h-8 shrink-0 px-2 text-[9px]">재시도</button>
                  </>
                )}
              </header>

              <div
                className="flex h-full w-full min-h-0 min-w-0 flex-1 overflow-hidden"
                style={{ display: "flex", flexDirection: "row", width: "100%", height: "100%", minWidth: 0, overflow: "hidden" }}
              >
                <div
                  ref={canvasWrapperRef}
                          className={`relative min-h-0 min-w-0 overflow-hidden bg-[#202020] ${workspaceMode === "autotile" || workspaceMode === "brush" ? "" : "flex-1"}`}
                          style={workspaceMode === "autotile" || workspaceMode === "brush"
                            ? { width: `${leftPanelWidth}px`, height: "100%", flex: `0 1 ${leftPanelWidth}px`, minWidth: "180px", maxWidth: "60%" }
                            : { width: "100%", height: "100%", flex: "1 1 0%" }}
                >
                  <canvas
                    ref={setCanvasRef}
                    className="block h-full w-full"
                    style={{ imageRendering: "pixelated", touchAction: "none", cursor: spacePressed ? "grabbing" : "crosshair" }}
                    onPointerDown={onCanvasPointerDown}
                    onPointerMove={onCanvasPointerMove}
                    onPointerUp={onCanvasPointerUp}
                    onPointerCancel={onCanvasPointerUp}
                    onPointerLeave={() => setHoverStatus("")}
                    onContextMenu={(event) => event.preventDefault()}
                  />
                  {!draft?.spriteId?.name && (
                    <div className="pointer-events-none absolute inset-0 grid place-items-center">
                      <div className="pointer-events-auto max-w-[320px] rounded-[6px] border border-[#4A4A4A] bg-[#292929]/95 px-5 py-4 text-center shadow-xl">
                        <ImageIcon size={28} className="mx-auto mb-2 text-[#777777]" />
                        <div className="text-[12px] font-bold text-[#E5E5E5]">원본 스프라이트가 연결되지 않았습니다</div>
                        <div className="mt-1 text-[10px] text-[#9E9E9E]">우측 패널에서 스프라이트를 선택하세요.</div>
                        <button type="button" className="primary-button mt-3 !min-h-8 px-3"
                          onClick={() => document.getElementById("tileset-sprite-select")?.focus()}>
                          스프라이트 선택
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="pointer-events-none absolute bottom-0 left-0 right-0 h-7 border-t border-[#171717] bg-[#252525]/95 px-3 py-1 text-[9px] text-[#AFAFAF]">
                    {hoverStatus || "마우스 휠: 확대/축소 · 중클릭 또는 Space+드래그: 팬"}
                  </div>
                </div>

                {workspaceMode === "autotile" || workspaceMode === "brush" ? (
                  <>
                    <div
                      role="separator"
                      aria-orientation="vertical"
                      aria-label="좌측 타일 패널 폭 조절"
                      title="더블클릭: 기본 폭 복원"
                      onPointerDown={(event) => beginPanelResize("left", event)}
                      onDoubleClick={() => resetPanelWidth("left")}
                      className="w-1.5 shrink-0 cursor-col-resize select-none border-x border-[#171717] bg-[#232323] hover:bg-[#3A3A3A]"
                    />
                    {workspaceMode === "brush" ? (
                      <aside
                        className="flex flex-1 flex-col overflow-hidden border-l border-[#141414] bg-[#292929] p-2"
                        style={{ flex: "1 1 0%", minWidth: "240px", minHeight: 0, overflow: "hidden" }}
                      >
                        <div className="mb-1 flex h-8 shrink-0 items-center gap-1">
                          <div className="min-w-0 flex-1">
                            <div className="text-[11px] font-bold text-[#E5E5E5]">Brushes</div>
                            <div className="text-[8px] text-[#888]">
                              Selected Tiles: {brushSheetSelection
                                ? (brushSheetSelection.endCol - brushSheetSelection.startCol + 1) *
                                  (brushSheetSelection.endRow - brushSheetSelection.startRow + 1)
                                : 0}
                            </div>
                          </div>
                        </div>
                        <BrushPaletteCanvas
                          data={brushBuilderData}
                          grid={grid}
                          spriteWidth={spriteWidth}
                          spriteHeight={spriteHeight}
                          spriteImage={spriteImage}
                          brushStamp={brushStamp}
                          brushSize={brushSize}
                          brushTool={brushTool}
                          brushMirror={brushMirror}
                          brushFlip={brushFlip}
                          brushRotate={brushRotate}
                          autoTileSet={draft?.autoTileSets?.[selectedAutoIndex] || null}
                          onChangeCells={updateBrushBuilderCells}
                          onSelectStamp={(stamp) => {
                            setBrushStamp(stamp);
                            setHoverStatus(`Selected Tiles: ${stamp.length * Math.max(1, ...stamp.map((row) => row.length))}`);
                            updateBrushBuilder((current) => {
                              const sparse = [];
                              stamp.forEach((row, y) => row.forEach((tile, x) => {
                                if (tile !== 0) sparse.push({ x, y, tile: Number(tile) >>> 0 });
                              }));
                              if (!sparse.length) return current;
                              const id = `brush_${Date.now()}`;
                              const width = Math.max(1, ...stamp.map((row) => row.length));
                              const height = stamp.length;
                              const brush = { id, name: `Brush ${current.brushes.length + 1}`, x: 0, y: 0, width, height, cells: sparse, mirror: false, flip: false, rotate: false };
                              current.brushes = [...(Array.isArray(current.brushes) ? current.brushes : []), brush];
                              current.selectedBrushId = id;
                              return current;
                            });
                          }}
                          onCommitHistory={commitBrushHistory}
                          onClear={() => {
                            commitBrushHistory(brushBuilderRef.current?.cells || [], []);
                            updateBrushBuilder((current) => ({ ...current, cells: [], brushes: [], selectedBrushId: null }));
                          }}
                          onPickTile={(tile) => {
                            setBrushStamp([[tile]]);
                            setBrushTool("brush");
                            setHoverStatus(`타일 ${tile} 스포이드 선택`);
                          }}
                        />
                      </aside>
                    ) : (
                    <>
                    <aside className="flex min-w-[240px] flex-1 flex-col overflow-hidden border-l border-[#141414] bg-[#292929]">
                      <div className="flex min-h-9 shrink-0 items-center gap-1 overflow-x-auto border-b border-[#171717] px-2 py-1">
                        <button type="button" className="secondary-button h-7 min-h-7 shrink-0 px-2 py-1 text-xs"
                          onClick={() => updateDraft((current) => {
                            const autoTileSets = Array.isArray(current.autoTileSets) ? clone(current.autoTileSets) : [];
                            const next = { "$GMAutoTileSet": "", "%Name": `Auto 47 ${autoTileSets.length + 1}`, closed_edge: false, name: `Auto 47 ${autoTileSets.length + 1}`, resourceType: "GMAutoTileSet", resourceVersion: "2.0", tiles: Array(47).fill(0) };
                            autoTileSets.push(next);
                            current.autoTileSets = autoTileSets;
                            setSelectedAutoIndex(autoTileSets.length - 1);
                            setSelectedAutoSlot(0);
                            return current;
                          })}>+ 47</button>
                        <button type="button" className="secondary-button h-7 min-h-7 shrink-0 px-2 py-1 text-xs"
                          onClick={() => updateDraft((current) => {
                            const autoTileSets = Array.isArray(current.autoTileSets) ? clone(current.autoTileSets) : [];
                            const next = { "$GMAutoTileSet": "", "%Name": `Auto 16 ${autoTileSets.length + 1}`, closed_edge: false, name: `Auto 16 ${autoTileSets.length + 1}`, resourceType: "GMAutoTileSet", resourceVersion: "2.0", tiles: Array(16).fill(0) };
                            autoTileSets.push(next);
                            current.autoTileSets = autoTileSets;
                            setSelectedAutoIndex(autoTileSets.length - 1);
                            setSelectedAutoSlot(0);
                            return current;
                          })}>+ 16</button>
                        <button type="button" className="secondary-button h-7 min-h-7 shrink-0 px-2 py-1 text-xs"
                          onClick={() => updateDraft((current) => {
                            const autoTileSets = Array.isArray(current.autoTileSets) ? clone(current.autoTileSets) : [];
                            const name = `Auto 9 ${autoTileSets.length + 1}`;
                            const slots = Array(9).fill(0);
                            const next = { "$GMAutoTileSet": "", "%Name": name, closed_edge: false, name, resourceType: "GMAutoTileSet", resourceVersion: "2.0", tiles: compileAutoTile9To47(slots) };
                            autoTileSets.push(next);
                            current.autoTileMeta = current.autoTileMeta && typeof current.autoTileMeta === "object" ? clone(current.autoTileMeta) : {};
                            current.autoTileMeta[name] = { mode: "9", slots };
                            current.autoTileSets = autoTileSets;
                            setSelectedAutoIndex(autoTileSets.length - 1);
                            setSelectedAutoSlot(4);
                            return current;
                          })}>+ 9</button>
                        <button type="button" className="secondary-button h-7 min-h-7 shrink-0 px-2 py-1 text-xs"
                          onClick={() => updateDraft((current) => {
                            const autoTileSets = Array.isArray(current.autoTileSets) ? clone(current.autoTileSets) : [];
                            const name = `Auto 3 ${autoTileSets.length + 1}`;
                            const slots = [0, 0, 0];
                            const next = { "$GMAutoTileSet": "", "%Name": name, closed_edge: false, name, resourceType: "GMAutoTileSet", resourceVersion: "2.0", tiles: compileAutoTile3To47(slots) };
                            autoTileSets.push(next);
                            current.autoTileMeta = current.autoTileMeta && typeof current.autoTileMeta === "object" ? clone(current.autoTileMeta) : {};
                            current.autoTileMeta[name] = { mode: "3", slots, capEndsWithOther: true };
                            current.autoTileSets = autoTileSets;
                            setSelectedAutoIndex(autoTileSets.length - 1);
                            setSelectedAutoSlot(0);
                            return current;
                          })}>+ 3</button>
                        {selectedAutoIndex >= 0 && (
                          <>
                            {draft.autoTileSets?.[selectedAutoIndex]?.tiles.length === 47 && (
                              <>
                                <button type="button" title="47타일을 9타일 간편 모드로 전환" className="secondary-button h-7 min-h-7 shrink-0 px-2 py-1 text-xs"
                                  onClick={() => updateDraft((current) => {
                                    const set = current.autoTileSets[selectedAutoIndex];
                                    if (!set) return current;
                                    const name = set.name || set["%Name"];
                                    const slots = extractAutoTile9From47(set.tiles);
                                    set.tiles = compileAutoTile9To47(slots);
                                    current.autoTileMeta = current.autoTileMeta && typeof current.autoTileMeta === "object" ? clone(current.autoTileMeta) : {};
                                    current.autoTileMeta[name] = { mode: "9", slots };
                                    setSelectedAutoSlot(4);
                                    return current;
                                  })}>→ 9</button>
                                <button type="button" title="47타일을 3타일 간편 모드로 전환" className="secondary-button h-7 min-h-7 shrink-0 px-2 py-1 text-xs"
                                  onClick={() => updateDraft((current) => {
                                    const set = current.autoTileSets[selectedAutoIndex];
                                    if (!set) return current;
                                    const name = set.name || set["%Name"];
                                    const slots = extractAutoTile3From47(set.tiles);
                                    set.tiles = compileAutoTile3To47(slots);
                                    current.autoTileMeta = current.autoTileMeta && typeof current.autoTileMeta === "object" ? clone(current.autoTileMeta) : {};
                                    current.autoTileMeta[name] = { mode: "3", slots, capEndsWithOther: true };
                                    setSelectedAutoSlot(0);
                                    return current;
                                  })}>→ 3</button>
                              </>
                            )}
                          </>
                        )}
                        <button type="button"
                          title="GameMaker 가이드 오버레이 표시 (G)"
                          onClick={() => setShowAutoGuide((value) => !value)}
                          className={`secondary-button ml-auto h-7 min-h-7 shrink-0 px-2 py-1 text-xs ${showAutoGuide ? "!border-[#65A879] text-[#CDEBD5]" : ""}`}>
                          가이드 (G)
                        </button>
                      </div>
                      {selectedAutoIndex >= 0 && draft.autoTileSets?.[selectedAutoIndex] ? (
                        <>
                          <div className="min-h-0 flex-1 overflow-auto p-2">
                            <div className="mb-1 text-[9px] font-bold text-[#AFAFAF]">Auto Tile Templates</div>
                            {(() => {
                              const autoTile = draft.autoTileSets[selectedAutoIndex];
                              const autoName = autoTile?.name || autoTile?.["%Name"] || "";
                              const easyMeta = draft.autoTileMeta?.[autoName];
                              const easyMode = easyMeta?.mode;
                              if (easyMode === "9" && Array.isArray(easyMeta.slots)) {
                                const slots9 = easyMeta.slots;
                                const labels = ["좌상", "상", "우상", "좌", "중앙", "우", "좌하", "하", "우하"];
                                return (
                                  <>
                                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                                      <span className="text-[9px] text-[#AAA]">9타일 간편 편집</span>
                                      <button type="button" className="secondary-button ml-auto h-6 min-h-6 px-2 text-[9px]"
                                        onClick={() => updateDraft((current) => {
                                          const set = current.autoTileSets[selectedAutoIndex];
                                          if (set) {
                                            current.autoTileMeta = current.autoTileMeta && typeof current.autoTileMeta === "object" ? clone(current.autoTileMeta) : {};
                                            current.autoTileMeta[set.name || set["%Name"]] = { mode: "47" };
                                          }
                                          return current;
                                        })}>47칸 전체 보기</button>
                                    </div>
                                    <div
                                      className="grid w-fit justify-start gap-1"
                                      style={{ gridTemplateColumns: "repeat(3, minmax(32px, 72px))" }}
                                    >
                                      {slots9.map((assigned, slotIndex) => (
                                        <button key={slotIndex} type="button"
                                          onContextMenu={(event) => event.preventDefault()}
                                          onPointerDown={(event) => {
                                            event.preventDefault();
                                            if (event.button === 2) {
                                              assignAutoTileSlot(slotIndex, 0);
                                            } else {
                                              setSelectedAutoSlot(slotIndex);
                                            }
                                          }}
                                          className={`relative aspect-square max-h-[72px] max-w-[72px] w-full overflow-hidden rounded-[3px] border ${selectedAutoSlot === slotIndex ? "border-[#65D6A0] ring-1 ring-inset ring-[#65D6A0]/60" : "border-[#4A4A4A] bg-[#202020]"}`}
                                          title={`슬롯 ${labels[slotIndex]} · 타일 #${assigned}`}
                                        >
                                          {assigned > 0 ? (
                                            <TileThumbCanvas tileIndex={assigned} grid={grid} spriteWidth={spriteWidth} spriteHeight={spriteHeight}
                                              spriteImage={spriteImage} size={64} className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
                                              title={`슬롯 ${labels[slotIndex]} · 타일 #${assigned}`} />
                                          ) : (
                                            <span className="absolute inset-[18%] grid place-items-center rounded-[2px] border border-dashed border-[#555] bg-[#1A1A1A] text-[8px] text-[#777]">자동</span>
                                          )}
                                          {showAutoGuide && (
                                            <div className="pointer-events-none absolute inset-0">
                                              {(slotIndex === 0 || slotIndex === 3 || slotIndex === 6) && <span className="absolute bottom-0 left-0 top-0 w-[3px] bg-white/45" />}
                                              {(slotIndex === 0 || slotIndex === 1 || slotIndex === 2) && <span className="absolute left-0 right-0 top-0 h-[3px] bg-white/45" />}
                                              {(slotIndex === 2 || slotIndex === 5 || slotIndex === 8) && <span className="absolute bottom-0 right-0 top-0 w-[3px] bg-white/45" />}
                                              {(slotIndex === 6 || slotIndex === 7 || slotIndex === 8) && <span className="absolute bottom-0 left-0 right-0 h-[3px] bg-white/45" />}
                                            </div>
                                          )}
                                        </button>
                                      ))}
                                    </div>
                                  </>
                                );
                              }
                              if (easyMode === "3" && Array.isArray(easyMeta.slots)) {
                                const slots3 = easyMeta.slots;
                                const labels = ["가로 (H)", "세로 (V)", "그 외"];
                                const capEndsWithOther = easyMeta.capEndsWithOther !== false;
                                return (
                                  <>
                                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                                      <span className="text-[9px] text-[#AAA]">3타일 간편 편집</span>
                                      <label className="ml-auto flex h-6 cursor-pointer items-center gap-1 whitespace-nowrap rounded-[3px] border border-[#4A4A4A] bg-[#202020] px-2 text-[9px] text-[#CCC]"
                                        title="가로/세로 말단 칸을 그 외 타일로 변환">
                                        <input type="checkbox"
                                          checked={capEndsWithOther}
                                          onChange={(event) => {
                                            const nextCapEndsWithOther = event.target.checked;
                                            updateDraft((current) => {
                                              const set = current.autoTileSets[selectedAutoIndex];
                                              if (!set) return current;
                                              const name = set.name || set["%Name"];
                                              current.autoTileMeta = current.autoTileMeta && typeof current.autoTileMeta === "object" ? clone(current.autoTileMeta) : {};
                                              const meta = current.autoTileMeta[name];
                                              const slots = Array.isArray(meta?.slots) && meta.slots.length === 3
                                                ? [...meta.slots]
                                                : extractAutoTile3From47(set.tiles);
                                              current.autoTileMeta[name] = {
                                                mode: "3",
                                                slots,
                                                capEndsWithOther: nextCapEndsWithOther
                                              };
                                              set.tiles = compileAutoTile3To47(
                                                [slots[0] || 0, slots[1] || 0, slots[2] || 0],
                                                { capEndsWithOther: nextCapEndsWithOther }
                                              );
                                              return current;
                                            });
                                          }}
                                          className="h-3 w-3 accent-[#65A879]" />
                                        끝단 '그 외'
                                      </label>
                                      <button type="button" className="secondary-button ml-auto h-6 min-h-6 px-2 text-[9px]"
                                        onClick={() => updateDraft((current) => {
                                          const set = current.autoTileSets[selectedAutoIndex];
                                          if (set) {
                                            current.autoTileMeta = current.autoTileMeta && typeof current.autoTileMeta === "object" ? clone(current.autoTileMeta) : {};
                                            current.autoTileMeta[set.name || set["%Name"]] = { mode: "47" };
                                          }
                                          return current;
                                        })}>47칸 전체 보기</button>
                                    </div>
                                    <div
                                      className="grid w-fit justify-start gap-1"
                                      style={{ gridTemplateColumns: "repeat(3, minmax(32px, 72px))" }}
                                    >
                                      {slots3.map((assigned, slotIndex) => (
                                        <button key={slotIndex} type="button"
                                          onContextMenu={(event) => event.preventDefault()}
                                          onPointerDown={(event) => {
                                            event.preventDefault();
                                            if (event.button === 2) {
                                              assignAutoTileSlot(slotIndex, 0);
                                            } else {
                                              setSelectedAutoSlot(slotIndex);
                                            }
                                          }}
                                          className={`relative aspect-[4/3] min-h-0 max-h-[72px] max-w-[72px] w-full overflow-hidden rounded-[3px] border ${selectedAutoSlot === slotIndex ? "border-[#65D6A0] bg-[#365942]" : "border-[#4A4A4A] bg-[#202020]"}`}
                                          title={`${labels[slotIndex]} · 타일 #${assigned}`}
                                        >
                                          {assigned > 0 ? (
                                            <TileThumbCanvas tileIndex={assigned} grid={grid} spriteWidth={spriteWidth} spriteHeight={spriteHeight}
                                              spriteImage={spriteImage} size={72} className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
                                              title={`${labels[slotIndex]} · 타일 #${assigned}`} />
                                          ) : (
                                            <span className="absolute inset-[18%] grid place-items-center rounded-[2px] border border-dashed border-[#555] bg-[#1A1A1A] text-[8px] text-[#777]">0</span>
                                          )}
                                          <span className="absolute bottom-1 left-0 right-0 text-center text-[11px] leading-none text-[#DDDDDD]">{labels[slotIndex]}</span>
                                          {showAutoGuide && (
                                            <div className="pointer-events-none absolute inset-0">
                                              {slotIndex === 0 && <><span className="absolute left-0 right-0 top-0 h-[3px] bg-white/45" /><span className="absolute bottom-0 left-0 right-0 h-[3px] bg-white/45" /></>}
                                              {slotIndex === 1 && <><span className="absolute bottom-0 left-0 top-0 w-[3px] bg-white/45" /><span className="absolute bottom-0 right-0 top-0 w-[3px] bg-white/45" /></>}
                                              {slotIndex === 2 && <span className="absolute inset-0 border-[3px] border-white/45" />}
                                            </div>
                                          )}
                                        </button>
                                      ))}
                                    </div>
                                  </>
                                );
                              }
                              return draft.autoTileSets[selectedAutoIndex].tiles.length === 47 ? (
                              <div
                                className="grid w-fit justify-start gap-1"
                                style={{ gridTemplateColumns: "repeat(8, minmax(32px, 72px))" }}
                              >
                                {BLOB_47_TEMPLATE.map((slot) => {
                                  const assigned = draft.autoTileSets[selectedAutoIndex].tiles[slot.slotIndex] || 0;
                                  return (
                                    <button key={slot.slotIndex} type="button"
                                      onPointerDown={(event) => {
                                        event.preventDefault();
                                        if (event.button === 2) {
                                          assignAutoTileSlot(slot.slotIndex, 0);
                                          return;
                                        }
                                        setSelectedAutoSlot(slot.slotIndex);
                                      }}
                                      onContextMenu={(event) => event.preventDefault()}
                                      className={`relative aspect-square max-h-[72px] max-w-[72px] w-full overflow-hidden rounded-[3px] border ${selectedAutoSlot === slot.slotIndex ? "border-[#65D6A0] ring-1 ring-inset ring-[#65D6A0]/60" : "border-[#4A4A4A] bg-[#202020]"}`}
                                      title={`슬롯 #${slot.slotIndex} · 타일 #${assigned}`}
                                    >
                                      {assigned > 0 ? (
                                        <TileThumbCanvas
                                          tileIndex={assigned}
                                          grid={grid}
                                          spriteWidth={spriteWidth}
                                          spriteHeight={spriteHeight}
                                          spriteImage={spriteImage}
                                          size={40}
                                          className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
                                          title={`슬롯 #${slot.slotIndex} · 타일 #${assigned}`}
                                        />
                                      ) : (
                                        <span className="absolute inset-[18%] rounded-[2px] border border-dashed border-[#555] bg-[#1A1A1A]" />
                                      )}
                                      {showAutoGuide && (
                                        <BlobGuideOverlay mask8={slot.mask8} />
                                      )}
                                    </button>
                                  );
                                })}
                              </div>
                            ) : (
                              <div
                                className="grid w-fit justify-start gap-1"
                                style={{ gridTemplateColumns: "repeat(4, minmax(32px, 72px))" }}
                              >
                                {CORNER_16_TEMPLATE.map((slot) => {
                                  const assigned = draft.autoTileSets[selectedAutoIndex].tiles[slot.slotIndex] || 0;
                                  return (
                                    <button key={slot.slotIndex} type="button"
                                      onPointerDown={(event) => {
                                        event.preventDefault();
                                        if (event.button === 2) {
                                          assignAutoTileSlot(slot.slotIndex, 0);
                                          return;
                                        }
                                        setSelectedAutoSlot(slot.slotIndex);
                                      }}
                                      className={`relative aspect-square max-h-[72px] max-w-[72px] w-full overflow-hidden rounded-[3px] border ${selectedAutoSlot === slot.slotIndex ? "border-[#65D6A0] ring-1 ring-inset ring-[#65D6A0]/60" : "border-[#4A4A4A] bg-[#202020]"}`}
                                      title={`슬롯 #${slot.slotIndex} · 타일 #${assigned}`}
                                    >
                                      {assigned > 0 ? (
                                        <TileThumbCanvas
                                          tileIndex={assigned}
                                          grid={grid}
                                          spriteWidth={spriteWidth}
                                          spriteHeight={spriteHeight}
                                          spriteImage={spriteImage}
                                          size={72}
                                          className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
                                          title={`슬롯 #${slot.slotIndex} · 타일 #${assigned}`}
                                        />
                                      ) : (
                                        <span className="absolute inset-[18%] rounded-[2px] border border-dashed border-[#555] bg-[#1A1A1A]" />
                                      )}
                                      {showAutoGuide && (
                                        <CornerGuideOverlay cornerMask={slot.cornerMask} />
                                      )}
                                    </button>
                                  );
                                })}
                              </div>
                            );
                            })()}
                          </div>
                          <div className="shrink-0 border-t border-[#171717] p-2">
                            <div className="mb-1 flex items-center">
                              <span className="text-[9px] font-bold text-[#AFAFAF]">실시간 테스트 8×6</span>
                              <button type="button" className="secondary-button ml-auto h-6 min-h-6 px-2 text-[9px]" onClick={() => setAutoTestOpen((value) => !value)}>
                                {autoTestOpen ? "접기" : "펼치기"}
                              </button>
                              <button type="button" className="secondary-button ml-1 h-6 min-h-6 px-2 text-[9px]" onClick={() => setAutoTestGrid(Array(48).fill(0))}>지우기</button>
                            </div>
                            {autoTestOpen && (
                              <AutoTestCanvas
                                tileIndices={resolvedAutoTestGrid}
                                grid={grid}
                                spriteWidth={spriteWidth}
                                spriteHeight={spriteHeight}
                                spriteImage={spriteImage}
                                onPaint={(index, erase) => {
                                  setAutoTestGrid((current) => {
                                    const next = [...current];
                                    if (erase) {
                                      next[index] = 0;
                                    } else {
                                      const autoTile = draft?.autoTileSets?.[selectedAutoIndex];
                                      const representative = Array.isArray(autoTile?.tiles)
                                        ? autoTile.tiles.find((value) => Number.isInteger(value) && value > 0) || 0
                                        : 0;
                                      next[index] = representative;
                                    }
                                    return next;
                                  });
                                }}
                              />
                            )}
                          </div>
                        </>
                      ) : (
                        <div className="grid flex-1 place-items-center p-3 text-center text-[9px] text-[#777]">오토타일을 선택하거나 새로 추가하세요.</div>
                      )}
                    </aside>
                    <div
                      role="separator"
                      aria-orientation="vertical"
                      aria-label={workspaceMode === "brush" ? "Brush Tools 패널 경계" : "Library 패널 폭 조절"}
                      title={workspaceMode === "brush" ? "Brush Tools 패널" : "더블클릭: 기본 폭 복원"}
                      onPointerDown={workspaceMode === "brush" ? undefined : (event) => beginPanelResize("right", event)}
                      onDoubleClick={workspaceMode === "brush" ? undefined : () => resetPanelWidth("right")}
                      className={`w-1.5 shrink-0 border-x border-[#171717] bg-[#232323] ${
                        workspaceMode === "brush" ? "" : "cursor-col-resize select-none hover:bg-[#3A3A3A]"
                      }`}
                    />
                    {workspaceMode === "brush" ? (
                      <aside
                        data-testid="brush-tools-panel"
                        className="flex shrink-0 flex-col border-l border-[#141414] bg-[#292929]"
                        style={{
                          flex: "0 0 260px",
                          width: "260px",
                          minWidth: "220px",
                          maxWidth: "360px",
                          height: "100%",
                          minHeight: 0,
                          overflow: "hidden"
                        }}
                      >
                        <div className="flex h-9 shrink-0 items-center border-b border-[#171717] px-2">
                          <span className="text-[10px] font-bold text-[#DCDCDC]">Tools</span>
                        </div>
                        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2">
                          <div className="rounded-[3px] border border-[#454545] bg-[#202020] p-2">
                            <div className="mb-1 text-[9px] font-bold text-[#AAA]">Brush</div>
                            <TileThumbCanvas
                              tileIndex={brushStamp?.[0]?.[0] || 0}
                              grid={grid}
                              spriteWidth={spriteWidth}
                              spriteHeight={spriteHeight}
                              spriteImage={spriteImage}
                              size={48}
                              className="mx-auto"
                            />
                            <label className="mt-2 block text-[9px] text-[#AAA]">
                              Size
                              <input type="range" min="1" max="8" value={brushSize}
                                onChange={(event) => setBrushSize(Math.max(1, Math.min(8, Number(event.target.value) || 1)))}
                                className="mt-1 w-full" />
                            </label>
                            <DeferredInput numeric min="1" max="8" value={brushSize}
                              onCommit={(rawValue) => setBrushSize(Math.max(1, Math.min(8, Number(rawValue) || 1)))}
                              className="mt-1 h-6 w-full rounded-[3px] border border-[#454545] bg-[#171717] px-2 text-[9px] text-[#DDD]" />
                          </div>
                          <TileDrawToolsPanel
                            activeTool={brushTool}
                            onToolChange={setBrushTool}
                            includeExtraTools
                            compact
                            mirror={brushMirror}
                            flip={brushFlip}
                            rotate={brushRotate}
                            onToggleMirror={() => setBrushMirror((value) => !value)}
                            onToggleFlip={() => setBrushFlip((value) => !value)}
                            onToggleRotate={() => setBrushRotate((value) => !value)}
                          />
                          <div className="grid grid-cols-2 gap-1">
                            <button type="button" onClick={undoBrushBuilder} className="secondary-button h-7 min-h-7 px-1 text-[8px]">Undo (Ctrl-Z)</button>
                            <button type="button" onClick={redoBrushBuilder} className="secondary-button h-7 min-h-7 px-1 text-[8px]">Redo (Ctrl-Y)</button>
                          </div>
                          <div>
                            <div className="mb-1 text-[9px] font-bold text-[#AAA]">Auto Tile Library</div>
                            <div className="max-h-28 space-y-1 overflow-y-auto">
                              {(draft.autoTileSets || []).map((autoTile, index) => (
                                <button key={`${autoTile.name || index}-${index}`} type="button"
                                  onClick={() => {
                                    const representative = autoTile.tiles?.find((value) => value > 0) || 0;
                                    setBrushStamp([[representative]]);
                                    setBrushTool("autotile");
                                  }}
                                  className="flex h-8 w-full items-center gap-1 rounded-[2px] border border-transparent px-1 text-left hover:bg-[#303030]">
                                  <TileThumbCanvas
                                    tileIndex={Number(autoTile.tiles?.find((value) => value > 0) || 0)}
                                    grid={grid}
                                    spriteWidth={spriteWidth}
                                    spriteHeight={spriteHeight}
                                    spriteImage={spriteImage}
                                    size={24}
                                    className="shrink-0"
                                  />
                                  <span className="min-w-0 flex-1 truncate text-[9px] text-[#CCC]">{autoTile.name || autoTile["%Name"]}</span>
                                  <span className="shrink-0 rounded border border-[#555] px-1 text-[8px] text-[#AAA]">
                                    {draft.autoTileMeta?.[autoTile.name || autoTile["%Name"]]?.mode || (autoTile.tiles?.length || 47)}
                                  </span>
                                </button>
                              ))}
                            </div>
                          </div>
                          <div>
                            <div className="mb-1 text-[9px] font-bold text-[#AAA]">Animations Library</div>
                            <div className="max-h-24 space-y-1 overflow-y-auto">
                              {(draft.animations || []).map((animation, index) => (
                                <button key={`${animation.name}-${index}`} type="button"
                                  onClick={() => {
                                    const first = animation.frames?.[0] || 0;
                                    setBrushStamp([[first]]);
                                    setBrushTool("brush");
                                  }}
                                  className="flex h-8 w-full items-center gap-1 rounded-[2px] border border-transparent px-1 text-left hover:bg-[#303030]">
                                  <TileThumbCanvas
                                    tileIndex={frameIndex(animation.frames?.[0]) || 0}
                                    grid={grid}
                                    spriteWidth={spriteWidth}
                                    spriteHeight={spriteHeight}
                                    spriteImage={spriteImage}
                                    size={24}
                                    className="shrink-0"
                                  />
                                  <span className="min-w-0 flex-1 truncate text-[9px] text-[#CCC]">{animation.name || `Animation ${index + 1}`}</span>
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>
                      </aside>
                    ) : (
                    <aside
                      className="flex shrink-0 flex-col overflow-hidden border-l border-[#141414] bg-[#292929]"
                      style={{ width: `${libraryPanelWidth}px` }}
                    >
                      <div className="flex min-w-0 overflow-hidden items-center justify-between gap-1.5 border-b border-[#171717] px-2 py-1.5">
                        <span className="shrink-0 truncate text-[10px] font-bold text-[#DCDCDC]">Library</span>
                        <button
                          type="button"
                          title="선택한 오토타일 복제"
                          disabled={selectedAutoIndex < 0}
                          className="secondary-button inline-flex shrink-0 items-center gap-1 whitespace-nowrap px-2 py-1 text-xs disabled:cursor-not-allowed disabled:opacity-40"
                          onClick={() => updateDraft((current) => {
                            if (selectedAutoIndex < 0) return current;
                            const source = clone(current.autoTileSets[selectedAutoIndex]);
                            if (!source) return current;
                            const oldName = source.name || source["%Name"] || `AutoTile${selectedAutoIndex + 1}`;
                            const baseName = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(oldName)
                              ? `${oldName}_Copy`
                              : "AutoTile_Copy";
                            let copyName = baseName;
                            let copyNumber = 2;
                            const existingNames = new Set(
                              (current.autoTileSets || [])
                                .map((entry) => entry.name || entry["%Name"])
                                .filter(Boolean)
                                .map((name) => name.toLowerCase())
                            );
                            while (existingNames.has(copyName.toLowerCase())) copyName = `${baseName}_${copyNumber++}`;
                            const copy = clone(source);
                            copy.name = copyName;
                            copy["%Name"] = copyName;
                            current.autoTileSets.push(copy);
                            current.autoTileMeta = current.autoTileMeta && typeof current.autoTileMeta === "object"
                              ? clone(current.autoTileMeta)
                              : {};
                            if (current.autoTileMeta[oldName]) {
                              current.autoTileMeta[copyName] = clone(current.autoTileMeta[oldName]);
                            }
                            setLibraryNameDrafts((drafts) => ({ ...drafts, [current.autoTileSets.length - 1]: copyName }));
                            setSelectedAutoIndex(current.autoTileSets.length - 1);
                            setSelectedAutoSlot(0);
                            showNotice(`"${copyName}" 오토타일을 복제했습니다.`);
                            return current;
                          })}
                        >
                          복제
                        </button>
                        <button
                          type="button"
                          title="선택한 오토타일 삭제"
                          disabled={selectedAutoIndex < 0}
                          className="secondary-button inline-flex shrink-0 items-center gap-1 whitespace-nowrap px-2 py-1 text-xs disabled:cursor-not-allowed disabled:opacity-40"
                          onClick={() => updateDraft((current) => {
                            if (selectedAutoIndex < 0) return current;
                            const removed = current.autoTileSets[selectedAutoIndex];
                            if (removed && current.autoTileMeta) {
                              delete current.autoTileMeta[removed.name || removed["%Name"]];
                            }
                            current.autoTileSets.splice(selectedAutoIndex, 1);
                            setLibraryNameDrafts((drafts) => {
                              const next = {};
                              Object.entries(drafts).forEach(([key, value]) => {
                                const index = Number(key);
                                if (index < selectedAutoIndex) next[index] = value;
                                else if (index > selectedAutoIndex) next[index - 1] = value;
                              });
                              return next;
                            });
                            setSelectedAutoIndex(current.autoTileSets.length ? Math.max(0, selectedAutoIndex - 1) : -1);
                            setSelectedAutoSlot(0);
                            showNotice("선택한 오토타일을 삭제했습니다.");
                            return current;
                          })}
                        >
                          <Trash2 size={12} />
                          <span>삭제</span>
                        </button>
                      </div>
                      <div className="min-h-0 flex-1 overflow-y-auto p-1.5 space-y-1">
                        {(draft.autoTileSets || []).map((autoTile, index) => {
                          const currentName = autoTile.name || autoTile["%Name"] || "";
                          const representative = (Array.isArray(autoTile.tiles) ? autoTile.tiles : []).find((value) => Number(value) > 0) || 0;
                          return (
                            <div
                              key={`${currentName}-${index}`}
                              onClick={() => { setSelectedAutoIndex(index); setSelectedAutoSlot(0); }}
                              className={`flex h-8 min-w-0 cursor-pointer items-center gap-1 rounded-[3px] border px-1 ${selectedAutoIndex === index ? "border-[#65A879] bg-[#314239]" : "border-[#3E3E3E] bg-[#242424]"}`}
                            >
                              <TileThumbCanvas
                                tileIndex={representative}
                                grid={grid}
                                spriteWidth={spriteWidth}
                                spriteHeight={spriteHeight}
                                spriteImage={spriteImage}
                                size={20}
                                className="shrink-0 rounded-[2px] border border-[#4A4A4A] bg-[#1A1A1A]"
                                title={representative > 0 ? `대표 타일 #${representative}` : "할당된 타일 없음"}
                              />
                              <input
                                type="text"
                                value={libraryNameDrafts[index] ?? currentName}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setSelectedAutoIndex(index);
                                }}
                                onChange={(event) => {
                                  const value = event.target.value;
                                  setLibraryNameDrafts((drafts) => ({ ...drafts, [index]: value }));
                                }}
                                onBlur={(event) => {
                                  if (cancelingLibraryNameRef.current.has(index)) {
                                    cancelingLibraryNameRef.current.delete(index);
                                    setLibraryNameDrafts((drafts) => ({ ...drafts, [index]: currentName }));
                                    return;
                                  }
                                  const rawName = event.currentTarget.value;
                                  const nextName = rawName.trim();
                                  if (nextName === currentName) {
                                    setLibraryNameDrafts((drafts) => ({ ...drafts, [index]: currentName }));
                                    return;
                                  }
                                  let validationError = "";
                                  if (!nextName) validationError = "이름은 비워둘 수 없습니다.";
                                  else if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(nextName)) {
                                    validationError = "영문자 또는 _로 시작하고 영문자, 숫자, _만 사용할 수 있습니다.";
                                  } else {
                                    const duplicate = (draft?.autoTileSets || []).some((entry, entryIndex) =>
                                      entryIndex !== index &&
                                      String(entry.name || entry["%Name"] || "").toLowerCase() === nextName.toLowerCase()
                                    );
                                    if (duplicate) validationError = "같은 타일셋에 이미 존재하는 이름입니다.";
                                  }
                                  if (validationError) {
                                    setLibraryNameDrafts((drafts) => ({ ...drafts, [index]: currentName }));
                                    showNotice(`${validationError} 원래 이름으로 복원했습니다.`);
                                    return;
                                  }
                                  updateDraft((current) => {
                                    const set = current.autoTileSets[index];
                                    if (!set) return current;
                                    const oldName = set.name || set["%Name"];
                                    set.name = nextName;
                                    set["%Name"] = nextName;
                                    if (current.autoTileMeta && oldName && oldName !== nextName) {
                                      if (current.autoTileMeta[oldName]) {
                                        current.autoTileMeta[nextName] = current.autoTileMeta[oldName];
                                      }
                                      delete current.autoTileMeta[oldName];
                                    }
                                    setLibraryNameDrafts((drafts) => ({ ...drafts, [index]: nextName }));
                                    showNotice(`오토타일 이름을 "${nextName}"(으)로 변경했습니다.`);
                                    return current;
                                  });
                                }}
                                onKeyDown={(event) => {
                                  if (event.nativeEvent.isComposing) return;
                                  if (event.key === "Enter") {
                                    event.preventDefault();
                                    event.currentTarget.blur();
                                  } else if (event.key === "Escape") {
                                    event.preventDefault();
                                    cancelingLibraryNameRef.current.add(index);
                                    setLibraryNameDrafts((drafts) => ({ ...drafts, [index]: currentName }));
                                    event.currentTarget.blur();
                                  }
                                }}
                                className="field h-6 min-w-0 flex-1 px-1 text-[9px]"
                                title={currentName}
                              />
                              <span className="shrink-0 rounded-[2px] border border-[#555] px-1 text-[8px] text-[#AAA]">
                                {draft.autoTileMeta?.[currentName]?.mode ||
                                  (autoTile.tiles.length === 47 ? "47" : autoTile.tiles.length === 16 ? "16" : String(autoTile.tiles.length))}
                              </span>
                            </div>
                          );
                        })}
                        {!draft.autoTileSets?.length && <div className="rounded-[3px] border border-[#3D3D3D] p-2 text-[9px] text-[#888]">오토타일이 없습니다.</div>}
                      </div>
                    </aside>
                    )}
                    </>
                    )}
                  </>
                ) : (
                <aside className="flex w-[340px] shrink-0 flex-col overflow-y-auto border-l border-[#141414] bg-[#292929]">
                  <section className="border-b border-[#171717] p-3">
                    <div className="mb-2 text-[11px] font-bold text-[#E5E5E5]">슬라이싱 / 애니메이션 / 오토타일</div>
                    <div className="mb-1 text-[9px] font-bold uppercase text-[#8E8E8E]">원본 스프라이트</div>
                    <input
                      value={spriteSearch}
                      onChange={(event) => setSpriteSearch(event.target.value)}
                      placeholder="스프라이트 검색"
                      className="field mb-1 h-8 w-full text-[10px]"
                    />
                    <select
                      id="tileset-sprite-select"
                      value={draft.spriteId?.name || ""}
                      onChange={(event) => {
                        const sprite = spriteItems.find((item) => item.name === event.target.value);
                        updateDraft((current) => ({
                          ...current,
                          spriteId: sprite
                            ? { name: sprite.name, path: `sprites/${sprite.name}/${sprite.name}.yy` }
                            : null
                        }));
                      }}
                      className="field h-8 w-full text-[10px]"
                    >
                      <option value="">(미연결)</option>
                      {filteredSprites.map((sprite) => (
                        <option key={sprite.name} value={sprite.name}>
                          {sprite.name} · {sprite.width}×{sprite.height}
                        </option>
                      ))}
                    </select>
                    {draft.spriteId?.name && (
                      <div className="mt-2 flex items-center gap-2 rounded-[3px] border border-[#3D3D3D] bg-[#222222] p-2">
                        <img src={`/local/sprites/${encodeURIComponent(draft.spriteId.name)}/frame/0`} alt="" className="h-10 w-10 object-contain [image-rendering:pixelated]" />
                        <div className="min-w-0">
                          <div className="truncate text-[10px] font-bold text-[#DCDCDC]">{draft.spriteId.name}</div>
                          <div className="text-[9px] text-[#888888]">{spriteWidth}×{spriteHeight}px</div>
                        </div>
                      </div>
                    )}
                    <label className="mt-2 flex items-center gap-2 text-[10px] text-[#CFCFCF]">
                      <input type="checkbox" checked={draft.spriteNoExport !== true}
                        onChange={(event) => updateDraft((current) => ({ ...current, spriteNoExport: !event.target.checked }))} />
                      내보내기 포함 (unchecked 시 spriteNoExport=true)
                    </label>
                  </section>

                  <section className="border-b border-[#171717] p-3">
                    <div className="mb-2 text-[10px] font-bold text-[#DCDCDC]">슬라이싱</div>
                    <div className="grid grid-cols-2 gap-2">
                      {[
                        ["tileWidth", "Tile Width", 1],
                        ["tileHeight", "Tile Height", 1],
                        ["tilexoff", "Offset X", 0],
                        ["tileyoff", "Offset Y", 0],
                        ["tilehsep", "Separation X", 0],
                        ["tilevsep", "Separation Y", 0],
                        ["tilehborder", "Output Border X", 0],
                        ["tilevborder", "Output Border Y", 0]
                      ].map(([field, label, minimum]) => (
                        <label key={field} className="text-[9px] text-[#AFAFAF]">
                          {label}
                          <DeferredInput numeric min={minimum} value={finiteNumber(draft[field], minimum)}
                            onCommit={(rawValue) => updateNumber(field, minimum, rawValue)}
                            className="field mt-1 h-8 w-full text-right text-[10px]" />
                        </label>
                      ))}
                    </div>
                    <label className="mt-2 block text-[9px] text-[#AFAFAF]">
                      Output Columns
                      <DeferredInput numeric min={1} step={1}
                        value={finiteNumber(draft.outColumns, 1)}
                        onCommit={(rawValue) => updateNumber("outColumns", 1, rawValue)}
                        className="field mt-1 h-8 w-full text-right text-[10px]" />
                    </label>
                    {(grid.cols === 0 || grid.rows === 0) && (
                      <div className="mt-2 rounded-[3px] border border-[#8A6733] bg-[#4A402A] px-2 py-1.5 text-[9px] text-[#E0C17B]">
                        경고: 스프라이트 크기에 비해 타일 크기 또는 오프셋이 너무 큽니다. ({grid.cols}×{grid.rows})
                      </div>
                    )}
                  </section>

                  <section className="border-b border-[#171717] p-3">
                    <div className="mb-2 flex items-center gap-2">
                      <div className="text-[10px] font-bold text-[#DCDCDC]">타일 애니메이션</div>
                      <button type="button" onClick={() => {
                        updateDraft((current) => ({
                          ...current,
                          animations: [
                            ...(Array.isArray(current.animations) ? current.animations : []),
                            { name: `Animation ${(Array.isArray(current.animations) ? current.animations.length : 0) + 1}`, frames: [] }
                          ]
                        }));
                        setActiveAnimation((current) => (draft?.animations?.length ?? 1));
                      }} className="secondary-button ml-auto !h-7 !min-h-7 px-2 text-[9px]">
                        <Plus size={11} /> 추가
                      </button>
                    </div>
                    <div className="mb-2 flex gap-1 overflow-x-auto">
                      {(draft.animations || []).map((animation, index) => (
                        <button key={`${animation.name}-${index}`} type="button"
                          onClick={() => {
                            setActiveAnimation(index);
                            setPreviewFrame(0);
                          }}
                          className={`h-7 shrink-0 rounded-[3px] border px-2 text-[9px] ${activeAnimation === index ? "border-[#4E9A68] bg-[#314239] text-[#84CCA1]" : "border-[#464646] bg-[#242424] text-[#AAAAAA]"}`}>
                          {animation.name}
                        </button>
                      ))}
                    </div>
                    <div className="mb-2 flex items-center gap-2">
                      <button type="button" onClick={() => setAnimationMode((value) => !value)}
                        className={`secondary-button !h-7 !min-h-7 px-2 text-[9px] ${animationMode ? "text-[#70D697]" : ""}`}>
                        시트 연동 {animationMode ? "ON" : "OFF"}
                      </button>
                      <label className="ml-auto text-[9px] text-[#AFAFAF]">
                        속도(FPS)
                        <DeferredInput numeric min="1" step="1" value={draft.tileAnimationSpeed}
                          onCommit={(rawValue) => updateNumber("tileAnimationSpeed", 1, rawValue)}
                          className="field ml-1 h-7 w-16 text-right text-[9px]" />
                      </label>
                    </div>
                    {draft.animations?.[activeAnimation] && (
                      <button type="button" disabled={(draft.animations?.length || 0) <= 1}
                        onClick={() => {
                          if ((draft.animations?.length || 0) <= 1) return;
                          updateDraft((current) => {
                            const animations = clone(current.animations || []);
                            animations.splice(activeAnimation, 1);
                            if (!animations.length) animations.push({ name: "Animation 1", frames: [] });
                            current.animations = animations;
                            current.tileAnimationFrames = clone(animations[0].frames || []);
                            return current;
                          });
                          setActiveAnimation((current) => Math.max(0, current - 1));
                        }}
                        className="secondary-button mb-2 !h-7 !min-h-7 px-2 text-[9px] disabled:opacity-40">
                        <Trash2 size={11} /> 애니메이션 삭제
                      </button>
                    )}
                    <div className="overflow-hidden rounded-[4px] border border-[#3E3E3E]">
                      <canvas ref={previewRef} className="block h-[112px] w-full" style={{ imageRendering: "pixelated" }} />
                      <div className="flex h-8 items-center border-t border-[#171717] px-2">
                        <button type="button" onClick={() => setPreviewPlaying((value) => !value)}
                          className="secondary-button !h-7 !min-h-7 px-2 text-[9px]">
                          {previewPlaying ? <Pause size={11} /> : <Play size={11} />}
                          {previewPlaying ? "일시정지" : "재생"}
                        </button>
                        <span className="ml-auto text-[9px] text-[#888888]">
                          {activeFrames.length ? `${activeFrames.length}프레임 · ${draft.tileAnimationSpeed}FPS` : "프레임 없음"}
                        </span>
                      </div>
                    </div>
                    <div className="mt-2 flex min-h-12 items-center gap-1 overflow-x-auto">
                      {activeFrames.map((frame, index) => {
                        const indexValue = frameIndex(frame);
                        return (
                          <div key={`${indexValue}-${index}`} className="group relative flex h-12 w-12 shrink-0 items-center justify-center rounded-[3px] border border-[#444444] bg-[#1E1E1E] text-[9px] text-[#DCDCDC]">
                            <span>#{indexValue ?? "?"}</span>
                            <button type="button" title="이전" onClick={() => {
                              if (index <= 0) return;
                              updateDraft((current) => {
                                const animations = clone(current.animations || []);
                                const frames = clone(animations[activeAnimation]?.frames || []);
                                [frames[index - 1], frames[index]] = [frames[index], frames[index - 1]];
                                animations[activeAnimation].frames = frames;
                                current.animations = animations;
                                if (activeAnimation === 0) current.tileAnimationFrames = frames;
                                return current;
                              });
                            }} className="absolute bottom-0 left-0 hidden h-5 w-5 place-items-center bg-black/70 text-[#DDDDDD] group-hover:grid"><ChevronLeft size={10} /></button>
                            <button type="button" title="다음" onClick={() => {
                              if (index >= activeFrames.length - 1) return;
                              updateDraft((current) => {
                                const animations = clone(current.animations || []);
                                const frames = clone(animations[activeAnimation]?.frames || []);
                                [frames[index], frames[index + 1]] = [frames[index + 1], frames[index]];
                                animations[activeAnimation].frames = frames;
                                current.animations = animations;
                                if (activeAnimation === 0) current.tileAnimationFrames = frames;
                                return current;
                              });
                            }} className="absolute bottom-0 left-5 hidden h-5 w-5 place-items-center bg-black/70 text-[#DDDDDD] group-hover:grid"><ChevronRight size={10} /></button>
                            <button type="button" title="삭제" onClick={() => {
                              updateDraft((current) => {
                                const animations = clone(current.animations || []);
                                const frames = clone(animations[activeAnimation]?.frames || []);
                                frames.splice(index, 1);
                                animations[activeAnimation].frames = frames;
                                current.animations = animations;
                                if (activeAnimation === 0) current.tileAnimationFrames = frames;
                                return current;
                              });
                            }} className="absolute right-0 top-0 hidden h-5 w-5 place-items-center bg-[#7A3535] text-white group-hover:grid"><X size={10} /></button>
                          </div>
                        );
                      })}
                    </div>
                  </section>

                  <section className="p-3">
                    <div className="mb-2 text-[10px] font-bold text-[#DCDCDC]">오토타일</div>
                    {Array.isArray(detail.autoTileSets) && detail.autoTileSets.length ? (
                      <div className="space-y-1">
                        {detail.autoTileSets.map((autoTile, index) => (
                          <button key={`${autoTile.name || "autotile"}-${index}`} type="button"
                            className="flex h-8 w-full items-center rounded-[3px] border border-[#3E3E3E] bg-[#242424] px-2 text-left hover:bg-[#303030]"
                            onClick={() => setHoverStatus(`${autoTile.name || "오토타일"} · 타일 ${Array.isArray(autoTile.tiles) ? autoTile.tiles.filter((value) => value !== 0).length : 0}개`)}>
                            <span className="truncate text-[9px] text-[#DCDCDC]">{autoTile.name || `오토타일 ${index + 1}`}</span>
                            <span className="ml-auto shrink-0 text-[9px] text-[#888888]">{Array.isArray(autoTile.tiles) ? autoTile.tiles.length : 0}타일 · 읽기 전용</span>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <div className="rounded-[3px] border border-[#3D3D3D] bg-[#242424] px-2 py-2 text-[9px] text-[#888888]">
                        저장된 오토타일이 없습니다.
                      </div>
                    )}
                  </section>
                </aside>
                )}
              </div>
            </>
          ) : (
            <div className="grid min-w-0 flex-1 place-items-center text-xs text-[#9E9E9E]">
              왼쪽에서 타일셋을 선택하세요.
            </div>
          )}
        </section>
      </ResourceExplorerTree>

      {createOpen && (
        <div className="fixed inset-0 z-[10050] grid place-items-center bg-black/50 p-4" onPointerDown={() => setCreateOpen(false)}>
          <form onSubmit={createTileSet}
            onPointerDown={(event) => event.stopPropagation()}
            className="w-[420px] max-w-full rounded-[6px] border border-[#555555] bg-[#292929] shadow-2xl">
            <header className="flex h-12 items-center border-b border-[#171717] px-4">
              <h3 className="text-[14px] font-bold text-[#EFEFEF]">새 타일셋</h3>
              <button type="button" aria-label="닫기" onClick={() => setCreateOpen(false)}
                className="ml-auto grid h-7 w-7 place-items-center rounded-[3px] text-[#AFAFAF] hover:bg-[#3A3A3A]"><X size={16} /></button>
            </header>
            <div className="p-4">
              <label className="block text-[10px] text-[#AAAAAA]">
                타일셋 이름
                <input data-explorer-focus value={createName} onChange={(event) => setCreateName(event.target.value)}
                  className="field mt-1 h-9 w-full text-[12px]" placeholder="tlsExample" />
              </label>
              {createError && <div className="mt-2 text-[10px] text-[#F09A9A]">{createError}</div>}
              <div className="mt-3 rounded-[3px] border border-[#3D3D3D] bg-[#232323] px-3 py-2 text-[9px] text-[#999999]">
                기본 크기 32×32, 경계 2px로 생성됩니다.
              </div>
            </div>
            <footer className="flex h-14 items-center justify-end gap-2 border-t border-[#171717] px-4">
              <button type="button" onClick={() => setCreateOpen(false)} className="secondary-button !min-h-9 px-4">취소</button>
              <button type="submit" disabled={creating || Boolean(createError)} className="primary-button !min-h-9 px-4">
                {creating ? "생성 중..." : "생성"}
              </button>
            </footer>
          </form>
        </div>
      )}
      {notice && (
        <div className="fixed bottom-4 left-1/2 z-[10060] -translate-x-1/2 rounded-[4px] border border-[#4A4A4A] bg-[#303030] px-4 py-2 text-[11px] text-[#E5E5E5] shadow-xl">
          {notice}
        </div>
      )}
    </div>
  );
}
