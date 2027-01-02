import { projectSetting } from "../utils/workspace";
import OpenFloatingButton from "../editor-shell/OpenFloatingButton";
import { useAgentResource, useAgentChanges } from "../utils/agentChanges";
import { createRoomLayer } from "../shared/roomLayers.js";
import { resourceItems } from "../utils/resourceItems";
import { hasEditingFocus } from "../utils/editorKeys";
import { AutoSavePaused, useWorkspaceSave } from "../utils/useAutoSaveResource";
import { checkGmlAutoSave } from "../utils/gmlAutoSave";
import { SequenceNumberInput as DeferredNumberInput } from "./SequencePropertyFields";
import { AssetFields, EffectFields, PathFields, RoomText } from "./RoomLayerFields";
import { createGraphic, drawRoomPath, editableGraphic, editableLayer, graphicNames, roomGraphicRenderer, useRoomResources } from "../utils/roomGraphics";
import { drawRoomEffect, previewEffects } from "../utils/roomEffects";
import { useTabEffect } from "../utils/tabActivity";
import { Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { lazyPanel } from "./lazyPanel";
import { ObjectModelMappingInspector, Palette3D, SpatialInspector } from "./room3d/Room3DFields";
import RoomInstanceVariablesPanel from "./RoomInstanceVariablesPanel";
import { modelBuiltEvent, modelVersion } from "./models3d/buildEvents";
import ModelPreviewThumb from "./models3d/ModelPreviewThumb";
import { drawFloorLayer } from "./room3d/floor";
import {
  PROP, CAMERA,
  drawSpatial as drawSpatialRaw,
  footprint as footprintRaw,
  planePose as planePoseRaw,
  patchPlane as patchPlaneRaw,
  projectPoint,
  placementOnPlane,
  visitBounds as visitBoundsRaw,
  isSpatial as isSpatialRaw,
  isCustom3dObject as isCustom3dObjectRaw,
  patchSpatial as patchSpatialRaw,
  valuesOf as valuesOfRaw
} from "./room3d/instances";
import {
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Box,
  Eye,
  EyeOff,
  Folder,
  FolderOpen,
  Grid3X3,
  Lock,
  Magnet,
  Plus,
  Redo2,
  RefreshCw,
  Search,
  Settings,
  Trash2,
  Undo2,
  Unlock
} from "lucide-react";
import ResourceExplorerTree, { buildResourceFolderTree, resourceNameError } from "./ResourceExplorerTree";
import TileDrawToolsPanel from "./TileDrawToolsPanel";
import PanelResizeHandle from "./PanelResizeHandle";
import { GmGmlEditor } from "./GmGmlEditor";
import { openFloatingCodeWindow, publishFloatingCodeSaved, subscribeFloatingCodeSaved } from "./floatingCode/floatingCodeStore";
import {
  createExplorerFolder,
  deleteExplorerFolder,
  explorerRequest,
  moveExplorerResource,
  readFolderContents
} from "./resourceExplorerApi";
import {
  calculateTileGrid,
  decodeTileValue,
  encodeTileValue,
  normalizeTileValue,
  sourcePointToTileCell,
  tileCellToIndex,
  tileIndexToSource
} from "../utils/tileIndex";
import {
  applyAutoTile47,
  applyAutoTile16
} from "../utils/autotileRules";

const ENABLE_3D_QWE_MODES = false;

const readRoomFolderContents = (folderPath) => readFolderContents("room", folderPath);

function finiteNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function cellsWidth(cells) {
  return Array.isArray(cells)
    ? Math.max(1, ...cells.map((row) => (Array.isArray(row) ? row.length : 0)))
    : 1;
}

function cellsHeight(cells) {
  return Array.isArray(cells) ? Math.max(1, cells.length) : 1;
}

function getCenteredPlacementPointInternal(mouseWorld, width, height, originX, originY, gridX, gridY, snapEnabled, controlPressed) {
  const rawX = mouseWorld.x - (finiteNumber(width, 32) / 2 - finiteNumber(originX));
  const rawY = mouseWorld.y - (finiteNumber(height, 32) / 2 - finiteNumber(originY));
  if (snapEnabled && !controlPressed) {
    const stepX = Math.max(1, finiteNumber(gridX, 16));
    const stepY = Math.max(1, finiteNumber(gridY, 16));
    return {
      x: Math.round(rawX / stepX) * stepX,
      y: Math.round(rawY / stepY) * stepY
    };
  }
  return {
    x: Math.round(rawX),
    y: Math.round(rawY)
  };
}

function getOppositeAnchorLocal(handle, left, right, top, bottom) {
  const midX = (left + right) / 2;
  const midY = (top + bottom) / 2;
  switch (handle) {
    case "nw": return { x: right, y: bottom };
    case "n": return { x: midX, y: bottom };
    case "ne": return { x: left, y: bottom };
    case "e": return { x: left, y: midY };
    case "se": return { x: left, y: top };
    case "s": return { x: midX, y: top };
    case "sw": return { x: right, y: top };
    case "w": return { x: right, y: midY };
    default: return { x: midX, y: midY };
  }
}

function ObjectThumbnail({ spriteName }) {
  return spriteName ? (
    <img src={`/local/sprites/${encodeURIComponent(spriteName)}/frame/0`}
      alt="" className="h-6 w-6 shrink-0 object-contain [image-rendering:pixelated]" />
  ) : (
    <Box size={24} strokeWidth={1.7} aria-hidden="true" className="shrink-0 text-[#BFC6DF]" />
  );
}

// Match the Objects explorer's Box icon inside the existing 32×32 hit area.
let objectIconPath;
function drawObjectIcon(ctx) {
  objectIconPath ??= new Path2D("M16 3 L28 10 V22 L16 29 L4 22 V10 Z M28 10 L16 17 L4 10 M16 17 V29");
  ctx.fillStyle = "#272D40";
  ctx.strokeStyle = "#BFC6DF";
  ctx.lineWidth = 2.25;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.fill(objectIconPath);
  ctx.stroke(objectIconPath);
}

function getSpriteTransformMetrics(spriteMeta, fallbackWidth = 32, fallbackHeight = 32) {
  const width = Math.max(1, finiteNumber(spriteMeta?.width, fallbackWidth));
  const height = Math.max(1, finiteNumber(spriteMeta?.height, fallbackHeight));
  const origin = spriteMeta?.origin || {};
  const xorigin = finiteNumber(origin.x, 0);
  const yorigin = finiteNumber(origin.y, 0);
  return { width, height, xorigin, yorigin };
}

function clampTransformScale(value) {
  const sign = value < 0 ? -1 : 1;
  return sign * Math.max(0.05, Math.abs(value));
}

function snapTransformScale(scale, worldSize, gridStep) {
  const sign = scale < 0 ? -1 : 1;
  const step = Math.max(1, finiteNumber(gridStep, 16));
  const snappedWorldSize = Math.max(step, Math.round(Math.abs(scale * worldSize) / step) * step);
  return sign * snappedWorldSize / Math.max(1, Math.abs(worldSize));
}

function calculateSingleTransformScale(gizmo, point, modifiers) {
  const centerHeld = modifiers.centerHeld === true;
  const width = Math.max(1, finiteNumber(gizmo.w ?? gizmo.width, 32));
  const height = Math.max(1, finiteNumber(gizmo.h ?? gizmo.height, 32));
  const startScaleX = finiteNumber(gizmo.initScaleX ?? gizmo.startScaleX, 1);
  const startScaleY = finiteNumber(gizmo.initScaleY ?? gizmo.startScaleY, 1);
  const startRotation = finiteNumber(gizmo.initRotation ?? gizmo.startRotation, 0);
  const pivotWorldX = centerHeld
    ? finiteNumber(gizmo.centerWorldX)
    : finiteNumber(gizmo.anchorWorldX);
  const pivotWorldY = centerHeld
    ? finiteNumber(gizmo.centerWorldY)
    : finiteNumber(gizmo.anchorWorldY);
  const pivotLocalX = centerHeld
    ? finiteNumber(gizmo.centerLocalX ?? gizmo.midX)
    : finiteNumber(gizmo.anchorLocalX);
  const pivotLocalY = centerHeld
    ? finiteNumber(gizmo.centerLocalY ?? gizmo.midY)
    : finiteNumber(gizmo.anchorLocalY);
  const handle = gizmo.handle;
  const rotationRad = startRotation * Math.PI / 180;
  const cos = Math.cos(rotationRad);
  const sin = Math.sin(rotationRad);
  const dxWorld = finiteNumber(point?.x) - pivotWorldX;
  const dyWorld = finiteNumber(point?.y) - pivotWorldY;
  const dxLocal = cos * dxWorld - sin * dyWorld;
  const dyLocal = sin * dxWorld + cos * dyWorld;
  let nextScaleX = startScaleX;
  let nextScaleY = startScaleY;

  if (handle === "e" || handle === "se" || handle === "ne") {
    nextScaleX = clampTransformScale(dxLocal / (centerHeld ? width / 2 : width));
  }
  if (handle === "w" || handle === "sw" || handle === "nw") {
    nextScaleX = clampTransformScale(-dxLocal / (centerHeld ? width / 2 : width));
  }
  if (handle === "s" || handle === "se" || handle === "sw") {
    nextScaleY = clampTransformScale(dyLocal / (centerHeld ? height / 2 : height));
  }
  if (handle === "n" || handle === "ne" || handle === "nw") {
    nextScaleY = clampTransformScale(-dyLocal / (centerHeld ? height / 2 : height));
  }

  if (modifiers.shiftHeld && ["nw", "ne", "se", "sw"].includes(handle)) {
    const initialRatio = Math.abs(startScaleX) / Math.max(0.05, Math.abs(startScaleY));
    const deltaX = Math.abs(nextScaleX - startScaleX);
    const deltaY = Math.abs(nextScaleY - startScaleY);
    if (deltaX >= deltaY) {
      nextScaleY = clampTransformScale(nextScaleX / Math.max(0.05, initialRatio));
    } else {
      nextScaleX = clampTransformScale(nextScaleY * initialRatio);
    }
  }

  if (modifiers.snapEnabled && !modifiers.controlHeld) {
    if (["e", "w", "ne", "nw", "se", "sw"].includes(handle)) {
      nextScaleX = snapTransformScale(nextScaleX, width, modifiers.gridX);
    }
    if (["n", "s", "ne", "nw", "se", "sw"].includes(handle)) {
      nextScaleY = snapTransformScale(nextScaleY, height, modifiers.gridY);
    }
  }

  if (modifiers.shiftHeld && ["nw", "ne", "se", "sw"].includes(handle)) {
    const initialRatio = Math.abs(startScaleX) / Math.max(0.05, Math.abs(startScaleY));
    const signY = nextScaleY < 0 ? -1 : 1;
    nextScaleY = clampTransformScale(signY * Math.abs(nextScaleX) / Math.max(0.05, initialRatio));
  }

  const canvasAngle = -startRotation * Math.PI / 180;
  const anchorCos = Math.cos(canvasAngle);
  const anchorSin = Math.sin(canvasAngle);
  const scaledPivotX = pivotLocalX * nextScaleX;
  const scaledPivotY = pivotLocalY * nextScaleY;
  const rotX = anchorCos * scaledPivotX - anchorSin * scaledPivotY;
  const rotY = anchorSin * scaledPivotX + anchorCos * scaledPivotY;
  return {
    nextScaleX,
    nextScaleY,
    pivotWorldX,
    pivotWorldY,
    pivotLocalX,
    pivotLocalY,
    newX: pivotWorldX - rotX,
    newY: pivotWorldY - rotY
  };
}

const ROTATE_CURSOR_SVGS = (() => {
  const createCursor = (rotation) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><g transform="rotate(${rotation} 12 12)" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 A8 8 0 0 1 17 7" stroke="#111" stroke-width="5"/><path d="M7 17 A8 8 0 0 1 17 7" stroke="#fff" stroke-width="2.5"/><path d="M5 13 L7 17 L11 16" stroke="#111" stroke-width="5"/><path d="M5 13 L7 17 L11 16" stroke="#fff" stroke-width="2.5"/><path d="M19 11 L17 7 L13 8" stroke="#111" stroke-width="5"/><path d="M19 11 L17 7 L13 8" stroke="#fff" stroke-width="2.5"/></g></svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 12 12, crosshair`;
  };
  return {
    nw: createCursor(0),
    ne: createCursor(90),
    se: createCursor(180),
    sw: createCursor(270)
  };
})();

function getRotationCursorAtScreen(screen, geometry) {
  if (!screen || !geometry?.corners) return "crosshair";
  let nearestName = "nw";
  let nearestDistance = Infinity;
  for (const [name, corner] of Object.entries(geometry.corners)) {
    const distance = Math.hypot(screen.x - corner.screen.x, screen.y - corner.screen.y);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearestName = name;
    }
  }
  if (nearestName === "nw") return ROTATE_CURSOR_SVGS.nw;
  if (nearestName === "ne") return ROTATE_CURSOR_SVGS.ne;
  if (nearestName === "se") return ROTATE_CURSOR_SVGS.se;
  return ROTATE_CURSOR_SVGS.sw;
}

// Symbols survive object spreads, but never enter a JSON payload or collide with .yy keys.
const RoomViewport3D = lazyPanel(()=>import("./room3d/RoomViewport3D"), "룸 3D 뷰");
const layerKey = Symbol("room layer");

function metaSignature(draft,camera) {
  return JSON.stringify({
    layer3dNames:draft.layer3dNames,
    floorPlane:draft.floorPlane,
    camera,
    instanceTransforms:draft.instanceTransforms ?? {}
  });
}
function clone(value) {
  const copy = structuredClone(value);
  if (Array.isArray(copy?.layers)) {
    copy.layers.forEach((layer, i) => { layer[layerKey] = value.layers[i][layerKey]; });
  }
  return copy;
}

function getTileIndex(value) {
  return decodeTileValue(value).index;
}

function withTemporaryLayerUids(layers) {
  return layers.map((layer, index) => ({ ...layer, [layerKey]: "layer-" + index }));
}

function draftSignature(draft) {
  return JSON.stringify({ roomSettings: draft.roomSettings, layers: draft.layers });
}

function abgrToCss(value) {
  const uint = Number(value);
  if (!Number.isFinite(uint)) return "#000000";
  const r = uint & 255;
  const g = (uint >>> 8) & 255;
  const b = (uint >>> 16) & 255;
  const a = ((uint >>> 24) & 255) / 255;
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

function cssToAbgr(hex) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(hex));
  if (!match) return null;
  const rgb = Number.parseInt(match[1], 16);
  const r = (rgb >>> 16) & 255;
  const g = (rgb >>> 8) & 255;
  const b = rgb & 255;
  return 0xff000000 + (b << 16) + (g << 8) + r;
}

function abgrToHex(value) {
  const uint = Number(value);
  if (!Number.isFinite(uint)) return "#000000";
  const r = uint & 255;
  const g = (uint >>> 8) & 255;
  const b = (uint >>> 16) & 255;
  return `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

function uniqueInstanceName(existingNames) {
  let name = "";
  do {
    name = `inst_${Math.floor(Math.random() * 0x10000000).toString(16).toUpperCase().padStart(7, "0")}`;
  } while (existingNames.has(name));
  return name;
}

function uniqueAssetName(existingNames) {
  let name = "";
  do {
    name = `graphic_${Math.floor(Math.random() * 0x100000000).toString(16).toUpperCase().padStart(8, "0")}`;
  } while (existingNames.has(name));
  return name;
}

function layerIcon(layer) {
  if (layer.resourceType === "GMRInstanceLayer") return "I";
  if (layer.resourceType === "GMRBackgroundLayer") return "B";
  if (layer.resourceType === "GMRTileLayer") return "T";
  if (layer.resourceType === "GMRAssetLayer") return "A";
  if (layer.resourceType === "GMRPathLayer") return "P";
  if (layer.resourceType === "GMREffectLayer") return "E";
  return "L";
}

function collectVisiblePaletteFolderPaths(items, folders, search = "") {
  const query = String(search).trim().toLocaleLowerCase();
  const filteredItems = (Array.isArray(items) ? items : []).filter((item) => {
    if (!query) return true;
    const name = String(item?.name || "").toLocaleLowerCase();
    const folderPath = String(item?.folderPath ?? item?.folder ?? "").toLocaleLowerCase();
    return name.includes(query) || folderPath.includes(query);
  });
  const { root } = buildResourceFolderTree(
    filteredItems,
    Array.isArray(folders) ? folders : [],
    new Set(),
    null,
    false
  );
  const paths = [];
  const collect = (node) => {
    for (const child of node.children || []) {
      paths.push(child.fullPath);
      collect(child);
    }
  };
  collect(root);
  return paths;
}

const renderItemIcon = () => <Grid3X3 size={14} className="shrink-0 text-[#9EC2A8]" />;

export default function RoomsTab({ active, flushRef, pane, Explorer = ResourceExplorerTree }) {
  const floating = Boolean(pane);
  const root = useRef(null);
  const pauseSave = useContext(AutoSavePaused);
  const [roomView,setRoomView] = useState("XY");
  const view3d=roomView==="3D";
  const plane=view3d ? "XY" : roomView;
  const projection=plane!=="XY";
  const planeViews=useRef(new Map());
  const [models3d,setModels3d] = useState(new Map());
  const [objectMappings3d,setObjectMappings3d] = useState({});
  const [runtime3d,setRuntime3d] = useState(null);
  const [buildRevision,setBuildRevision] = useState(0);
  const [placement3d,setPlacement3d] = useState(null);
  const [palette3dTab,setPalette3dTab] = useState("models");
  const camera3d = useRef(null);
  const savedMeta = useRef("");
  const [items, setItems] = useState([]);
  const [folders, setFolders] = useState([]);
  const [folderCounts, setFolderCounts] = useState({});
  const [selectedName, setSelectedName] = useState(pane?.resourceName ?? "");
  const [detail, setDetail] = useState(null);
  const [draft, setDraft] = useState(null);
  const zUp = draft?.upAxis === "+Z";
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createFolderPath, setCreateFolderPath] = useState("");
  const [creating, setCreating] = useState(false);
  const [autoSaveStatus, setAutoSaveStatus] = useState("saved");
  const [selectedLayerName, setSelectedLayerName] = useState("");
  const [selectedLayerUid, setSelectedLayerUid] = useState("");
  const [selectedInstanceName, setSelectedInstanceName] = useState("");
  const [selectedInstanceIds, setSelectedInstanceIds] = useState([]);
  const [selectedAssetName, setSelectedAssetName] = useState("");
  const [selectedAssetIds, setSelectedAssetIds] = useState([]);
  const [placementObject, setPlacementObjectName] = useState("");
  const placementObjectName=projection ? "" : placementObject;
  const [objectItems, setObjectItems] = useState([]);
  const [convertingObject3d, setConvertingObject3d] = useState(false);
  const object3dMap = useMemo(() => new Map(objectItems.map((o) => [o.name, o])), [objectItems]);
  const isSpatial = useCallback((instance) => isSpatialRaw(instance, object3dMap), [object3dMap]);
  const isCustom3d = useCallback((instance) => isCustom3dObjectRaw(instance, object3dMap), [object3dMap]);
  const valuesOf = (instance, up = zUp) => valuesOfRaw(instance, up, object3dMap);
  const patchSpatial = (instance, patch, initialize = false, up = zUp) => patchSpatialRaw(instance, patch, initialize, up, object3dMap);
  const planePose = (instance, targetPlane, up = zUp) => planePoseRaw(instance, targetPlane, up, object3dMap);
  const patchPlane = (instance, patch, targetPlane, up = zUp) => patchPlaneRaw(instance, patch, targetPlane, up, object3dMap);
  const visitBounds = (instance, models, visit, up = zUp) => visitBoundsRaw(instance, models, visit, up, object3dMap);
  const footprint = (instance, models, targetPlane = "XY", up = zUp) => footprintRaw(instance, models, targetPlane, up, object3dMap);
  const drawSpatial = (ctx, instance, models, screen, zoom, targetPlane, rendered, label, up = zUp) => drawSpatialRaw(ctx, instance, models, screen, zoom, targetPlane, rendered, label, up, object3dMap);
  const [paletteSearch, setPaletteSearch] = useState("");
  const [objectFolders, setObjectFolders] = useState([]);
  const [spriteFolders, setSpriteFolders] = useState([]);
  const [pathFolders, setPathFolders] = useState([]);
  const [paletteFolders, setPaletteFolders] = useState([]);
  const [paletteExpandedFolders, setPaletteExpandedFolders] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(projectSetting("gm_rooms_resource_palette_expanded")) ?? "{}");
      return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
    } catch {
      return {};
    }
  });
  const [spriteItems, setSpriteItems] = useState([]);
  const [pathItems, setPathItems] = useState([]);
  const [tileSetItems, setTileSetItems] = useState([]);
  const [sequenceItems, setSequenceItems] = useState([]);
  const [assetFilter, setAssetFilter] = useState("sprites");
  const [selectedPaletteAsset, setSelectedPaletteAsset] = useState(null);
  const placementSpriteName = projection ? "" : selectedPaletteAsset?.name || "";
  const [resourcePaletteCollapsed, setResourcePaletteCollapsed] = useState(false);
  const [instanceOrderPanelOpen, setInstanceOrderPanelOpen] = useState(() => {
    try {
      return localStorage.getItem("gm_rooms_instance_order_panel_open") === "true";
    } catch {
      return false;
    }
  });
  const paletteWidthKey = floating ? "gm_rooms_floating_palette_width" : "gm_rooms_resource_palette_width";
  const [resourcePaletteWidth, setResourcePaletteWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(paletteWidthKey) ?? 300);
      return Number.isFinite(saved) ? Math.min(420, Math.max(240, saved)) : 300;
    } catch {
      return 300;
    }
  });
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [gridSettings, setGridSettings] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("gm_rooms_grid_settings") || "null");
      if (saved && typeof saved === "object") {
        return {
          gridX: Math.min(512, Math.max(1, Math.round(Number(saved.gridX) || 16))),
          gridY: Math.min(512, Math.max(1, Math.round(Number(saved.gridY) || 16))),
          gridColor: typeof saved.gridColor === "string" ? saved.gridColor : "#FFFFFF",
          gridOpacity: Math.min(1, Math.max(0.1, Number(saved.gridOpacity) || 0.18)),
          visible: saved.visible !== false
        };
      }
    } catch {}
    return { gridX: 16, gridY: 16, gridColor: "#FFFFFF", gridOpacity: 0.18, visible: true };
  });
  const [gridSettingsOpen, setGridSettingsOpen] = useState(false);
  const gridPopoverRef = useRef(null);
  const gridButtonRef = useRef(null);
  const [spacePressed, setSpacePressed] = useState(false);
  const [altPressed, setAltPressed] = useState(false);
  const [canvasSize, setCanvasSize] = useState({ width: 800, height: 600 });
  const [view, setView] = useState({ x: 0, y: 0, zoom: 1 });
  const [tileTool, setTileTool] = useState("brush");
  const [tileMirror, setTileMirror] = useState(false);
  const [tileFlip, setTileFlip] = useState(false);
  const [tileRotate, setTileRotate] = useState(false);
  const [tileStamp, setTileStamp] = useState([[1]]);
  const [tilePaletteMode, setTilePaletteMode] = useState("library");
  const [selectedRoomAutoTile, setSelectedRoomAutoTile] = useState(-1);
  const [selectedRoomBrush, setSelectedRoomBrush] = useState(-1);
  const [tileSelection, setTileSelection] = useState({ startCol: 0, startRow: 0, endCol: 0, endRow: 0 });
  const [tilePaletteZoom, setTilePaletteZoom] = useState(1);
  const [tileHoverCell, setTileHoverCell] = useState(null);
  const [tileRectangleEnd, setTileRectangleEnd] = useState(null);
  const [explorerWidth, setExplorerWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_room_explorer_width"));
      return Number.isFinite(saved) ? Math.min(480, Math.max(180, saved)) : 260;
    } catch {
      return 260;
    }
  });
  const [leftPanelCollapsed, setLeftPanelCollapsed] = useState(() => {
    try {
      return localStorage.getItem("gm_rooms_left_panel_collapsed") === "true";
    } catch {
      return false;
    }
  });
  const [bottomInspectorHeight, setBottomInspectorHeight] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_rooms_bottom_inspector_height"));
      return Number.isFinite(saved) ? Math.min(390, Math.max(160, saved)) : 220;
    } catch {
      return 220;
    }
  });
  const [autoSelectInstances, setAutoSelectInstances] = useState(() => {
    try {
      const saved = localStorage.getItem("gm_rooms_auto_select_instances");
      return saved === null ? true : saved === "true";
    } catch {
      return true;
    }
  });
  const [leftSplitRatio, setLeftSplitRatio] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_rooms_left_split_ratio"));
      return Number.isFinite(saved) ? Math.min(0.95, Math.max(0.05, saved)) : 0.55;
    } catch {
      return 0.55;
    }
  });
  const [roomSettingsOpen, setRoomSettingsOpen] = useState(false);
  const [roomSettingsPosition, setRoomSettingsPosition] = useState({ top: 52, left: 8 });
  const [layerMenuOpen, setLayerMenuOpen] = useState(false);
  const [layerMenuPosition, setLayerMenuPosition] = useState({ top: 52, left: 8 });
  const [transformMode, setTransformMode] = useState("move");
  const [gizmoHud, setGizmoHud] = useState(null);
  const [undoStack, setUndoStack] = useState([]);
  const [redoStack, setRedoStack] = useState([]);
  const [marqueeRect, setMarqueeRect] = useState(null);
  const [hoverScreen, setHoverScreen] = useState(null);
  const [canvasHoverCursor, setCanvasHoverCursor] = useState("default");
  const [placementTransformHover, setPlacementTransformHover] = useState(false);
  const [shiftPressed, setShiftPressed] = useState(false);
  const [controlPressed, setControlPressed] = useState(false);
  const [creationCodeModal, setCreationCodeModal] = useState(null);
  const creationModalRef = useRef(creationCodeModal);
  creationModalRef.current = creationCodeModal;
  const studioRevisions = useRef(new Map());
  const [roomCreationCodeExists, setRoomCreationCodeExists] = useState(false);
  const [instanceCreationCodeExists, setInstanceCreationCodeExists] = useState({});

  const canvasRef = useRef(null);
  const canvasWrapperRef = useRef(null);
  const resourcePanelRef = useRef(null);
  const canvasObserverRef = useRef(null);
  const wheelCleanupRef = useRef(null);
  const viewRef = useRef({ x: 0, y: 0, zoom: 1 });
  const canvasSizeRef = useRef({ width: 800, height: 600 });
  const panRef = useRef(null);
  const dragRef = useRef(null);
  const gizmoRef = useRef(null);
  const marqueeRef = useRef(null);
  const paintRef = useRef(null);
  const tilePaletteRef = useRef(null);
  const tilePaletteDragRef = useRef(null);
  const instanceClipboardRef = useRef([]);
  const assetClipboardRef = useRef([]);
  const roomSettingsButtonRef = useRef(null);
  const roomSettingsPopoverRef = useRef(null);
  const bottomInspectorResizeRef = useRef(null);
  const bottomInspectorWindowMoveRef = useRef(null);
  const bottomInspectorWindowUpRef = useRef(null);
  const bottomInspectorWindowBlurRef = useRef(null);
  const bottomInspectorPreviousBodyStyleRef = useRef(null);
  const layerMenuButtonRef = useRef(null);
  const layerMenuPopoverRef = useRef(null);
  const layerHandleDragRef = useRef(null);
  const layerHandleWindowMoveRef = useRef(null);
  const layerHandleWindowUpRef = useRef(null);
  const layerHandleWindowCancelRef = useRef(null);
  const layerHandleWindowBlurRef = useRef(null);
  const layerDragTimerRef = useRef(null);
  const [layerHandleDragging, setLayerHandleDragging] = useState(-1);
  const [layerDragAnimation, setLayerDragAnimation] = useState(null);
  const instanceOrderDragRef = useRef(null);
  const instanceOrderDragTimerRef = useRef(null);
  const instanceOrderWindowMoveRef = useRef(null);
  const instanceOrderWindowUpRef = useRef(null);
  const instanceOrderWindowCancelRef = useRef(null);
  const instanceOrderWindowBlurRef = useRef(null);
  const [instanceOrderDragAnimation, setInstanceOrderDragAnimation] = useState(null);
  const detailRequestRef = useRef(0);
  const selectedNameRef = useRef("");
  const draftRef = useRef(null);
  const debounceTimerRef = useRef(null);
  const lastSavedSnapshotRef = useRef(new Map());
  const savingNamesRef = useRef(new Map());
  const previewRef = useRef(null);
  const [previewRevision, invalidatePreview] = useState(0);
  const previewFrame = useRef(0);
  const requestPreview = () => {
    if (!previewFrame.current) previewFrame.current = requestAnimationFrame(() => {
      previewFrame.current = 0;
      invalidatePreview(n => n + 1);
    });
  };
  const fxScratch = useRef(null);
  const maskPool = useRef([]);
  const [previewFx, setPreviewFx] = useState(true);
  const [paletteRevision, refreshPalette] = useState(0);
  useAgentChanges(({ paths }) => {
    if (paths.some(path => /^(sprites|paths|objects|tilesets|sequences)\//.test(path))) refreshPalette(n => n + 1);
    if (paths.some(path => /^(scripts|objects)\/(scr|obj)_gma_3d/.test(path))) setBuildRevision(n => n + 1);
  });
  const resources = useRoomResources(active, draft?.layers, selectedPaletteAsset, paletteRevision);
  const renderLayers = useMemo(() => (draft?.layers ?? []).filter(layer => layer.visible === true)
    .sort((a, b) => finiteNumber(b.depth) - finiteNumber(a.depth)), [draft?.layers]);
  const effects = useMemo(() => renderLayers.filter(layer => layer.resourceType === "GMREffectLayer"
    && layer.effectEnabled && layer.effectType), [renderLayers]);
  const deletingNamesRef = useRef(new Set());
  const noticeTimerRef = useRef(null);
  const spriteDetailCacheRef = useRef(new Map());
  const spriteImageCacheRef = useRef(new Map());
  const [imageRevision, setImageRevision] = useState(0);
  const selectedInstanceSet = useMemo(
    () => new Set(selectedInstanceIds.length ? selectedInstanceIds : (selectedInstanceName ? [selectedInstanceName] : [])),
    [selectedInstanceIds, selectedInstanceName]
  );
  const selectedAssetSet = useMemo(
    () => new Set(selectedAssetIds.length ? selectedAssetIds : (selectedAssetName ? [selectedAssetName] : [])),
    [selectedAssetIds, selectedAssetName]
  );
  const selectedLayer = draft?.layers?.find((layer) => (
    selectedLayerUid ? layer[layerKey] === selectedLayerUid : layer.name === selectedLayerName
  )) || draft?.layers?.find((layer) => layer.name === selectedLayerName) || null;
  const selectedTileSet = selectedLayer?.resourceType === "GMRTileLayer"
    ? tileSetItems.find((item) => item.name === selectedLayer.tilesetId?.name) || null
    : null;
  const selectedInstance = draft?.layers
    ?.flatMap((layer) => Array.isArray(layer.instances) ? layer.instances : [])
    ?.find((instance) => instance.name === selectedInstanceName) || null;
  const layer3d = selectedLayer?.resourceType === "GMRInstanceLayer" && draft.layer3dNames.includes(selectedLayer.name);
  const hasSpatialRoom = useMemo(() => !!draft?.layer3dNames.length ||
    !!draft?.layers.some(layer => layer.instances?.some(isSpatial)), [draft?.layer3dNames, draft?.layers, isSpatial]);
  const needsModels = view3d || hasSpatialRoom;
  useEffect(()=>{ setPlacement3d(null); },[selectedLayerUid,layer3d]);
  const selectedGraphics = useMemo(() => (draft?.layers ?? [])
    .filter(layer => layer.resourceType === "GMRAssetLayer" && layer.visible !== false)
    .flatMap(layer => (layer.assets ?? []).filter(asset => editableGraphic(asset) && selectedAssetSet.has(asset.name))
      .map(asset => ({ asset, locked: layer.hierarchyFrozen }))), [draft?.layers, selectedAssetSet]);
  const selectedAsset = selectedGraphics.find(({ asset }) => asset.name === selectedAssetName)?.asset;
  const assetLocked = selectedGraphics.some(item => item.locked);
  const canTransformAssets = !projection && selectedGraphics.length > 0 && !assetLocked && !selectedGraphics.some(item => item.asset.frozen);
  const inspectorVisible = selectedInstanceIds.length > 0
    || Boolean(selectedInstanceName)
    || selectedAssetIds.length > 0
    || Boolean(selectedAssetName)
    || ["GMRBackgroundLayer", "GMRPathLayer", "GMREffectLayer"].includes(selectedLayer?.resourceType);

  const showNotice = useCallback((message) => {
    window.clearTimeout(noticeTimerRef.current);
    setNotice(message);
    noticeTimerRef.current = window.setTimeout(() => setNotice(""), 3000);
  }, []);

  const listVersion = useRef(0);
  const reload = useCallback(async (options = {}) => {
    if (floating) return;
    const version = ++listVersion.current;
    if (!options.silent) setLoading(true);
    setLoadError("");
    try {
      const data = await explorerRequest("/local/rooms");
      if (version !== listVersion.current) return;
      const nextItems = resourceItems(data.items);
      setItems(nextItems);
      setFolders(Array.isArray(data.folders) ? data.folders : []);
      setFolderCounts(data.folderCounts && typeof data.folderCounts === "object" ? data.folderCounts : {});
      setSelectedName((current) => nextItems.some((item) => item.name === current) ? current : "");
    } catch (error) {
      if (version !== listVersion.current) return;
      setLoadError(error instanceof Error ? error.message : "룸 목록을 불러오지 못했습니다.");
    } finally {
      if (version === listVersion.current) setLoading(false);
    }
  }, [floating]);

  useEffect(()=>{
    const onAxisChanged = event => {
      const upAxis = event?.detail?.upAxis;
      if (upAxis !== "+Z" && upAxis !== "-Y") return;
      setDraft(prev => {
        if (!prev) return prev;
        const next = { ...prev, upAxis, floorPlane: upAxis === "+Z" ? "XY" : "XZ" };
        draftRef.current = next;
        return next;
      });
      setBuildRevision(n => n + 1);
    };
    window.addEventListener("gma-up-axis-changed", onAxisChanged);
    const onObjects3dChanged = () => {
      setPaletteRevision((n) => n + 1);
      setBuildRevision((n) => n + 1);
    };
    window.addEventListener("gma-objects-3d-changed", onObjects3dChanged);
    return () => {
      window.removeEventListener("gma-up-axis-changed", onAxisChanged);
      window.removeEventListener("gma-objects-3d-changed", onObjects3dChanged);
    };
  },[]);

  useEffect(()=>{
    if (!active || !needsModels) return;
    const refresh=()=>setBuildRevision(n=>n+1);
    window.addEventListener(modelBuiltEvent,refresh);
    return ()=>window.removeEventListener(modelBuiltEvent,refresh);
  },[active,needsModels]);

  useEffect(()=>{
    if (!active || !needsModels) return;
    const controller = new AbortController();
    const read = async url=>{
      const response=await fetch(url,{signal:controller.signal,cache:"no-store"});
      if (!response.ok) throw new Error("3D 모델 목록을 불러오지 못했습니다.");
      return response.json();
    };
    Promise.all([
      read("/local/models3d?bounds=1"),
      read("/local/models3d/runtime-status"),
      read("/local/models3d/object-mappings").catch(()=>({mappings:{}}))
    ]).then(([list,runtime,mapRes])=>{
      if (controller.signal.aborted) return;
      setModels3d(new Map(list.models.filter(m=>m.build).map(m=>[m.name,{...m,version:modelVersion(m)}])));
      setRuntime3d(runtime);
      setObjectMappings3d(mapRes?.mappings && typeof mapRes.mappings === "object" ? mapRes.mappings : {});
    }).catch(error=>{if (!controller.signal.aborted) showNotice(error.message);});
    return ()=>controller.abort();
  },[active,needsModels,showNotice,buildRevision]);

  useEffect(() => {
    if (active) void reload();
  }, [active, reload]);

  const agentRevision = useAgentResource("rooms", selectedName, reload,
    () => autoSaveStatus !== "saved" || creationCodeModal || previewRef.current || savingNamesRef.current.has(selectedName) ||
      (draftRef.current && draftSignature(draftRef.current) !== lastSavedSnapshotRef.current.get(selectedName)), showNotice);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    spriteDetailCacheRef.current.clear();
    spriteImageCacheRef.current.clear();
    const { signal } = controller;
    const read = async url => {
      const response = await fetch(url, { signal });
      if (!response.ok) throw new Error(`${url} (HTTP ${response.status})`);
      return response.json();
    };
    const report = error => {
      if (!signal.aborted) showNotice(`리소스 로드 실패 · ${error.message}`);
    };
    read("/local/objects").then(objects => {
      if (signal.aborted) return;
      setObjectItems(resourceItems(objects.items));
      setObjectFolders(objects.folders ?? []);
    }).catch(report);
    read("/local/paths").then(paths => {
      if (signal.aborted) return;
      setPathItems(resourceItems(paths.items));
      setPathFolders(paths.folders ?? []);
    }).catch(report);
    read("/local/resource-palette").then(palette => {
      if (signal.aborted) return;
      setTileSetItems(palette.tilesets ?? []);
      setSequenceItems(palette.sequences ?? []);
      setPaletteFolders(palette.virtualFolders ?? palette.folders ?? []);
    }).catch(report);

    async function loadSprites() {
      const page = offset => read("/local/sprites?limit=120&offset=" + offset);
      const first = await page(0);
      if (signal.aborted) return;
      setSpriteFolders(first.virtualFolders ?? first.folders ?? []);
      if (!Array.isArray(first.items) || !(first.limit > 0)) throw new Error("스프라이트 목록 응답 오류");
      let items = resourceItems(first.items);
      setSpriteItems(items);
      // Leave connections free for room details and visible thumbnails.
      for (let offset = first.limit; offset < first.total; offset += 2 * first.limit) {
        const batch = [page(offset)];
        if (offset + first.limit < first.total) batch.push(page(offset + first.limit));
        const pages = await Promise.all(batch);
        if (signal.aborted) return;
        items = items.concat(...pages.map(result => resourceItems(result.items)));
        setSpriteItems(items);
      }
    }
    loadSprites().catch(report);
    return () => controller.abort();
  }, [active, showNotice, paletteRevision]);

  useEffect(() => {
    if (selectedLayer?.resourceType === "GMRAssetLayer") {
      setAssetFilter("sprites");
    }
  }, [selectedLayerUid, selectedLayerName, selectedLayer?.resourceType]);

  useEffect(() => {
    try {
      localStorage.setItem(projectSetting("gm_rooms_resource_palette_expanded"), JSON.stringify(paletteExpandedFolders));
    } catch {}
  }, [paletteExpandedFolders]);

  useEffect(() => {
    try {
      localStorage.setItem("gm_rooms_grid_settings", JSON.stringify(gridSettings));
    } catch {}
  }, [gridSettings]);

  useTabEffect(() => {
    if (!gridSettingsOpen) return;
    const handleOutsidePointer = (event) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (!gridPopoverRef.current?.contains(target) && !gridButtonRef.current?.contains(target)) {
        setGridSettingsOpen(false);
      }
    };
    window.addEventListener("pointerdown", handleOutsidePointer, true);
    return () => {
      window.removeEventListener("pointerdown", handleOutsidePointer, true);
    };
  }, [gridSettingsOpen]);

  useEffect(() => {
    try {
      localStorage.setItem("gm_rooms_instance_order_panel_open", String(instanceOrderPanelOpen));
    } catch {}
  }, [instanceOrderPanelOpen]);

  useEffect(() => {
    try {
      localStorage.setItem("gm_rooms_left_panel_collapsed", String(leftPanelCollapsed));
    } catch {}
  }, [leftPanelCollapsed]);

  useEffect(() => {
    try {
      localStorage.setItem("gm_rooms_bottom_inspector_height", String(bottomInspectorHeight));
    } catch {}
  }, [bottomInspectorHeight]);

  useTabEffect(() => () => {
    bottomInspectorResizeRef.current = null;
    if (bottomInspectorWindowMoveRef.current) {
      window.removeEventListener("pointermove", bottomInspectorWindowMoveRef.current);
      bottomInspectorWindowMoveRef.current = null;
    }
    if (bottomInspectorWindowUpRef.current) {
      window.removeEventListener("pointerup", bottomInspectorWindowUpRef.current);
      window.removeEventListener("pointercancel", bottomInspectorWindowUpRef.current);
      bottomInspectorWindowUpRef.current = null;
    }
    if (bottomInspectorWindowBlurRef.current) {
      window.removeEventListener("blur", bottomInspectorWindowBlurRef.current);
      bottomInspectorWindowBlurRef.current = null;
    }
    if (bottomInspectorPreviousBodyStyleRef.current) {
      document.body.style.userSelect = bottomInspectorPreviousBodyStyleRef.current.userSelect;
      document.body.style.cursor = bottomInspectorPreviousBodyStyleRef.current.cursor;
      bottomInspectorPreviousBodyStyleRef.current = null;
    }
  }, []);

  useEffect(() => {
    setPlacement3d(null);
    camera3d.current = null;
    if (!selectedName) {
      detailRequestRef.current++;
      setDetailLoading(false);
      window.clearTimeout(debounceTimerRef.current);
      selectedNameRef.current = "";
      draftRef.current = null;
      setDetail(null);
      setDraft(null);
      setSelectedLayerName("");
      setSelectedLayerUid("");
      setSelectedInstanceName("");
      setSelectedInstanceIds([]);
      setSelectedAssetName("");
      setSelectedAssetIds([]);
      setPlacementObjectName("");
      setSelectedPaletteAsset(null);
      setAutoSaveStatus("saved");
      return;
    }
    const retainedLayer = selectedNameRef.current === selectedName ? selectedLayerName : "";
    selectedNameRef.current = selectedName;
    setDraft(null);
    draftRef.current = null;
    previewRef.current = null;
    setSelectedPaletteAsset(null);
    window.clearTimeout(debounceTimerRef.current);
    setDetailLoading(true);
    setSelectedInstanceName("");
    setSelectedInstanceIds([]);
    setSelectedAssetName("");
    setSelectedAssetIds([]);
    setUndoStack([]);
    setRedoStack([]);
    setPlacementObjectName("");
    setSelectedLayerUid("");
    setRoomCreationCodeExists(false);
    const request = ++detailRequestRef.current;
    const url = "/local/rooms/"+encodeURIComponent(selectedName);
    Promise.all([fetch(url,{cache:"no-store"}),fetch(url+"/meta3d",{cache:"no-store"})])
      .then(async ([response,metaResponse]) => {
        if (!metaResponse.ok) throw new Error("룸 3D 설정을 읽을 수 없습니다.");
        const meta = await metaResponse.json();
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "룸 정보를 불러오지 못했습니다.");
        if (request !== detailRequestRef.current) return;
        studioRevisions.current.set(selectedName, data.studioRevision ?? 0);
        const nextDraft = {
          layer3dNames: meta.layer3dNames,
          upAxis: meta.upAxis,
          floorPlane: meta.floorPlane ?? (meta.upAxis === "+Z" ? "XY" : "XZ"),
          instanceTransforms: meta.instanceTransforms ?? {},
          roomSettings: {
            Width: Math.max(1, Number(data.roomSettings?.Width ?? 1366) || 1366),
            Height: Math.max(1, Number(data.roomSettings?.Height ?? 768) || 768),
            persistent: data.roomSettings?.persistent === true
          },
          layers: withTemporaryLayerUids(Array.isArray(data.layers) ? data.layers : [])
        };
        const snapshot = draftSignature(nextDraft);
        camera3d.current = meta.camera;
        savedMeta.current = metaSignature(nextDraft,meta.camera);
        lastSavedSnapshotRef.current.set(selectedName, snapshot);
        draftRef.current = nextDraft;
        setDetail(data);
        setDraft(nextDraft);
        const initialLayer = nextDraft.layers.find(layer => layer.name === retainedLayer) || nextDraft.layers.find((layer) => layer.visible !== false) || nextDraft.layers[0] || null;
        setSelectedLayerName(initialLayer?.name || "");
        setSelectedLayerUid(initialLayer?.[layerKey] || "");
        setAutoSaveStatus("saved");
        fetch(`/local/rooms/${encodeURIComponent(selectedName)}/creation-code`)
          .then((response) => response.ok ? response.json() : null)
          .then((codeData) => {
            if (request === detailRequestRef.current && codeData) setRoomCreationCodeExists(codeData.exists === true);
          })
          .catch(() => {});
      })
      .catch((error) => {
        if (request === detailRequestRef.current) {
          showNotice(error instanceof Error ? error.message : "룸 정보를 불러오지 못했습니다.");
          if (floating) setLoadError(error.message || "룸 정보를 불러오지 못했습니다.");
          setDetail(null);
          setDraft(null);
        }
      })
      .finally(() => {
        if (request === detailRequestRef.current) setDetailLoading(false);
      });
  }, [selectedName, showNotice, agentRevision, floating]);

  const saveRoomNow = useCallback((name, snapshotOverride = null, keepalive = false, metaOverride = null) => {
    if (!name || deletingNamesRef.current.has(name)) return Promise.resolve(false);
    const snapshot = snapshotOverride || (draftRef.current ? draftSignature(draftRef.current) : "");
    if (!snapshot) return Promise.resolve(false);
    const meta = metaOverride ?? (draftRef.current ? metaSignature(draftRef.current, camera3d.current) : savedMeta.current);
    if (!savingNamesRef.current.has(name) && lastSavedSnapshotRef.current.get(name) === snapshot && savedMeta.current === meta) {
      if (selectedNameRef.current === name) setAutoSaveStatus("saved");
      return Promise.resolve(true);
    }
    const pending = savingNamesRef.current.get(name);
    if (pending) return pending.then(ok => ok && saveRoomNow(name, snapshot, keepalive, meta));
    if (selectedNameRef.current === name) setAutoSaveStatus("saving");
    const url = "/local/rooms/"+encodeURIComponent(name);
    const put = async (path,body) => {
        const headers = {"Content-Type":"application/json"};
        if (path === url) headers["X-GMA-Studio-Revision"] = String(studioRevisions.current.get(name) ?? 0);
        const response = await fetch(path,{method:"PUT",headers,body,keepalive});
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "룸을 저장하지 못했습니다.");
    };
    const request = (async ()=>{
        if (lastSavedSnapshotRef.current.get(name) !== snapshot) {
          await put(url,snapshot);
          lastSavedSnapshotRef.current.set(name,snapshot);
        }
        if (savedMeta.current !== meta) {
          await put(url+"/meta3d",meta);
          savedMeta.current = meta;
        }
        if (selectedNameRef.current === name) {
          const currentDraft = draftRef.current;
          const stillClean = !currentDraft || (
            draftSignature(currentDraft) === snapshot &&
            metaSignature(currentDraft, camera3d.current) === meta
          );
          setAutoSaveStatus(stillClean ? "saved" : "dirty");
        }
        return true;
      })()
      .catch((error) => {
        if (selectedNameRef.current === name) setAutoSaveStatus("error");
        showNotice(error instanceof Error ? error.message : "룸을 저장하지 못했습니다.");
        return false;
      })
      .finally(() => savingNamesRef.current.delete(name));
    savingNamesRef.current.set(name, request);
    return request;
  }, [showNotice]);

  useEffect(() => {
    if (pauseSave) {
      window.clearTimeout(debounceTimerRef.current);
      return;
    }
    if (!draft || !active || draft !== draftRef.current) return;
    const snapshot = draftSignature(draft);
    const saved = lastSavedSnapshotRef.current.get(selectedName) || "";
    window.clearTimeout(debounceTimerRef.current);
    if (snapshot === saved && savedMeta.current === metaSignature(draft,camera3d.current) && !savingNamesRef.current.has(selectedName)) {
      if (!savingNamesRef.current.has(selectedName)) setAutoSaveStatus("saved");
      return;
    }
    setAutoSaveStatus("dirty");
    const targetName = selectedName;
    debounceTimerRef.current = window.setTimeout(() => {
      if (selectedNameRef.current !== targetName || !draftRef.current) return;
      void saveRoomNow(targetName, draftSignature(draftRef.current), false, metaSignature(draftRef.current, camera3d.current));
    }, 700);
    return () => window.clearTimeout(debounceTimerRef.current);
  }, [draft, selectedName, active, saveRoomNow, pauseSave]);

  const flushCurrentRoom = useCallback(async (event) => {
    window.clearTimeout(debounceTimerRef.current);
    const name = selectedNameRef.current;
    if (!name || !draftRef.current || deletingNamesRef.current.has(name)) return true;
    do {
      const snapshot = draftSignature(draftRef.current);
      if (!await saveRoomNow(name, snapshot, event?.type === "pagehide")) return false;
      if (name !== selectedNameRef.current || !draftRef.current) return false;
    } while (lastSavedSnapshotRef.current.get(name) !== draftSignature(draftRef.current) ||
      savedMeta.current !== metaSignature(draftRef.current,camera3d.current));
    return true;
  }, [saveRoomNow]);

  useWorkspaceSave(() => flushRef?.current?.() ?? flushCurrentRoom(), draft ? autoSaveStatus : "idle");

  const cameraChanged = useCallback(camera=>{
    camera3d.current = camera;
    window.clearTimeout(debounceTimerRef.current);
    if (floating) setAutoSaveStatus("dirty");
    if (pauseSave) return;
    debounceTimerRef.current = window.setTimeout(()=>void flushCurrentRoom(),700);
  },[flushCurrentRoom,floating,pauseSave]);

  useEffect(()=>{
    if (!flushRef) return;
    flushRef.current = () => {
      document.activeElement?.blur();
      return flushCurrentRoom();
    };
    return ()=>{ flushRef.current=null; };
  },[flushRef,flushCurrentRoom]);

  useEffect(() => {
    if (!active && !floating) flushCurrentRoom();
  }, [active, floating, flushCurrentRoom]);

  useEffect(() => {
    if (floating) return; // The shell owns leave, discard and unload.
    const handleBeforeUnload = (event) => {
      const name = selectedNameRef.current;
      const current = draftRef.current;
      if (!name || !current || deletingNamesRef.current.has(name)) return;
      const snapshot = draftSignature(current);
      const meta = metaSignature(current, camera3d.current);
      const roomDirty = lastSavedSnapshotRef.current.get(name) !== snapshot;
      const metaDirty = savedMeta.current !== meta;
      if (!roomDirty && !metaDirty && !savingNamesRef.current.has(name)) return;
      // Chromium drops keepalive requests larger than 64KB; warn before closing large rooms or active saves.
      if (savingNamesRef.current.has(name) || new Blob([snapshot]).size + new Blob([meta]).size > 60_000) {
        event.preventDefault();
        return;
      }
      void saveRoomNow(name, snapshot, true, meta);
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    window.addEventListener("pagehide", flushCurrentRoom);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      window.removeEventListener("pagehide", flushCurrentRoom);
    };
  }, [flushCurrentRoom, saveRoomNow, floating]);

  const reapplyActiveRotateModifier = (centerHeld, shiftHeld) => {
    const gizmo = gizmoRef.current;
    if (!gizmo || gizmo.type !== "rotate") return;
    const point = gizmo.lastWorld || gizmo.startWorld;
    if (!point) return;
    const pivotX = centerHeld ? finiteNumber(gizmo.centerWorldX) : finiteNumber(gizmo.baseWorld?.x);
    const pivotY = centerHeld ? finiteNumber(gizmo.centerWorldY) : finiteNumber(gizmo.baseWorld?.y);
    const startPointerAngle = centerHeld
      ? finiteNumber(gizmo.startCenterPointerAngle)
      : finiteNumber(gizmo.startPointerAngle);
    const currentPointerAngle = Math.atan2(point.y - pivotY, point.x - pivotX);
    let deltaDegrees = (currentPointerAngle - startPointerAngle) * 180 / Math.PI;
    if (shiftHeld) deltaDegrees = Math.round(deltaDegrees / 15) * 15;
    let nextRotation = finiteNumber(gizmo.startRotation, 0) - deltaDegrees;
    if (shiftHeld) nextRotation = Math.round(nextRotation / 15) * 15;

    const nextDraft = { ...(previewRef.current?.draft ?? draftRef.current) };
    if (!nextDraft) return;
    nextDraft.layers = nextDraft.layers.map((layer) => layer.resourceType !== "GMRInstanceLayer" ? layer : ({
      ...layer,
      instances: Array.isArray(layer.instances)
        ? layer.instances.map((instance) => instance.name === gizmo.name
          ? (() => {
              if (!centerHeld) {
                return patchPlane(instance,{
                  x: finiteNumber(gizmo.startX),
                  y: finiteNumber(gizmo.startY),
                  rotation: nextRotation
                },plane,zUp);
              }
              const rotationRad = -nextRotation * Math.PI / 180;
              const cos = Math.cos(rotationRad);
              const sin = Math.sin(rotationRad);
              const scaledMidX = finiteNumber(gizmo.midX, 0) * finiteNumber(gizmo.startScaleX, 1);
              const scaledMidY = finiteNumber(gizmo.midY, 0) * finiteNumber(gizmo.startScaleY, 1);
              const rotCenterX = cos * scaledMidX - sin * scaledMidY;
              const rotCenterY = sin * scaledMidX + cos * scaledMidY;
              return patchPlane(instance,{
                x: finiteNumber(gizmo.centerWorldX) - rotCenterX,
                y: finiteNumber(gizmo.centerWorldY) - rotCenterY,
                rotation: nextRotation
              },plane,zUp);
            })()
          : instance)
        : layer.instances
    }));
    previewDraft(nextDraft);
  };

  const reapplyActiveScaleModifier = (centerHeld, controlHeld, shiftHeld) => {
    const gizmo = gizmoRef.current;
    if (!gizmo || !["scale", "group-scale", "asset-scale", "asset-group-scale"].includes(gizmo.type)) return;
    const point = gizmo.lastWorld || gizmo.startWorld;
    if (!point) return;
    if (gizmo.type === "asset-scale") {
      const result = calculateSingleTransformScale(gizmo, point, {
        centerHeld,
        controlHeld: controlHeld || centerHeld,
        shiftHeld,
        snapEnabled,
        gridX: gridSettings.gridX,
        gridY: gridSettings.gridY
      });
      previewGraphics(asset => asset.name !== gizmo.name ? asset : {
        ...asset, x: result.newX, y: result.newY, scaleX: result.nextScaleX, scaleY: result.nextScaleY
      });
      return;
    }
    if (gizmo.type === "asset-group-scale") {
      const handle = gizmo.handle;
      const pivotX = centerHeld ? finiteNumber(gizmo.centerWorldX) : finiteNumber(gizmo.anchorWorldX);
      const pivotY = centerHeld ? finiteNumber(gizmo.centerWorldY) : finiteNumber(gizmo.anchorWorldY);
      const dx = point.x - pivotX;
      const dy = point.y - pivotY;
      const groupW = Math.max(1, finiteNumber(gizmo.groupW, 1));
      const groupH = Math.max(1, finiteNumber(gizmo.groupH, 1));
      const divisorX = centerHeld ? groupW / 2 : groupW;
      const divisorY = centerHeld ? groupH / 2 : groupH;
      let factorX = 1;
      let factorY = 1;
      if (["e", "se", "ne"].includes(handle)) factorX = dx / divisorX;
      if (["w", "sw", "nw"].includes(handle)) factorX = -dx / divisorX;
      if (["s", "se", "sw"].includes(handle)) factorY = dy / divisorY;
      if (["n", "ne", "nw"].includes(handle)) factorY = -dy / divisorY;
      const clampFactor = (value) => {
        const sign = value < 0 ? -1 : 1;
        return sign * Math.max(0.05, Math.abs(value));
      };
      factorX = clampFactor(factorX);
      factorY = clampFactor(factorY);
      if (shiftHeld && ["nw", "ne", "se", "sw"].includes(handle)) {
        const ratio = groupW / Math.max(1, groupH);
        const deltaX = Math.abs(factorX - 1);
        const deltaY = Math.abs(factorY - 1);
        if (deltaX >= deltaY) factorY = clampFactor(factorX / ratio);
        else factorX = clampFactor(factorY * ratio);
      }
      if (snapEnabled && !controlHeld && !centerHeld) {
        if (["e", "w", "ne", "nw", "se", "sw"].includes(handle)) {
          factorX = (factorX < 0 ? -1 : 1)
            * Math.max(Math.max(1, finiteNumber(gridSettings.gridX, 16)), Math.round(Math.abs(factorX * groupW) / Math.max(1, finiteNumber(gridSettings.gridX, 16))) * Math.max(1, finiteNumber(gridSettings.gridX, 16))) / groupW;
        }
        if (["n", "s", "ne", "nw", "se", "sw"].includes(handle)) {
          factorY = (factorY < 0 ? -1 : 1)
            * Math.max(Math.max(1, finiteNumber(gridSettings.gridY, 16)), Math.round(Math.abs(factorY * groupH) / Math.max(1, finiteNumber(gridSettings.gridY, 16))) * Math.max(1, finiteNumber(gridSettings.gridY, 16))) / groupH;
        }
      }
      if (shiftHeld && ["nw", "ne", "se", "sw"].includes(handle)) {
        const ratio = groupW / Math.max(1, groupH);
        factorY = clampFactor((factorY < 0 ? -1 : 1) * Math.abs(factorX) / ratio);
      }
      const names = new Set(gizmo.names || []);
      previewGraphics(asset => {
        if (!names.has(asset.name)) return asset;
        const initial = gizmo.startStates?.get(asset.name);
        if (!initial) return asset;
        return {
          ...asset,
          x: pivotX + (finiteNumber(initial.x) - pivotX) * factorX,
          y: pivotY + (finiteNumber(initial.y) - pivotY) * factorY,
          scaleX: finiteNumber(initial.scaleX, 1) * factorX,
          scaleY: finiteNumber(initial.scaleY, 1) * factorY
        };
      });
      return;
    }
    const clampScale = (value) => {
      const sign = value < 0 ? -1 : 1;
      return sign * Math.max(0.05, Math.abs(value));
    };

    if (gizmo.type === "group-scale") {
      gizmo.lastWorld = point;
      const handle = gizmo.handle;
      const pivotX = centerHeld ? finiteNumber(gizmo.centerWorldX) : finiteNumber(gizmo.anchorWorldX);
      const pivotY = centerHeld ? finiteNumber(gizmo.centerWorldY) : finiteNumber(gizmo.anchorWorldY);
      const dx = point.x - pivotX;
      const dy = point.y - pivotY;
      const groupW = Math.max(1, finiteNumber(gizmo.groupW, 1));
      const groupH = Math.max(1, finiteNumber(gizmo.groupH, 1));
      const divisorX = centerHeld ? groupW / 2 : groupW;
      const divisorY = centerHeld ? groupH / 2 : groupH;
      let factorX = 1;
      let factorY = 1;
      if (handle === "e" || handle === "se" || handle === "ne") factorX = dx / divisorX;
      if (handle === "w" || handle === "sw" || handle === "nw") factorX = -dx / divisorX;
      if (handle === "s" || handle === "se" || handle === "sw") factorY = dy / divisorY;
      if (handle === "n" || handle === "ne" || handle === "nw") factorY = -dy / divisorY;
      factorX = clampScale(factorX);
      factorY = clampScale(factorY);
      if (shiftHeld && ["nw", "ne", "se", "sw"].includes(handle)) {
        const deltaX = Math.abs(factorX - 1);
        const deltaY = Math.abs(factorY - 1);
        if (deltaX >= deltaY) factorY = clampScale(factorX);
        else factorX = clampScale(factorY);
      }
      if (!controlHeld && snapEnabled) {
        const snapX = Math.max(1, finiteNumber(gridSettings.gridX, 16));
        const snapY = Math.max(1, finiteNumber(gridSettings.gridY, 16));
        const snappedW = Math.max(snapX, Math.round(Math.abs(factorX * groupW) / snapX) * snapX);
        const snappedH = Math.max(snapY, Math.round(Math.abs(factorY * groupH) / snapY) * snapY);
        if (["e", "w", "ne", "nw", "se", "sw"].includes(handle)) factorX = (factorX < 0 ? -1 : 1) * snappedW / groupW;
        if (["n", "s", "ne", "nw", "se", "sw"].includes(handle)) factorY = (factorY < 0 ? -1 : 1) * snappedH / groupH;
      }
      const nextDraft = { ...(previewRef.current?.draft ?? draftRef.current) };
      if (!nextDraft) return;
      const names = new Set(gizmo.names || []);
      nextDraft.layers = nextDraft.layers.map((layer) => layer.resourceType !== "GMRInstanceLayer" ? layer : ({
        ...layer,
        instances: Array.isArray(layer.instances)
          ? layer.instances.map((instance) => {
              if (!names.has(instance.name)) return instance;
              const initial = gizmo.startStates?.get(instance.name);
              if (!initial) return instance;
              return patchPlane(instance,{
                x: pivotX + (finiteNumber(initial.x) - pivotX) * factorX,
                y: pivotY + (finiteNumber(initial.y) - pivotY) * factorY,
                scaleX: finiteNumber(initial.scaleX, 1) * factorX,
                scaleY: finiteNumber(initial.scaleY, 1) * factorY
              },plane,zUp);
            })
          : layer.instances
      }));
      previewDraft(nextDraft);
      return;
    }

    const result = calculateSingleTransformScale(gizmo, point, {
      centerHeld,
      controlHeld,
      shiftHeld,
      snapEnabled,
      gridX: gridSettings.gridX,
      gridY: gridSettings.gridY
    });
    const nextDraft = { ...(previewRef.current?.draft ?? draftRef.current) };
    if (!nextDraft) return;
    nextDraft.layers = nextDraft.layers.map((layer) => layer.resourceType !== "GMRInstanceLayer" ? layer : ({
      ...layer,
      instances: Array.isArray(layer.instances)
        ? layer.instances.map((instance) => instance.name === gizmo.name
          ? patchPlane(instance,{
              x: result.newX,
              y: result.newY,
              scaleX: result.nextScaleX,
              scaleY: result.nextScaleY
            },plane,zUp)
          : instance)
        : layer.instances
    }));
    previewDraft(nextDraft);
  };

  useTabEffect(() => {
    const shell = root.current?.closest(".resource-shell [role=region]");
    const keys = shell ?? window;
    const onKeyDown = (event) => {
      if (hasEditingFocus(event, shell)) return;
      if (shell && (event.ctrlKey || event.metaKey) && event.code === "KeyS") return;
      if (!active || document.querySelector("dialog[open]")) return;
      const target = event.target;
      const isEditableTarget = target instanceof HTMLInputElement
        || target instanceof HTMLTextAreaElement
        || target instanceof HTMLSelectElement
        || (target instanceof HTMLElement && (
          target.isContentEditable
          || Boolean(target.closest(".cm-content"))
          || Boolean(target.closest("[data-code-editor]"))
        ));
      if (creationCodeModal && event.key === "Escape") {
        event.preventDefault();
        closeCreationCodeModal();
        return;
      }
      if (creationCodeModal) return;
      if (!isEditableTarget) {
        if (event.key === "Escape") {
          event.preventDefault();
          setPlacement3d(null);
          if (roomSettingsOpen) {
            setRoomSettingsOpen(false);
            return;
          }
          if (gridSettingsOpen) {
            setGridSettingsOpen(false);
            return;
          }
          if (layerMenuOpen) {
            setLayerMenuOpen(false);
            return;
          }
          const pan = panRef.current;
          const drag = dragRef.current;
          const gizmo = gizmoRef.current;
          const marquee = marqueeRef.current;
          const paint = paintRef.current;
          if (pan || drag || gizmo || marquee || paint) {
            const before = drag?.before || gizmo?.before || paint?.before;
            if (before) {
              previewRef.current = null;
              requestPreview();
            }
            panRef.current = null;
            dragRef.current = null;
            gizmoRef.current = null;
            marqueeRef.current = null;
            paintRef.current = null;
            setMarqueeRect(null);
            setTileRectangleEnd(null);
            setGizmoHud(null);
            setHoverScreen(null);
            setPlacementTransformHover(false);
            setAltPressed(false);
            setControlPressed(false);
            setShiftPressed(false);
            return;
          }
          if (selectedInstanceIds.length || selectedInstanceName) {
            setSelectedInstanceIds([]);
            setSelectedInstanceName("");
            setPlacementTransformHover(false);
            return;
          }
          if (selectedAssetIds.length || selectedAssetName) {
            setSelectedAssetIds([]);
            setSelectedAssetName("");
            setPlacementTransformHover(false);
            return;
          }
          if (placementObjectName) {
            setPlacementObjectName("");
            setHoverScreen(null);
            setPlacementTransformHover(false);
          }
          if (placementSpriteName) {
            setSelectedPaletteAsset(null);
            setHoverScreen(null);
            setPlacementTransformHover(false);
          }
          return;
        }
        const key = event.key.toLocaleLowerCase();
        const activeTileLayer = draftRef.current?.layers?.find((layer) => (
          selectedLayerUid ? layer[layerKey] === selectedLayerUid : layer.name === selectedLayerName
        )) || draftRef.current?.layers?.find((layer) => layer.name === selectedLayerName);
        if (roomView==="XY" && !event.ctrlKey && !event.metaKey && activeTileLayer?.resourceType === "GMRTileLayer") {
          if (key === "b") {
            event.preventDefault();
            setTileTool("brush");
            setPlacementObjectName("");
            return;
          }
          if (key === "e") {
            event.preventDefault(); setTileTool("eraser"); setPlacementObjectName(""); return;
          }
          if (key === "f") {
            event.preventDefault(); setTileTool("fill"); setPlacementObjectName(""); return;
          }
          if (key === "r") {
            event.preventDefault(); setTileTool("rectangle"); setPlacementObjectName(""); return;
          }
          if (key === "i") {
            event.preventDefault(); setTileTool("picker"); setPlacementObjectName(""); return;
          }
          if (key === "x") {
            event.preventDefault(); setTileMirror((current) => !current); return;
          }
          if (key === "y") {
            event.preventDefault(); setTileFlip((current) => !current); return;
          }
          if (key === "z") {
            event.preventDefault(); setTileRotate((current) => !current); return;
          }
        }
        if ((event.ctrlKey || event.metaKey) && key === "z") {
          event.preventDefault();
          if (event.shiftKey) redoRoom();
          else undoRoom();
          return;
        }
        if ((event.ctrlKey || event.metaKey) && key === "y") {
          event.preventDefault();
          redoRoom();
          return;
        }
        if (projection && (selectedAssetName || selectedAssetIds.length || activeTileLayer?.resourceType === "GMRAssetLayer")
            && (event.ctrlKey || event.metaKey) && ["c","v","d","arrowup","arrowdown"].includes(key)) {
          event.preventDefault();
          showNotice("2D 에셋은 2D XY 보기에서 편집하세요.");
          return;
        }
        if ((event.ctrlKey || event.metaKey) && key === "c") {
          event.preventDefault();
          if (selectedAssetName || selectedAssetIds.length) copySelectedAssets();
          else copySelectedInstances();
          return;
        }
        if ((event.ctrlKey || event.metaKey) && key === "v") {
          event.preventDefault();
          if (activeTileLayer?.resourceType === "GMRAssetLayer") duplicateOrPasteAssets(true);
          else duplicateOrPasteInstances(true);
          return;
        }
        if ((event.ctrlKey || event.metaKey) && key === "d") {
          event.preventDefault();
          if (selectedAssetName || selectedAssetIds.length) duplicateOrPasteAssets(false);
          else duplicateOrPasteInstances(false);
          return;
        }
        if ((event.ctrlKey || event.metaKey) && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
          event.preventDefault();
          if (event.shiftKey) {
            if (selectedAssetName || selectedAssetIds.length) reorderSelectedAssets(event.key === "ArrowUp" ? "toFront" : "toBack");
            else reorderSelectedInstances(event.key === "ArrowUp" ? "toFront" : "toBack");
          } else {
            if (selectedAssetName || selectedAssetIds.length) reorderSelectedAssets(event.key === "ArrowUp" ? "up" : "down");
            else reorderSelectedInstances(event.key === "ArrowUp" ? "up" : "down");
          }
          return;
        }
        if (ENABLE_3D_QWE_MODES) {
          const transformKey = event.key.toLocaleLowerCase();
          if (transformKey === "q" || transformKey === "w" || transformKey === "e") {
            event.preventDefault();
            setPlacementObjectName("");
            gizmoRef.current = null;
            setGizmoHud(null);
            setTransformMode(transformKey === "q" ? "move" : transformKey === "w" ? "scale" : "rotate");
          }
        }
      }
      if (event.code === "Space" && !isEditableTarget) {
        event.preventDefault();
        setSpacePressed(true);
      }
      if (event.key === "Alt") {
        if (!isEditableTarget) event.preventDefault();
        setAltPressed(true);
      }
      if (event.key === "Shift") setShiftPressed(true);
      if (event.key === "Control") setControlPressed(true);
      if (event.key === "Alt" || event.key === "Control" || event.key === "Shift") {
        setControlPressed(event.ctrlKey);
        reapplyActiveRotateModifier(event.altKey, event.shiftKey);
        reapplyActiveScaleModifier(event.altKey, event.ctrlKey, event.shiftKey);
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLocaleLowerCase() === "s") {
        event.preventDefault();
        if (isEditableTarget) target.blur();
        window.clearTimeout(debounceTimerRef.current);
        const snapshot = draftRef.current ? draftSignature(draftRef.current) : "";
        if (snapshot) void saveRoomNow(selectedNameRef.current, snapshot);
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        if (isEditableTarget) return;
        if (selectedAssetIds.length || selectedAssetName) {
          event.preventDefault();
          if (projection) showNotice("2D 에셋은 2D XY 보기에서 편집하세요.");
          else deleteSelectedAssets();
          return;
        }
        if (!selectedInstanceIds.length && !selectedInstanceName) return;
        event.preventDefault();
        deleteSelectedInstances();
      }
    };
    const onKeyUp = (event) => {
      if (event.code === "Space") setSpacePressed(false);
      if (event.key === "Alt") setAltPressed(false);
      if (event.key === "Shift") setShiftPressed(false);
      if (event.key === "Control") setControlPressed(false);
      if (event.key === "Alt" || event.key === "Control" || event.key === "Shift") {
        setControlPressed(event.ctrlKey);
        reapplyActiveRotateModifier(event.altKey, event.shiftKey);
        reapplyActiveScaleModifier(event.altKey, event.ctrlKey, event.shiftKey);
      }
    };
    const onBlur = () => {
      setSpacePressed(false);
      setAltPressed(false);
      setShiftPressed(false);
      setControlPressed(false);
      setHoverScreen(null);
      setPlacementTransformHover(false);
      reapplyActiveRotateModifier(false, false);
      reapplyActiveScaleModifier(false, false, false);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") {
        setSpacePressed(false);
        setAltPressed(false);
        setShiftPressed(false);
        setControlPressed(false);
        setHoverScreen(null);
        setPlacementTransformHover(false);
        panRef.current = null;
        dragRef.current = null;
        gizmoRef.current = null;
        marqueeRef.current = null;
        paintRef.current = null;
        setMarqueeRect(null);
        setGizmoHud(null);
      }
    };
    keys.addEventListener("keydown", onKeyDown);
    keys.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      keys.removeEventListener("keydown", onKeyDown);
      keys.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      setSpacePressed(false);
      setAltPressed(false);
      setShiftPressed(false);
      setControlPressed(false);
      setHoverScreen(null);
      setPlacementTransformHover(false);
    };
  }, [active, roomView, undoStack, redoStack, assetLocked, snapEnabled, saveRoomNow, selectedInstanceName, selectedInstanceIds, selectedAssetName, selectedAssetIds, creationCodeModal, gridSettings.gridX, gridSettings.gridY, selectedLayerName, selectedLayerUid, roomSettingsOpen, gridSettingsOpen, layerMenuOpen, placementObjectName, placementSpriteName]);

  useTabEffect(() => {
    const stopCanvasInteractions = (event) => {
      previewRef.current = null;
      requestPreview();
      panRef.current = dragRef.current = gizmoRef.current = marqueeRef.current = paintRef.current = null;
      setTileRectangleEnd(null);
      setMarqueeRect(null);
      setGizmoHud(null);
      setSpacePressed(false);
      setAltPressed(false);
      setShiftPressed(false);
      setControlPressed(false);
      setHoverScreen(null);
      setPlacementTransformHover(false);
    };
    window.addEventListener("pointercancel", stopCanvasInteractions);
    window.addEventListener("blur", stopCanvasInteractions);
    return () => {
      cancelAnimationFrame(previewFrame.current);
      previewFrame.current = 0;
      previewRef.current = null;
      window.removeEventListener("pointercancel", stopCanvasInteractions);
      window.removeEventListener("blur", stopCanvasInteractions);
      window.clearTimeout(instanceOrderDragTimerRef.current);
      clearInstanceOrderWindowListeners();
      window.clearTimeout(layerDragTimerRef.current);
      clearLayerHandleWindowListeners();
      layerHandleDragRef.current = null;
      instanceOrderDragRef.current = null;
      setInstanceOrderDragAnimation(null);
      panRef.current = null;
      dragRef.current = null;
      gizmoRef.current = null;
      setGizmoHud(null);
    };
  }, []);

  useEffect(() => () => {
    detailRequestRef.current++;
    window.clearTimeout(debounceTimerRef.current);
    window.clearTimeout(noticeTimerRef.current);
    window.clearTimeout(layerDragTimerRef.current);
    clearLayerHandleWindowListeners();
    layerHandleDragRef.current = null;
    if (!floating) flushCurrentRoom();
  }, [flushCurrentRoom, floating]);

  useTabEffect(() => {
    if (!roomSettingsOpen) return undefined;
    const positionPopover = () => {
      const rect = roomSettingsButtonRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = 260;
      setRoomSettingsPosition({
        top: Math.max(8, rect.bottom + 6),
        left: Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width))
      });
    };
    const closeOnOutside = (event) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (roomSettingsPopoverRef.current?.contains(target)) return;
      if (roomSettingsButtonRef.current?.contains(target)) return;
      setRoomSettingsOpen(false);
    };
    positionPopover();
    window.addEventListener("pointerdown", closeOnOutside, true);
    window.addEventListener("resize", positionPopover);
    window.addEventListener("scroll", positionPopover, true);
    return () => {
      window.removeEventListener("pointerdown", closeOnOutside, true);
      window.removeEventListener("resize", positionPopover);
      window.removeEventListener("scroll", positionPopover, true);
    };
  }, [roomSettingsOpen]);

  useTabEffect(() => {
    if (!layerMenuOpen) return undefined;
    const positionPopover = () => {
      const rect = layerMenuButtonRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = 220;
      const height = 278;
      setLayerMenuPosition({
        top: rect.bottom + height + 8 <= window.innerHeight
          ? rect.bottom + 6
          : Math.max(8, rect.top - height - 6),
        left: Math.max(8, Math.min(window.innerWidth - width - 8, rect.left))
      });
    };
    const closeOnOutside = (event) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (layerMenuPopoverRef.current?.contains(target)) return;
      if (layerMenuButtonRef.current?.contains(target)) return;
      setLayerMenuOpen(false);
    };
    positionPopover();
    window.addEventListener("pointerdown", closeOnOutside, true);
    window.addEventListener("resize", positionPopover);
    window.addEventListener("scroll", positionPopover, true);
    return () => {
      window.removeEventListener("pointerdown", closeOnOutside, true);
      window.removeEventListener("resize", positionPopover);
      window.removeEventListener("scroll", positionPopover, true);
    };
  }, [layerMenuOpen]);

  const commitDraft = next => {
    const before = draftRef.current;
    if (!next || !before || before === next) return;
    setUndoStack(stack => [...stack.slice(-99), before]);
    setRedoStack([]);
    draftRef.current = next;
    setDraft(next);
  };

  const commitDraftMutation = mutate => {
    const current = draftRef.current;
    if (!current) return;
    const next = clone(current);
    mutate(next);
    if (draftSignature(current) !== draftSignature(next) ||
        JSON.stringify(current.layer3dNames) !== JSON.stringify(next.layer3dNames)) commitDraft(next);
  };

  // The live preview never enters the save queue or history until release.
  const previewDraft = next => {
    previewRef.current = { draft: next };
    requestPreview();
  };
  const previewGraphics = transform => {
    previewRef.current = { transform };
    requestPreview();
  };
  const pushDragHistory = before => {
    const preview = previewRef.current;
    previewRef.current = null;
    if (!preview || before !== draftRef.current) return;
    requestPreview();
    if (preview.transform) {
      let changed = false;
      const layers = before.layers.map(layer => {
        if (layer.resourceType !== "GMRAssetLayer" || layer.hierarchyFrozen || !layer.assets) return layer;
        let touched = false;
        const assets = layer.assets.map(asset => {
          if (!editableGraphic(asset) || asset.frozen) return asset;
          const next = preview.transform(asset);
          if (next === asset || !["x", "y", "scaleX", "scaleY", "rotation"].some(key => next[key] !== asset[key])) return asset;
          changed = touched = true;
          return next;
        });
        return touched ? { ...layer, assets } : layer;
      });
      if (changed) commitDraft({ ...before, layers });
    } else if (preview.draft && draftSignature(before) !== draftSignature(preview.draft)) {
      commitDraft(preview.draft);
    }
  };

  const restoreRoom = (stack, setStack, setOpposite) => {
    const current = draftRef.current;
    const restored = stack.at(-1);
    if (!current || !restored || previewRef.current) return;
    setOpposite(history => [...history.slice(-99), current]);
    setStack(stack.slice(0, -1));
    draftRef.current = restored;
    setDraft(restored);
    const layer = restored.layers.find(item => item[layerKey] === selectedLayerUid) ?? restored.layers[0];
    setSelectedLayerUid(layer?.[layerKey] ?? "");
    setSelectedLayerName(layer?.name ?? "");
    setSelectedPaletteAsset(null);
    setSelectedAssetIds([]);
    setSelectedAssetName("");
    setSelectedInstanceName("");
    setSelectedInstanceIds([]);
  };
  const undoRoom = () => restoreRoom(undoStack, setUndoStack, setRedoStack);
  const redoRoom = () => restoreRoom(redoStack, setRedoStack, setUndoStack);

  const creationCodeRequestRef = useRef(0);
  const closeCreationCodeModal = () => {
    const modal = creationCodeModal;
    if (modal && !modal.loading && modal.code !== (modal.originalCode ?? "")) {
      if (!window.confirm("저장되지 않은 Creation Code 변경사항이 있습니다. 저장하지 않고 닫으시겠습니까?")) {
        return;
      }
    }
    creationCodeRequestRef.current += 1;
    setCreationCodeModal(null);
  };

  const openRoomCreationCode = async () => {
    const name = selectedNameRef.current;
    if (!name) return;
    const reqId = ++creationCodeRequestRef.current;
    setCreationCodeModal({ kind: "room", name, code: "", originalCode: "", exists: false, loading: true, saving: false });
    try {
      const response = await fetch(`/local/rooms/${encodeURIComponent(name)}/creation-code`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "룸 Creation Code를 불러오지 못했습니다.");
      if (reqId !== creationCodeRequestRef.current) return;
      const code = data.code || "";
      setRoomCreationCodeExists(data.exists === true);
      setCreationCodeModal({ kind: "room", name, code, originalCode: code, exists: data.exists === true, loading: false, saving: false });
    } catch (error) {
      if (reqId !== creationCodeRequestRef.current) return;
      setCreationCodeModal(null);
      showNotice(error instanceof Error ? error.message : "룸 Creation Code를 불러오지 못했습니다.");
    }
  };

  const openInstanceCreationCode = async (instanceName) => {
    const roomName = selectedNameRef.current;
    if (!roomName || !instanceName || !await flushCurrentRoom()) return;
    const reqId = ++creationCodeRequestRef.current;
    setCreationCodeModal({ kind: "instance", roomName, name: instanceName, code: "", originalCode: "", exists: false, loading: true, saving: false });
    try {
      const response = await fetch(`/local/rooms/${encodeURIComponent(roomName)}/instances/${encodeURIComponent(instanceName)}/creation-code`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "인스턴스 Creation Code를 불러오지 못했습니다.");
      if (reqId !== creationCodeRequestRef.current) return;
      const code = data.code || "";
      setInstanceCreationCodeExists((current) => ({ ...current, [instanceName]: data.exists === true }));
      setCreationCodeModal({
        kind: "instance",
        roomName,
        name: instanceName,
        code,
        originalCode: code,
        exists: data.exists === true,
        loading: false,
        saving: false
      });
    } catch (error) {
      if (reqId !== creationCodeRequestRef.current) return;
      setCreationCodeModal(null);
      showNotice(error instanceof Error ? error.message : "인스턴스 Creation Code를 불러오지 못했습니다.");
    }
  };

  useEffect(() => subscribeFloatingCodeSaved(({ target, source }) => {
    if (source !== "floating" || target.kind !== "room-creation") return;
    if (target.roomKind === "room" && target.roomName === selectedName) {
      setRoomCreationCodeExists(true);
    } else if (target.roomKind === "instance" && target.roomName === selectedName && target.instanceName) {
      setInstanceCreationCodeExists((current) => ({ ...current, [target.instanceName]: true }));
    }
  }), [selectedName]);

  const saveCreationCode = async () => {
    const modal = creationCodeModal;
    if (!modal || modal.loading || modal.saving) return false;
    setCreationCodeModal((current) => current ? { ...current, saving: true } : current);
    try {
      const url = modal.kind === "room"
        ? `/local/rooms/${encodeURIComponent(modal.name)}/creation-code`
        : `/local/rooms/${encodeURIComponent(modal.roomName)}/instances/${encodeURIComponent(modal.name)}/creation-code`;
      const response = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: modal.code, expected: modal.originalCode })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Creation Code를 저장하지 못했습니다.");
      const exists = data.exists === true;
      if (modal.kind === "room") setRoomCreationCodeExists(exists);
      else setInstanceCreationCodeExists((current) => ({ ...current, [modal.name]: exists }));
      setCreationCodeModal((current) => current ? { ...current, originalCode: modal.code, exists, saving: false } : current);
      publishFloatingCodeSaved(
        modal.kind === "room"
          ? { kind: "room-creation", roomName: modal.name, roomKind: "room" }
          : { kind: "room-creation", roomName: modal.roomName, roomKind: "instance", instanceName: modal.name },
        "docked"
      );
      showNotice("Creation Code를 저장했습니다.");
      return true;
    } catch (error) {
      setCreationCodeModal((current) => current ? { ...current, saving: false } : current);
      showNotice(error instanceof Error ? error.message : "Creation Code를 저장하지 못했습니다.");
      return false;
    }
  };

  const creationDirty = creationCodeModal && creationCodeModal.code !== creationCodeModal.originalCode;
  const creationPath = creationCodeModal?.kind === "room"
    ? `rooms/${creationCodeModal.name}/RoomCreationCode.gml`
    : `rooms/${creationCodeModal?.roomName}/InstanceCreationCode_${creationCodeModal?.name}.gml`;
  const flushCreationCode = async mode => {
    if (!creationDirty) return true;
    if (mode !== "manual") {
      const reason = await checkGmlAutoSave(creationPath, creationCodeModal.code, AbortSignal.timeout(15000))
        .catch(() => "GML 진단을 완료하지 못했습니다.");
      if (creationModalRef.current !== creationCodeModal) return false;
      if (reason) {
        showNotice(`자동 저장 보류 · ${reason}`);
        return false;
      }
    }
    return saveCreationCode();
  };
  useWorkspaceSave(flushCreationCode, creationDirty ? "dirty" : "idle");
  const flushPane = async mode => {
    if (root.current?.contains(document.activeElement)) document.activeElement.blur();
    if (!await flushCurrentRoom()) return false;
    return flushCreationCode(mode);
  };

  const getSelectedAssetRecords = () => {
    const current = draftRef.current;
    if (!current) return [];
    const names = selectedAssetIds.length
      ? new Set(selectedAssetIds)
      : (selectedAssetName ? new Set([selectedAssetName]) : new Set());
    return current.layers
      .flatMap(layer => layer.resourceType === "GMRAssetLayer" ? layer.assets ?? [] : [])
      .filter(asset => editableGraphic(asset) && names.has(asset.name))
      .map((asset) => clone(asset));
  };

  const copySelectedAssets = () => {
    const records = getSelectedAssetRecords();
    if (!records.length) return;
    assetClipboardRef.current = records;
    showNotice(`${records.length}개 에셋을 복사했습니다.`);
  };

  const duplicateOrPasteAssets = (paste = false) => {
    const source = paste ? assetClipboardRef.current : getSelectedAssetRecords();
    if (!source.length) return;
    commitDraftMutation((next) => {
      const names = graphicNames(next.layers);
      const layer = next.layers.find((entry) => (
        selectedLayerUid ? entry[layerKey] === selectedLayerUid : entry.name === selectedLayerName
      ));
      if (!layer || layer.hierarchyFrozen || layer.visible === false || layer.resourceType !== "GMRAssetLayer") return;
      layer.assets = Array.isArray(layer.assets) ? layer.assets : [];
      const createdNames = [];
      source.forEach((record) => {
        const name = uniqueAssetName(names);
        names.add(name);
        const copy = clone(record);
        copy.name = name;
        copy["%Name"] = name;
        copy.x = finiteNumber(copy.x) + gridSettings.gridX;
        copy.y = finiteNumber(copy.y) + gridSettings.gridY;
        layer.assets.push(copy);
        createdNames.push(name);
      });
      setSelectedAssetIds(createdNames);
      setSelectedAssetName(createdNames[0] || "");
      setSelectedInstanceIds([]);
      setSelectedInstanceName("");
    });
  };

  const deleteSelectedAssets = () => {
    if (assetLocked || !selectedAssetSet.size) return;
    commitDraftMutation(next => {
      for (const layer of next.layers) {
        if (layer.resourceType !== "GMRAssetLayer" || layer.hierarchyFrozen || !layer.assets) continue;
        layer.assets = layer.assets.filter(asset => !editableGraphic(asset) || !selectedAssetSet.has(asset.name));
      }
    });
    setSelectedAssetIds([]);
    setSelectedAssetName("");
  };

  const updateSelectedAsset = patch => {
    if (assetLocked || !selectedAsset) return;
    if (Object.hasOwn(patch, "name")) {
      if (patch.name === selectedAsset.name) return;
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(patch.name) || graphicNames(draftRef.current.layers).has(patch.name)) {
        return showNotice("중복되지 않는 영문, 숫자, 밑줄 이름을 입력하세요. 숫자로 시작할 수 없습니다.");
      }
      patch["%Name"] = patch.name;
      setSelectedAssetName(patch.name);
      setSelectedAssetIds([patch.name]);
    }
    const current = draftRef.current;
    const layers = current.layers.map(layer => {
      if (layer.resourceType !== "GMRAssetLayer" || layer.hierarchyFrozen || !layer.assets?.includes(selectedAsset)) return layer;
      return { ...layer, assets: layer.assets.map(asset => asset === selectedAsset ? { ...asset, ...patch } : asset) };
    });
    if (Object.keys(patch).some(key => selectedAsset[key] !== patch[key])) commitDraft({ ...current, layers });
  };

  const reorderSelectedAssets = (direction) => {
    const names = selectedAssetIds.length
      ? new Set(selectedAssetIds)
      : (selectedAssetName ? new Set([selectedAssetName]) : new Set());
    if (!names.size) return;
    commitDraftMutation((next) => {
      next.layers = next.layers.map((layer) => {
        if (layer.hierarchyFrozen || layer.resourceType !== "GMRAssetLayer" || !Array.isArray(layer.assets)) return layer;
        const original = [...layer.assets];
        const selected = original.filter((asset) => names.has(asset.name));
        if (!selected.length) return layer;
        if (direction === "toFront") {
          return { ...layer, assets: [...original.filter((asset) => !names.has(asset.name)), ...selected] };
        }
        if (direction === "toBack") {
          return { ...layer, assets: [...selected, ...original.filter((asset) => !names.has(asset.name))] };
        }
        const reordered = [...original];
        if (direction === "up") {
          for (let index = reordered.length - 2; index >= 0; index -= 1) {
            if (names.has(reordered[index]?.name) && !names.has(reordered[index + 1]?.name)) {
              [reordered[index], reordered[index + 1]] = [reordered[index + 1], reordered[index]];
            }
          }
        } else {
          for (let index = 1; index < reordered.length; index += 1) {
            if (names.has(reordered[index]?.name) && !names.has(reordered[index - 1]?.name)) {
              [reordered[index], reordered[index - 1]] = [reordered[index - 1], reordered[index]];
            }
          }
        }
        return { ...layer, assets: reordered };
      });
    });
  };

  const editableInstanceNames = () => {
    const names = selectedInstanceIds.length
      ? new Set(selectedInstanceIds)
      : (selectedInstanceName ? new Set([selectedInstanceName]) : new Set());
    if (projection) {
      for (const layer of draftRef.current?.layers ?? []) {
        for (const instance of layer.instances ?? []) {
          if (!isSpatial(instance)) names.delete(instance.name);
        }
      }
    }
    return names;
  };

  const getSelectedInstanceRecords = () => {
    const current = draftRef.current;
    if (!current) return [];
    const names = editableInstanceNames();
    return current.layers
      .flatMap((layer) => Array.isArray(layer.instances) ? layer.instances : [])
      .filter((instance) => names.has(instance.name))
      .map((instance) => clone(instance));
  };

  const copySelectedInstances = () => {
    const records = getSelectedInstanceRecords();
    if (!records.length) return;
    instanceClipboardRef.current = records;
    showNotice(`${records.length}개 인스턴스를 복사했습니다.`);
  };

  const duplicateOrPasteInstances = (paste = false) => {
    const source = paste ? instanceClipboardRef.current : getSelectedInstanceRecords();
    if (!source.length) return;
    if (projection && !source.every(isSpatial)) return showNotice("2D 인스턴스는 2D XY 보기에서 붙여넣으세요.");
    const current = draftRef.current;
    const activeLayer = current?.layers?.find((layer) => layer.name === selectedLayerName);
    if (!activeLayer || activeLayer.hierarchyFrozen || activeLayer.resourceType !== "GMRInstanceLayer") {
      showNotice("붙여넣기/복제하려면 인스턴스 레이어를 선택하세요.");
      return;
    }
    commitDraftMutation((next) => {
      const names = new Set();
      next.layers.forEach((layer) => (layer.instances || []).forEach((instance) => names.add(instance.name)));
      const layer = next.layers.find((entry) => entry.name === selectedLayerName);
      if (!layer || layer.resourceType !== "GMRInstanceLayer") return;
      layer.instances = Array.isArray(layer.instances) ? layer.instances : [];
      const createdNames = [];
      source.forEach((record) => {
        const name = uniqueInstanceName(names);
        names.add(name);
        const pose = planePose(record,plane,zUp);
        const copy = patchPlane(clone(record),{
          x: finiteNumber(pose.x) + gridSettings.gridX,
          y: finiteNumber(pose.y) + gridSettings.gridY
        },plane,zUp);
        copy.name = name;
        copy["%Name"] = name;
        delete copy.creationCode;
        copy.hasCreationCode = false;
        layer.instances.push(copy);
        createdNames.push(name);
      });
      setSelectedInstanceIds(createdNames);
      setSelectedInstanceName(createdNames[0] || "");
    });
  };

  const deleteSelectedInstances = () => {
    const names = editableInstanceNames();
    if (!names.size) return;
    commitDraftMutation((next) => {
      next.layers = next.layers.map((layer) => layer.resourceType !== "GMRInstanceLayer" ? layer : ({
        ...layer,
        instances: Array.isArray(layer.instances)
          ? layer.instances.filter((instance) => layer.hierarchyFrozen || instance.frozen || !names.has(instance.name))
          : layer.instances
      }));
    });
    setSelectedInstanceIds([]);
    setSelectedInstanceName("");
  };

  const updateRoomSettings = (patch) => {
    commitDraftMutation((next) => {
      next.roomSettings = { ...next.roomSettings, ...patch };
    });
  };

  const updateLayer = (name, patch) => {
    const target = draftRef.current?.layers.find(layer => layer.name === name && editableLayer(layer));
    if (!target || (target.hierarchyFrozen && !("hierarchyFrozen" in patch || "visible" in patch))) return;
    if (patch.name !== undefined) {
      if (name === patch.name) return;
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(patch.name) || draftRef.current.layers.some(layer => layer.name === patch.name)) {
        return showNotice("사용할 수 없거나 중복된 레이어 이름입니다.");
      }
      patch["%Name"] = patch.name;
      setSelectedLayerName(patch.name);
    }
    if (!Object.keys(patch).some(key => target[key] !== patch[key])) return;
    if (patch.visible === false && target[layerKey] === selectedLayerUid) {
      setSelectedAssetName("");
      setSelectedAssetIds([]);
      setSelectedPaletteAsset(null);
    }
    const next = { ...draftRef.current };
    if (patch.name) next.layer3dNames = next.layer3dNames.map(item=>item===name ? patch.name : item);
    next.layers = next.layers.map(layer => {
      if (layer !== target) return layer;
        let updated = { ...layer, ...patch };
        if (updated.resourceType === "GMRTileLayer" && patch.tilesetId) {
          const tileSet = tileSetItems.find((item) => item.name === patch.tilesetId?.name);
          const tileWidth = Math.max(1, Number(tileSet?.tileWidth) || 32);
          const tileHeight = Math.max(1, Number(tileSet?.tileHeight) || 32);
          const width = Math.max(1, Math.ceil((Number(next.roomSettings?.Width) || 1366) / tileWidth));
          const height = Math.max(1, Math.ceil((Number(next.roomSettings?.Height) || 768) / tileHeight));
          const data = updated.tiles?.data;
          const isEmpty = !Array.isArray(data) || data.length === 0;
          const wrongSize = Array.isArray(data)
            && (updated.tiles.width !== width || updated.tiles.height !== height || data.length !== width * height);
          if (isEmpty || wrongSize) {
            updated.tiles = {
              format: updated.tiles?.format === "TileCompressedData" ? "TileCompressedData" : "TileSerialiseData",
              width,
              height,
              data: Array(width * height).fill(0)
            };
          }
        }
        return updated;
      });
    commitDraft(next);
  };

  const makeTileStampValue = (index) => {
    return encodeTileValue(index, {
      mirror: tileMirror,
      flip: tileFlip,
      rotate: tileRotate
    });
  };

  const getActiveTileSet = () => {
    const name = selectedLayer?.tilesetId?.name;
    return name ? tileSetItems.find((item) => item.name === name) || null : null;
  };

  const getTileMapForLayer = (layer) => {
    if (!layer?.tiles) return null;
    const width = Math.max(0, Math.floor(Number(layer.tiles.width) || 0));
    const height = Math.max(0, Math.floor(Number(layer.tiles.height) || 0));
    const data = Array.isArray(layer.tiles.data) ? layer.tiles.data : [];
    return { width, height, data };
  };

  const paintTileStampAt = (next, layerName, startCol, startRow, erasing = false) => {
    let changed = false;
    if (tilePaletteMode === "autotile") {
      const targetLayer = next.layers?.find((layer) => layer.name === layerName && layer.resourceType === "GMRTileLayer");
      const tileSet = tileSetItems.find((item) => item.name === targetLayer?.tilesetId?.name);
      const autoTile = tileSet && Array.isArray(tileSet.autoTileSets)
        ? tileSet.autoTileSets[selectedRoomAutoTile]
        : null;
      if (targetLayer && autoTile && Array.isArray(autoTile.tiles)) {
        const width = Math.max(0, Math.floor(Number(targetLayer.tiles?.width) || 0));
        const height = Math.max(0, Math.floor(Number(targetLayer.tiles?.height) || 0));
        if (width > 0 && height > 0) {
          const data = (Array.isArray(targetLayer.tiles?.data) ? targetLayer.tiles.data : Array(width * height).fill(0)).map(normalizeTileValue);
          const positions = [];
          const representative = autoTile.tiles.find((value) => Number(value) > 0) || 0;
          for (let stampRow = 0; stampRow < (Array.isArray(tileStamp) ? tileStamp.length : 1); stampRow += 1) {
            for (let stampCol = 0; stampCol < (Array.isArray(tileStamp?.[stampRow]) ? tileStamp[stampRow].length : 1); stampCol += 1) {
              const col = startCol + stampCol;
              const row = startRow + stampRow;
              if (col < 0 || row < 0 || col >= width || row >= height) continue;
              data[row * width + col] = erasing ? 0 : representative;
              positions.push({ col, row });
            }
          }
          const applied = autoTile.tiles.length === 16
            ? applyAutoTile16({ width, height, data }, positions, autoTile)
            : applyAutoTile47({ width, height, data }, positions, autoTile);
          next.layers = next.layers.map((layer) => layer.name === layerName
            ? {
                ...layer,
                tiles: {
                  format: layer.tiles?.format === "TileCompressedData" ? "TileCompressedData" : "TileSerialiseData",
                  width,
                  height,
                  data: applied.data
                }
              }
            : layer);
          changed = applied.data.some((value, index) => normalizeTileValue(value) !== normalizeTileValue(targetLayer.tiles?.data?.[index] ?? 0));
          if (changed) return changed;
        }
      }
    }
    const stamp = Array.isArray(tileStamp) && tileStamp.length
      ? tileStamp
      : [[0]];
    const stampHeight = stamp.length;
    const stampWidth = Math.max(1, ...stamp.map((row) => (Array.isArray(row) ? row.length : 0)));
    next.layers = next.layers.map((layer) => {
      if (layer.name !== layerName || layer.resourceType !== "GMRTileLayer") return layer;
      const width = Math.max(0, Math.floor(Number(layer.tiles?.width) || 0));
      const height = Math.max(0, Math.floor(Number(layer.tiles?.height) || 0));
      if (!width || !height) return layer;
      const data = (Array.isArray(layer.tiles?.data) ? layer.tiles.data : Array(width * height).fill(0))
        .map(normalizeTileValue);
      for (let stampRow = 0; stampRow < stampHeight; stampRow += 1) {
        for (let stampCol = 0; stampCol < stampWidth; stampCol += 1) {
          const col = startCol + stampCol;
          const row = startRow + stampRow;
          if (col < 0 || row < 0 || col >= width || row >= height) continue;
          const index = Array.isArray(stamp[stampRow]) ? Number(stamp[stampRow][stampCol] ?? 0) : 0;
          const value = erasing || index === 0 ? 0 : makeTileStampValue(index);
          const offset = row * width + col;
          if ((normalizeTileValue(data[offset]) >>> 0) !== (normalizeTileValue(value) >>> 0)) {
            data[offset] = normalizeTileValue(value);
            changed = true;
          }
        }
      }
      return {
        ...layer,
        tiles: {
          format: layer.tiles?.format === "TileCompressedData" ? "TileCompressedData" : "TileSerialiseData",
          width,
          height,
          data
        }
      };
    });
    return changed;
  };

  const paintTileRectangleAt = (next, layerName, minCol, minRow, maxCol, maxRow, erasing = false) => {
    let changed = false;
    if (tilePaletteMode === "autotile") {
      const targetLayer = next.layers?.find((layer) => layer.name === layerName && layer.resourceType === "GMRTileLayer");
      const tileSet = tileSetItems.find((item) => item.name === targetLayer?.tilesetId?.name);
      const autoTile = tileSet && Array.isArray(tileSet.autoTileSets) ? tileSet.autoTileSets[selectedRoomAutoTile] : null;
      if (targetLayer && autoTile && Array.isArray(autoTile.tiles)) {
        const width = Math.max(0, Math.floor(Number(targetLayer.tiles?.width) || 0));
        const height = Math.max(0, Math.floor(Number(targetLayer.tiles?.height) || 0));
        if (width > 0 && height > 0) {
          const oldData = (Array.isArray(targetLayer.tiles?.data) ? targetLayer.tiles.data : Array(width * height).fill(0)).map(normalizeTileValue);
          const data = [...oldData];
          const positions = [];
          const representative = autoTile.tiles.find((value) => Number(value) > 0) || 0;
          for (let row = minRow; row <= maxRow; row += 1) {
            for (let col = minCol; col <= maxCol; col += 1) {
              if (col < 0 || row < 0 || col >= width || row >= height) continue;
              data[row * width + col] = erasing ? 0 : representative;
              positions.push({ col, row });
            }
          }
          const applied = autoTile.tiles.length === 16
            ? applyAutoTile16({ width, height, data }, positions, autoTile)
            : applyAutoTile47({ width, height, data }, positions, autoTile);
          changed = applied.data.some((value, index) => normalizeTileValue(value) !== normalizeTileValue(oldData[index] ?? 0));
          next.layers = next.layers.map((layer) => layer.name === layerName
            ? {
                ...layer,
                tiles: {
                  format: layer.tiles?.format === "TileCompressedData" ? "TileCompressedData" : "TileSerialiseData",
                  width,
                  height,
                  data: applied.data
                }
              }
            : layer);
          return changed;
        }
      }
    }
    const stamp = Array.isArray(tileStamp) && tileStamp.length ? tileStamp : [[0]];
    const stampHeight = stamp.length;
    const stampWidth = Math.max(1, ...stamp.map((row) => (Array.isArray(row) ? row.length : 0)));
    next.layers = next.layers.map((layer) => {
      if (layer.name !== layerName || layer.resourceType !== "GMRTileLayer") return layer;
      const width = Math.max(0, Math.floor(Number(layer.tiles?.width) || 0));
      const height = Math.max(0, Math.floor(Number(layer.tiles?.height) || 0));
      if (!width || !height) return layer;
      const data = (Array.isArray(layer.tiles?.data) ? layer.tiles.data : Array(width * height).fill(0))
        .map(normalizeTileValue);
      for (let row = minRow; row <= maxRow; row += 1) {
        for (let col = minCol; col <= maxCol; col += 1) {
          if (col < 0 || row < 0 || col >= width || row >= height) continue;
          const stampRow = ((row - minRow) % stampHeight + stampHeight) % stampHeight;
          const stampCol = ((col - minCol) % stampWidth + stampWidth) % stampWidth;
          const index = Array.isArray(stamp[stampRow]) ? Number(stamp[stampRow][stampCol] ?? 0) : 0;
          const value = erasing || index === 0 ? 0 : makeTileStampValue(index);
          const offset = row * width + col;
          if (normalizeTileValue(data[offset]) !== normalizeTileValue(value)) {
            data[offset] = normalizeTileValue(value);
            changed = true;
          }
        }
      }
      return {
        ...layer,
        tiles: {
          format: layer.tiles?.format === "TileCompressedData" ? "TileCompressedData" : "TileSerialiseData",
          width,
          height,
          data
        }
      };
    });
    return changed;
  };

  const floodFillTileStamp = (next, layerName, startCol, startRow) => {
    let changed = false;
    next.layers = next.layers.map((layer) => {
      if (layer.name !== layerName || layer.resourceType !== "GMRTileLayer") return layer;
      const width = Math.max(0, Math.floor(Number(layer.tiles?.width) || 0));
      const height = Math.max(0, Math.floor(Number(layer.tiles?.height) || 0));
      if (!width || !height || startCol < 0 || startRow < 0 || startCol >= width || startRow >= height) return layer;
      const data = (Array.isArray(layer.tiles?.data) ? layer.tiles.data : Array(width * height).fill(0))
        .map(normalizeTileValue);
      if (tilePaletteMode === "autotile") {
        const tileSet = tileSetItems.find((item) => item.name === layer.tilesetId?.name);
        const autoTile = tileSet && Array.isArray(tileSet.autoTileSets)
          ? tileSet.autoTileSets[selectedRoomAutoTile]
          : null;
        if (autoTile && Array.isArray(autoTile.tiles)) {
          const startOffset = startRow * width + startCol;
          const target = normalizeTileValue(data[startOffset]);
          const visited = new Uint8Array(width * height);
          const queue = [[startCol, startRow]];
          const positions = [];
          const representative = autoTile.tiles.find((value) => Number(value) > 0) || 0;
          while (queue.length) {
            const [col, row] = queue.shift();
            if (col < 0 || row < 0 || col >= width || row >= height) continue;
            const offset = row * width + col;
            if (visited[offset] || normalizeTileValue(data[offset]) !== target) continue;
            visited[offset] = 1;
            data[offset] = representative;
            positions.push({ col, row });
            queue.push([col - 1, row], [col + 1, row], [col, row - 1], [col, row + 1]);
          }
          const applied = autoTile.tiles.length === 16
            ? applyAutoTile16({ width, height, data }, positions, autoTile)
            : applyAutoTile47({ width, height, data }, positions, autoTile);
          changed = applied.data.some((value, index) => normalizeTileValue(value) !== normalizeTileValue(layer.tiles?.data?.[index] ?? 0));
          return {
            ...layer,
            tiles: {
              format: layer.tiles?.format === "TileCompressedData" ? "TileCompressedData" : "TileSerialiseData",
              width,
              height,
              data: applied.data
            }
          };
        }
      }
      const startOffset = startRow * width + startCol;
      const target = normalizeTileValue(data[startOffset]);
      const stamp = Array.isArray(tileStamp) && tileStamp.length ? tileStamp : [[0]];
      const stampHeight = stamp.length;
      const stampWidth = Math.max(1, ...stamp.map((row) => (Array.isArray(row) ? row.length : 0)));
      const visited = new Uint8Array(width * height);
      const queue = [[startCol, startRow]];
      while (queue.length) {
        const [col, row] = queue.shift();
        if (col < 0 || row < 0 || col >= width || row >= height) continue;
        const offset = row * width + col;
        if (visited[offset] || normalizeTileValue(data[offset]) !== target) continue;
        visited[offset] = 1;
        const stampRow = row - startRow;
        const stampCol = col - startCol;
        const stampValue = Array.isArray(stamp[((stampRow % stampHeight) + stampHeight) % stampHeight])
          ? Number(stamp[((stampRow % stampHeight) + stampHeight) % stampHeight][((stampCol % stampWidth) + stampWidth) % stampWidth] ?? 0)
          : 0;
        const replacement = stampValue === 0 ? 0 : makeTileStampValue(stampValue);
        if (normalizeTileValue(data[offset]) !== normalizeTileValue(replacement)) {
          data[offset] = normalizeTileValue(replacement);
          changed = true;
        }
        queue.push([col - 1, row], [col + 1, row], [col, row - 1], [col, row + 1]);
      }
      return {
        ...layer,
        tiles: {
          format: layer.tiles?.format === "TileCompressedData" ? "TileCompressedData" : "TileSerialiseData",
          width,
          height,
          data
        }
      };
    });
    return changed;
  };

  const updateSelectedInstance = (patch) => {
    if (!selectedInstanceIds.length && !selectedInstanceName) return;
    const finitePatch = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => typeof value !== "number" || Number.isFinite(value))
    );
    if (!Object.keys(finitePatch).length) return;
    const names = selectedInstanceIds.length ? new Set(selectedInstanceIds) : new Set([selectedInstanceName]);
    commitDraftMutation((next) => {
      next.layers = next.layers.map((layer) => layer.resourceType !== "GMRInstanceLayer" ? layer : ({
        ...layer,
        instances: Array.isArray(layer.instances)
          ? layer.instances.map((instance) => names.has(instance.name) ? { ...instance, ...finitePatch } : instance)
          : layer.instances
      }));
    });
  };

  const reorderSelectedInstances = (direction) => {
    const names = editableInstanceNames();
    if (!names.size) return;
    commitDraftMutation((next) => {
      next.layers = next.layers.map((layer) => {
        if (layer.resourceType !== "GMRInstanceLayer" || !Array.isArray(layer.instances)) return layer;
        const original = [...layer.instances];
        const selected = original.filter((instance) => names.has(instance.name));
        if (!selected.length) return layer;

        if (direction === "toFront") {
          const unselected = original.filter((instance) => !names.has(instance.name));
          return { ...layer, instances: [...unselected, ...selected] };
        }
        if (direction === "toBack") {
          const unselected = original.filter((instance) => !names.has(instance.name));
          return { ...layer, instances: [...selected, ...unselected] };
        }

        const reordered = [...original];
        if (direction === "up") {
          for (let index = reordered.length - 2; index >= 0; index -= 1) {
            if (names.has(reordered[index]?.name) && !names.has(reordered[index + 1]?.name)) {
              [reordered[index], reordered[index + 1]] = [reordered[index + 1], reordered[index]];
            }
          }
        } else if (direction === "down") {
          for (let index = 1; index < reordered.length; index += 1) {
            if (names.has(reordered[index]?.name) && !names.has(reordered[index - 1]?.name)) {
              [reordered[index], reordered[index - 1]] = [reordered[index - 1], reordered[index]];
            }
          }
        }
        return { ...layer, instances: reordered };
      });
    });
  };

  const toggle3d = layer => {
    if (layer.hierarchyFrozen) return;
    const current = draftRef.current;
    const names = current.layer3dNames;
    commitDraft({...current, layer3dNames:names.includes(layer.name) ?
      names.filter(name=>name!==layer.name) : [...names,layer.name]});
    setPlacementObjectName("");
    setPaletteSearch("");
    setResourcePaletteCollapsed(false);
  };

  const addLayer = (type) => {
    const spatial = type === "3D";
    if (spatial) { type = "GMRInstanceLayer"; setResourcePaletteCollapsed(false); }
    setLayerMenuOpen(false);
    commitDraftMutation((next) => {
      const existingNames = new Set(next.layers.map((layer) => layer.name));
      const prefixByType = {
        GMRInstanceLayer: "Instances",
        GMRBackgroundLayer: "Background",
        GMRTileLayer: "Tiles",
        GMRAssetLayer: "Assets",
        GMRPathLayer: "Path",
        GMREffectLayer: "Effect"
      };
      const prefix = spatial ? "Instances_3D" : prefixByType[type] || "Layer";
      let index = 1;
      let name = prefix;
      while (existingNames.has(name)) name = `${prefix}_${++index}`;

      const ordered = [...next.layers].sort((a, b) => finiteNumber(a.depth) - finiteNumber(b.depth));
      const selectedIndex = ordered.findIndex((layer) => layer.name === selectedLayerName);
      const insertIndex = selectedIndex >= 0 ? selectedIndex + 1 : ordered.length;

      let newDepth = 0;
      let normalizeBelow = false;
      if (insertIndex >= ordered.length) {
        const previous = ordered[insertIndex - 1];
        newDepth = previous ? finiteNumber(previous.depth) + 100 : 0;
      } else {
        const previous = ordered[insertIndex - 1];
        const nextLayer = ordered[insertIndex];
        if (!previous) {
          newDepth = finiteNumber(nextLayer?.depth) - 100;
        } else {
          const prevDepth = finiteNumber(previous.depth);
          const nextDepth = finiteNumber(nextLayer?.depth ?? prevDepth + 100);
          if (nextDepth - prevDepth >= 2) {
            newDepth = Math.floor((prevDepth + nextDepth) / 2);
          } else {
            newDepth = prevDepth + 1;
            normalizeBelow = true;
          }
        }
      }

      const newLayer = createRoomLayer(type, name);
      if (!newLayer) return;
      if (spatial) next.layer3dNames.push(name);
      newLayer[layerKey] = `${name}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      newLayer.depth = newDepth;
      if (type === "GMRTileLayer") {
        const backgroundDepth = next.layers
          .filter((layer) => layer.resourceType === "GMRBackgroundLayer")
          .reduce((minimum, layer) => Math.min(minimum, finiteNumber(layer.depth)), Number.POSITIVE_INFINITY);
        if (Number.isFinite(backgroundDepth)) {
          newLayer.depth = Math.min(newDepth, backgroundDepth - 1);
        }
      }
      ordered.splice(insertIndex, 0, newLayer);

      if (normalizeBelow) {
        for (let layerIndex = insertIndex + 1; layerIndex < ordered.length; layerIndex += 1) {
          const previousDepth = finiteNumber(ordered[layerIndex - 1].depth);
          const currentDepth = finiteNumber(ordered[layerIndex].depth);
          if (editableLayer(ordered[layerIndex]) && !ordered[layerIndex].hierarchyFrozen && currentDepth <= previousDepth) {
            ordered[layerIndex].depth = previousDepth + 1;
          }
        }
      }

      const after = ordered[insertIndex - 1];
      next.layers.splice(after ? next.layers.indexOf(after) + 1 : 0, 0, newLayer);
      setSelectedAssetName("");
      setSelectedAssetIds([]);
      setSelectedInstanceName("");
      setSelectedInstanceIds([]);
      setSelectedLayerName(name);
      setSelectedLayerUid(newLayer[layerKey]);
      setPlacementObjectName("");
      setSelectedPaletteAsset(null);
      setPaletteSearch("");
    });
  };

  const deleteLayer = (name) => {
    const target = draftRef.current.layers.find(layer => layer.name === name && editableLayer(layer));
    if (!target || target.hierarchyFrozen) return;
    commitDraftMutation((next) => {
      next.layers = next.layers.filter(layer => layer[layerKey] !== target[layerKey]);
      next.layer3dNames = next.layer3dNames.filter(item=>item!==name);
    });
    if (selectedLayerName === name) {
      setSelectedAssetIds([]);
      setSelectedAssetName("");
      setSelectedPaletteAsset(null);
      setSelectedLayerName("");
      setSelectedLayerUid("");
    }
  };

  const getSpriteMetadata = useCallback((spriteName) => {
    if (!spriteName) return null;
    if (spriteDetailCacheRef.current.has(spriteName)) return spriteDetailCacheRef.current.get(spriteName);
    spriteDetailCacheRef.current.set(spriteName, null);
    fetch(`/local/sprites/${encodeURIComponent(spriteName)}`)
      .then(async (response) => {
        if (!response.ok) return null;
        const data = await response.json();
        spriteDetailCacheRef.current.set(spriteName, data);
        setImageRevision((value) => value + 1);
        return data;
      })
      .catch(() => null);
    return null;
  }, []);

  const getSpriteImage = useCallback((spriteName, index = 0) => {
    if (!spriteName) return null;
    const key = `${spriteName}:${index}`;
    if (spriteImageCacheRef.current.has(key)) return spriteImageCacheRef.current.get(key);
    const image = new Image();
    image.decoding = "async";
    image.onload = () => setImageRevision((value) => value + 1);
    image.src = `/local/sprites/${encodeURIComponent(spriteName)}/frame/${Math.max(0, index)}`;
    spriteImageCacheRef.current.set(key, image);
    return image;
  }, []);

  const graphics = roomGraphicRenderer(resources.get, getSpriteMetadata, getSpriteImage, maskPool.current);
  const paletteGraphic = placementSpriteName && selectedPaletteAsset
    ? createGraphic("", selectedPaletteAsset, 0, 0) : null;
  const placementPoint = (point, free) => {
    const meta = graphics.metrics(paletteGraphic);
    return getCenteredPlacementPointInternal(point, meta.width, meta.height, meta.origin.x, meta.origin.y,
      gridSettings.gridX, gridSettings.gridY, snapEnabled, free);
  };

  const worldToScreen = useCallback((worldX, worldY) => {
    const size = canvasSizeRef.current;
    const currentView = viewRef.current;
    return {
      x: size.width / 2 + (worldX - currentView.x) * currentView.zoom,
      y: size.height / 2 + (worldY - currentView.y) * currentView.zoom
    };
  }, []);

  const screenToWorld = useCallback((screenX, screenY) => {
    const size = canvasSizeRef.current;
    const currentView = viewRef.current;
    return {
      x: currentView.x + (screenX - size.width / 2) / currentView.zoom,
      y: currentView.y + (screenY - size.height / 2) / currentView.zoom
    };
  }, []);

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  useEffect(() => {
    canvasSizeRef.current = canvasSize;
  }, [canvasSize]);

  useEffect(()=>{
    planeViews.current.clear();
    setRoomView("XY");
  },[selectedName]);
  const switchRoomView=next=>{
    if (roomView===next || gizmoRef.current || dragRef.current || paintRef.current || marqueeRef.current || panRef.current) return;
    if (!view3d) planeViews.current.set(plane,{...canvasSize,view:viewRef.current});
    setRoomView(next);
    setHoverScreen(null);
    setGridSettingsOpen(false);
    setCanvasHoverCursor("default");
  };
  const planRenderer=useRef(null);
  const hasProps=renderLayers.some(l=>l.instances?.some(i=>isSpatial(i) && i.objectId?.name!==CAMERA && (projection || !isCustom3d(i))));
  useEffect(()=>{
    if(!active || view3d || !hasProps) return;
    let disposed=false;
    import("./room3d/planRenderer").then(({createPlanRenderer})=>{
      if (disposed) return;
      planRenderer.current=createPlanRenderer(requestPreview,showNotice,zUp);
      requestPreview();
    }).catch(()=>{if (!disposed) showNotice("3D 미리보기 로드 실패 · 경계로 표시합니다.");});
    return ()=>{disposed=true;planRenderer.current?.dispose();planRenderer.current=null;};
  },[active,view3d,hasProps,zUp,selectedName,showNotice]);

  const fitRoom = useCallback(() => {
    if (!draft) return;
    const width = Number(draft.roomSettings?.Width) || 1366;
    const height = Number(draft.roomSettings?.Height) || 768;
    let minX=0,minY=0,maxX=projection?0:width,maxY=projection?0:height;
    for(const layer of renderLayers) for(const instance of layer.instances??[]) {
      if (!isSpatial(instance)) continue;
      visitBounds(instance,models3d,(x,y,z)=>{
        const point=projectPoint(x,y,z,plane,zUp);
        minX=Math.min(minX,point.x); minY=Math.min(minY,point.y);
        maxX=Math.max(maxX,point.x); maxY=Math.max(maxY,point.y);
      },zUp);
    }
    if (maxX===minX && maxY===minY) {maxX=width;maxY=height;}
    const zoom = Math.max(0.001,Math.min(8,(canvasSize.width-40)/Math.max(1,maxX-minX),(canvasSize.height-40)/Math.max(1,maxY-minY)));
    const nextView = { x:(minX+maxX)/2,y:(minY+maxY)/2,zoom };
    viewRef.current = nextView;
    setView(nextView);
  }, [draft,canvasSize,renderLayers,models3d,plane]);


  useTabEffect(() => {
    const wrapper = canvasWrapperRef.current;
    if (!wrapper) return;
    canvasObserverRef.current?.disconnect();
    const updateCanvasSize = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const nextSize = {
        width: Math.max(1, rect.width),
        height: Math.max(1, rect.height)
      };
      canvasSizeRef.current = nextSize;
      requestPreview();
    };
    updateCanvasSize();
    const observer = new ResizeObserver(() => {
      updateCanvasSize();
    });
    observer.observe(wrapper);
    canvasObserverRef.current = observer;
    return () => observer.disconnect();
  }, [
    active,
    selectedName,
    Boolean(draft)
  ]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !active || !draft) return;
    const onWheel = (event) => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const sx = event.clientX - rect.left;
      const sy = event.clientY - rect.top;
      const current = viewRef.current;
      const size = canvasSizeRef.current;
      const before = {
        x: current.x + (sx - size.width / 2) / current.zoom,
        y: current.y + (sy - size.height / 2) / current.zoom
      };
      const zoomFactor = event.deltaY > 0 ? 0.9 : 1.1;
      const nextZoom = Math.max(0.001, Math.min(8, current.zoom * zoomFactor));
      const nextView = {
        zoom: nextZoom,
        x: before.x - (sx - size.width / 2) / nextZoom,
        y: before.y - (sy - size.height / 2) / nextZoom
      };
      viewRef.current = nextView;
      setView(nextView);
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    wheelCleanupRef.current = () => canvas.removeEventListener("wheel", onWheel);
    return () => {
      canvas.removeEventListener("wheel", onWheel);
      if (wheelCleanupRef.current) wheelCleanupRef.current = null;
    };
  }, [active, selectedName, Boolean(draft)]);

  useTabEffect(() => {
    if (!active || !draft || view3d) return;
    const preview = previewRef.current;
    const displayAsset = asset => preview?.transform && !asset.frozen ? preview.transform(asset) : asset;
    const currentLayers = preview?.draft?.layers ?? draft.layers;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cssWidth = Math.max(1, rect.width);
    const cssHeight = Math.max(1, rect.height);
    const measuredSize = { width: cssWidth, height: cssHeight };
    canvasSizeRef.current = measuredSize;
    const activeRenderLayer = currentLayers.find((layer) => (
      selectedLayerUid ? layer[layerKey] === selectedLayerUid : layer.name === selectedLayerName
    )) || currentLayers.find((layer) => layer.name === selectedLayerName);
    if (Math.abs(canvasSize.width - cssWidth) > 0.5 || Math.abs(canvasSize.height - cssHeight) > 0.5) {
      setCanvasSize(measuredSize);
    }
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const targetWidth = Math.max(1, Math.round(cssWidth * dpr));
    const targetHeight = Math.max(1, Math.round(cssHeight * dpr));
    if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
      canvas.width = targetWidth;
      canvas.height = targetHeight;
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, cssWidth, cssHeight);
    ctx.fillStyle = "#171717";
    ctx.fillRect(0, 0, cssWidth, cssHeight);

    const width = Number(draft.roomSettings?.Width) || 1366;
    const height = Number(draft.roomSettings?.Height) || 768;
    const topLeft = worldToScreen(0, 0);
    const roomWidth = width * view.zoom;
    const roomHeight = height * view.zoom;
    ctx.fillStyle = "#252525";
    if (!projection) ctx.fillRect(topLeft.x, topLeft.y, roomWidth, roomHeight);

    const objectByName = new Map(objectItems.map((object) => [object.name, object]));
    planRenderer.current?.retain(currentLayers, object3dMap);
    const hovered=hasProps && hoverScreen ? findInstanceAtWorld(screenToWorld(hoverScreen.x,hoverScreen.y))?.instance : null;
    for (const source of renderLayers) {
      if (projection && source.resourceType!=="GMRInstanceLayer") continue;
      const layer = preview?.draft ? currentLayers.find(item => item[layerKey] === source[layerKey]) ?? source : source;
      if (layer.resourceType === "GMREffectLayer" && previewFx) {
        drawRoomEffect(ctx, layer, fxScratch, topLeft, roomWidth, roomHeight, view.zoom);
      }
      if (layer.resourceType === "GMRPathLayer" && layer.pathId) {
        drawRoomPath(ctx, resources.get("paths", layer.pathId.name), layer.colour, worldToScreen);
      }
      if (layer.resourceType === "GMRBackgroundLayer" || layer.resourceType === "GMRTileLayer") {
        drawFloorLayer(ctx,layer,{width,height,topLeft,roomWidth,roomHeight,view,worldToScreen,screenToWorld,
          cssWidth,cssHeight,tileSetItems,getSpriteImage,abgrToCss});
      }
      if (layer.resourceType === "GMRInstanceLayer" && Array.isArray(layer.instances)) {
        const loaded=planRenderer.current?.draw(ctx,layer,models3d,spriteItems,plane,view,cssWidth,cssHeight,dpr,object3dMap);
        for (const instance of layer.instances) {
          if (isSpatial(instance) && (projection || !isCustom3d(instance))) {
            const pose=planePose(instance,plane,zUp);
            drawSpatial(ctx,instance,models3d,worldToScreen(pose.x,pose.y),view.zoom,plane,loaded?.has(instance.name),
              hovered?.name===instance.name || selectedInstanceName===instance.name,zUp);
            continue;
          }
          if (projection) continue;
          const objectName = instance.objectId?.name || "";
          const objectItem = objectByName.get(objectName);
          const spriteName = objectItem?.spriteName || null;
          const scaleX = finiteNumber(instance.scaleX, 1);
          const scaleY = finiteNumber(instance.scaleY, 1);
          const rotation = -finiteNumber(instance.rotation, 0) * Math.PI / 180;
          const worldX = finiteNumber(instance.x);
          const worldY = finiteNumber(instance.y);
          const screen = worldToScreen(worldX, worldY);
          const spriteMeta = spriteName ? getSpriteMetadata(spriteName) : null;
          const imageIndex = Math.max(0, Math.floor(finiteNumber(instance.imageIndex)));
          const image = spriteName ? getSpriteImage(spriteName, imageIndex) : null;
          const metrics = getSpriteTransformMetrics(spriteMeta, 32, 32);
          const origin = { x: metrics.xorigin, y: metrics.yorigin };
          const spriteWidth = metrics.width;
          const spriteHeight = metrics.height;
          ctx.save();
          ctx.translate(screen.x, screen.y);
          ctx.rotate(rotation);
          ctx.scale(scaleX * view.zoom, scaleY * view.zoom);
          if (objectItem && !spriteName) {
            drawObjectIcon(ctx);
          } else if (image && image.complete && image.naturalWidth > 0) {
            ctx.drawImage(image, -finiteNumber(origin.x), -finiteNumber(origin.y));
          } else {
            ctx.fillStyle = "rgba(130,180,255,0.35)";
            ctx.strokeStyle = "#7FB2F3";
            ctx.lineWidth = 1 / Math.max(0.05, view.zoom);
            ctx.fillRect(-finiteNumber(origin.x), -finiteNumber(origin.y), spriteWidth, spriteHeight);
            ctx.strokeRect(-finiteNumber(origin.x), -finiteNumber(origin.y), spriteWidth, spriteHeight);
            ctx.fillStyle = "#DDEEFF";
            ctx.font = `${Math.max(8, 10 / view.zoom)}px sans-serif`;
            ctx.textAlign = "center";
            ctx.fillText(objectName || "Instance", 0, Math.max(10, spriteHeight / 2));
          }
          ctx.restore();

        }
      }
      if (layer.resourceType === "GMRAssetLayer" && Array.isArray(layer.assets)) {
        for (const asset of layer.assets) {
          if (editableGraphic(asset)) {
            graphics.draw(ctx, displayAsset(asset), worldToScreen, view.zoom);
          } else {
            const at = worldToScreen(finiteNumber(asset.x), finiteNumber(asset.y));
            ctx.save();
            ctx.fillStyle = "#e5dfaf";
            ctx.font = "11px sans-serif";
            ctx.fillText(asset.text || asset.name || asset.resourceType, at.x, at.y);
            ctx.restore();
          }
        }
      }
    }

    if (gridSettings.visible) {
      ctx.save();
      ctx.beginPath();
      if (projection) ctx.rect(0,0,cssWidth,cssHeight);
      else ctx.rect(topLeft.x, topLeft.y, roomWidth, roomHeight);
      ctx.clip();
      ctx.strokeStyle = gridSettings.gridColor;
      ctx.globalAlpha = gridSettings.gridOpacity * (projection ? 0.4 : 1);
      ctx.lineWidth = 1;

      let effectiveGridX = Math.max(1, gridSettings.gridX);
      let effectiveGridY = Math.max(1, gridSettings.gridY);
      const minSpacing = projection ? 16 : 4;
      while (effectiveGridX * view.zoom < minSpacing) effectiveGridX *= 2;
      while (effectiveGridY * view.zoom < minSpacing) effectiveGridY *= 2;

      const visibleMin = screenToWorld(0, 0);
      const visibleMax = screenToWorld(cssWidth, cssHeight);
      const minWorldX = projection ? visibleMin.x : Math.max(0, visibleMin.x);
      const maxWorldX = projection ? visibleMax.x : Math.min(width, visibleMax.x);
      const minWorldY = projection ? visibleMin.y : Math.max(0, visibleMin.y);
      const maxWorldY = projection ? visibleMax.y : Math.min(height, visibleMax.y);

      for (let x = Math.ceil(minWorldX / effectiveGridX) * effectiveGridX; x <= maxWorldX; x += effectiveGridX) {
        const screenX = Math.floor(worldToScreen(x, 0).x) + 0.5;
        ctx.beginPath();
        ctx.moveTo(screenX, 0);
        ctx.lineTo(screenX, cssHeight);
        ctx.stroke();
      }
      for (let y = Math.ceil(minWorldY / effectiveGridY) * effectiveGridY; y <= maxWorldY; y += effectiveGridY) {
        const screenY = Math.floor(worldToScreen(0, y).y) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, screenY);
        ctx.lineTo(cssWidth, screenY);
        ctx.stroke();
      }
      ctx.restore();
    }

    for (const instance of currentLayers
      .flatMap((layer) => Array.isArray(layer.instances) ? layer.instances : [])
      .filter((entry) => selectedInstanceSet.has(entry.name))) {
      const geometry = getSelectedInstanceGeometry(instance);
      if (!geometry) continue;
      ctx.save();
      ctx.strokeStyle = selectedInstanceSet.size > 1 ? "rgba(191, 232, 255, 0.82)" : "#FFFFFF";
      ctx.lineWidth = selectedInstanceSet.size > 1 ? 1 : 2;
      ctx.setLineDash(selectedInstanceSet.size > 1 ? [4, 2] : [6, 3]);
      ctx.beginPath();
      ctx.moveTo(geometry.corners.nw.screen.x, geometry.corners.nw.screen.y);
      ctx.lineTo(geometry.corners.ne.screen.x, geometry.corners.ne.screen.y);
      ctx.lineTo(geometry.corners.se.screen.x, geometry.corners.se.screen.y);
      ctx.lineTo(geometry.corners.sw.screen.x, geometry.corners.sw.screen.y);
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    for (const { asset } of projection ? [] : selectedGraphics) {
      const geometry = getSelectedAssetGeometry(displayAsset(asset));
      if (!geometry) continue;
      ctx.save();
      ctx.strokeStyle = selectedAssetSet.size > 1 ? "rgba(191, 232, 255, 0.82)" : "#FFFFFF";
      ctx.lineWidth = selectedAssetSet.size > 1 ? 1 : 2;
      ctx.setLineDash(selectedAssetSet.size > 1 ? [4, 2] : [6, 3]);
      ctx.beginPath();
      ctx.moveTo(geometry.corners.nw.screen.x, geometry.corners.nw.screen.y);
      ctx.lineTo(geometry.corners.ne.screen.x, geometry.corners.ne.screen.y);
      ctx.lineTo(geometry.corners.se.screen.x, geometry.corners.se.screen.y);
      ctx.lineTo(geometry.corners.sw.screen.x, geometry.corners.sw.screen.y);
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    if (selectedInstanceSet.size > 1) {
      const selectedRecords = currentLayers
        .flatMap((layer) => Array.isArray(layer.instances) ? layer.instances : [])
        .filter((instance) => selectedInstanceSet.has(instance.name));
      if (selectedRecords.length > 1) {
        let minWorldX = Infinity;
        let minWorldY = Infinity;
        let maxWorldX = -Infinity;
        let maxWorldY = -Infinity;
        for (const instance of selectedRecords) {
          const geometry = getSelectedInstanceGeometry(instance);
          if (!geometry) continue;
          for (const corner of Object.values(geometry.corners)) {
            minWorldX = Math.min(minWorldX, corner.world.x);
            minWorldY = Math.min(minWorldY, corner.world.y);
            maxWorldX = Math.max(maxWorldX, corner.world.x);
            maxWorldY = Math.max(maxWorldY, corner.world.y);
          }
        }
        if (Number.isFinite(minWorldX) && Number.isFinite(minWorldY)
          && Number.isFinite(maxWorldX) && Number.isFinite(maxWorldY)) {
          const screenPadding = 3.5;
          const worldPadding = screenPadding / Math.max(0.05, view.zoom);
          const paddedMinWorldX = minWorldX - worldPadding;
          const paddedMinWorldY = minWorldY - worldPadding;
          const paddedMaxWorldX = maxWorldX + worldPadding;
          const paddedMaxWorldY = maxWorldY + worldPadding;
          const unionTopLeft = worldToScreen(paddedMinWorldX, paddedMinWorldY);
          const unionBottomRight = worldToScreen(paddedMaxWorldX, paddedMaxWorldY);
          const unionWidth = unionBottomRight.x - unionTopLeft.x;
          const unionHeight = unionBottomRight.y - unionTopLeft.y;

          ctx.save();
          ctx.fillStyle = "rgba(56, 189, 248, 0.06)";
          ctx.fillRect(unionTopLeft.x, unionTopLeft.y, unionWidth, unionHeight);
          ctx.strokeStyle = "rgba(125, 211, 252, 0.95)";
          ctx.lineWidth = 1.5;
          ctx.setLineDash([7, 4]);
          ctx.strokeRect(unionTopLeft.x, unionTopLeft.y, unionWidth, unionHeight);
          ctx.setLineDash([]);
          ctx.fillStyle = "#DFF4FF";
          const groupHandles = {
            nw: unionTopLeft,
            n: { x: (unionTopLeft.x + unionBottomRight.x) / 2, y: unionTopLeft.y },
            ne: { x: unionBottomRight.x, y: unionTopLeft.y },
            e: { x: unionBottomRight.x, y: (unionTopLeft.y + unionBottomRight.y) / 2 },
            se: unionBottomRight,
            s: { x: (unionTopLeft.x + unionBottomRight.x) / 2, y: unionBottomRight.y },
            sw: { x: unionTopLeft.x, y: unionBottomRight.y },
            w: { x: unionTopLeft.x, y: (unionTopLeft.y + unionBottomRight.y) / 2 }
          };
          for (const point of Object.values(groupHandles)) {
            ctx.beginPath();
            ctx.rect(point.x - 4.5, point.y - 4.5, 9, 9);
            ctx.fill();
            ctx.strokeStyle = "#1F2A33";
            ctx.lineWidth = 1.25;
            ctx.stroke();
          }

          const worldWidth = Math.max(0, maxWorldX - minWorldX);
          const worldHeight = Math.max(0, maxWorldY - minWorldY);
          const badgeText = `${selectedRecords.length}개 선택 · ${Math.round(worldWidth)}×${Math.round(worldHeight)}`;
          ctx.font = "10px sans-serif";
          const badgeWidth = ctx.measureText(badgeText).width + 12;
          const badgeHeight = 20;
          const badgeX = Math.max(4, Math.min(cssWidth - badgeWidth - 4, unionTopLeft.x));
          const badgeY = Math.max(4, unionTopLeft.y - badgeHeight - 5);
          ctx.fillStyle = "rgba(24, 44, 54, 0.94)";
          ctx.strokeStyle = "rgba(125, 211, 252, 0.65)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(badgeX, badgeY, badgeWidth, badgeHeight, 3);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = "#DFF4FF";
          ctx.textBaseline = "middle";
          ctx.fillText(badgeText, badgeX + 6, badgeY + badgeHeight / 2);
          if (gizmoHud) {
            ctx.font = "10px sans-serif";
            const textWidth = ctx.measureText(gizmoHud.text).width;
            const labelX = Math.max(4, Math.min(cssWidth - textWidth - 12, gizmoHud.x));
            const labelY = Math.max(18, Math.min(cssHeight - 8, gizmoHud.y));
            ctx.fillStyle = "rgba(28,28,28,0.94)";
            ctx.strokeStyle = "#777";
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.roundRect(labelX - 5, labelY - 15, textWidth + 10, 20, 3);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = "#EFEFEF";
            ctx.textBaseline = "top";
            ctx.fillText(gizmoHud.text, labelX, labelY - 12);
          }
          const activeGizmo = gizmoRef.current;
          if (activeGizmo?.type === "group-rotate"
            && Number.isFinite(activeGizmo.centerWorldX)
            && Number.isFinite(activeGizmo.centerWorldY)) {
            const pivotScreen = worldToScreen(activeGizmo.centerWorldX, activeGizmo.centerWorldY);
            ctx.strokeStyle = "#F7D070";
            ctx.fillStyle = "rgba(247, 208, 112, 0.15)";
            ctx.lineWidth = 1.25;
            ctx.beginPath();
            ctx.arc(pivotScreen.x, pivotScreen.y, 7, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(pivotScreen.x - 11, pivotScreen.y);
            ctx.lineTo(pivotScreen.x + 11, pivotScreen.y);
            ctx.moveTo(pivotScreen.x, pivotScreen.y - 11);
            ctx.lineTo(pivotScreen.x, pivotScreen.y + 11);
            ctx.stroke();
          }
          ctx.restore();
        }
      }
    }

    if (canTransformAssets && selectedAssetSet.size > 1) {
      const records = selectedGraphics.map(({ asset }) => displayAsset(asset));
      if (records.length > 1) {
        let minWorldX = Infinity;
        let minWorldY = Infinity;
        let maxWorldX = -Infinity;
        let maxWorldY = -Infinity;
        for (const asset of records) {
          const box = getAssetWorldAabb(asset);
          if (!box) continue;
          minWorldX = Math.min(minWorldX, box.minX);
          minWorldY = Math.min(minWorldY, box.minY);
          maxWorldX = Math.max(maxWorldX, box.maxX);
          maxWorldY = Math.max(maxWorldY, box.maxY);
        }
        if (Number.isFinite(minWorldX) && Number.isFinite(minWorldY)
          && Number.isFinite(maxWorldX) && Number.isFinite(maxWorldY)) {
          const topLeft = worldToScreen(minWorldX, minWorldY);
          const bottomRight = worldToScreen(maxWorldX, maxWorldY);
          ctx.save();
          ctx.fillStyle = "rgba(56, 189, 248, 0.06)";
          ctx.fillRect(topLeft.x, topLeft.y, bottomRight.x - topLeft.x, bottomRight.y - topLeft.y);
          ctx.strokeStyle = "rgba(125, 211, 252, 0.95)";
          ctx.lineWidth = 1.5;
          ctx.setLineDash([7, 4]);
          ctx.strokeRect(topLeft.x, topLeft.y, bottomRight.x - topLeft.x, bottomRight.y - topLeft.y);
          ctx.setLineDash([]);
          ctx.fillStyle = "#DFF4FF";
          const handles = [
            topLeft,
            { x: (topLeft.x + bottomRight.x) / 2, y: topLeft.y },
            { x: bottomRight.x, y: topLeft.y },
            { x: bottomRight.x, y: (topLeft.y + bottomRight.y) / 2 },
            bottomRight,
            { x: (topLeft.x + bottomRight.x) / 2, y: bottomRight.y },
            { x: topLeft.x, y: bottomRight.y },
            { x: topLeft.x, y: (topLeft.y + bottomRight.y) / 2 }
          ];
          for (const point of handles) {
            ctx.beginPath();
            ctx.rect(point.x - 4.5, point.y - 4.5, 9, 9);
            ctx.fill();
            ctx.strokeStyle = "#1F2A33";
            ctx.stroke();
          }
          ctx.restore();
        }
      }
    }

    if (canTransformAssets && selectedAssetName && selectedAssetSet.size === 1) {
      if (selectedAsset) {
        const geometry = getSelectedAssetGeometry(displayAsset(selectedAsset));
        if (geometry) {
          ctx.save();
          ctx.strokeStyle = "#A7D8FF";
          ctx.fillStyle = "#EAF5FF";
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(geometry.corners.nw.screen.x, geometry.corners.nw.screen.y);
          ctx.lineTo(geometry.corners.ne.screen.x, geometry.corners.ne.screen.y);
          ctx.lineTo(geometry.corners.se.screen.x, geometry.corners.se.screen.y);
          ctx.lineTo(geometry.corners.sw.screen.x, geometry.corners.sw.screen.y);
          ctx.closePath();
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(geometry.handles.n.x, geometry.handles.n.y);
          ctx.lineTo(geometry.rotate.x, geometry.rotate.y);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(geometry.rotate.x, geometry.rotate.y, 5, 0, Math.PI * 2);
          ctx.fillStyle = "#a7d8ff";
          ctx.fill();
          ctx.fillStyle = "#eaf5ff";
          for (const point of Object.values(geometry.handles)) {
            ctx.beginPath();
            ctx.rect(point.x - geometry.handleRadius, point.y - geometry.handleRadius, geometry.handleRadius * 2, geometry.handleRadius * 2);
            ctx.fill();
            ctx.strokeStyle = "#1F2A33";
            ctx.lineWidth = 1.25;
            ctx.stroke();
          }
          ctx.restore();
        }
      }
    }

    if (selectedInstanceName && selectedInstanceSet.size === 1) {
      const selectedInstance = currentLayers
        .flatMap((layer) => Array.isArray(layer.instances) ? layer.instances : [])
        .find((instance) => instance.name === selectedInstanceName);
      if (selectedInstance) {
        const geometry = getSelectedInstanceGeometry(selectedInstance);
        if (geometry) {
          if (!ENABLE_3D_QWE_MODES
            && !altPressed) {
            ctx.save();
            ctx.strokeStyle = "#A7D8FF";
            ctx.fillStyle = "#EAF5FF";
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(geometry.corners.nw.screen.x, geometry.corners.nw.screen.y);
            ctx.lineTo(geometry.corners.ne.screen.x, geometry.corners.ne.screen.y);
            ctx.lineTo(geometry.corners.se.screen.x, geometry.corners.se.screen.y);
            ctx.lineTo(geometry.corners.sw.screen.x, geometry.corners.sw.screen.y);
            ctx.closePath();
            ctx.stroke();
            ctx.setLineDash([]);
            for (const point of Object.values(geometry.handles)) {
              ctx.beginPath();
              ctx.rect(point.x - 4.5, point.y - 4.5, 9, 9);
              ctx.fill();
              ctx.strokeStyle = "#1F2A33";
              ctx.lineWidth = 1.25;
              ctx.stroke();
            }
            ctx.restore();
          }
          if (ENABLE_3D_QWE_MODES && transformMode === "scale") {
            ctx.save();
            ctx.strokeStyle = "#7FD99A";
            ctx.fillStyle = "#E7F7EC";
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(geometry.corners.nw.screen.x, geometry.corners.nw.screen.y);
            ctx.lineTo(geometry.corners.ne.screen.x, geometry.corners.ne.screen.y);
            ctx.lineTo(geometry.corners.se.screen.x, geometry.corners.se.screen.y);
            ctx.lineTo(geometry.corners.sw.screen.x, geometry.corners.sw.screen.y);
            ctx.closePath();
            ctx.stroke();
            for (const point of Object.values(geometry.handles)) {
              ctx.beginPath();
              ctx.rect(point.x - 4.5, point.y - 4.5, 9, 9);
              ctx.fill();
              ctx.stroke();
            }
            ctx.restore();
          }
          if (ENABLE_3D_QWE_MODES && transformMode === "rotate") {
            ctx.save();
            ctx.strokeStyle = "#F0C267";
            ctx.fillStyle = "#F7E3A7";
            ctx.lineWidth = 1.5;
            ctx.setLineDash([5, 5]);
            ctx.beginPath();
            ctx.arc(geometry.baseScreen.x, geometry.baseScreen.y, 48, 0, Math.PI * 2);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.moveTo(geometry.baseScreen.x, geometry.baseScreen.y);
            const handleAngle = -geometry.rotation * Math.PI / 180;
            const knob = {
              x: geometry.baseScreen.x + Math.cos(handleAngle) * 48,
              y: geometry.baseScreen.y + Math.sin(handleAngle) * 48
            };
            ctx.lineTo(knob.x, knob.y);
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(knob.x, knob.y, 7, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.restore();
          }
          if (gizmoHud) {
            ctx.save();
            ctx.font = "10px sans-serif";
            const textWidth = ctx.measureText(gizmoHud.text).width;
            const labelX = Math.max(4, Math.min(cssWidth - textWidth - 12, gizmoHud.x));
            const labelY = Math.max(18, Math.min(cssHeight - 8, gizmoHud.y));
            ctx.fillStyle = "rgba(28,28,28,0.94)";
            ctx.strokeStyle = "#777";
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.roundRect(labelX - 5, labelY - 15, textWidth + 10, 20, 3);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = "#EFEFEF";
            ctx.textBaseline = "top";
            ctx.fillText(gizmoHud.text, labelX, labelY - 12);
            ctx.restore();
          }
          const activeGizmo = gizmoRef.current;
          if (altPressed && activeGizmo?.type === "rotate"
            && activeGizmo.name === selectedInstanceName
            && Number.isFinite(activeGizmo.centerWorldX)
            && Number.isFinite(activeGizmo.centerWorldY)) {
            const pivotScreen = worldToScreen(activeGizmo.centerWorldX, activeGizmo.centerWorldY);
            ctx.save();
            ctx.strokeStyle = "#F7D070";
            ctx.fillStyle = "rgba(247, 208, 112, 0.15)";
            ctx.lineWidth = 1.25;
            ctx.beginPath();
            ctx.arc(pivotScreen.x, pivotScreen.y, 7, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(pivotScreen.x - 11, pivotScreen.y);
            ctx.lineTo(pivotScreen.x + 11, pivotScreen.y);
            ctx.moveTo(pivotScreen.x, pivotScreen.y - 11);
            ctx.lineTo(pivotScreen.x, pivotScreen.y + 11);
            ctx.stroke();
            ctx.restore();
          }
        }
      }
    }

    const activeTilePreviewLayer = !projection && selectedLayer?.resourceType === "GMRTileLayer"
      && selectedLayer.visible !== false
      && selectedLayer.hierarchyFrozen !== true
      ? selectedLayer
      : null;
    if (activeTilePreviewLayer && hoverScreen && !placementObjectName && !panRef.current) {
      const tileSet = tileSetItems.find((item) => item.name === activeTilePreviewLayer.tilesetId?.name);
      if (tileSet && tileHoverCell) {
        const tileWidth = Math.max(1, Number(tileSet.tileWidth) || 32);
        const tileHeight = Math.max(1, Number(tileSet.tileHeight) || 32);
        const layerX = finiteNumber(activeTilePreviewLayer.x);
        const layerY = finiteNumber(activeTilePreviewLayer.y);
        const stamp = Array.isArray(tileStamp) && tileStamp.length ? tileStamp : [[0]];
        const stampHeight = stamp.length;
        const stampWidth = Math.max(1, ...stamp.map((row) => (Array.isArray(row) ? row.length : 0)));
        const erasing = tileTool === "eraser";
        const rectangle = tileTool === "rectangle" && tileRectangleEnd
          ? {
              minCol: Math.min(tileHoverCell.col, tileRectangleEnd.col),
              maxCol: Math.max(tileHoverCell.col, tileRectangleEnd.col),
              minRow: Math.min(tileHoverCell.row, tileRectangleEnd.row),
              maxRow: Math.max(tileHoverCell.row, tileRectangleEnd.row)
            }
          : null;
        const previewMinCol = rectangle?.minCol ?? tileHoverCell.col;
        const previewMaxCol = rectangle?.maxCol ?? tileHoverCell.col + stampWidth - 1;
        const previewMinRow = rectangle?.minRow ?? tileHoverCell.row;
        const previewMaxRow = rectangle?.maxRow ?? tileHoverCell.row + stampHeight - 1;
        ctx.save();
        if (erasing) {
          ctx.fillStyle = "rgba(239,68,68,0.12)";
          ctx.strokeStyle = "#EF4444";
          ctx.lineWidth = 1;
          ctx.setLineDash([4, 3]);
        } else {
          ctx.fillStyle = "rgba(125,211,252,0.18)";
          ctx.strokeStyle = "#7DD3FC";
          ctx.lineWidth = 1;
          ctx.setLineDash([4, 3]);
        }
        for (let row = previewMinRow; row <= previewMaxRow; row += 1) {
          for (let col = previewMinCol; col <= previewMaxCol; col += 1) {
            const screen = worldToScreen(layerX + col * tileWidth, layerY + row * tileHeight);
            const previewWidth = tileWidth * view.zoom;
            const previewHeight = tileHeight * view.zoom;
            ctx.fillRect(screen.x, screen.y, previewWidth, previewHeight);
            ctx.strokeRect(screen.x, screen.y, previewWidth, previewHeight);
          }
        }
        ctx.setLineDash([]);
        ctx.restore();

        if (!erasing && !rectangle) {
          const spriteName = tileSet.spriteId?.name;
          const image = spriteName ? getSpriteImage(spriteName, 0) : null;
          if (image?.complete && image.naturalWidth > 0) {
            ctx.save();
            ctx.globalAlpha = 0.55;
            ctx.imageSmoothingEnabled = false;
            for (let stampRow = 0; stampRow < stampHeight; stampRow += 1) {
              for (let stampCol = 0; stampCol < stampWidth; stampCol += 1) {
                const index = Number(stamp[stampRow]?.[stampCol] ?? 0);
                if (index <= 0) continue;
                const source = tileIndexToSource(index, tileSet, image.naturalWidth, image.naturalHeight);
                if (!source) continue;
                const sourceX = source.sx;
                const sourceY = source.sy;
                const worldX = layerX + (tileHoverCell.col + stampCol) * tileWidth;
                const worldY = layerY + (tileHoverCell.row + stampRow) * tileHeight;
                const center = worldToScreen(worldX + tileWidth / 2, worldY + tileHeight / 2);
                ctx.save();
                ctx.translate(center.x, center.y);
                if (tileRotate) ctx.rotate(Math.PI / 2);
                ctx.scale(tileMirror ? -1 : 1, tileFlip ? -1 : 1);
                ctx.drawImage(
                  image,
                  sourceX,
                  sourceY,
                  tileWidth,
                  tileHeight,
                  -tileWidth * view.zoom / 2,
                  -tileHeight * view.zoom / 2,
                  tileWidth * view.zoom,
                  tileHeight * view.zoom
                );
                ctx.restore();
              }
            }
            ctx.restore();
          }
        }
      }
    } else if (hoverScreen
      && paletteGraphic
      && activeRenderLayer?.resourceType === "GMRAssetLayer"
      && activeRenderLayer.visible !== false
      && activeRenderLayer.hierarchyFrozen !== true
      && !gizmoRef.current
      && !dragRef.current
      && !paintRef.current
      && !panRef.current) {
      const hoverWorld = screenToWorld(hoverScreen.x, hoverScreen.y);
      const at = placementPoint(hoverWorld, controlPressed || altPressed);
      ctx.save();
      ctx.globalAlpha = 0.55;
      graphics.draw(ctx, { ...paletteGraphic, ...at }, worldToScreen, view.zoom);
      ctx.restore();
    } else if (hoverScreen
      && altPressed
      && placementObjectName
      && activeRenderLayer?.resourceType === "GMRInstanceLayer"
      && activeRenderLayer.visible !== false
      && activeRenderLayer.hierarchyFrozen !== true
      && !gizmoRef.current
      && !dragRef.current
      && !paintRef.current
      && !panRef.current) {
      const hoverWorld = screenToWorld(hoverScreen.x, hoverScreen.y);
      const previewWorld = getCenteredPlacementPoint(hoverWorld, placementObjectName);
      const roomWidth = Number(draft.roomSettings?.Width) || 1366;
      const roomHeight = Number(draft.roomSettings?.Height) || 768;
      if (previewWorld.x >= 0 && previewWorld.y >= 0
        && previewWorld.x <= roomWidth && previewWorld.y <= roomHeight) {
        const previewObject = objectItems.find((object) => object.name === placementObjectName);
        const spriteName = previewObject?.spriteName || null;
        const spriteMeta = spriteName ? getSpriteMetadata(spriteName) : null;
        const origin = spriteMeta?.origin || { x: 0, y: 0 };
        const spriteWidth = finiteNumber(spriteMeta?.width, 32);
        const spriteHeight = finiteNumber(spriteMeta?.height, 32);
        const placementBlocked = !shiftPressed
          && wouldPlacementOverlap(previewWorld.x, previewWorld.y, placementObjectName, selectedLayerName);
        const previewScreen = worldToScreen(previewWorld.x, previewWorld.y);
        const image = spriteName ? getSpriteImage(spriteName, 0) : null;
        ctx.save();
        ctx.translate(previewScreen.x, previewScreen.y);
        ctx.scale(view.zoom, view.zoom);
        ctx.globalAlpha = 0.5;
        ctx.imageSmoothingEnabled = false;
        if (previewObject && !spriteName) {
          drawObjectIcon(ctx);
        } else if (image && image.complete && image.naturalWidth > 0) {
          ctx.drawImage(image, -finiteNumber(origin.x), -finiteNumber(origin.y));
        } else {
          ctx.fillStyle = "rgba(130,180,255,0.35)";
          ctx.strokeStyle = placementBlocked ? "#EF4444" : "#A9CFFF";
          ctx.lineWidth = 1;
          ctx.fillRect(-finiteNumber(origin.x), -finiteNumber(origin.y), spriteWidth, spriteHeight);
          ctx.strokeRect(-finiteNumber(origin.x), -finiteNumber(origin.y), spriteWidth, spriteHeight);
          ctx.fillStyle = "#EAF5FF";
          ctx.font = "10px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(placementObjectName, 0, Math.max(10, spriteHeight / 2));
        }
        ctx.restore();

        const left = previewScreen.x - finiteNumber(origin.x) * view.zoom;
        const top = previewScreen.y - finiteNumber(origin.y) * view.zoom;
        const right = left + spriteWidth * view.zoom;
        const bottom = top + spriteHeight * view.zoom;
        ctx.save();
        ctx.strokeStyle = placementBlocked ? "rgba(248, 113, 113, 0.95)" : "rgba(205, 232, 255, 0.9)";
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(left, top, right - left, bottom - top);
        ctx.setLineDash([]);
        ctx.font = "10px sans-serif";
        const label = controlPressed || !snapEnabled
          ? `(${previewWorld.x.toFixed(0)}, ${previewWorld.y.toFixed(0)}) 자유`
          : `(${previewWorld.x}, ${previewWorld.y})`;
        const labelWidth = ctx.measureText(label).width + 10;
        const labelX = Math.max(4, Math.min(cssWidth - labelWidth - 4, right + 5));
        const labelY = Math.max(18, top - 22);
        ctx.fillStyle = "rgba(28,28,28,0.92)";
        ctx.strokeStyle = "#777";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(labelX, labelY - 10, labelWidth, 18, 3);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = "#EFEFEF";
        ctx.textBaseline = "middle";
        ctx.fillText(label, labelX + 5, labelY - 1);
        ctx.restore();
      }
    } else if (hoverScreen && !placementObjectName) {
      const hoverWorld = screenToWorld(hoverScreen.x, hoverScreen.y);
      const roundTrip = worldToScreen(hoverWorld.x, hoverWorld.y);
      const crossX = roundTrip.x;
      const crossY = roundTrip.y;
      ctx.save();
      ctx.strokeStyle = "rgba(255,255,255,0.9)";
      ctx.fillStyle = "#7FD99A";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(crossX - 5, crossY);
      ctx.lineTo(crossX + 5, crossY);
      ctx.moveTo(crossX, crossY - 5);
      ctx.lineTo(crossX, crossY + 5);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(crossX, crossY, 1.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    if (marqueeRect) {
      const startScreen = worldToScreen(marqueeRect.startWorld.x, marqueeRect.startWorld.y);
      const currentScreen = worldToScreen(marqueeRect.currentWorld.x, marqueeRect.currentWorld.y);
      const left = Math.min(startScreen.x, currentScreen.x);
      const top = Math.min(startScreen.y, currentScreen.y);
      const width = Math.abs(currentScreen.x - startScreen.x);
      const height = Math.abs(currentScreen.y - startScreen.y);
      ctx.save();
      ctx.fillStyle = marqueeRect.isCrossing
        ? "rgba(74, 222, 128, 0.12)"
        : "rgba(56, 189, 248, 0.12)";
      ctx.strokeStyle = marqueeRect.isCrossing ? "#4ade80" : "#38bdf8";
      ctx.lineWidth = 1.5;
      ctx.setLineDash(marqueeRect.isCrossing ? [5, 4] : []);
      ctx.fillRect(left, top, width, height);
      ctx.strokeRect(left, top, width, height);
      ctx.setLineDash([]);
      ctx.restore();
    }

    ctx.save();
    ctx.strokeStyle = "#EFEFEF";
    ctx.lineWidth = 2;
    if (!projection) ctx.strokeRect(topLeft.x, topLeft.y, roomWidth, roomHeight);
    ctx.restore();
  }, [
    active, view3d, models3d, spriteItems, plane, renderLayers, resources.revision, selectedPaletteAsset, previewFx, previewRevision,
    draft, canvasSize, view, gridSettings, worldToScreen, screenToWorld, selectedInstanceName, selectedInstanceSet,
    selectedAssetName, selectedAssetSet, transformMode, gizmoHud, hoverScreen, marqueeRect, placementObjectName, placementSpriteName, altPressed, snapEnabled, shiftPressed, controlPressed,
    paintRef, objectItems, getSpriteMetadata, getSpriteImage, imageRevision, tileSetItems, tileStamp, tileHoverCell,
    tileRectangleEnd, tileTool, tileMirror, tileFlip, tileRotate, selectedLayer
  ]);

  useTabEffect(() => {
    if (view3d || !draft || canvasSize.width <= 1 || canvasSize.height <= 1) return;
    const saved=planeViews.current.get(plane);
    if (saved && saved.width===canvasSize.width && saved.height===canvasSize.height) {
      viewRef.current=saved.view;
      setView(saved.view);
    } else fitRoom();
  }, [active,selectedName,Boolean(draft),canvasSize.width,canvasSize.height,roomView,hasProps,models3d.size>0]);

  const getCanvasWorld = (event) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return screenToWorld(event.clientX - rect.left, event.clientY - rect.top);
  };

  const snapWorld = (point, controlHeld = controlPressed) => {
    if (controlHeld || !snapEnabled) return point;
    return {
      x: Math.round(point.x / gridSettings.gridX) * gridSettings.gridX,
      y: Math.round(point.y / gridSettings.gridY) * gridSettings.gridY
    };
  };

  const getCenteredPlacementPoint = (mouseWorld, objectName, controlHeld = controlPressed) => {
    const objectItem = objectItems.find((object) => object.name === objectName);
    const spriteMeta = objectItem?.spriteName ? getSpriteMetadata(objectItem.spriteName) : null;
    const origin = spriteMeta?.origin || { x: 0, y: 0 };
    return getCenteredPlacementPointInternal(
      mouseWorld,
      finiteNumber(spriteMeta?.width, 32),
      finiteNumber(spriteMeta?.height, 32),
      finiteNumber(origin.x),
      finiteNumber(origin.y),
      gridSettings.gridX,
      gridSettings.gridY,
      snapEnabled,
      controlHeld
    );
  };

  const placementDraft = name => {
    const current = previewRef.current?.draft ?? draftRef.current;
    return { ...current, layers: current.layers.map(layer => layer.name === name && layer.resourceType === "GMRInstanceLayer"
      ? { ...layer, instances: [...(layer.instances ?? [])] } : layer) };
  };

  const addPlacementInstance = (nextDraft, x, y, objectName, layerName, z) => {
    if (!nextDraft) return false;
    const layer = nextDraft.layers.find((entry) => entry.name === layerName);
    if (!layer || layer.resourceType !== "GMRInstanceLayer") return false;
    layer.instances = Array.isArray(layer.instances) ? layer.instances : [];
    const existing = layer.instances.some((instance) =>
      instance.objectId?.name === objectName
      && finiteNumber(instance.x) === x
      && finiteNumber(instance.y) === y
      && (z === undefined || (isSpatial(instance) ? valuesOf(instance,zUp).z : (nextDraft.instanceTransforms?.[instance.name]?.z ?? 0)) === z)
    );
    if (existing) return false;
    const names = new Set();
    nextDraft.layers.forEach((entry) => (entry.instances || []).forEach((instance) => names.add(instance.name)));
    const name = uniqueInstanceName(names);
    layer.instances.push({
      "$GMRInstance": "v4",
      "%Name": name,
      colour: 4294967295,
      frozen: false,
      hasCreationCode: false,
      ignore: false,
      imageIndex: 0,
      imageSpeed: 1,
      inheritCode: false,
      inheritedItemId: null,
      inheritItemSettings: false,
      isDnd: false,
      name,
      objectId: {
        name: objectName,
        path: `objects/${objectName}/${objectName}.yy`
      },
      properties: [],
      resourceType: "GMRInstance",
      resourceVersion: "2.0",
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      x,
      y
    });
    return true;
  };

  const placeAsset = (point, event) => {
    if (!paletteGraphic || selectedLayer?.resourceType !== "GMRAssetLayer" || selectedLayer.hierarchyFrozen || !selectedLayer.visible) return;
    const at = placementPoint(point, event.altKey || event.ctrlKey);
    const current = draftRef.current;
    const asset = createGraphic(uniqueAssetName(graphicNames(current.layers)), selectedPaletteAsset, at.x, at.y);
    const layers = current.layers.map(layer => layer === selectedLayer
      ? { ...layer, assets: [...(layer.assets ?? []), asset] } : layer);
    commitDraft({ ...current, layers });
    setSelectedAssetIds([asset.name]);
    setSelectedAssetName(asset.name);
    setSelectedPaletteAsset(null);
  };

  const findInstanceAtWorld = (world) => {
    if (!draft) return null;
    const objectByName = new Map(objectItems.map((object) => [object.name, object]));
    const selectableLayers = autoSelectInstances
      ? [...draft.layers]
          .filter((layer) => layer.resourceType === "GMRInstanceLayer"
            && layer.visible !== false
            && layer.hierarchyFrozen !== true)
      : (() => {
          const activeLayer = draft.layers.find((layer) => selectedLayerUid
            ? layer[layerKey] === selectedLayerUid
            : layer.name === selectedLayerName);
          return activeLayer?.resourceType === "GMRInstanceLayer"
            && activeLayer.visible !== false
            && activeLayer.hierarchyFrozen !== true
              ? [activeLayer]
              : [];
        })();
    for (const layer of [...selectableLayers].reverse()) {
      if (!Array.isArray(layer.instances)) continue;
      for (const instance of [...layer.instances].reverse()) {
        if (projection && !isSpatial(instance)) continue;
        const objectName = instance.objectId?.name || "";
        const spriteName = objectByName.get(objectName)?.spriteName;
        const spriteMeta = spriteName ? getSpriteMetadata(spriteName) : null;
        const metrics = (isSpatial(instance) && (projection || !isCustom3d(instance))) ? footprint(instance,models3d,plane,zUp) : getSpriteTransformMetrics(spriteMeta, 32, 32);
        const pose = planePose(instance,plane,zUp);
        const origin = { x: metrics.xorigin, y: metrics.yorigin };
        const width = metrics.width;
        const height = metrics.height;
        const scaleX = finiteNumber(pose.scaleX, 1);
        const scaleY = finiteNumber(pose.scaleY, 1);
        const canvasAngle = -finiteNumber(pose.rotation, 0) * Math.PI / 180;
        const dx = world.x - finiteNumber(pose.x);
        const dy = world.y - finiteNumber(pose.y);
        const cos = Math.cos(-canvasAngle);
        const sin = Math.sin(-canvasAngle);
        const localX = cos * dx - sin * dy;
        const localY = sin * dx + cos * dy;
        const safeScaleX = Math.abs(scaleX) < 0.05 ? (scaleX < 0 ? -0.05 : 0.05) : scaleX;
        const safeScaleY = Math.abs(scaleY) < 0.05 ? (scaleY < 0 ? -0.05 : 0.05) : scaleY;
        const spriteLocalX = localX / safeScaleX;
        const spriteLocalY = localY / safeScaleY;
        if (spriteLocalX >= -finiteNumber(origin.x)
          && spriteLocalX <= width - finiteNumber(origin.x)
          && spriteLocalY >= -finiteNumber(origin.y)
          && spriteLocalY <= height - finiteNumber(origin.y)) {
          return { instance, layerName: layer.name, layerUid: layer[layerKey] || "" };
        }
      }
    }
    return null;
  };

  const getSelectedInstanceGeometry = (instance) => {
    if (!instance || (projection && !isSpatial(instance))) return null;
    const objectName = instance.objectId?.name || "";
    const spriteName = objectItems.find((object) => object.name === objectName)?.spriteName || null;
    const spriteMeta = spriteName ? getSpriteMetadata(spriteName) : null;
    const metrics = (isSpatial(instance) && (projection || !isCustom3d(instance))) ? footprint(instance,models3d,plane,zUp) : getSpriteTransformMetrics(spriteMeta, 32, 32);
    instance = planePose(instance,plane,zUp);
    const origin = { x: metrics.xorigin, y: metrics.yorigin };
    const width = metrics.width;
    const height = metrics.height;
    const scaleX = finiteNumber(instance.scaleX, 1);
    const scaleY = finiteNumber(instance.scaleY, 1);
    const rotation = finiteNumber(instance.rotation, 0);
    const canvasAngle = -rotation * Math.PI / 180;
    const baseWorld = { x: finiteNumber(instance.x), y: finiteNumber(instance.y) };
    const baseScreen = worldToScreen(baseWorld.x, baseWorld.y);
    const transformLocal = (localX, localY) => {
      const scaledX = localX * scaleX;
      const scaledY = localY * scaleY;
      const cos = Math.cos(canvasAngle);
      const sin = Math.sin(canvasAngle);
      const worldX = baseWorld.x + cos * scaledX - sin * scaledY;
      const worldY = baseWorld.y + sin * scaledX + cos * scaledY;
      return {
        world: { x: worldX, y: worldY },
        screen: worldToScreen(worldX, worldY)
      };
    };
    const left = -finiteNumber(origin.x);
    const right = width - finiteNumber(origin.x);
    const top = -finiteNumber(origin.y);
    const bottom = height - finiteNumber(origin.y);
    const effectiveLeft = scaleX < 0 ? right : left;
    const effectiveRight = scaleX < 0 ? left : right;
    const effectiveTop = scaleY < 0 ? bottom : top;
    const effectiveBottom = scaleY < 0 ? top : bottom;
    const corners = {
      nw: transformLocal(effectiveLeft, effectiveTop),
      ne: transformLocal(effectiveRight, effectiveTop),
      se: transformLocal(effectiveRight, effectiveBottom),
      sw: transformLocal(effectiveLeft, effectiveBottom)
    };
    const handles = {
      nw: corners.nw.screen,
      n: { x: (corners.nw.screen.x + corners.ne.screen.x) / 2, y: (corners.nw.screen.y + corners.ne.screen.y) / 2 },
      ne: corners.ne.screen,
      e: { x: (corners.ne.screen.x + corners.se.screen.x) / 2, y: (corners.ne.screen.y + corners.se.screen.y) / 2 },
      se: corners.se.screen,
      s: { x: (corners.sw.screen.x + corners.se.screen.x) / 2, y: (corners.sw.screen.y + corners.se.screen.y) / 2 },
      sw: corners.sw.screen,
      w: { x: (corners.nw.screen.x + corners.sw.screen.x) / 2, y: (corners.nw.screen.y + corners.sw.screen.y) / 2 }
    };
    return {
      origin,
      width,
      height,
      xorigin: metrics.xorigin,
      yorigin: metrics.yorigin,
      scaleX,
      scaleY,
      rotation,
      canvasAngle,
      baseWorld,
      baseScreen,
      left,
      right,
      top,
      bottom,
      effectiveLeft,
      effectiveRight,
      effectiveTop,
      effectiveBottom,
      corners,
      handles
    };
  };

  const getInstanceWorldAabb = (instance) => {
    const geometry = getSelectedInstanceGeometry(instance);
    if (!geometry) return null;
    const xs = Object.values(geometry.corners).map((corner) => corner.world.x);
    const ys = Object.values(geometry.corners).map((corner) => corner.world.y);
    return {
      minX: Math.min(...xs),
      maxX: Math.max(...xs),
      minY: Math.min(...ys),
      maxY: Math.max(...ys)
    };
  };

  const getSelectedAssetGeometry = (asset) => {
    if (!asset) return null;
    const metrics = getSpriteTransformMetrics(graphics.metrics(asset));
    const origin = { x: metrics.xorigin, y: metrics.yorigin };
    const width = metrics.width;
    const height = metrics.height;
    const scaleX = finiteNumber(asset.scaleX, 1);
    const scaleY = finiteNumber(asset.scaleY, 1);
    const rotation = finiteNumber(asset.rotation, 0);
    const canvasAngle = -rotation * Math.PI / 180;
    const baseWorld = { x: finiteNumber(asset.x), y: finiteNumber(asset.y) };
    const baseScreen = worldToScreen(baseWorld.x, baseWorld.y);
    const transformLocal = (localX, localY) => {
      const scaledX = localX * scaleX;
      const scaledY = localY * scaleY;
      const cos = Math.cos(canvasAngle);
      const sin = Math.sin(canvasAngle);
      const worldX = baseWorld.x + cos * scaledX - sin * scaledY;
      const worldY = baseWorld.y + sin * scaledX + cos * scaledY;
      return { world: { x: worldX, y: worldY }, screen: worldToScreen(worldX, worldY) };
    };
    const left = -finiteNumber(origin.x);
    const right = width - finiteNumber(origin.x);
    const top = -finiteNumber(origin.y);
    const bottom = height - finiteNumber(origin.y);
    const effectiveLeft = scaleX < 0 ? right : left;
    const effectiveRight = scaleX < 0 ? left : right;
    const effectiveTop = scaleY < 0 ? bottom : top;
    const effectiveBottom = scaleY < 0 ? top : bottom;
    const corners = {
      nw: transformLocal(effectiveLeft, effectiveTop),
      ne: transformLocal(effectiveRight, effectiveTop),
      se: transformLocal(effectiveRight, effectiveBottom),
      sw: transformLocal(effectiveLeft, effectiveBottom)
    };
    const handles = {
      nw: corners.nw.screen,
      n: { x: (corners.nw.screen.x + corners.ne.screen.x) / 2, y: (corners.nw.screen.y + corners.ne.screen.y) / 2 },
      ne: corners.ne.screen,
      e: { x: (corners.ne.screen.x + corners.se.screen.x) / 2, y: (corners.ne.screen.y + corners.se.screen.y) / 2 },
      se: corners.se.screen,
      s: { x: (corners.sw.screen.x + corners.se.screen.x) / 2, y: (corners.sw.screen.y + corners.se.screen.y) / 2 },
      sw: corners.sw.screen,
      w: { x: (corners.nw.screen.x + corners.sw.screen.x) / 2, y: (corners.nw.screen.y + corners.sw.screen.y) / 2 }
    };
    const shortSide = Math.min(width * Math.abs(scaleX), height * Math.abs(scaleY)) * view.zoom;
    const handleRadius = Math.max(2, Math.min(5, shortSide / 5));
    return {
      origin, width, height, scaleX, scaleY, rotation, canvasAngle, baseWorld, baseScreen,
      xorigin: metrics.xorigin, yorigin: metrics.yorigin,
      left, right, top, bottom, effectiveLeft, effectiveRight, effectiveTop, effectiveBottom,
      corners, handles, handleRadius,
      rotate: { x: handles.n.x + Math.sin(canvasAngle) * 26, y: handles.n.y - Math.cos(canvasAngle) * 26 }
    };
  };

  const getAssetWorldAabb = (asset) => {
    const geometry = getSelectedAssetGeometry(asset);
    if (!geometry) return null;
    const xs = Object.values(geometry.corners).map((corner) => corner.world.x);
    const ys = Object.values(geometry.corners).map((corner) => corner.world.y);
    return {
      minX: Math.min(...xs), maxX: Math.max(...xs),
      minY: Math.min(...ys), maxY: Math.max(...ys)
    };
  };

  const findAssetAtWorld = (world) => {
    if (!draft || projection) return null;
    const selectableLayers = autoSelectInstances
      ? renderLayers.filter((layer) =>
          layer.resourceType === "GMRAssetLayer"
          && layer.visible !== false
          && layer.hierarchyFrozen !== true)
      : (() => {
          const activeLayer = draft.layers.find((layer) => selectedLayerUid
            ? layer[layerKey] === selectedLayerUid
            : layer.name === selectedLayerName);
          return activeLayer?.resourceType === "GMRAssetLayer"
            && activeLayer.visible !== false
            && activeLayer.hierarchyFrozen !== true
              ? [activeLayer]
              : [];
        })();
    for (const layer of [...selectableLayers].reverse()) {
      for (const asset of [...(Array.isArray(layer.assets) ? layer.assets : [])].reverse()) {
        if (!editableGraphic(asset)) continue;
        const geometry = getSelectedAssetGeometry(asset);
        const dx = world.x - geometry.baseWorld.x, dy = world.y - geometry.baseWorld.y;
        const c = Math.cos(geometry.canvasAngle), s = Math.sin(geometry.canvasAngle);
        const localX = (dx * c + dy * s) / geometry.scaleX, localY = (dy * c - dx * s) / geometry.scaleY;
        if (localX >= geometry.left && localX <= geometry.right && localY >= geometry.top && localY <= geometry.bottom) {
          return { asset, layerName: layer.name, layerUid: layer[layerKey] || "" };
        }
      }
    }
    return null;
  };

  const getSelectedInstancesUnionGeometry = () => {
    const current = draftRef.current || draft;
    if (!current || selectedInstanceSet.size < 2) return null;
    const records = current.layers
      .flatMap((layer) => Array.isArray(layer.instances) ? layer.instances : [])
      .filter((instance) => selectedInstanceSet.has(instance.name) && (!projection || isSpatial(instance)));
    if (records.length < 2) return null;
    let minWorldX = Infinity;
    let minWorldY = Infinity;
    let maxWorldX = -Infinity;
    let maxWorldY = -Infinity;
    for (const instance of records) {
      const box = getInstanceWorldAabb(instance);
      if (!box) continue;
      minWorldX = Math.min(minWorldX, box.minX);
      minWorldY = Math.min(minWorldY, box.minY);
      maxWorldX = Math.max(maxWorldX, box.maxX);
      maxWorldY = Math.max(maxWorldY, box.maxY);
    }
    if (!Number.isFinite(minWorldX) || !Number.isFinite(minWorldY)
      || !Number.isFinite(maxWorldX) || !Number.isFinite(maxWorldY)) return null;
    const screenPadding = 3.5;
    const worldPadding = screenPadding / Math.max(0.05, view.zoom);
    const paddedMinWorldX = minWorldX - worldPadding;
    const paddedMinWorldY = minWorldY - worldPadding;
    const paddedMaxWorldX = maxWorldX + worldPadding;
    const paddedMaxWorldY = maxWorldY + worldPadding;
    const topLeft = worldToScreen(paddedMinWorldX, paddedMinWorldY);
    const bottomRight = worldToScreen(paddedMaxWorldX, paddedMaxWorldY);
    const centerWorldX = (minWorldX + maxWorldX) / 2;
    const centerWorldY = (minWorldY + maxWorldY) / 2;
    const handles = {
      nw: topLeft,
      n: { x: (topLeft.x + bottomRight.x) / 2, y: topLeft.y },
      ne: { x: bottomRight.x, y: topLeft.y },
      e: { x: bottomRight.x, y: (topLeft.y + bottomRight.y) / 2 },
      se: bottomRight,
      s: { x: (topLeft.x + bottomRight.x) / 2, y: bottomRight.y },
      sw: { x: topLeft.x, y: bottomRight.y },
      w: { x: topLeft.x, y: (topLeft.y + bottomRight.y) / 2 }
    };
    return {
      records,
      minWorldX,
      minWorldY,
      maxWorldX,
      maxWorldY,
      groupW: Math.max(1, maxWorldX - minWorldX),
      groupH: Math.max(1, maxWorldY - minWorldY),
      centerWorldX,
      centerWorldY,
      topLeft,
      bottomRight,
      handles,
      corners: {
        nw: topLeft,
        ne: { x: bottomRight.x, y: topLeft.y },
        se: bottomRight,
        sw: { x: topLeft.x, y: bottomRight.y }
      }
    };
  };

  const wouldPlacementOverlap = (x, y, objectName, layerName) => {
    const currentDraft = draftRef.current || draft;
    if (!currentDraft) return false;
    const candidate = getInstanceWorldAabb({
      name: "__placement_candidate__",
      objectId: { name: objectName },
      x,
      y,
      scaleX: 1,
      scaleY: 1,
      rotation: 0
    });
    if (!candidate) return false;
    const layer = currentDraft.layers.find((entry) => entry.name === layerName);
    if (!layer || !Array.isArray(layer.instances)) return false;
    return layer.instances.some((instance) => {
      const existing = getInstanceWorldAabb(instance);
      if (!existing) return false;
      return candidate.minX < existing.maxX
        && candidate.maxX > existing.minX
        && candidate.minY < existing.maxY
        && candidate.maxY > existing.minY;
    });
  };

  const findGizmoHandleAtScreen = (screen) => {
    if (!selectedInstanceName || selectedInstanceSet.size !== 1) return null;
    const selected = draft?.layers
      ?.flatMap((layer) => Array.isArray(layer.instances) ? layer.instances : [])
      ?.find((instance) => instance.name === selectedInstanceName);
    if (!selected) return null;
    const geometry = getSelectedInstanceGeometry(selected);
    if (!geometry) return null;
    if (transformMode === "scale") {
      for (const [handle, point] of Object.entries(geometry.handles)) {
        if (Math.hypot(screen.x - point.x, screen.y - point.y) <= 10) return handle;
      }
    }
    if (transformMode === "rotate") {
      const radius = 48;
      const handleAngle = -geometry.rotation * Math.PI / 180;
      const knob = {
        x: geometry.baseScreen.x + Math.cos(handleAngle) * radius,
        y: geometry.baseScreen.y + Math.sin(handleAngle) * radius
      };
      const dx = screen.x - geometry.baseScreen.x;
      const dy = screen.y - geometry.baseScreen.y;
      const distance = Math.hypot(dx, dy);
      if (Math.hypot(screen.x - knob.x, screen.y - knob.y) <= 12
        || Math.abs(distance - radius) <= 10) return "rotate";
    }
    return null;
  };

  const getUnifiedResizeCursor = (handle, rotation) => {
    const baseAngle = handle === "n" || handle === "s"
      ? 90
      : handle === "e" || handle === "w"
        ? 0
        : handle === "nw" || handle === "se"
          ? 45
          : 135;
    const canvasAngle = (-finiteNumber(rotation, 0)) % 180;
    const angle = ((baseAngle + canvasAngle) % 180 + 180) % 180;
    const distanceToHorizontal = Math.min(Math.abs(angle), 180 - Math.abs(angle));
    if (distanceToHorizontal <= 22.5) return "ew-resize";
    if (Math.abs(angle - 90) <= 22.5) return "ns-resize";
    if (Math.abs(angle - 45) <= 22.5 || Math.abs(angle - 135) <= 22.5) {
      return Math.abs(angle - 45) <= 22.5 ? "nwse-resize" : "nesw-resize";
    }
    return "grab";
  };

  const findUnifiedTransformHit = (screen, world) => {
    if (ENABLE_3D_QWE_MODES) return null;
    if (selectedInstanceSet.size > 1) {
      const geometry = getSelectedInstancesUnionGeometry();
      if (!geometry) return null;

      for (const [handle, point] of Object.entries(geometry.handles)) {
        if (Math.hypot(screen.x - point.x, screen.y - point.y) <= 8) {
          return {
            type: "scale",
            handle,
            cursor: getUnifiedResizeCursor(handle, 0)
          };
        }
      }

      for (const corner of Object.values(geometry.corners)) {
        const cornerDistance = Math.hypot(screen.x - corner.x, screen.y - corner.y);
        if (cornerDistance >= 8 && cornerDistance <= 22) {
          return {
            type: "rotate",
            handle: "rotate",
            cursor: getRotationCursorAtScreen(screen, {
              corners: {
                nw: { screen: geometry.corners.nw },
                ne: { screen: geometry.corners.ne },
                se: { screen: geometry.corners.se },
                sw: { screen: geometry.corners.sw }
              }
            })
          };
        }
      }

      if (world
        && screen.x >= geometry.topLeft.x
        && screen.x <= geometry.bottomRight.x
        && screen.y >= geometry.topLeft.y
        && screen.y <= geometry.bottomRight.y) {
        return { type: "move", handle: null, cursor: "move" };
      }
      return null;
    }
    if (selectedInstanceSet.size !== 1) return null;
    const selected = draft?.layers
      ?.flatMap((layer) => Array.isArray(layer.instances) ? layer.instances : [])
      ?.find((instance) => instance.name === selectedInstanceName);
    if (!selected) return null;
    const geometry = getSelectedInstanceGeometry(selected);
    if (!geometry) return null;

    for (const [handle, point] of Object.entries(geometry.handles)) {
      if (Math.hypot(screen.x - point.x, screen.y - point.y) <= 8) {
        return { type: "scale", handle, cursor: getUnifiedResizeCursor(handle, geometry.rotation) };
      }
    }

    if (world) {
      const dx = world.x - geometry.baseWorld.x;
      const dy = world.y - geometry.baseWorld.y;
      const rotationRad = geometry.rotation * Math.PI / 180;
      const cos = Math.cos(rotationRad);
      const sin = Math.sin(rotationRad);
      const scaledLocalX = cos * dx - sin * dy;
      const scaledLocalY = sin * dx + cos * dy;
      const safeScaleX = Math.abs(geometry.scaleX) < 0.05
        ? (geometry.scaleX < 0 ? -0.05 : 0.05)
        : geometry.scaleX;
      const safeScaleY = Math.abs(geometry.scaleY) < 0.05
        ? (geometry.scaleY < 0 ? -0.05 : 0.05)
        : geometry.scaleY;
      const localX = scaledLocalX / safeScaleX;
      const localY = scaledLocalY / safeScaleY;
      const inside = localX >= geometry.left
        && localX <= geometry.right
        && localY >= geometry.top
        && localY <= geometry.bottom;

      if (!inside) {
        for (const [cornerName, corner] of Object.entries(geometry.corners)) {
          const cornerDistance = Math.hypot(screen.x - corner.screen.x, screen.y - corner.screen.y);
          if (cornerDistance >= 8 && cornerDistance <= 22) {
            return {
              type: "rotate",
              handle: "rotate",
              cursor: getRotationCursorAtScreen(screen, geometry)
            };
          }
        }
      }

      if (inside) return { type: "move", handle: null, cursor: "move" };
    }

    return null;
  };

  const findAssetTransformHit = (screen, world) => {
    if (!canTransformAssets) return null;
    if (selectedAssetSet.size > 1) {
      const records = (draft?.layers || [])
        .flatMap((layer) => Array.isArray(layer.assets) ? layer.assets : [])
        .filter((asset) => selectedAssetSet.has(asset.name));
      if (records.length < 2) return null;
      let minWorldX = Infinity;
      let minWorldY = Infinity;
      let maxWorldX = -Infinity;
      let maxWorldY = -Infinity;
      for (const asset of records) {
        const box = getAssetWorldAabb(asset);
        if (!box) continue;
        minWorldX = Math.min(minWorldX, box.minX);
        minWorldY = Math.min(minWorldY, box.minY);
        maxWorldX = Math.max(maxWorldX, box.maxX);
        maxWorldY = Math.max(maxWorldY, box.maxY);
      }
      const topLeft = worldToScreen(minWorldX, minWorldY);
      const bottomRight = worldToScreen(maxWorldX, maxWorldY);
      const handles = {
        nw: topLeft,
        n: { x: (topLeft.x + bottomRight.x) / 2, y: topLeft.y },
        ne: { x: bottomRight.x, y: topLeft.y },
        e: { x: bottomRight.x, y: (topLeft.y + bottomRight.y) / 2 },
        se: bottomRight,
        s: { x: (topLeft.x + bottomRight.x) / 2, y: bottomRight.y },
        sw: { x: topLeft.x, y: bottomRight.y },
        w: { x: topLeft.x, y: (topLeft.y + bottomRight.y) / 2 }
      };
      for (const [handle, point] of Object.entries(handles)) {
        if (Math.hypot(screen.x - point.x, screen.y - point.y) <= 8) {
          return { type: "asset-group-scale", handle, cursor: getUnifiedResizeCursor(handle, 0),
            geometry: { topLeft, bottomRight, handles, minWorldX, minWorldY, maxWorldX, maxWorldY,
              centerWorldX: (minWorldX + maxWorldX) / 2, centerWorldY: (minWorldY + maxWorldY) / 2,
              groupW: Math.max(1, maxWorldX - minWorldX), groupH: Math.max(1, maxWorldY - minWorldY), records } };
        }
      }
      for (const corner of [topLeft, { x: bottomRight.x, y: topLeft.y }, bottomRight, { x: topLeft.x, y: bottomRight.y }]) {
        const distance = Math.hypot(screen.x - corner.x, screen.y - corner.y);
        if (distance >= 8 && distance <= 22) {
          return { type: "asset-group-rotate", handle: "rotate", cursor: "crosshair",
            geometry: { topLeft, bottomRight, minWorldX, minWorldY, maxWorldX, maxWorldY,
              centerWorldX: (minWorldX + maxWorldX) / 2, centerWorldY: (minWorldY + maxWorldY) / 2, records } };
        }
      }
      if (world && screen.x >= topLeft.x && screen.x <= bottomRight.x && screen.y >= topLeft.y && screen.y <= bottomRight.y) {
        return { type: "asset-group-move", handle: null, cursor: "move",
          geometry: { topLeft, bottomRight, minWorldX, minWorldY, maxWorldX, maxWorldY,
            centerWorldX: (minWorldX + maxWorldX) / 2, centerWorldY: (minWorldY + maxWorldY) / 2, records } };
      }
      return null;
    }
    if (selectedAssetSet.size !== 1) return null;
    const asset = (draft?.layers || [])
      .flatMap((layer) => Array.isArray(layer.assets) ? layer.assets : [])
      .find((entry) => entry.name === selectedAssetName);
    if (!asset) return null;
    const geometry = getSelectedAssetGeometry(asset);
    if (!geometry) return null;
    if (Math.hypot(screen.x - geometry.rotate.x, screen.y - geometry.rotate.y) <= 8) {
      return { type: "asset-rotate", handle: "rotate", cursor: "crosshair", geometry };
    }
    for (const [handle, point] of Object.entries(geometry.handles)) {
      if (Math.hypot(screen.x - point.x, screen.y - point.y) <= geometry.handleRadius * 1.3) {
        return { type: "asset-scale", handle, cursor: getUnifiedResizeCursor(handle, geometry.rotation), geometry };
      }
    }
    if (world) {
      const dx = world.x - geometry.baseWorld.x;
      const dy = world.y - geometry.baseWorld.y;
      const rotationRad = geometry.rotation * Math.PI / 180;
      const cos = Math.cos(rotationRad);
      const sin = Math.sin(rotationRad);
      const localX = (cos * dx - sin * dy) / (Math.abs(geometry.scaleX) < 0.05 ? 0.05 : geometry.scaleX);
      const localY = (sin * dx + cos * dy) / (Math.abs(geometry.scaleY) < 0.05 ? 0.05 : geometry.scaleY);
      const inside = localX >= geometry.left && localX <= geometry.right && localY >= geometry.top && localY <= geometry.bottom;
      if (inside) return { type: "asset-move", handle: null, cursor: "move", geometry };
    }
    return null;
  };

  const activateAssetSelection = (assetHit, shiftKey) => {
    setTransformMode("move");
    setSelectedInstanceIds([]);
    setSelectedInstanceName("");
    setSelectedLayerName(assetHit.layerName);
    setSelectedLayerUid(assetHit.layerUid || "");
    if (shiftKey) {
      setSelectedAssetIds((current) => {
        const exists = current.includes(assetHit.asset.name);
        const next = exists
          ? current.filter((name) => name !== assetHit.asset.name)
          : [...current, assetHit.asset.name];
        setSelectedAssetName(next[0] || "");
        return next;
      });
    } else {
      setSelectedAssetIds([assetHit.asset.name]);
      setSelectedAssetName(assetHit.asset.name);
    }
  };

  const activateInstanceSelection = (instanceHit, shiftKey) => {
    setTransformMode("move");
    setSelectedAssetIds([]);
    setSelectedAssetName("");
    setSelectedLayerName(instanceHit.layerName);
    setSelectedLayerUid(instanceHit.layerUid || "");
    if (shiftKey) {
      setSelectedInstanceIds((current) => {
        const exists = current.includes(instanceHit.instance.name);
        const next = exists
          ? current.filter((name) => name !== instanceHit.instance.name)
          : [...current, instanceHit.instance.name];
        setSelectedInstanceName(next[0] || "");
        return next;
      });
    } else {
      setSelectedInstanceIds([instanceHit.instance.name]);
      setSelectedInstanceName(instanceHit.instance.name);
    }
  };

  const spatialPick = (instance,layer,shiftKey=false) => {
    if (!instance) {
      if (!shiftKey) {
        setSelectedInstanceIds([]);
        setSelectedInstanceName("");
      }
      return;
    }
    activateInstanceSelection({instance,layerName:layer.name,layerUid:layer[layerKey]},shiftKey);
    setResourcePaletteCollapsed(false);
  };

  const spatialBoxSelect = (names,shiftKey=false) => {
    setSelectedAssetIds([]);
    setSelectedAssetName("");
    setSelectedInstanceIds((currentIds) => {
      const next = shiftKey
        ? [...new Set([...currentIds, ...names])]
        : names;
      setSelectedInstanceName(next[0] || "");
      if (next.length && (!shiftKey || !currentIds.length)) {
        const firstLayer = draftRef.current?.layers?.find((l) => l.instances?.some((i) => i.name === next[0]));
        if (firstLayer) {
          setSelectedLayerName(firstLayer.name);
          setSelectedLayerUid(firstLayer[layerKey] || "");
        }
      }
      return next;
    });
    if (names.length) setResourcePaletteCollapsed(false);
  };

  const placeSpatial = (point,free,onFloor=false,exact3d=false) => {
    if (!layer3d || !placement3d) return;
    if (selectedLayer.hierarchyFrozen || selectedLayer.visible === false) return showNotice("표시된 잠금 해제 레이어를 선택하세요.");
    let x, y, z;
    if (exact3d) {
      x = point.x;
      y = point.y;
      z = point.z;
    } else {
      const snapped = snapWorld(onFloor ? {x:point.x,y:-point.z} : point,free);
      ({x,y,z}=placementOnPlane(snapped,onFloor?"XZ":plane,placement3d.camera,zUp));
    }
    const next = placementDraft(selectedLayerName);
    const object = placement3d.object || (placement3d.camera ? CAMERA : PROP);
    if (!addPlacementInstance(next,x,y,object,selectedLayerName,z)) return showNotice("이 위치에 이미 배치되어 있습니다.");
    const layer = next.layers.find(l=>l.name===selectedLayerName);
    const instance = layer.instances.pop();
    let placed = instance;
    if (placement3d.object) {
      if (isSpatial(instance)) {
        if (valuesOf(instance, zUp).z !== z) placed = patchSpatial(instance, { z }, false, zUp);
      } else if (z !== 0) {
        next.instanceTransforms = {
          ...(next.instanceTransforms ?? {}),
          [placed.name]: { z, rotX: 0, rotY: 0, scaleZ: 1 }
        };
      }
    } else {
      const values = valuesOf(instance,zUp);
      values.z=z;
      if (object===PROP) {
        values.model=placement3d.model;
        const col=models3d.get(placement3d.model)?.collision;
        if (col) values.collider=col.enabled===false?"none":(col.mode==="mesh"?"mesh":"aabb");
      }
      placed = patchSpatial(instance,values,true,zUp);
    }
    layer.instances.push(placed);
    commitDraft(next);
    setPlacement3d(null);
    spatialPick(placed,layer);
  };

  const convertObjectTo3dFromRoom = async (objectName) => {
    if (!objectName || convertingObject3d) return;
    setConvertingObject3d(true);
    try {
      const mappedModel = objectMappings3d[objectName]?.model || "";
      const response = await fetch(`/local/objects/${encodeURIComponent(objectName)}/convert-3d`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ modelName: mappedModel })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "3D 오브젝트 전환에 실패했습니다.");
      if (data.object) {
        setObjectItems((current) => current.map((item) => item.name === objectName ? data.object : item));
        const before = draftRef.current;
        const prevTransforms = before?.instanceTransforms;
        if (before && prevTransforms && Object.keys(prevTransforms).length) {
          const nextObjMap = new Map(object3dMap);
          nextObjMap.set(objectName, data.object);
          let migrated = false;
          const nextTransforms = { ...prevTransforms };
          const nextLayers = before.layers.map((layer) => {
            if (layer.resourceType !== "GMRInstanceLayer" || !Array.isArray(layer.instances)) return layer;
            let layerChanged = false;
            const nextInstances = layer.instances.map((inst) => {
              if (inst.objectId?.name !== objectName || !prevTransforms[inst.name]) return inst;
              const t = prevTransforms[inst.name];
              const patched = patchSpatialRaw(inst, {
                z: Number.isFinite(Number(t.z)) ? Number(t.z) : 0,
                rotX: Number.isFinite(Number(t.rotX)) ? Number(t.rotX) : 0,
                rotY: Number.isFinite(Number(t.rotY)) ? Number(t.rotY) : 0,
                scaleZ: Number.isFinite(Number(t.scaleZ)) ? Number(t.scaleZ) : 1
              }, false, zUp, nextObjMap);
              delete nextTransforms[inst.name];
              migrated = true;
              if (patched !== inst) layerChanged = true;
              return patched;
            });
            return layerChanged ? { ...layer, instances: nextInstances } : layer;
          });
          if (migrated) commitDraft({ ...before, layers: nextLayers, instanceTransforms: nextTransforms });
        }
      }
      setBuildRevision((n) => n + 1);
      window.dispatchEvent(new CustomEvent("gma-objects-3d-changed", { detail: { name: objectName } }));
      showNotice(mappedModel
        ? `${objectName}을(를) 3D 오브젝트로 전환하고 모델 "${mappedModel}"을 등록했습니다.`
        : `${objectName}을(를) 3D 오브젝트로 전환했습니다. 오브젝트 탭에서 3D 모델을 선택할 수 있습니다.`);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "3D 오브젝트 전환에 실패했습니다.");
    } finally {
      setConvertingObject3d(false);
    }
  };

  const saveObjectMapping3d = (objectName, nextMapping) => {
    setObjectMappings3d(current => {
      const next = { ...current };
      if (!nextMapping) delete next[objectName];
      else next[objectName] = nextMapping;
      void fetch("/local/models3d/object-mappings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mappings: next })
      }).then(async res => {
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || "오브젝트 모델 매핑 저장 실패");
        }
      }).catch(err => showNotice(err.message));
      return next;
    });
  };

  const applySpatialPatch = (before, nextLayers, nextTransforms, name, patch) => {
    let layer = null;
    let instance = null;
    for (const l of nextLayers) {
      const found = l.instances?.find(i => i.name === name);
      if (found) { layer = l; instance = found; break; }
    }
    if (!instance || instance.frozen || layer.hierarchyFrozen) return null;
    if (!isSpatial(instance)) {
      const directKeys = new Set(["x","y","scaleX","scaleY","rotation"]);
      const extraKeys = new Set(["z","rotX","rotY","scaleZ"]);
      const nextInstance = { ...instance };
      let instanceChanged = false;
      const prevExtra = nextTransforms[name] ?? { z: 0, rotX: 0, rotY: 0, scaleZ: 1 };
      const nextExtra = {
        z: Number.isFinite(Number(prevExtra.z)) ? Number(prevExtra.z) : 0,
        rotX: Number.isFinite(Number(prevExtra.rotX)) ? Number(prevExtra.rotX) : 0,
        rotY: Number.isFinite(Number(prevExtra.rotY)) ? Number(prevExtra.rotY) : 0,
        scaleZ: Number.isFinite(Number(prevExtra.scaleZ)) ? Number(prevExtra.scaleZ) : 1
      };
      let extraChanged = false;
      for (const [key, value] of Object.entries(patch)) {
        if (typeof value === "number" && !Number.isFinite(value)) continue;
        if (directKeys.has(key) && nextInstance[key] !== value) {
          nextInstance[key] = value;
          instanceChanged = true;
        } else if (extraKeys.has(key) && nextExtra[key] !== value) {
          nextExtra[key] = value;
          extraChanged = true;
        }
      }
      if (!instanceChanged && !extraChanged) return null;
      const updatedTransforms = extraChanged ? { ...nextTransforms } : nextTransforms;
      if (extraChanged) {
        if (nextExtra.z === 0 && nextExtra.rotX === 0 && nextExtra.rotY === 0 && nextExtra.scaleZ === 1) {
          delete updatedTransforms[name];
        } else {
          updatedTransforms[name] = nextExtra;
        }
      }
      const updatedLayers = instanceChanged
        ? nextLayers.map(l => l === layer ? { ...layer, instances: layer.instances.map(i => i === instance ? nextInstance : i) } : l)
        : nextLayers;
      return { layers: updatedLayers, instanceTransforms: updatedTransforms };
    }
    const changed = patchSpatial(instance,patch,false,zUp);
    if (changed === instance) return null;
    const updated = {...layer,instances:layer.instances.map(i=>i===instance ? changed : i)};
    return {
      layers: nextLayers.map(l=>l===layer ? updated : l),
      instanceTransforms: nextTransforms
    };
  };

  const editSpatial = (name,patch) => {
    const before = draftRef.current;
    const res = applySpatialPatch(before, before.layers, before.instanceTransforms ?? {}, name, patch);
    if (!res) return;
    commitDraft({ ...before, layers: res.layers, instanceTransforms: res.instanceTransforms });
  };

  const editSpatialBatch = (patchMap) => {
    if (!patchMap) return;
    const entries = Object.entries(patchMap);
    if (!entries.length) return;
    const before = draftRef.current;
    let nextLayers = before.layers;
    let nextTransforms = before.instanceTransforms ?? {};
    let changedAny = false;
    for (const [name, patch] of entries) {
      const res = applySpatialPatch(before, nextLayers, nextTransforms, name, patch);
      if (res) {
        nextLayers = res.layers;
        nextTransforms = res.instanceTransforms;
        changedAny = true;
      }
    }
    if (!changedAny) return;
    commitDraft({ ...before, layers: nextLayers, instanceTransforms: nextTransforms });
  };

  const onCanvasPointerDown = (event) => {
    if (!draft) return;
    const point = getCanvasWorld(event);
    if (!point) return;
    setShiftPressed(event.shiftKey);
    setControlPressed(event.ctrlKey);
    if (event.button === 1 || (event.button === 0 && spacePressed)) {
      event.preventDefault();
      panRef.current = {
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startViewX: view.x,
        startViewY: view.y,
        startZoom: view.zoom
      };
      setHoverScreen(null);
      event.currentTarget.setPointerCapture?.(event.pointerId);
      return;
    }
    if (layer3d && placement3d && event.button === 0) {
      event.preventDefault();
      placeSpatial(point,event.ctrlKey || event.altKey);
      return;
    }
    const activeTileLayer = draft.layers.find((layer) => (
      selectedLayerUid ? layer[layerKey] === selectedLayerUid : layer.name === selectedLayerName
    )) || draft.layers.find((layer) => layer.name === selectedLayerName);
    if (!projection && activeTileLayer?.resourceType === "GMRTileLayer"
      && activeTileLayer.visible !== false
      && activeTileLayer.hierarchyFrozen !== true
      && !placementObjectName) {
      const tileSet = tileSetItems.find((item) => item.name === activeTileLayer.tilesetId?.name);
      if (tileSet && (event.button === 0 || (event.button === 2 && tileTool === "brush"))) {
        event.preventDefault();
        event.stopPropagation();
        const tileWidth = Math.max(1, Number(tileSet.tileWidth) || 32);
        const tileHeight = Math.max(1, Number(tileSet.tileHeight) || 32);
        const layerX = finiteNumber(activeTileLayer.x);
        const layerY = finiteNumber(activeTileLayer.y);
        const col = Math.floor((point.x - layerX) / tileWidth);
        const row = Math.floor((point.y - layerY) / tileHeight);
        const map = getTileMapForLayer(activeTileLayer);
        if (!map || col < 0 || row < 0 || col >= map.width || row >= map.height) return;
        if (tileTool === "picker") {
          const value = normalizeTileValue(map.data[row * map.width + col]);
          const decoded = decodeTileValue(value);
          setTileMirror(decoded.mirror);
          setTileFlip(decoded.flip);
          setTileRotate(decoded.rotate);
          setTileStamp([[decoded.index]]);
          setTileTool("brush");
          showNotice(`타일 ${getTileIndex(value)}를 선택했습니다.`);
          return;
        }
        if (tileTool === "fill") {
          commitDraftMutation((next) => {
            floodFillTileStamp(next, activeTileLayer.name, col, row);
          });
          return;
        }
        if (tileTool === "rectangle") {
          const before = draftRef.current;
          paintRef.current = {
            type: "tile",
            kind: "rectangle",
            pointerId: event.pointerId,
            before,
            layerName: activeTileLayer.name,
            startCol: col,
            startRow: row,
            endCol: col,
            endRow: row,
            erasing: event.button === 2
          };
          setTileRectangleEnd({ col, row });
          event.currentTarget.setPointerCapture?.(event.pointerId);
          return;
        }
        const erasing = event.button === 2 || tileTool === "eraser";
        const before = draftRef.current;
        paintRef.current = {
          type: "tile",
          kind: "paint",
          pointerId: event.pointerId,
          before,
          layerName: activeTileLayer.name,
          erasing,
          paintedKeys: new Set()
        };
        const next = { ...(previewRef.current?.draft ?? draftRef.current) };
        paintTileStampAt(next, activeTileLayer.name, col, row, erasing);
        previewDraft(next);
        paintRef.current.paintedKeys.add(`${col}:${row}`);
        paintRef.current.placedAny = true;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        return;
      }
    }
    if (event.button !== 0) return;
    if (paletteGraphic) {
      event.preventDefault();
      placeAsset(point, event);
      return;
    }
    if (!projection && selectedAssetSet.size >= 1) {
      const rect = event.currentTarget.getBoundingClientRect();
      const screen = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const hit = findAssetTransformHit(screen, point);
      if (hit) {
        event.preventDefault();
        event.stopPropagation();
        if (hit.type === "asset-move" || hit.type === "asset-group-move") {
          const records = hit.type === "asset-group-move"
            ? hit.geometry.records
            : (draft.layers.flatMap((layer) => Array.isArray(layer.assets) ? layer.assets : [])
                .filter((asset) => selectedAssetSet.has(asset.name)));
          const startPositions = new Map(records.map((asset) => [asset.name, {
            x: finiteNumber(asset.x),
            y: finiteNumber(asset.y)
          }]));
          const primaryName = records[0]?.name || "";
          const primary = startPositions.get(primaryName);
          dragRef.current = {
            pointerId: event.pointerId,
            name: primaryName,
            names: records.map((asset) => asset.name),
            kind: "asset",
            startPositions,
            before: draftRef.current,
            offsetX: primary ? point.x - primary.x : 0,
            offsetY: primary ? point.y - primary.y : 0
          };
          event.currentTarget.setPointerCapture?.(event.pointerId);
          return;
        }
        if (hit.type === "asset-scale" || hit.type === "asset-group-scale") {
          const records = hit.type === "asset-group-scale"
            ? hit.geometry.records
            : (draft.layers.flatMap((layer) => Array.isArray(layer.assets) ? layer.assets : [])
                .filter((asset) => selectedAssetSet.has(asset.name)));
          const startStates = new Map(records.map((asset) => [asset.name, {
            x: finiteNumber(asset.x),
            y: finiteNumber(asset.y),
            scaleX: finiteNumber(asset.scaleX, 1),
            scaleY: finiteNumber(asset.scaleY, 1),
            rotation: finiteNumber(asset.rotation, 0)
          }]));
          if (hit.type === "asset-scale") {
            const geometry = hit.geometry;
            const midX = (geometry.left + geometry.right) / 2;
            const midY = (geometry.top + geometry.bottom) / 2;
            const canvasAngle = -geometry.rotation * Math.PI / 180;
            const cos = Math.cos(canvasAngle);
            const sin = Math.sin(canvasAngle);
            const scaledMidX = midX * geometry.scaleX;
            const scaledMidY = midY * geometry.scaleY;
            const centerWorldX = geometry.baseWorld.x + cos * scaledMidX - sin * scaledMidY;
            const centerWorldY = geometry.baseWorld.y + sin * scaledMidX + cos * scaledMidY;
            const anchorLocal = getOppositeAnchorLocal(
              hit.handle, geometry.effectiveLeft, geometry.effectiveRight, geometry.effectiveTop, geometry.effectiveBottom
            );
            const scaledAnchorX = anchorLocal.x * geometry.scaleX;
            const scaledAnchorY = anchorLocal.y * geometry.scaleY;
            const anchorWorldX = geometry.baseWorld.x + cos * scaledAnchorX - sin * scaledAnchorY;
            const anchorWorldY = geometry.baseWorld.y + sin * scaledAnchorX + cos * scaledAnchorY;
            gizmoRef.current = {
              pointerId: event.pointerId,
              type: "asset-scale",
              handle: hit.handle,
              name: selectedAssetName,
              before: draftRef.current,
              startWorld: point,
              initX: finiteNumber(records.find((asset) => asset.name === selectedAssetName)?.x),
              initY: finiteNumber(records.find((asset) => asset.name === selectedAssetName)?.y),
              initScaleX: geometry.scaleX,
              initScaleY: geometry.scaleY,
              initRotation: geometry.rotation,
              startScaleX: geometry.scaleX,
              startScaleY: geometry.scaleY,
              startRotation: geometry.rotation,
              w: geometry.width,
              h: geometry.height,
              ox: geometry.xorigin,
              oy: geometry.yorigin,
              width: geometry.width,
              height: geometry.height,
              baseWorld: geometry.baseWorld,
              anchorLocalX: anchorLocal.x,
              anchorLocalY: anchorLocal.y,
              anchorWorldX,
              anchorWorldY,
              centerLocalX: midX,
              centerLocalY: midY,
              centerWorldX,
              centerWorldY,
              midX,
              midY
            };
          } else {
            const geometry = hit.geometry;
            let anchorWorldX = geometry.centerWorldX;
            let anchorWorldY = geometry.centerWorldY;
            if (!event.altKey) {
              switch (hit.handle) {
                case "nw": anchorWorldX = geometry.maxWorldX; anchorWorldY = geometry.maxWorldY; break;
                case "n": anchorWorldX = geometry.centerWorldX; anchorWorldY = geometry.maxWorldY; break;
                case "ne": anchorWorldX = geometry.minWorldX; anchorWorldY = geometry.maxWorldY; break;
                case "e": anchorWorldX = geometry.minWorldX; anchorWorldY = geometry.centerWorldY; break;
                case "se": anchorWorldX = geometry.minWorldX; anchorWorldY = geometry.minWorldY; break;
                case "s": anchorWorldX = geometry.centerWorldX; anchorWorldY = geometry.minWorldY; break;
                case "sw": anchorWorldX = geometry.maxWorldX; anchorWorldY = geometry.minWorldY; break;
                case "w": anchorWorldX = geometry.maxWorldX; anchorWorldY = geometry.centerWorldY; break;
                default: break;
              }
            }
            gizmoRef.current = {
              pointerId: event.pointerId,
              type: "asset-group-scale",
              handle: hit.handle,
              names: records.map((asset) => asset.name),
              startStates,
              before: draftRef.current,
              centerWorldX: geometry.centerWorldX,
              centerWorldY: geometry.centerWorldY,
              anchorWorldX,
              anchorWorldY,
              groupW: geometry.groupW,
              groupH: geometry.groupH
            };
          }
          event.currentTarget.setPointerCapture?.(event.pointerId);
          setGizmoHud({ text: "1.00x, 1.00x", x: screen.x, y: screen.y - 14 });
          return;
        }
        if (hit.type === "asset-rotate" || hit.type === "asset-group-rotate") {
          if (hit.type === "asset-rotate") {
            const canvasAngle = -hit.geometry.rotation * Math.PI / 180;
            const cos = Math.cos(canvasAngle);
            const sin = Math.sin(canvasAngle);
            const scaledMidX = ((hit.geometry.left + hit.geometry.right) / 2) * hit.geometry.scaleX;
            const scaledMidY = ((hit.geometry.top + hit.geometry.bottom) / 2) * hit.geometry.scaleY;
            const centerWorldX = hit.geometry.baseWorld.x + cos * scaledMidX - sin * scaledMidY;
            const centerWorldY = hit.geometry.baseWorld.y + sin * scaledMidX + cos * scaledMidY;
            gizmoRef.current = {
              pointerId: event.pointerId,
              type: "asset-rotate",
              name: selectedAssetName,
              before: draftRef.current,
              startWorld: point,
              startRotation: hit.geometry.rotation,
              startScaleX: hit.geometry.scaleX,
              startScaleY: hit.geometry.scaleY,
              midX: (hit.geometry.left + hit.geometry.right) / 2,
              midY: (hit.geometry.top + hit.geometry.bottom) / 2,
              baseWorldX: hit.geometry.baseWorld.x,
              baseWorldY: hit.geometry.baseWorld.y,
              centerWorldX,
              centerWorldY,
              startPointerAngle: Math.atan2(point.y - centerWorldY, point.x - centerWorldX)
            };
          } else {
            const records = hit.geometry.records;
            const startStates = new Map(records.map((asset) => [asset.name, {
              x: finiteNumber(asset.x),
              y: finiteNumber(asset.y),
              scaleX: finiteNumber(asset.scaleX, 1),
              scaleY: finiteNumber(asset.scaleY, 1),
              rotation: finiteNumber(asset.rotation, 0)
            }]));
            gizmoRef.current = {
              pointerId: event.pointerId,
              type: "asset-group-rotate",
              names: records.map((asset) => asset.name),
              before: draftRef.current,
              startStates,
              centerWorldX: hit.geometry.centerWorldX,
              centerWorldY: hit.geometry.centerWorldY,
              startPointerAngle: Math.atan2(
                point.y - hit.geometry.centerWorldY,
                point.x - hit.geometry.centerWorldX
              )
            };
          }
          event.currentTarget.setPointerCapture?.(event.pointerId);
          setGizmoHud({ text: "+0°", x: screen.x, y: screen.y - 14 });
          return;
        }
      }
    }
    if (!ENABLE_3D_QWE_MODES && !event.altKey && !altPressed && selectedInstanceSet.size > 1) {
      const rect = event.currentTarget.getBoundingClientRect();
      const screen = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const hit = findUnifiedTransformHit(screen, point);
      if (hit) {
        event.preventDefault();
        event.stopPropagation();
        const union = getSelectedInstancesUnionGeometry();
        if (!union) return;
        const selectedNames = union.records.map((instance) => instance.name);
        const startPositions = new Map();
        const startStates = new Map();
        union.records.forEach((instance) => {
          instance=planePose(instance,plane,zUp);
          const x = finiteNumber(instance.x);
          const y = finiteNumber(instance.y);
          startPositions.set(instance.name, { x, y });
          startStates.set(instance.name, {
            x,
            y,
            scaleX: finiteNumber(instance.scaleX, 1),
            scaleY: finiteNumber(instance.scaleY, 1),
            rotation: finiteNumber(instance.rotation, 0)
          });
        });

        if (hit.type === "scale") {
          let anchorWorldX = union.centerWorldX;
          let anchorWorldY = union.centerWorldY;
          if (!event.altKey) {
            switch (hit.handle) {
              case "nw": anchorWorldX = union.maxWorldX; anchorWorldY = union.maxWorldY; break;
              case "n": anchorWorldX = union.centerWorldX; anchorWorldY = union.maxWorldY; break;
              case "ne": anchorWorldX = union.minWorldX; anchorWorldY = union.maxWorldY; break;
              case "e": anchorWorldX = union.minWorldX; anchorWorldY = union.centerWorldY; break;
              case "se": anchorWorldX = union.minWorldX; anchorWorldY = union.minWorldY; break;
              case "s": anchorWorldX = union.centerWorldX; anchorWorldY = union.minWorldY; break;
              case "sw": anchorWorldX = union.maxWorldX; anchorWorldY = union.minWorldY; break;
              case "w": anchorWorldX = union.maxWorldX; anchorWorldY = union.centerWorldY; break;
              default: break;
            }
          }
          gizmoRef.current = {
            pointerId: event.pointerId,
            type: "group-scale",
            handle: hit.handle,
            names: selectedNames,
            before: draftRef.current,
            startStates,
            startPositions,
            minWorldX: union.minWorldX,
            minWorldY: union.minWorldY,
            maxWorldX: union.maxWorldX,
            maxWorldY: union.maxWorldY,
            groupW: union.groupW,
            groupH: union.groupH,
            centerWorldX: union.centerWorldX,
            centerWorldY: union.centerWorldY,
            anchorWorldX,
            anchorWorldY
          };
          event.currentTarget.setPointerCapture?.(event.pointerId);
          setGizmoHud({ text: "1.00x, 1.00x", x: screen.x, y: screen.y - 14 });
          return;
        }

        if (hit.type === "rotate") {
          gizmoRef.current = {
            pointerId: event.pointerId,
            type: "group-rotate",
            handle: "rotate",
            names: selectedNames,
            before: draftRef.current,
            startStates,
            centerWorldX: union.centerWorldX,
            centerWorldY: union.centerWorldY,
            minWorldX: union.minWorldX,
            minWorldY: union.minWorldY,
            maxWorldX: union.maxWorldX,
            maxWorldY: union.maxWorldY,
            startPointerAngle: Math.atan2(
              point.y - union.centerWorldY,
              point.x - union.centerWorldX
            )
          };
          event.currentTarget.setPointerCapture?.(event.pointerId);
          setCanvasHoverCursor(getRotationCursorAtScreen(screen, {
            corners: {
              nw: { screen: union.corners.nw },
              ne: { screen: union.corners.ne },
              se: { screen: union.corners.se },
              sw: { screen: union.corners.sw }
            }
          }));
          setGizmoHud({ text: "+0°", x: screen.x, y: screen.y - 14 });
          return;
        }

        if (hit.type === "move") {
          const primaryName = selectedNames[0] || "";
          const primaryStart = startPositions.get(primaryName);
          dragRef.current = {
            pointerId: event.pointerId,
            name: primaryName,
            names: selectedNames,
            startPositions,
            before: draftRef.current,
            offsetX: primaryStart ? point.x - primaryStart.x : 0,
            offsetY: primaryStart ? point.y - primaryStart.y : 0
          };
          event.currentTarget.setPointerCapture?.(event.pointerId);
          return;
        }
      }
    }
    if (!ENABLE_3D_QWE_MODES
      && selectedInstanceName
      && selectedInstanceSet.size === 1
      && !event.altKey
      && !altPressed) {
      const rect = event.currentTarget.getBoundingClientRect();
      const screen = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const hit = findUnifiedTransformHit(screen, point);
      if (hit) {
        event.preventDefault();
        event.stopPropagation();
        const selectedInstance = draft.layers
          .flatMap((layer) => Array.isArray(layer.instances) ? layer.instances : [])
          .find((instance) => instance.name === selectedInstanceName);
        if (selectedInstance) {
          const geometry = getSelectedInstanceGeometry(selectedInstance);
          if (hit.type === "scale") {
            const anchorLocal = getOppositeAnchorLocal(
              hit.handle,
              geometry.effectiveLeft,
              geometry.effectiveRight,
              geometry.effectiveTop,
              geometry.effectiveBottom
            );
            const canvasAngle = -geometry.rotation * Math.PI / 180;
            const cos = Math.cos(canvasAngle);
            const sin = Math.sin(canvasAngle);
            const scaledAnchorX = anchorLocal.x * geometry.scaleX;
            const scaledAnchorY = anchorLocal.y * geometry.scaleY;
            const anchorWorldX = geometry.baseWorld.x + cos * scaledAnchorX - sin * scaledAnchorY;
            const anchorWorldY = geometry.baseWorld.y + sin * scaledAnchorX + cos * scaledAnchorY;
            const midX = (geometry.left + geometry.right) / 2;
            const midY = (geometry.top + geometry.bottom) / 2;
            const scaledMidX = midX * geometry.scaleX;
            const scaledMidY = midY * geometry.scaleY;
            const centerWorldX = geometry.baseWorld.x + cos * scaledMidX - sin * scaledMidY;
            const centerWorldY = geometry.baseWorld.y + sin * scaledMidX + cos * scaledMidY;
            gizmoRef.current = {
              pointerId: event.pointerId,
              type: "scale",
              handle: hit.handle,
              name: selectedInstanceName,
              before: draftRef.current,
              startWorld: point,
              baseWorld: geometry.baseWorld,
              initX: geometry.baseWorld.x,
              initY: geometry.baseWorld.y,
              initScaleX: geometry.scaleX,
              initScaleY: geometry.scaleY,
              initRotation: geometry.rotation,
              startScaleX: geometry.scaleX,
              startScaleY: geometry.scaleY,
              startRotation: geometry.rotation,
              w: geometry.width,
              h: geometry.height,
              ox: geometry.xorigin,
              oy: geometry.yorigin,
              width: geometry.width,
              height: geometry.height,
              anchorLocalX: anchorLocal.x,
              anchorLocalY: anchorLocal.y,
              anchorWorldX,
              anchorWorldY,
              midX,
              midY,
              centerLocalX: midX,
              centerLocalY: midY,
              centerWorldX,
              centerWorldY,
              left: geometry.left,
              right: geometry.right,
              top: geometry.top,
              bottom: geometry.bottom
            };
            event.currentTarget.setPointerCapture?.(event.pointerId);
            setGizmoHud({
              text: `${geometry.scaleX.toFixed(2)}x, ${geometry.scaleY.toFixed(2)}x`,
              x: screen.x,
              y: screen.y - 14
            });
            return;
          }
          if (hit.type === "rotate") {
            const midX = (geometry.left + geometry.right) / 2;
            const midY = (geometry.top + geometry.bottom) / 2;
            const canvasAngle = -geometry.rotation * Math.PI / 180;
            const cos = Math.cos(canvasAngle);
            const sin = Math.sin(canvasAngle);
            const scaledMidX = midX * geometry.scaleX;
            const scaledMidY = midY * geometry.scaleY;
            const centerWorldX = geometry.baseWorld.x + cos * scaledMidX - sin * scaledMidY;
            const centerWorldY = geometry.baseWorld.y + sin * scaledMidX + cos * scaledMidY;
            gizmoRef.current = {
              pointerId: event.pointerId,
              type: "rotate",
              handle: "rotate",
              name: selectedInstanceName,
              before: draftRef.current,
              startWorld: point,
              lastWorld: point,
              baseWorld: geometry.baseWorld,
              startX: geometry.baseWorld.x,
              startY: geometry.baseWorld.y,
              startScaleX: geometry.scaleX,
              startScaleY: geometry.scaleY,
              startRotation: geometry.rotation,
              midX,
              midY,
              centerWorldX,
              centerWorldY,
              startPointerAngle: Math.atan2(
                point.y - geometry.baseWorld.y,
                point.x - geometry.baseWorld.x
              ),
              startCenterPointerAngle: Math.atan2(
                point.y - centerWorldY,
                point.x - centerWorldX
              )
            };
            event.currentTarget.setPointerCapture?.(event.pointerId);
            setCanvasHoverCursor(getRotationCursorAtScreen(screen, geometry));
            setGizmoHud({
              text: `${geometry.rotation.toFixed(0)}°`,
              x: screen.x,
              y: screen.y - 14
            });
            return;
          }
          if (hit.type === "move") {
            const startPositions = new Map([[selectedInstanceName, {
              x: geometry.baseWorld.x,
              y: geometry.baseWorld.y
            }]]);
            dragRef.current = {
              pointerId: event.pointerId,
              name: selectedInstanceName,
              names: [selectedInstanceName],
              startPositions,
              before: draftRef.current,
              offsetX: point.x - geometry.baseWorld.x,
              offsetY: point.y - geometry.baseWorld.y
            };
            event.currentTarget.setPointerCapture?.(event.pointerId);
            return;
          }
        }
      }
    }
    if (ENABLE_3D_QWE_MODES && !event.altKey && !altPressed && !placementObjectName && selectedInstanceName && selectedInstanceSet.size === 1
      && (transformMode === "scale" || transformMode === "rotate")) {
      const rect = event.currentTarget.getBoundingClientRect();
      const screen = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const handle = findGizmoHandleAtScreen(screen);
      if (handle) {
        event.preventDefault();
        event.stopPropagation();
        const selectedInstance = draft.layers
          .flatMap((layer) => Array.isArray(layer.instances) ? layer.instances : [])
          .find((instance) => instance.name === selectedInstanceName);
        if (selectedInstance) {
          const geometry = getSelectedInstanceGeometry(selectedInstance);
          const pointerAngle = Math.atan2(point.y - geometry.baseWorld.y, point.x - geometry.baseWorld.x);
          gizmoRef.current = {
            pointerId: event.pointerId,
            type: transformMode,
            handle,
            name: selectedInstanceName,
            before: draftRef.current,
            startWorld: point,
            baseWorld: geometry.baseWorld,
            startScaleX: geometry.scaleX,
            startScaleY: geometry.scaleY,
            startRotation: geometry.rotation,
            startPointerAngle: pointerAngle,
            canvasAngle: geometry.canvasAngle,
            left: geometry.left,
            right: geometry.right,
            top: geometry.top,
            bottom: geometry.bottom
          };
          event.currentTarget.setPointerCapture?.(event.pointerId);
          setGizmoHud({
            text: transformMode === "scale"
              ? `${geometry.scaleX.toFixed(2)}x, ${geometry.scaleY.toFixed(2)}x`
              : `${geometry.rotation.toFixed(0)}°`,
            x: screen.x,
            y: screen.y - 14
          });
          return;
        }
      }
    }
    if (event.altKey && placementObjectName) {
      setShiftPressed(event.shiftKey);
      setControlPressed(event.ctrlKey);
      const activeLayer = draft.layers.find((layer) => (
        selectedLayerUid ? layer[layerKey] === selectedLayerUid : layer.name === selectedLayerName
      )) || draft.layers.find((layer) => layer.name === selectedLayerName);
      if (activeLayer?.resourceType !== "GMRInstanceLayer" || activeLayer.visible === false || activeLayer.hierarchyFrozen) {
        showNotice("배치하려면 인스턴스 레이어를 선택하세요.");
        return;
      }
      const roomWidth = Number(draft.roomSettings?.Width) || 1366;
      const roomHeight = Number(draft.roomSettings?.Height) || 768;
      const placedPoint = getCenteredPlacementPoint(point, placementObjectName, event.ctrlKey);
      if (placedPoint.x < 0 || placedPoint.y < 0 || placedPoint.x > roomWidth || placedPoint.y > roomHeight) return;
      const before = draftRef.current;
      const allowOverlap = event.shiftKey;
      const next = placementDraft(selectedLayerName);
      const key = `${placedPoint.x}:${placedPoint.y}`;
      const placed = (allowOverlap || !wouldPlacementOverlap(placedPoint.x, placedPoint.y, placementObjectName, selectedLayerName))
        && addPlacementInstance(next, placedPoint.x, placedPoint.y, placementObjectName, selectedLayerName);
      if (placed) {
        previewDraft(next);
        const instance = next.layers.find(layer => layer.name === selectedLayerName).instances.at(-1);
        setSelectedInstanceName(instance.name);
        setSelectedInstanceIds([instance.name]);
      }
      paintRef.current = {
        pointerId: event.pointerId,
        before,
        objectName: placementObjectName, kind: "instance",
        layerName: selectedLayerName,
        allowOverlap,
        placedKeys: new Set([key]),
        lastWorld: placed ? placedPoint : point,
        placedAny: placed
      };
      setHoverScreen(null);
      setPlacementTransformHover(false);
      event.currentTarget.setPointerCapture?.(event.pointerId);
      return;
    }
    const assetHit = findAssetAtWorld(point);
    if (assetHit) {
      activateAssetSelection(assetHit, event.shiftKey);
      if (assetHit.asset.frozen || event.shiftKey) return;
      const startPositions = new Map([[assetHit.asset.name, {
        x: finiteNumber(assetHit.asset.x),
        y: finiteNumber(assetHit.asset.y)
      }]]);
      dragRef.current = {
        pointerId: event.pointerId,
        name: assetHit.asset.name,
        names: [assetHit.asset.name],
        kind: "asset",
        startPositions,
        before: draftRef.current,
        offsetX: point.x - finiteNumber(assetHit.asset.x),
        offsetY: point.y - finiteNumber(assetHit.asset.y)
      };
      event.currentTarget.setPointerCapture?.(event.pointerId);
      return;
    }
    const hit = findInstanceAtWorld(point);
    if (hit) {
      activateInstanceSelection(hit, event.shiftKey);
      const names = event.shiftKey
        ? selectedInstanceIds.includes(hit.instance.name)
          ? selectedInstanceIds.filter((name) => name !== hit.instance.name)
          : [...selectedInstanceIds, hit.instance.name]
        : [hit.instance.name];
      const startPositions = new Map();
      draft.layers.forEach((layer) => (layer.instances || []).forEach((instance) => {
        if (names.includes(instance.name) && (!projection || isSpatial(instance))) {
          const pose=planePose(instance,plane,zUp);
          startPositions.set(instance.name, {x:finiteNumber(pose.x),y:finiteNumber(pose.y)});
        }
      }));
      dragRef.current = {
        pointerId: event.pointerId,
        name: hit.instance.name,
        names,
        startPositions,
        before: draftRef.current,
        offsetX: point.x - finiteNumber(planePose(hit.instance,plane,zUp).x),
        offsetY: point.y - planePose(hit.instance,plane,zUp).y
      };
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } else {
      if (transformMode === "move" && !altPressed && !event.altKey && !spacePressed) {
        marqueeRef.current = {
          pointerId: event.pointerId,
          startWorld: point,
          currentWorld: point,
          shiftKey: event.shiftKey
        };
        setMarqueeRect({
          startWorld: point,
          currentWorld: point,
          isCrossing: false
        });
        event.currentTarget.setPointerCapture?.(event.pointerId);
        if (!event.shiftKey) {
          setSelectedInstanceIds([]);
          setSelectedInstanceName("");
          setSelectedAssetIds([]);
          setSelectedAssetName("");
        }
      } else {
        setSelectedInstanceIds([]);
        setSelectedInstanceName("");
        setSelectedAssetIds([]);
        setSelectedAssetName("");
      }
    }
  };

  const onCanvasPointerMove = (event) => {
    const pan = panRef.current;
    const paint = paintRef.current;
    setShiftPressed(event.shiftKey);
    setControlPressed(event.ctrlKey);
    if ((pan && pan.pointerId === event.pointerId) || (paint && paint.pointerId === event.pointerId)) {
      setHoverScreen(null);
      setPlacementTransformHover(false);
    }
    const hoverRect = canvasRef.current?.getBoundingClientRect();
    if (!dragRef.current && !gizmoRef.current && hoverRect && !(pan && pan.pointerId === event.pointerId) && !(paint && paint.pointerId === event.pointerId)) {
      const nextHover = {
        x: event.clientX - hoverRect.left,
        y: event.clientY - hoverRect.top
      };
      setHoverScreen((current) => (
        current && Math.abs(current.x - nextHover.x) < 0.5
        && Math.abs(current.y - nextHover.y) < 0.5
          ? current
          : nextHover
      ));
      const altPlacementActive = (paletteGraphic || (event.altKey && placementObjectName))
        && !panRef.current
        && !paintRef.current
        && !gizmoRef.current
        && !dragRef.current;
      if (altPlacementActive) {
        setPlacementTransformHover(false);
        setCanvasHoverCursor("crosshair");
      } else if (!ENABLE_3D_QWE_MODES && selectedAssetSet.size > 0) {
        const world = screenToWorld(nextHover.x, nextHover.y);
        const assetHit = findAssetTransformHit(nextHover, world);
        setCanvasHoverCursor(assetHit?.cursor || "default");
      } else if (!ENABLE_3D_QWE_MODES && selectedInstanceSet.size > 1) {
        const world = screenToWorld(nextHover.x, nextHover.y);
        const unifiedHit = findUnifiedTransformHit(nextHover, world);
        setCanvasHoverCursor(unifiedHit?.cursor || "default");
      } else if (!ENABLE_3D_QWE_MODES && selectedInstanceSet.size === 1) {
        const world = screenToWorld(nextHover.x, nextHover.y);
        const unifiedHit = findUnifiedTransformHit(nextHover, world);
        setCanvasHoverCursor(unifiedHit?.cursor || "default");
      } else {
        const world = screenToWorld(nextHover.x, nextHover.y);
        setCanvasHoverCursor(findInstanceAtWorld(world) ? "pointer" : "default");
      }
    }
    if (pan && pan.pointerId === event.pointerId) {
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;
      const dx = event.clientX - pan.startClientX;
      const dy = event.clientY - pan.startClientY;
      const nextZoom = finiteNumber(pan.startZoom, 1);
      const nextViewX = pan.startViewX - dx / nextZoom;
      const nextViewY = pan.startViewY - dy / nextZoom;
      const nextView = {
        ...viewRef.current,
        x: nextViewX,
        y: nextViewY
      };
      viewRef.current = nextView;
      setView(nextView);
      return;
    }
    const tilePaint = paint && paint.type === "tile" ? paint : null;
    if (tilePaint && tilePaint.pointerId === event.pointerId) {
      const point = getCanvasWorld(event);
      if (!point) return;
      const current = draftRef.current;
      const layer = current?.layers?.find((entry) => entry.name === tilePaint.layerName);
      const tileSet = tileSetItems.find((item) => item.name === layer?.tilesetId?.name);
      if (!layer || !tileSet) return;
      const tileWidth = Math.max(1, Number(tileSet.tileWidth) || 32);
      const tileHeight = Math.max(1, Number(tileSet.tileHeight) || 32);
      const col = Math.floor((point.x - finiteNumber(layer.x)) / tileWidth);
      const row = Math.floor((point.y - finiteNumber(layer.y)) / tileHeight);
      setTileHoverCell({ col, row });
      if (tilePaint.kind === "rectangle") {
        tilePaint.endCol = col;
        tilePaint.endRow = row;
        setTileRectangleEnd({ col, row });
        return;
      }
      if (tilePaint.kind === "paint") {
        const key = `${col}:${row}`;
        if (tilePaint.paintedKeys.has(key)) return;
        const map = getTileMapForLayer(layer);
        if (!map || col < 0 || row < 0 || col >= map.width || row >= map.height) return;
        const next = { ...(previewRef.current?.draft ?? draftRef.current) };
        const changed = paintTileStampAt(next, tilePaint.layerName, col, row, tilePaint.erasing);
        if (changed) {
          tilePaint.paintedKeys.add(key);
          tilePaint.placedAny = true;
          previewDraft(next);
        }
      }
      return;
    }
    const hoverTileLayer = draftRef.current?.layers?.find((layer) => (
      selectedLayerUid ? layer[layerKey] === selectedLayerUid : layer.name === selectedLayerName
    )) || draftRef.current?.layers?.find((layer) => layer.name === selectedLayerName);
    if (hoverTileLayer?.resourceType === "GMRTileLayer"
      && hoverTileLayer.visible !== false
      && hoverTileLayer.hierarchyFrozen !== true
      && !placementObjectName) {
      const hoverTileSet = tileSetItems.find((item) => item.name === hoverTileLayer.tilesetId?.name);
      if (hoverTileSet) {
        const point = getCanvasWorld(event);
        if (point) {
          const tileWidth = Math.max(1, Number(hoverTileSet.tileWidth) || 32);
          const tileHeight = Math.max(1, Number(hoverTileSet.tileHeight) || 32);
          setTileHoverCell({
            col: Math.floor((point.x - finiteNumber(hoverTileLayer.x)) / tileWidth),
            row: Math.floor((point.y - finiteNumber(hoverTileLayer.y)) / tileHeight)
          });
        }
      }
    }
    if (paint && paint.pointerId === event.pointerId) {
      if (!event.altKey) return;
      const point = getCanvasWorld(event);
      if (!point) return;
      const roomWidth = Number(draftRef.current?.roomSettings?.Width) || 1366;
      const roomHeight = Number(draftRef.current?.roomSettings?.Height) || 768;
      if (point.x < 0 || point.y < 0 || point.x > roomWidth || point.y > roomHeight) return;
      const target = getCenteredPlacementPoint(point, paint.objectName, event.ctrlKey);
      const key = `${target.x}:${target.y}`;
      if (paint.placedKeys.has(key)) return;
      const allowOverlap = Boolean(paint.allowOverlap) || event.shiftKey;
      const next = placementDraft(paint.layerName);
      if (!allowOverlap && wouldPlacementOverlap(target.x, target.y, paint.objectName, paint.layerName)) return;
      const placed = addPlacementInstance(next, target.x, target.y, paint.objectName, paint.layerName);
      if (placed) {
        paint.placedKeys.add(key);
        paint.lastWorld = target;
        paint.placedAny = true;
        previewDraft(next);
      }
      return;
    }
    const gizmo = gizmoRef.current;
    if (gizmo && gizmo.pointerId === event.pointerId) {
      const point = getCanvasWorld(event);
      if (!point) return;
      if (gizmo.type === "group-scale") {
        const handle = gizmo.handle;
        const centerHeld = event.altKey;
        const pivotWorldX = centerHeld ? finiteNumber(gizmo.centerWorldX) : finiteNumber(gizmo.anchorWorldX);
        const pivotWorldY = centerHeld ? finiteNumber(gizmo.centerWorldY) : finiteNumber(gizmo.anchorWorldY);
        const dxWorld = point.x - pivotWorldX;
        const dyWorld = point.y - pivotWorldY;
        const groupW = Math.max(1, finiteNumber(gizmo.groupW, 1));
        const groupH = Math.max(1, finiteNumber(gizmo.groupH, 1));
        let factorX = 1;
        let factorY = 1;
        const divisorX = centerHeld ? groupW / 2 : groupW;
        const divisorY = centerHeld ? groupH / 2 : groupH;
        if (handle === "e" || handle === "se" || handle === "ne") factorX = dxWorld / divisorX;
        if (handle === "w" || handle === "sw" || handle === "nw") factorX = -dxWorld / divisorX;
        if (handle === "s" || handle === "se" || handle === "sw") factorY = dyWorld / divisorY;
        if (handle === "n" || handle === "ne" || handle === "nw") factorY = -dyWorld / divisorY;

        const clampFactor = (value) => {
          const sign = value < 0 ? -1 : 1;
          const absolute = Math.abs(value);
          return sign * Math.max(0.05, absolute);
        };
        factorX = clampFactor(factorX);
        factorY = clampFactor(factorY);

        if (event.shiftKey && ["nw", "ne", "se", "sw"].includes(handle)) {
          const deltaX = Math.abs(factorX - 1);
          const deltaY = Math.abs(factorY - 1);
          if (deltaX >= deltaY) {
            const signY = factorY < 0 ? -1 : 1;
            factorY = clampFactor(signY * Math.abs(factorX));
          } else {
            const signX = factorX < 0 ? -1 : 1;
            factorX = clampFactor(signX * Math.abs(factorY));
          }
        }

        if (snapEnabled && !event.ctrlKey) {
          const snapSizeX = Math.max(1, finiteNumber(gridSettings.gridX, 16));
          const snapSizeY = Math.max(1, finiteNumber(gridSettings.gridY, 16));
          const xHandles = ["e", "w", "ne", "nw", "se", "sw"];
          const yHandles = ["n", "s", "ne", "nw", "se", "sw"];
          if (xHandles.includes(handle)) {
            const snappedWidth = Math.max(snapSizeX, Math.round(Math.abs(factorX * groupW) / snapSizeX) * snapSizeX);
            factorX = (factorX < 0 ? -1 : 1) * snappedWidth / groupW;
          }
          if (yHandles.includes(handle)) {
            const snappedHeight = Math.max(snapSizeY, Math.round(Math.abs(factorY * groupH) / snapSizeY) * snapSizeY);
            factorY = (factorY < 0 ? -1 : 1) * snappedHeight / groupH;
          }
        }

        if (event.shiftKey && ["nw", "ne", "se", "sw"].includes(handle)) {
          const signY = factorY < 0 ? -1 : 1;
          factorY = clampFactor(signY * Math.abs(factorX));
        }

        const rect = canvasRef.current?.getBoundingClientRect();
        setGizmoHud({
          text: `${factorX.toFixed(2)}x, ${factorY.toFixed(2)}x`,
          x: rect ? event.clientX - rect.left : 0,
          y: rect ? event.clientY - rect.top - 14 : 0
        });

        const nextDraft = { ...(previewRef.current?.draft ?? draftRef.current) };
        if (nextDraft) {
          const names = new Set(gizmo.names || []);
          nextDraft.layers = nextDraft.layers.map((layer) => layer.resourceType !== "GMRInstanceLayer" ? layer : ({
            ...layer,
            instances: Array.isArray(layer.instances)
              ? layer.instances.map((instance) => {
                  if (!names.has(instance.name)) return instance;
                  const initial = gizmo.startStates?.get(instance.name);
                  if (!initial) return instance;
                  return patchPlane(instance,{
                    x: pivotWorldX + (finiteNumber(initial.x) - pivotWorldX) * factorX,
                    y: pivotWorldY + (finiteNumber(initial.y) - pivotWorldY) * factorY,
                    scaleX: finiteNumber(initial.scaleX, 1) * factorX,
                    scaleY: finiteNumber(initial.scaleY, 1) * factorY
                  },plane,zUp);
                })
              : layer.instances
          }));
          previewDraft(nextDraft);
        }
        return;
      }

      if (gizmo.type === "group-rotate") {
        const currentPointerAngle = Math.atan2(
          point.y - finiteNumber(gizmo.centerWorldY),
          point.x - finiteNumber(gizmo.centerWorldX)
        );
        let screenDeltaRad = currentPointerAngle - finiteNumber(gizmo.startPointerAngle);
        if (event.shiftKey) {
          screenDeltaRad = Math.round(screenDeltaRad * 180 / Math.PI / 15) * 15 * Math.PI / 180;
        }
        const deltaDegrees = screenDeltaRad * 180 / Math.PI;
        const radians = screenDeltaRad;
        const cos = Math.cos(radians);
        const sin = Math.sin(radians);
        const centerWorldX = finiteNumber(gizmo.centerWorldX);
        const centerWorldY = finiteNumber(gizmo.centerWorldY);

        const rect = canvasRef.current?.getBoundingClientRect();
        setCanvasHoverCursor(getRotationCursorAtScreen(
          rect ? { x: event.clientX - rect.left, y: event.clientY - rect.top } : { x: 0, y: 0 },
          {
            corners: {
              nw: { screen: worldToScreen(finiteNumber(gizmo.minWorldX, centerWorldX), finiteNumber(gizmo.minWorldY, centerWorldY)) },
              ne: { screen: worldToScreen(finiteNumber(gizmo.maxWorldX, centerWorldX), finiteNumber(gizmo.minWorldY, centerWorldY)) },
              se: { screen: worldToScreen(finiteNumber(gizmo.maxWorldX, centerWorldX), finiteNumber(gizmo.maxWorldY, centerWorldY)) },
              sw: { screen: worldToScreen(finiteNumber(gizmo.minWorldX, centerWorldX), finiteNumber(gizmo.maxWorldY, centerWorldY)) }
            }
          }
        ));
        setGizmoHud({
          text: `${deltaDegrees >= 0 ? "+" : ""}${deltaDegrees.toFixed(0)}°`,
          x: rect ? event.clientX - rect.left : 0,
          y: rect ? event.clientY - rect.top - 14 : 0
        });

        const nextDraft = { ...(previewRef.current?.draft ?? draftRef.current) };
        if (nextDraft) {
          const names = new Set(gizmo.names || []);
          nextDraft.layers = nextDraft.layers.map((layer) => layer.resourceType !== "GMRInstanceLayer" ? layer : ({
            ...layer,
            instances: Array.isArray(layer.instances)
              ? layer.instances.map((instance) => {
                  if (!names.has(instance.name)) return instance;
                  const initial = gizmo.startStates?.get(instance.name);
                  if (!initial) return instance;
                  const dx = finiteNumber(initial.x) - centerWorldX;
                  const dy = finiteNumber(initial.y) - centerWorldY;
                  return patchPlane(instance,{
                    x: centerWorldX + dx * cos - dy * sin,
                    y: centerWorldY + dx * sin + dy * cos,
                    rotation: finiteNumber(initial.rotation, 0) - deltaDegrees
                  },plane,zUp);
                })
              : layer.instances
          }));
          previewDraft(nextDraft);
        }
        return;
      }
      if (gizmo.type === "asset-rotate") {
        let deltaDegrees = (Math.atan2(
          point.y - finiteNumber(gizmo.centerWorldY),
          point.x - finiteNumber(gizmo.centerWorldX)
        ) - finiteNumber(gizmo.startPointerAngle)) * 180 / Math.PI;
        if (event.shiftKey) deltaDegrees = Math.round(deltaDegrees / 15) * 15;
        let nextRotation = finiteNumber(gizmo.startRotation, 0) - deltaDegrees;
        if (event.shiftKey) nextRotation = Math.round(nextRotation / 15) * 15;
        previewGraphics(asset => {
          if (asset.name !== gizmo.name) return asset;
          const angle = -nextRotation * Math.PI / 180;
          const mx = gizmo.midX * gizmo.startScaleX, my = gizmo.midY * gizmo.startScaleY;
          return { ...asset, rotation: nextRotation,
            x: gizmo.centerWorldX - Math.cos(angle) * mx + Math.sin(angle) * my,
            y: gizmo.centerWorldY - Math.sin(angle) * mx - Math.cos(angle) * my };
        });
        setGizmoHud({ text: `${nextRotation.toFixed(0)}°`, x: event.nativeEvent.offsetX, y: event.nativeEvent.offsetY - 14 });
        return;
      }
      if (gizmo.type === "asset-group-rotate") {
        const currentAngle = Math.atan2(
          point.y - finiteNumber(gizmo.centerWorldY),
          point.x - finiteNumber(gizmo.centerWorldX)
        );
        let deltaRad = currentAngle - finiteNumber(gizmo.startPointerAngle);
        if (event.shiftKey) deltaRad = Math.round(deltaRad * 180 / Math.PI / 15) * 15 * Math.PI / 180;
        const deltaDegrees = deltaRad * 180 / Math.PI;
        const cos = Math.cos(deltaRad);
        const sin = Math.sin(deltaRad);
        const names = new Set(gizmo.names || []);
        const centerX = finiteNumber(gizmo.centerWorldX);
        const centerY = finiteNumber(gizmo.centerWorldY);
        previewGraphics(asset => {
          if (!names.has(asset.name)) return asset;
          const initial = gizmo.startStates?.get(asset.name);
          if (!initial) return asset;
          const dx = finiteNumber(initial.x) - centerX;
          const dy = finiteNumber(initial.y) - centerY;
          return {
            ...asset,
            x: centerX + dx * cos - dy * sin,
            y: centerY + dx * sin + dy * cos,
            rotation: finiteNumber(initial.rotation, 0) - deltaDegrees
          };
        });
        setGizmoHud({ text: `${deltaDegrees >= 0 ? "+" : ""}${deltaDegrees.toFixed(0)}°`, x: event.nativeEvent.offsetX, y: event.nativeEvent.offsetY - 14 });
        return;
      }
      if (gizmo.type === "asset-scale" || gizmo.type === "asset-group-scale") {
        gizmo.lastWorld = point;
        reapplyActiveScaleModifier(event.altKey, event.ctrlKey || event.altKey, event.shiftKey);
        return;
      }
      if (gizmo.type === "scale") {
        gizmo.lastWorld = point;
        const result = calculateSingleTransformScale(gizmo, point, {
          centerHeld: event.altKey,
          controlHeld: event.ctrlKey,
          shiftHeld: event.shiftKey,
          snapEnabled,
          gridX: gridSettings.gridX,
          gridY: gridSettings.gridY
        });
        const rect = canvasRef.current?.getBoundingClientRect();
        setGizmoHud({
          text: `${result.nextScaleX.toFixed(2)}x, ${result.nextScaleY.toFixed(2)}x`,
          x: rect ? event.clientX - rect.left : 0,
          y: rect ? event.clientY - rect.top - 14 : 0
        });
        const nextDraft = { ...(previewRef.current?.draft ?? draftRef.current) };
        if (nextDraft) {
          nextDraft.layers = nextDraft.layers.map((layer) => layer.resourceType !== "GMRInstanceLayer" ? layer : ({
            ...layer,
            instances: Array.isArray(layer.instances)
              ? layer.instances.map((instance) => instance.name === gizmo.name
                ? patchPlane(instance,{
                    x: result.newX,
                    y: result.newY,
                    scaleX: result.nextScaleX,
                    scaleY: result.nextScaleY
                  },plane,zUp)
                : instance)
              : layer.instances
          }));
          previewDraft(nextDraft);
        }
        return;
      }
      if (gizmo.type === "rotate") {
        const centerHeld = event.altKey;
        gizmo.lastWorld = point;
        const pivotWorldX = centerHeld ? gizmo.centerWorldX : gizmo.baseWorld.x;
        const pivotWorldY = centerHeld ? gizmo.centerWorldY : gizmo.baseWorld.y;
        const startPointerAngle = centerHeld ? gizmo.startCenterPointerAngle : gizmo.startPointerAngle;
        const currentPointerAngle = Math.atan2(
          point.y - pivotWorldY,
          point.x - pivotWorldX
        );
        let deltaDegrees = (currentPointerAngle - startPointerAngle) * 180 / Math.PI;
        let nextRotation = gizmo.startRotation - deltaDegrees;
        if (event.shiftKey) nextRotation = Math.round(nextRotation / 15) * 15;
        const rotationName = gizmo.name;
        const hudRotation = nextRotation;
        const rect = canvasRef.current?.getBoundingClientRect();
        if (rect) {
          const dragScreen = {
            x: event.clientX - rect.left,
            y: event.clientY - rect.top
          };
          const rotatingInstance = draftRef.current?.layers
            ?.flatMap((layer) => Array.isArray(layer.instances) ? layer.instances : [])
            ?.find((instance) => instance.name === rotationName);
          if (rotatingInstance) {
            const rotatingGeometry = getSelectedInstanceGeometry(rotatingInstance);
            if (rotatingGeometry) {
              setCanvasHoverCursor(getRotationCursorAtScreen(dragScreen, rotatingGeometry));
            }
          }
        }
        setGizmoHud({
          text: `${hudRotation.toFixed(0)}°`,
          x: rect ? event.clientX - rect.left : 0,
          y: rect ? event.clientY - rect.top - 14 : 0
        });
        const nextDraft = { ...(previewRef.current?.draft ?? draftRef.current) };
        if (nextDraft) {
          nextDraft.layers = nextDraft.layers.map((layer) => layer.resourceType !== "GMRInstanceLayer" ? layer : ({
            ...layer,
            instances: Array.isArray(layer.instances)
              ? layer.instances.map((instance) => instance.name === rotationName
                ? (() => {
                    if (!centerHeld) {
                      return patchPlane(instance,{
                        x: finiteNumber(gizmo.startX),
                        y: finiteNumber(gizmo.startY),
                        rotation: nextRotation
                      },plane,zUp);
                    }
                    const rotationRad = -nextRotation * Math.PI / 180;
                    const cos = Math.cos(rotationRad);
                    const sin = Math.sin(rotationRad);
                    const scaledMidX = finiteNumber(gizmo.midX, 0) * finiteNumber(gizmo.startScaleX, 1);
                    const scaledMidY = finiteNumber(gizmo.midY, 0) * finiteNumber(gizmo.startScaleY, 1);
                    const rotCenterX = cos * scaledMidX - sin * scaledMidY;
                    const rotCenterY = sin * scaledMidX + cos * scaledMidY;
                    return patchPlane(instance,{
                      x: finiteNumber(gizmo.centerWorldX, 0) - rotCenterX,
                      y: finiteNumber(gizmo.centerWorldY, 0) - rotCenterY,
                      rotation: nextRotation
                    },plane,zUp);
                  })()
                : instance)
              : layer.instances
          }));
          previewDraft(nextDraft);
        }
        return;
      }
    }
    const marquee = marqueeRef.current;
    if (marquee && marquee.pointerId === event.pointerId) {
      const point = getCanvasWorld(event);
      if (!point) return;
      marqueeRef.current = {
        ...marquee,
        currentWorld: point
      };
      setMarqueeRect({
        startWorld: marquee.startWorld,
        currentWorld: point,
        isCrossing: point.x < marquee.startWorld.x
      });
      return;
    }
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const point = getCanvasWorld(event);
    if (!point) return;
    const dragNames = new Set(drag.names || [drag.name]);
    const snapped = snapWorld({
      x: point.x - drag.offsetX,
      y: point.y - drag.offsetY
    }, event.ctrlKey || (drag.kind === "asset" && event.altKey));
    const origin = drag.startPositions?.get(drag.name);
    const dx = origin ? snapped.x - origin.x : 0;
    const dy = origin ? snapped.y - origin.y : 0;
    if (drag.kind === "asset") {
      previewGraphics(asset => {
        const start = drag.startPositions.get(asset.name);
        return start ? { ...asset, x: start.x + dx, y: start.y + dy } : asset;
      });
      return;
    }
    const next = { ...draftRef.current };
    if (next) {
      next.layers = next.layers.map((layer) => layer.resourceType !== "GMRInstanceLayer" ? layer : ({
        ...layer,
        instances: Array.isArray(layer.instances)
          ? layer.instances.map((instance) => {
            if (!dragNames.has(instance.name)) return instance;
            const start = drag.startPositions?.get(instance.name);
            if (!start) return instance;
            const x = snapWorld({
              x: start.x + dx,
              y: start.y + dy
            }, event.ctrlKey).x;
            const y = snapWorld({
              x: start.x + dx,
              y: start.y + dy
            }, event.ctrlKey).y;
            return patchPlane(instance,{x,y},plane,zUp);
          })
          : layer.instances
      }));
      previewDraft(next);
    }
  };

  const onCanvasPointerUp = (event) => {
    setShiftPressed(event.shiftKey);
    setControlPressed(event.ctrlKey);
    if (event.type === "pointercancel") {
      previewRef.current = null;
      requestPreview();
    }
    const pan = panRef.current;
    const drag = dragRef.current;
    const gizmo = gizmoRef.current;
    const marquee = marqueeRef.current;
    const paint = paintRef.current;
    if (pan && pan.pointerId === event.pointerId) panRef.current = null;
    if (paint && paint.pointerId === event.pointerId) {
      if (paint.type === "tile" && paint.kind === "rectangle" && event.type !== "pointercancel") {
        const next = { ...draftRef.current };
        if (paintTileRectangleAt(next, paint.layerName, Math.min(paint.startCol, paint.endCol),
          Math.min(paint.startRow, paint.endRow), Math.max(paint.startCol, paint.endCol),
          Math.max(paint.startRow, paint.endRow), paint.erasing)) {
          previewDraft(next);
          paint.placedAny = true;
        }
        setTileRectangleEnd(null);
      }
      paintRef.current = null;
      if (paint.placedAny) pushDragHistory(paint.before);
    }
    if (drag && drag.pointerId === event.pointerId) {
      dragRef.current = null;
      pushDragHistory(drag.before);
    }
    if (gizmo && gizmo.pointerId === event.pointerId) {
      gizmoRef.current = null;
      pushDragHistory(gizmo.before);
      setGizmoHud(null);
    }
    if (marquee && marquee.pointerId === event.pointerId) {
      marqueeRef.current = null;
      const end = getCanvasWorld(event);
      if (end) {
        const selMinX = Math.min(marquee.startWorld.x, end.x);
        const selMaxX = Math.max(marquee.startWorld.x, end.x);
        const selMinY = Math.min(marquee.startWorld.y, end.y);
        const selMaxY = Math.max(marquee.startWorld.y, end.y);
        const isCrossing = end.x < marquee.startWorld.x;
        const names = [];
        const assetNames = [];
        const current = draftRef.current;
        const activeLayer = current?.layers?.find((layer) => selectedLayerUid
          ? layer[layerKey] === selectedLayerUid
          : layer.name === selectedLayerName);
        const candidateLayers = autoSelectInstances
          ? (current?.layers || []).filter((layer) =>
              layer.resourceType === "GMRInstanceLayer"
              && layer.visible !== false
              && layer.hierarchyFrozen !== true
            )
          : activeLayer?.resourceType === "GMRInstanceLayer"
            && activeLayer.visible !== false
            && activeLayer.hierarchyFrozen !== true
              ? [activeLayer]
              : [];
        for (const layer of candidateLayers) {
          for (const instance of Array.isArray(layer.instances) ? layer.instances : []) {
            const geometry = getSelectedInstanceGeometry(instance);
            if (!geometry) continue;
            const xs = Object.values(geometry.corners).map((corner) => corner.world.x);
            const ys = Object.values(geometry.corners).map((corner) => corner.world.y);
            const box = {
              minX: Math.min(...xs),
              maxX: Math.max(...xs),
              minY: Math.min(...ys),
              maxY: Math.max(...ys)
            };
            const matches = isCrossing
              ? box.maxX >= selMinX
                && box.minX <= selMaxX
                && box.maxY >= selMinY
                && box.minY <= selMaxY
              : box.minX >= selMinX
                && box.maxX <= selMaxX
                && box.minY >= selMinY
                && box.maxY <= selMaxY;
            if (matches) names.push(instance.name);
          }
        }
        const assetCandidateLayers = projection ? [] : autoSelectInstances
          ? (current?.layers || []).filter((layer) =>
              layer.resourceType === "GMRAssetLayer"
              && layer.visible !== false
              && layer.hierarchyFrozen !== true
            )
          : activeLayer?.resourceType === "GMRAssetLayer"
            && activeLayer.visible !== false
            && activeLayer.hierarchyFrozen !== true
              ? [activeLayer]
              : [];
        for (const layer of assetCandidateLayers) {
          for (const asset of Array.isArray(layer.assets) ? layer.assets : []) {
            if (!editableGraphic(asset)) continue;
            const box = getAssetWorldAabb(asset);
            if (!box) continue;
            const matches = isCrossing
              ? box.maxX >= selMinX && box.minX <= selMaxX && box.maxY >= selMinY && box.minY <= selMaxY
              : box.minX >= selMinX && box.maxX <= selMaxX && box.minY >= selMinY && box.maxY <= selMaxY;
            if (matches) assetNames.push(asset.name);
          }
        }
        setSelectedInstanceIds((currentIds) => {
          const next = marquee.shiftKey
            ? [...new Set([...currentIds, ...names])]
            : names;
          setSelectedInstanceName(next[0] || "");
          return next;
        });
        setSelectedAssetIds((currentIds) => {
          const next = marquee.shiftKey
            ? [...new Set([...currentIds, ...assetNames])]
            : assetNames;
          setSelectedAssetName(next[0] || "");
          return next;
        });
      }
      setMarqueeRect(null);
    }
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const switchToRoom = useCallback(async (nextName) => {
    if (!nextName || nextName === selectedNameRef.current) return;
    if (!await flushCurrentRoom()) return;
    setSelectedName(nextName);
  }, [flushCurrentRoom]);

  const createRoom = async (event) => {
    event.preventDefault();
    const error = resourceNameError(createName, items, "룸");
    if (error) return showNotice(error);
    if (!await flushCurrentRoom()) return;
    setCreating(true);
    try {
      const response = await fetch("/local/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: createName, folderPath: createFolderPath })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "룸을 생성하지 못했습니다.");
      setCreateOpen(false);
      await reload({ silent: true });
      await switchToRoom(createName);
      showNotice(`룸 "${createName}"을(를) 생성했습니다.`);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "룸을 생성하지 못했습니다.");
    } finally {
      setCreating(false);
    }
  };

  const deleteRoom = async (item) => {
    window.clearTimeout(debounceTimerRef.current);
    deletingNamesRef.current.add(item.name);
    try {
      const response = await fetch(`/local/rooms/${encodeURIComponent(item.name)}`, { method: "DELETE" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "룸을 삭제하지 못했습니다.");
      lastSavedSnapshotRef.current.delete(item.name);
      if (selectedNameRef.current === item.name) setSelectedName("");
      await reload({ silent: true });
      showNotice(`룸 "${item.name}"을(를) 삭제했습니다.`);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "룸을 삭제하지 못했습니다.");
    } finally {
      deletingNamesRef.current.delete(item.name);
    }
  };

  const createFolder = async (name, parentFolderPath) => {
    const folder = await createExplorerFolder(name, parentFolderPath);
    await reload({ silent: true });
    return folder;
  };

  const deleteFolder = async (path, deleteContents) => {
    await deleteExplorerFolder("room", path, deleteContents);
    await reload({ silent: true });
  };

  const moveRoom = async (item, targetFolderPath) => {
    const result = await moveExplorerResource(item, targetFolderPath);
    await reload({ silent: true });
    return result;
  };

  const changeExplorerWidth = (width) => {
    setExplorerWidth(width);
    try { localStorage.setItem("gm_room_explorer_width", String(width)); } catch {}
  };

  const changeResourcePaletteWidth = (width) => {
    setResourcePaletteWidth(width);
    try { localStorage.setItem(paletteWidthKey, String(width)); } catch {}
  };

  const changeBottomInspectorHeight = (height) => {
    const panelHeight = Math.max(320, resourcePanelRef.current?.clientHeight ?? 600);
    const maxHeight = Math.max(160, Math.min(Math.floor(panelHeight * 0.65), panelHeight - 171));
    setBottomInspectorHeight(Math.min(maxHeight, Math.max(160, Math.round(height))));
  };

  const finishBottomInspectorResize = () => {
    bottomInspectorResizeRef.current = null;
    if (bottomInspectorWindowMoveRef.current) {
      window.removeEventListener("pointermove", bottomInspectorWindowMoveRef.current);
      bottomInspectorWindowMoveRef.current = null;
    }
    if (bottomInspectorWindowUpRef.current) {
      window.removeEventListener("pointerup", bottomInspectorWindowUpRef.current);
      window.removeEventListener("pointercancel", bottomInspectorWindowUpRef.current);
      bottomInspectorWindowUpRef.current = null;
    }
    if (bottomInspectorWindowBlurRef.current) {
      window.removeEventListener("blur", bottomInspectorWindowBlurRef.current);
      bottomInspectorWindowBlurRef.current = null;
    }
    if (bottomInspectorPreviousBodyStyleRef.current) {
      document.body.style.userSelect = bottomInspectorPreviousBodyStyleRef.current.userSelect;
      document.body.style.cursor = bottomInspectorPreviousBodyStyleRef.current.cursor;
      bottomInspectorPreviousBodyStyleRef.current = null;
    }
  };

  const handleBottomInspectorResizePointerDown = (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const panelHeight = Math.max(320, resourcePanelRef.current?.clientHeight ?? 600);
    bottomInspectorResizeRef.current = {
      startY: event.clientY,
      startHeight: bottomInspectorHeight,
      panelHeight
    };
    bottomInspectorPreviousBodyStyleRef.current = {
      userSelect: document.body.style.userSelect,
      cursor: document.body.style.cursor
    };
    document.body.style.userSelect = "none";
    document.body.style.cursor = "row-resize";
    const handleWindowMove = (nativeEvent) => {
      const resize = bottomInspectorResizeRef.current;
      if (!resize) return;
      const maxHeight = Math.max(160, Math.min(Math.floor(resize.panelHeight * 0.65), resize.panelHeight - 171));
      const nextHeight = resize.startHeight - (nativeEvent.clientY - resize.startY);
      changeBottomInspectorHeight(Math.min(maxHeight, Math.max(160, nextHeight)));
    };
    const handleWindowUp = () => finishBottomInspectorResize();
    bottomInspectorWindowMoveRef.current = handleWindowMove;
    bottomInspectorWindowUpRef.current = handleWindowUp;
    bottomInspectorWindowBlurRef.current = handleWindowUp;
    window.addEventListener("pointermove", handleWindowMove);
    window.addEventListener("pointerup", handleWindowUp);
    window.addEventListener("pointercancel", handleWindowUp);
    window.addEventListener("blur", handleWindowUp);
  };

  const changeLeftSplitRatio = (ratio) => {
    setLeftSplitRatio(ratio);
    try { localStorage.setItem("gm_rooms_left_split_ratio", String(ratio)); } catch {}
  };

  const getTilePaletteCell = (event) => {
    const element = tilePaletteRef.current;
    if (!element) return null;
    const activeTileSet = selectedLayer?.tilesetId?.name
      ? tileSetItems.find((item) => item.name === selectedLayer.tilesetId.name)
      : null;
    if (!activeTileSet) return null;
    const spriteName = activeTileSet.spriteId?.name;
    const image = spriteName ? getSpriteImage(spriteName, 0) : null;
    if (!image?.naturalWidth) return null;
    const rect = element.getBoundingClientRect();
    const sourceX = (event.clientX - rect.left) / tilePaletteZoom;
    const sourceY = (event.clientY - rect.top) / tilePaletteZoom;
    const cell = sourcePointToTileCell(
      sourceX,
      sourceY,
      activeTileSet,
      image.naturalWidth,
      image.naturalHeight
    );
    return cell ? { ...cell, columns: cell.sheetCols, rows: cell.sheetRows } : null;
  };

  const setTileSelectionStamp = (start, end) => {
    const minCol = Math.min(start.col, end.col);
    const maxCol = Math.max(start.col, end.col);
    const minRow = Math.min(start.row, end.row);
    const maxRow = Math.max(start.row, end.row);
    const stamp = [];
    for (let row = minRow; row <= maxRow; row += 1) {
      const stampRow = [];
      for (let col = minCol; col <= maxCol; col += 1) {
        const activeTileSet = selectedLayer?.tilesetId?.name
          ? tileSetItems.find((item) => item.name === selectedLayer.tilesetId.name)
          : null;
        const spriteName = activeTileSet?.spriteId?.name;
        const image = spriteName ? getSpriteImage(spriteName, 0) : null;
        if (!activeTileSet || !image?.naturalWidth) {
          stampRow.push(0);
          continue;
        }
        const grid = calculateTileGrid(activeTileSet, image.naturalWidth, image.naturalHeight);
        stampRow.push(tileCellToIndex(col, row, grid.sheetCols));
      }
      stamp.push(stampRow);
    }
    setTileStamp(stamp);
  };

  const onTilePalettePointerDown = (event) => {
    event.preventDefault();
    event.stopPropagation();
    const cell = getTilePaletteCell(event);
    if (!cell) return;
    tilePaletteDragRef.current = {
      pointerId: event.pointerId,
      start: { col: cell.col, row: cell.row, index: cell.index },
      end: { col: cell.col, row: cell.row, index: cell.index }
    };
    setTileSelection({ startCol: cell.col, startRow: cell.row, endCol: cell.col, endRow: cell.row });
    setTileStamp([[cell.index]]);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onTilePalettePointerMove = (event) => {
    event.stopPropagation();
    const drag = tilePaletteDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const cell = getTilePaletteCell(event);
    if (!cell) return;
    drag.end = { col: cell.col, row: cell.row, index: cell.index };
    setTileSelection({
      startCol: Math.min(drag.start.col, cell.col),
      startRow: Math.min(drag.start.row, cell.row),
      endCol: Math.max(drag.start.col, cell.col),
      endRow: Math.max(drag.start.row, cell.row)
    });
    setTileSelectionStamp(drag.start, drag.end);
  };

  const onTilePalettePointerUp = (event) => {
    event.stopPropagation();
    if (tilePaletteDragRef.current?.pointerId === event.pointerId) tilePaletteDragRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const orderedLayers = useMemo(() => draft?.layers
    ? [...draft.layers].sort((a, b) => finiteNumber(a.depth) - finiteNumber(b.depth))
    : [], [draft]);
  const orderedActiveInstanceCards = useMemo(() => (
    selectedLayer?.resourceType === "GMRInstanceLayer" && Array.isArray(selectedLayer.instances)
      ? [...selectedLayer.instances].reverse()
      : []
  ), [selectedLayer]);

  useEffect(() => {
    if (!selectedName || !selectedInstanceName) return;
    // New instances have no Creation Code file until the room has been saved.
    if (!detail?.layers?.some(layer => layer.instances?.some(i => i.name === selectedInstanceName))) return;
    fetch(`/local/rooms/${encodeURIComponent(selectedName)}/instances/${encodeURIComponent(selectedInstanceName)}/creation-code`)
      .then((response) => response.ok ? response.json() : null)
      .then((data) => {
        if (data) setInstanceCreationCodeExists((current) => ({
          ...current,
          [selectedInstanceName]: data.exists === true
        }));
      })
      .catch(() => {});
  }, [selectedName, selectedInstanceName, detail]);

  const clearLayerHandleWindowListeners = () => {
    if (layerHandleWindowMoveRef.current) {
      window.removeEventListener("pointermove", layerHandleWindowMoveRef.current);
      layerHandleWindowMoveRef.current = null;
    }
    if (layerHandleWindowUpRef.current) {
      window.removeEventListener("pointerup", layerHandleWindowUpRef.current);
      layerHandleWindowUpRef.current = null;
    }
    if (layerHandleWindowCancelRef.current) {
      window.removeEventListener("pointercancel", layerHandleWindowCancelRef.current);
      layerHandleWindowCancelRef.current = null;
    }
    if (layerHandleWindowBlurRef.current) {
      window.removeEventListener("blur", layerHandleWindowBlurRef.current);
      layerHandleWindowBlurRef.current = null;
    }
  };

  const cancelLayerHandleDrag = () => {
    window.clearTimeout(layerDragTimerRef.current);
    layerDragTimerRef.current = null;
    clearLayerHandleWindowListeners();
    const drag = layerHandleDragRef.current;
    if (drag?.captureElement?.hasPointerCapture?.(drag.pointerId)) {
      drag.captureElement.releasePointerCapture(drag.pointerId);
    }
    layerHandleDragRef.current = null;
    setLayerHandleDragging(-1);
    setLayerDragAnimation(null);
  };

  const reorderLayer = (fromIndex, overIndex) => {
    if (fromIndex === overIndex) return;
    commitDraftMutation((next) => {
      const sortedLayers = [...next.layers].sort((a, b) => finiteNumber(a.depth) - finiteNumber(b.depth));
      const fromName = sortedLayers[fromIndex]?.name;
      if (!fromName) return;
      const movedIndex = sortedLayers.findIndex((layer) => layer.name === fromName);
      if (movedIndex < 0) return;
      const reordered = [...sortedLayers];
      const [moved] = reordered.splice(movedIndex, 1);
      reordered.splice(overIndex, 0, moved);

      const existingDepths = [...sortedLayers]
        .map((layer) => finiteNumber(layer.depth))
        .sort((a, b) => a - b);
      const normalizedDepths = [];
      let previousDepth = null;
      existingDepths.forEach((depth, index) => {
        if (index === 0) {
          normalizedDepths.push(depth);
          previousDepth = depth;
          return;
        }
        const nextDepth = depth <= previousDepth ? previousDepth + 100 : depth;
        normalizedDepths.push(nextDepth);
        previousDepth = nextDepth;
      });

      if (!editableLayer(moved) || moved.hierarchyFrozen) return;
      next.layers = reordered.map((layer, index) => {
        if (!editableLayer(layer) || layer.hierarchyFrozen) return layer;
        return { ...layer, depth: normalizedDepths[index] ?? index * 100 };
      });
    });
  };

  const settleLayerHandleDrag = () => {
    const drag = layerHandleDragRef.current;
    if (!drag || drag.isDropping) return;
    if (drag.captureElement?.hasPointerCapture?.(drag.pointerId)) {
      drag.captureElement.releasePointerCapture(drag.pointerId);
    }
    clearLayerHandleWindowListeners();
    const targetY = (drag.overIndex - drag.fromIndex) * drag.rowStep;
    const droppingDrag = { ...drag, deltaY: targetY, isDropping: true };
    layerHandleDragRef.current = droppingDrag;
    setLayerDragAnimation(droppingDrag);

    window.clearTimeout(layerDragTimerRef.current);
    layerDragTimerRef.current = window.setTimeout(() => {
      if (drag.fromIndex !== drag.overIndex) reorderLayer(drag.fromIndex, drag.overIndex);
      layerHandleDragRef.current = null;
      layerDragTimerRef.current = null;
      setLayerHandleDragging(-1);
      setLayerDragAnimation(null);
    }, 150);
  };

  const moveLayerHandleDrag = (event) => {
    const drag = layerHandleDragRef.current;
    if (!drag || drag.isDropping || drag.pointerId !== event.pointerId) return;
    const deltaY = event.clientY - drag.startY;
    const layerCount = orderedLayers.length;
    if (!layerCount) return;
    const overIndex = Math.min(
      layerCount - 1,
      Math.max(0, drag.fromIndex + Math.round(deltaY / drag.rowStep))
    );
    const nextDrag = { ...drag, deltaY, overIndex };
    layerHandleDragRef.current = nextDrag;
    setLayerDragAnimation(nextDrag);
  };

  const startLayerHandleDrag = (event, index) => {
    if (layerHandleDragRef.current?.isDropping) return;
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const row = event.currentTarget.closest("[data-room-layer-index]");
    const rect = row?.getBoundingClientRect();
    let rowStep = rect ? rect.height : 32;
    if (row) {
      const nextRow = row.nextElementSibling?.matches("[data-room-layer-index]")
        ? row.nextElementSibling
        : null;
      if (nextRow) {
        const nextRect = nextRow.getBoundingClientRect();
        rowStep = Math.max(1, nextRect.top - rect.top);
      } else {
        const previousRow = row.previousElementSibling?.matches("[data-room-layer-index]")
          ? row.previousElementSibling
          : null;
        if (previousRow) {
          const previousRect = previousRow.getBoundingClientRect();
          rowStep = Math.max(1, rect.top - previousRect.top);
        }
      }
    }
    const drag = {
      fromIndex: index,
      overIndex: index,
      startY: event.clientY,
      deltaY: 0,
      rowStep,
      pointerId: event.pointerId,
      captureElement: event.currentTarget,
      isDropping: false
    };
    layerHandleDragRef.current = drag;
    setLayerHandleDragging(index);
    setLayerDragAnimation(drag);

    const handleWindowMove = (moveEvent) => moveLayerHandleDrag(moveEvent);
    const handleWindowUp = () => settleLayerHandleDrag();
    const handleWindowCancel = () => cancelLayerHandleDrag();
    const handleWindowBlur = () => cancelLayerHandleDrag();
    layerHandleWindowMoveRef.current = handleWindowMove;
    layerHandleWindowUpRef.current = handleWindowUp;
    layerHandleWindowCancelRef.current = handleWindowCancel;
    layerHandleWindowBlurRef.current = handleWindowBlur;
    window.addEventListener("pointermove", handleWindowMove);
    window.addEventListener("pointerup", handleWindowUp);
    window.addEventListener("pointercancel", handleWindowCancel);
    window.addEventListener("blur", handleWindowBlur);
  };

  const clearInstanceOrderWindowListeners = () => {
    if (instanceOrderWindowMoveRef.current) {
      window.removeEventListener("pointermove", instanceOrderWindowMoveRef.current);
      instanceOrderWindowMoveRef.current = null;
    }
    if (instanceOrderWindowUpRef.current) {
      window.removeEventListener("pointerup", instanceOrderWindowUpRef.current);
      instanceOrderWindowUpRef.current = null;
    }
    if (instanceOrderWindowCancelRef.current) {
      window.removeEventListener("pointercancel", instanceOrderWindowCancelRef.current);
      instanceOrderWindowCancelRef.current = null;
    }
    if (instanceOrderWindowBlurRef.current) {
      window.removeEventListener("blur", instanceOrderWindowBlurRef.current);
      instanceOrderWindowBlurRef.current = null;
    }
  };

  const cancelInstanceOrderDrag = () => {
    window.clearTimeout(instanceOrderDragTimerRef.current);
    instanceOrderDragTimerRef.current = null;
    clearInstanceOrderWindowListeners();
    const drag = instanceOrderDragRef.current;
    if (drag?.captureElement?.hasPointerCapture?.(drag.pointerId)) {
      drag.captureElement.releasePointerCapture(drag.pointerId);
    }
    instanceOrderDragRef.current = null;
    setInstanceOrderDragAnimation(null);
  };

  const moveInstanceOrderDrag = (event) => {
    const drag = instanceOrderDragRef.current;
    if (!drag || drag.isDropping || drag.pointerId !== event.pointerId) return;
    const deltaY = event.clientY - drag.startY;
    const isDragging = drag.isDragging || Math.abs(deltaY) >= 5;
    const count = drag.displayCount || 0;
    const overIndex = isDragging
      ? Math.min(count - 1, Math.max(0, drag.fromIndex + Math.round(deltaY / drag.rowStep)))
      : drag.fromIndex;
    const nextDrag = { ...drag, deltaY, isDragging, overIndex };
    instanceOrderDragRef.current = nextDrag;
    setInstanceOrderDragAnimation(nextDrag);
  };

  const settleInstanceOrderDrag = (event) => {
    const drag = instanceOrderDragRef.current;
    if (!drag || drag.isDropping) return;
    clearInstanceOrderWindowListeners();
    if (drag.captureElement?.hasPointerCapture?.(drag.pointerId)) {
      drag.captureElement.releasePointerCapture(drag.pointerId);
    }

    if (!drag.isDragging) {
      instanceOrderDragRef.current = null;
      setInstanceOrderDragAnimation(null);
      if (event?.shiftKey) {
        setSelectedInstanceIds((current) => {
          const exists = current.includes(drag.instanceName);
          const next = exists
            ? current.filter((name) => name !== drag.instanceName)
            : [...current, drag.instanceName];
          setSelectedInstanceName(next[0] || "");
          return next;
        });
      } else {
        setSelectedInstanceIds([drag.instanceName]);
        setSelectedInstanceName(drag.instanceName);
      }
      return;
    }

    const targetY = (drag.overIndex - drag.fromIndex) * drag.rowStep;
    const droppingDrag = { ...drag, deltaY: targetY, isDropping: true };
    instanceOrderDragRef.current = droppingDrag;
    setInstanceOrderDragAnimation(droppingDrag);

    window.clearTimeout(instanceOrderDragTimerRef.current);
    instanceOrderDragTimerRef.current = window.setTimeout(() => {
      if (drag.fromIndex !== drag.overIndex) {
        commitDraftMutation((next) => {
          const layer = next.layers.find((entry) => (
            selectedLayerUid ? entry[layerKey] === selectedLayerUid : entry.name === selectedLayerName
          ));
          if (!layer || layer.resourceType !== "GMRInstanceLayer" || !Array.isArray(layer.instances)) return;
          const displayInstances = [...layer.instances].reverse();
          const moved = displayInstances.splice(drag.fromIndex, 1)[0];
          if (!moved) return;
          displayInstances.splice(drag.overIndex, 0, moved);
          layer.instances = [...displayInstances].reverse();
        });
      }
      instanceOrderDragRef.current = null;
      instanceOrderDragTimerRef.current = null;
      setInstanceOrderDragAnimation(null);
    }, 150);
  };

  const startInstanceOrderDrag = (event, instanceName, index) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const row = event.currentTarget.closest("[data-instance-order-index]");
    const rect = row?.getBoundingClientRect();
    let rowStep = rect ? rect.height : 40;
    if (row) {
      const nextRow = row.nextElementSibling?.matches("[data-instance-order-index]")
        ? row.nextElementSibling
        : null;
      if (nextRow) {
        const nextRect = nextRow.getBoundingClientRect();
        rowStep = Math.max(1, nextRect.top - rect.top);
      } else {
        const previousRow = row.previousElementSibling?.matches("[data-instance-order-index]")
          ? row.previousElementSibling
          : null;
        if (previousRow) {
          const previousRect = previousRow.getBoundingClientRect();
          rowStep = Math.max(1, rect.top - previousRect.top);
        }
      }
    }
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const displayCount = selectedLayer?.resourceType === "GMRInstanceLayer"
      ? (Array.isArray(selectedLayer.instances) ? selectedLayer.instances.length : 0)
      : 0;
    const drag = {
      pointerId: event.pointerId,
      captureElement: event.currentTarget,
      instanceName,
      fromIndex: index,
      overIndex: index,
      startY: event.clientY,
      deltaY: 0,
      rowStep,
      displayCount,
      isDragging: false,
      isDropping: false
    };
    instanceOrderDragRef.current = drag;
    setInstanceOrderDragAnimation(drag);

    const handleWindowMove = (moveEvent) => moveInstanceOrderDrag(moveEvent);
    const handleWindowUp = (upEvent) => settleInstanceOrderDrag(upEvent);
    const handleWindowCancel = () => cancelInstanceOrderDrag();
    const handleWindowBlur = () => cancelInstanceOrderDrag();
    instanceOrderWindowMoveRef.current = handleWindowMove;
    instanceOrderWindowUpRef.current = handleWindowUp;
    instanceOrderWindowCancelRef.current = handleWindowCancel;
    instanceOrderWindowBlurRef.current = handleWindowBlur;
    window.addEventListener("pointermove", handleWindowMove);
    window.addEventListener("pointerup", handleWindowUp);
    window.addEventListener("pointercancel", handleWindowCancel);
    window.addEventListener("blur", handleWindowBlur);
  };

  const resourcePaletteBadge = selectedLayer?.resourceType === "GMRInstanceLayer"
    ? (layer3d ? "3D · 모델 및 카메라" : "인스턴스 · 오브젝트")
    : selectedLayer?.resourceType === "GMRBackgroundLayer"
      ? "배경 · 스프라이트"
      : selectedLayer?.resourceType === "GMRAssetLayer"
        ? "에셋 · 스프라이트 / 시퀀스"
        : selectedLayer?.resourceType === "GMRTileLayer"
          ? "타일 · 타일셋"
          : selectedLayer?.resourceType === "GMRPathLayer"
            ? "패스 연결"
            : selectedLayer?.resourceType === "GMREffectLayer"
              ? "필터 / 이펙트"
              : "외부 리소스 없음";

  const visiblePaletteFolderPaths = useMemo(() => {
    if (selectedLayer?.resourceType === "GMRInstanceLayer") {
      return collectVisiblePaletteFolderPaths(objectItems, objectFolders, paletteSearch);
    }
    if (selectedLayer?.resourceType === "GMRBackgroundLayer") {
      return collectVisiblePaletteFolderPaths(spriteItems, spriteFolders, paletteSearch);
    }
    if (selectedLayer?.resourceType === "GMRAssetLayer") {
      if (assetFilter === "sequences") {
        return collectVisiblePaletteFolderPaths(sequenceItems, paletteFolders, paletteSearch);
      }
      return collectVisiblePaletteFolderPaths(spriteItems, spriteFolders, paletteSearch);
    }
    if (selectedLayer?.resourceType === "GMRTileLayer") {
      return collectVisiblePaletteFolderPaths(tileSetItems, paletteFolders, paletteSearch);
    }
    if (selectedLayer?.resourceType === "GMRPathLayer") {
      return collectVisiblePaletteFolderPaths(pathItems, pathFolders, paletteSearch);
    }
    return [];
  }, [
    selectedLayer?.resourceType,
    objectItems,
    objectFolders,
    spriteItems,
    spriteFolders,
    pathItems,
    pathFolders,
    tileSetItems,
    sequenceItems,
    paletteFolders,
    assetFilter,
    paletteSearch
  ]);

  useEffect(() => {
    const search = paletteSearch.trim();
    if (!search || visiblePaletteFolderPaths.length === 0) return;
    setPaletteExpandedFolders((current) => {
      let changed = false;
      const next = { ...current };
      for (const folderPath of visiblePaletteFolderPaths) {
        if (next[folderPath] === false) {
          next[folderPath] = true;
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [paletteSearch, visiblePaletteFolderPaths]);

  const allVisibleFoldersExpanded = visiblePaletteFolderPaths.length > 0
    && visiblePaletteFolderPaths.every((folderPath) => paletteExpandedFolders[folderPath] !== false);

  const toggleAllVisiblePaletteFolders = () => {
    const expand = !allVisibleFoldersExpanded;
    setPaletteExpandedFolders((current) => {
      const next = { ...current };
      for (const folderPath of visiblePaletteFolderPaths) {
        next[folderPath] = expand;
      }
      return next;
    });
  };

  const openObjectTab = (objectName) => {
    if (!objectName) return;
    window.dispatchEvent(new CustomEvent("gma-open-resource", { detail: { tab: "objects", name: objectName } }));
  };
  const openModelTab = (modelName) => {
    if (!modelName) return;
    window.dispatchEvent(new CustomEvent("gma-open-resource", { detail: { tab: "models3d", name: modelName } }));
  };
  const renderPaletteResourceTree = (items, folders, renderIcon, onSelectItem, isSelected, onDoubleClickItem) => {
    const search = paletteSearch.trim().toLocaleLowerCase();
    const filteredItems = (Array.isArray(items) ? items : []).filter((item) => {
      if (!search) return true;
      const name = String(item?.name || "").toLocaleLowerCase();
      const folderPath = String(item?.folderPath ?? item?.folder ?? "").toLocaleLowerCase();
      return name.includes(search) || folderPath.includes(search);
    });
    const { root } = buildResourceFolderTree(
      filteredItems,
      Array.isArray(folders) ? folders : [],
      new Set(),
      null,
      false
    );
    const indent = (depth) => ({ paddingLeft: 8 + depth * 14 });
    const renderItem = (item, depth) => {
      const folderPath = String(item?.folderPath ?? item?.folder ?? "");
      return (
        <button
          key={`${item.name}:${folderPath}`}
          type="button"
          onClick={() => onSelectItem(item)}
          onDoubleClick={onDoubleClickItem ? () => onDoubleClickItem(item) : undefined}
          className={`flex h-8 w-full items-center gap-2 border-l-2 text-left ${isSelected(item) ? "border-[#36A364] bg-[#303D36]" : "border-transparent hover:bg-[#2D2D2D]"}`}
          style={indent(depth)}
          title={`${item.name} · ${folderPath || "(루트)"}${onDoubleClickItem ? " · 더블클릭하여 열기" : ""}`}
        >
          {renderIcon(item)}
          <span className={`min-w-0 flex-1 truncate text-[10px] ${search && String(item.name).toLocaleLowerCase().includes(search) ? "font-bold text-[#DFF5E5]" : "text-[#DCDCDC]"}`}>
            {item.name}
          </span>
        </button>
      );
    };
    const renderFolder = (node, depth) => {
      const expanded = Boolean(search) || paletteExpandedFolders[node.fullPath] !== false;
      const Icon = expanded ? FolderOpen : Folder;
      return (
        <div key={node.fullPath}>
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => {
              if (search) return;
              setPaletteExpandedFolders((state) => ({
                ...state,
                [node.fullPath]: !expanded
              }));
            }}
            className="flex h-7 w-full items-center gap-1.5 text-left text-[10px] text-[#DCDCDC] hover:bg-[#2D2D2D]"
            style={indent(depth)}
          >
            <span className="w-3 shrink-0 text-[9px] text-[#AFAFAF]">{expanded ? "▾" : "▸"}</span>
            <Icon size={13} className="shrink-0 text-[#C5A96A]" />
            <span className="min-w-0 flex-1 truncate font-semibold" title={node.fullPath}>{node.name}</span>
            <span className="mr-1 rounded-[2px] border border-[#454545] bg-[#303030] px-1 text-[8px] text-[#9E9E9E]">
              {node.totalItemCount}
            </span>
          </button>
          {expanded && (
            <div className="relative">
              {node.children.map((child) => renderFolder(child, depth + 1))}
              {node.items.map((item) => renderItem(item, depth + 1))}
            </div>
          )}
        </div>
      );
    };
    const hasRows = root.children.length || root.items.length;
    if (!hasRows) {
      return <div className="py-4 text-center text-[10px] text-[#777]">표시할 리소스가 없습니다.</div>;
    }
    return (
      <div className="min-w-0 py-1">
        {root.children.map((child) => renderFolder(child, 0))}
        {root.items.map((item) => renderItem(item, 0))}
      </div>
    );
  };

  const layerList = draft ? (
    <section className="flex h-full min-h-0 flex-col border-t border-[#171717]">
      <div className="mb-2 flex items-center gap-1 px-1">
        <button
          ref={layerMenuButtonRef}
          type="button"
          onClick={() => setLayerMenuOpen((open) => !open)}
          className={`secondary-button !h-7 !min-h-7 w-full shrink-0 whitespace-nowrap !px-2 text-[9px] ${layerMenuOpen ? "border-[#36A364] text-[#A9DAB7]" : ""}`}
        >
          <Plus size={11} /> 레이어 추가
        </button>
      </div>
      <div className="min-h-[48px] flex-1 overflow-y-auto">
        {orderedLayers.map((layer, index) => {
              const editable = editableLayer(layer);
          const drag = layerDragAnimation;
          let offsetY = 0;
          let transform = "none";
          let transition = "none";
          let rowStyle = {};
          if (drag) {
            if (index === drag.fromIndex) {
              transform = `translate3d(0, ${drag.deltaY}px, 0) scale(${drag.isDropping ? 1 : 1.015})`;
              transition = drag.isDropping
                ? "transform 150ms cubic-bezier(0.2, 0, 0, 1)"
                : "none";
              rowStyle = {
                position: "relative",
                zIndex: 20,
                boxShadow: "0 8px 20px rgba(0, 0, 0, 0.35)",
                border: "1px solid var(--ui-focus, rgba(54, 163, 100, 0.55))",
                borderRadius: "3px",
                background: "var(--ui-selected, #303D36)"
              };
            } else if (drag.fromIndex < drag.overIndex && index > drag.fromIndex && index <= drag.overIndex) {
              offsetY = -drag.rowStep;
            } else if (drag.fromIndex > drag.overIndex && index >= drag.overIndex && index < drag.fromIndex) {
              offsetY = drag.rowStep;
            }
            if (index !== drag.fromIndex) {
              transform = `translate3d(0, ${offsetY}px, 0)`;
              transition = "transform 180ms cubic-bezier(0.2, 0, 0, 1)";
            }
          }
          return (
            <div
              key={layer[layerKey] || `${layer.resourceType}:${layer.name}`}
              data-room-layer-index={index}
              role="button"
              tabIndex={0}
              onClick={() => {
                setSelectedLayerName(layer.name);
                setSelectedLayerUid(layer[layerKey] || "");
                setSelectedInstanceName("");
                setSelectedInstanceIds([]);
                setSelectedAssetName("");
                setSelectedAssetIds([]);
                setPlacementObjectName("");
                setSelectedPaletteAsset(null);
                setPaletteSearch("");
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  setSelectedLayerName(layer.name);
                  setSelectedPaletteAsset(null);
                  setPlacementObjectName("");
                  setSelectedLayerUid(layer[layerKey] || "");
                  setSelectedInstanceName("");
                  setSelectedInstanceIds([]);
                  setSelectedAssetName("");
                  setSelectedAssetIds([]);
                }
              }}
              className={`group mb-0.5 flex h-8 w-full items-center gap-1 rounded-[3px] border-l-2 px-1 text-left ${(selectedLayerUid ? selectedLayerUid === layer[layerKey] : selectedLayerName === layer.name) ? "border-[#36A364] bg-[#303D36]" : "border-transparent hover:bg-[#2D2D2D]"}`}
              style={{ transform, transition, willChange: drag ? "transform" : "auto", ...rowStyle }}
            >
              <span
                role="button"
                aria-label={`${layer.name} 순서 이동`}
                title="드래그하여 레이어 순서 이동"
                onPointerDown={(event) => editable && !layer.hierarchyFrozen && startLayerHandleDrag(event, index)}
                onPointerMove={moveLayerHandleDrag}
                onPointerUp={settleLayerHandleDrag}
                onPointerCancel={cancelLayerHandleDrag}
                onLostPointerCapture={() => {
                  if (!layerHandleDragRef.current?.isDropping) cancelLayerHandleDrag();
                }}
                className={`grid h-7 w-[20px] shrink-0 touch-none place-items-center text-[#777] ${layerHandleDragging === index ? "cursor-grabbing text-[#DCDCDC]" : "cursor-grab hover:text-[#BEBEBE]"}`}
              >
                <svg width="12" height="14" viewBox="0 0 12 14" fill="currentColor" aria-hidden="true">
                  <circle cx="3" cy="3" r="1.25" />
                  <circle cx="9" cy="3" r="1.25" />
                  <circle cx="3" cy="7" r="1.25" />
                  <circle cx="9" cy="7" r="1.25" />
                  <circle cx="3" cy="11" r="1.25" />
                  <circle cx="9" cy="11" r="1.25" />
                </svg>
              </span>
              {layer.resourceType==="GMRInstanceLayer" && draft.layer3dNames.includes(layer.name) ?
                <span className="flex shrink-0 items-center gap-0.5 rounded bg-[#234755] px-1 py-0.5 text-[9px] font-bold text-[#97def9]"><Box size={12}/>3D</span> :
                <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-[2px] border text-[9px] font-bold ${editable ? "border-[#4A6A55] bg-[#26352D] text-[#95CDA4]" : "border-[#555] bg-[#303030] text-[#AAA]"}`}>{layerIcon(layer)}</span>}
              <span className="min-w-0 flex-1 truncate text-[10px] text-[#DCDCDC]">{layer.name}</span>
              {editable ? (
                <>
                  <span
                    role="button"
                    tabIndex={0}
                    title={layer.visible === false ? "레이어 표시" : "레이어 숨김"}
                    onClick={(event) => { event.stopPropagation(); updateLayer(layer.name, { visible: layer.visible === false }); }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        event.stopPropagation();
                        updateLayer(layer.name, { visible: layer.visible === false });
                      }
                    }}
                    className="grid h-6 w-6 shrink-0 place-items-center rounded text-[#AFAFAF] hover:bg-[#3A3A3A]"
                  >
                    {layer.visible === false ? <EyeOff size={12} /> : <Eye size={12} />}
                  </span>
                  <span
                    role="button"
                    tabIndex={0}
                    title={layer.hierarchyFrozen ? "잠금 해제" : "레이어 잠금"}
                    onClick={(event) => { event.stopPropagation(); updateLayer(layer.name, { hierarchyFrozen: layer.hierarchyFrozen !== true }); }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        event.stopPropagation();
                        updateLayer(layer.name, { hierarchyFrozen: layer.hierarchyFrozen !== true });
                      }
                    }}
                    className="grid h-6 w-6 shrink-0 place-items-center rounded text-[#AFAFAF] hover:bg-[#3A3A3A]"
                  >
                    {layer.hierarchyFrozen ? <Lock size={12} /> : <Unlock size={12} />}
                  </span>
                  <button type="button" title="레이어 삭제" disabled={layer.hierarchyFrozen} onClick={(event) => { event.stopPropagation(); deleteLayer(layer.name); }} className="grid h-6 w-6 shrink-0 place-items-center rounded text-[#C58A8A] hover:bg-[#4A3030]"><Trash2 size={12} /></button>
                </>
              ) : <span className="mr-1 shrink-0 text-[8px] text-[#777]">읽기 전용</span>}
            </div>
          );
        })}
      </div>
      {selectedLayer ? (
        <div className="flex h-10 shrink-0 items-center gap-2 border-t border-[#454545] px-2">
          {selectedLayer.resourceType==="GMRInstanceLayer" ?
            <button type="button" title={layer3d?"3D 레이어 해제":"3D 레이어로 지정"} aria-pressed={layer3d}
              className="rounded border border-[#555] px-1 py-1 text-[10px] text-[#bbb] aria-pressed:bg-[#234755] aria-pressed:text-[#97def9]"
              disabled={selectedLayer.hierarchyFrozen} onClick={()=>toggle3d(selectedLayer)}>3D</button> :
            <span className="grid h-5 w-5 shrink-0 place-items-center rounded border border-[#555] text-[9px]">{layerIcon(selectedLayer)}</span>}
            <RoomText key={selectedLayer[layerKey]} aria-label="레이어 이름" title="레이어 이름 변경"
              className="field !h-7 min-w-0 flex-1 !px-1 text-[10px]" value={selectedLayer.name ?? ""}
              disabled={!editableLayer(selectedLayer) || selectedLayer.hierarchyFrozen}
              onCommit={name => updateLayer(selectedLayer.name, { name: name.trim() })}/>
          <label className="flex shrink-0 items-center gap-1 text-[9px] text-[#AFAFAF]">
            Depth
              <DeferredNumberInput className="field !h-7 !w-[66px] shrink-0 text-right" integer value={finiteNumber(selectedLayer.depth)}
                disabled={!editableLayer(selectedLayer) || selectedLayer.hierarchyFrozen}
                onCommit={depth => updateLayer(selectedLayer.name, { depth })}/>
          </label>
        </div>
      ) : (
        <div className="h-10 shrink-0 border-t border-[#454545] px-2 pt-3 text-[9px] text-[#777]">레이어를 선택하면 Depth를 편집할 수 있습니다.</div>
      )}
    </section>
  ) : null;

  return (
    <div ref={root} className="h-full min-h-0 min-w-0 w-full">
      <Explorer
        {...(floating && {
          pane, flush: flushPane,
          dirty: Boolean(creationDirty || autoSaveStatus !== "saved"),
          status: creationCodeModal?.saving ? "saving" : autoSaveStatus
        })}
        ref={null}
        storageKey="gm-room-expanded-folders"
        resourceType="room"
        resourceLabel="룸"
        createActionLabel="새 룸"
        items={items}
        folders={folders}
        folderCounts={folderCounts}
        selectedName={selectedName}
        renderItemIcon={renderItemIcon}
        onSelect={(item) => void switchToRoom(item.name)}
        onOpenCreateModal={(folderPath) => {
          setCreateName("");
          setCreateFolderPath(folderPath);
          setCreateOpen(true);
        }}
        onDelete={deleteRoom}
        onCreateFolder={createFolder}
        onDeleteFolder={deleteFolder}
        onLoadFolderContents={readRoomFolderContents}
        onMove={moveRoom}
        onNotice={showNotice}
        emptyMessage={loadError || "아직 룸이 없습니다. '+ 새 룸'으로 만들어 주세요."}
        loading={loading}
        toolbar={<button type="button" onClick={() => reload()} className="secondary-button ml-auto !min-h-8 shrink-0 whitespace-nowrap !px-2"><RefreshCw size={14} /> 새로고침</button>}
        splitPanelWidth={explorerWidth}
        splitPanelDefaultWidth={260}
        splitPanelMinWidth={180}
        splitPanelMaxWidth={480}
        splitPanelReserveWidth={0}
        splitPanelLabel="룸 탐색기 너비 조절"
        splitPanelCollapsed={leftPanelCollapsed}
        onSplitPanelCollapsedChange={setLeftPanelCollapsed}
        onSplitPanelWidthChange={changeExplorerWidth}
        verticalSplitRatio={leftSplitRatio}
        onVerticalSplitRatioChange={changeLeftSplitRatio}
        listFooter={layerList}
      >
        <section className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {selectedName && draft ? (
            <>
              <header className="flex h-[46px] shrink-0 items-center gap-1 overflow-x-auto border-b border-[#141414] bg-[#292929] px-2">
                <div role="group" aria-label="룸 보기" className="flex shrink-0 rounded border border-[#494949] bg-[#202020] p-0.5">
                  {[
                    ["XY","2D",zUp?"GameMaker 룸 · XY 평면도 · 오른쪽 +X, 아래 +Y":"GameMaker 룸 · XY 정면도 · 오른쪽 +X, 아래 +Y"],
                    ["3D","3D View","3D 원근 / 직교 보기"]
                  ].map(([id,text,title])=><button type="button" key={id} aria-pressed={roomView===id} title={title}
                    className="whitespace-nowrap rounded px-2 py-1.5 text-[11px] text-[#bbb] aria-pressed:bg-[#2b5943] aria-pressed:text-[#bef5d3]"
                    onClick={()=>switchRoomView(id)}>{text}{id==="XY" && <span className="ml-1">XY</span>}</button>)}
                </div>
                <div className="mr-2 min-w-[120px] shrink-0">
                  <div className="truncate text-[12px] font-bold text-[#EFEFEF]">{selectedName}</div>
                  <div className="truncate text-[9px] text-[#8E8E8E]">{detailLoading ? "정보 불러오는 중..." : `${draft.roomSettings.Width} × ${draft.roomSettings.Height}`}</div>
                </div>
                <button
                  ref={roomSettingsButtonRef}
                  type="button"
                  onClick={() => setRoomSettingsOpen((open) => !open)}
                  className={`secondary-button !h-8 !min-h-8 shrink-0 whitespace-nowrap !px-2 ${roomSettingsOpen ? "border-[#36A364] text-[#A9DAB7]" : ""}`}
                >
                  <Settings size={12} /> 룸 설정
                </button>
                <button type="button" onClick={undoRoom} disabled={!undoStack.length}
                  className="secondary-button !h-8 !min-h-8 shrink-0 whitespace-nowrap !px-2" title="실행취소 (Ctrl+Z)">
                  <Undo2 size={12} /> 실행취소
                </button>
                <button type="button" onClick={redoRoom} disabled={!redoStack.length}
                  className="secondary-button !h-8 !min-h-8 shrink-0 whitespace-nowrap !px-2" title="다시실행 (Ctrl+Y)">
                  <Redo2 size={12} /> 다시실행
                </button>
                <button
                  type="button"
                  aria-pressed={autoSelectInstances}
                  title="활성 레이어가 아닌 인스턴스 레이어도 선택 대상으로 포함"
                  onClick={() => setAutoSelectInstances((current) => {
                    const next = !current;
                    try {
                      localStorage.setItem("gm_rooms_auto_select_instances", String(next));
                    } catch {}
                    return next;
                  })}
                  className={`secondary-button !h-8 !min-h-8 shrink-0 whitespace-nowrap !px-2 ${autoSelectInstances ? "border-[#36A364] text-[#A9DAB7]" : ""}`}
                >
                  자동 선택 {autoSelectInstances ? "ON" : "OFF"}
                </button>
                {ENABLE_3D_QWE_MODES && (
                  <div className="flex shrink-0 items-center gap-0.5 rounded-[3px] border border-[#454545] bg-[#242424] p-0.5">
                    {[
                      ["move", "Q", "이동"],
                      ["scale", "W", "크기"],
                      ["rotate", "E", "회전"]
                    ].map(([mode, key, label]) => (
                      <button
                        key={mode}
                        type="button"
                        title={`${label} 모드 (${key})`}
                        onClick={() => {
                          setPlacementObjectName("");
                          setTransformMode(mode);
                        }}
                        className={`h-7 shrink-0 whitespace-nowrap rounded-[2px] px-2 text-[9px] ${transformMode === mode ? "border border-[#36A364] bg-[#304136] text-[#A9DAB7]" : "border border-transparent text-[#BEBEBE] hover:bg-[#353535]"}`}
                      >
                        {key} {label}
                      </button>
                    ))}
                  </div>
                )}
                <button type="button" aria-pressed={gridSettings.visible} onClick={() => setGridSettings((value) => ({ ...value, visible: !value.visible }))}
                  className={`secondary-button !h-8 !min-h-8 shrink-0 whitespace-nowrap !px-2 ${gridSettings.visible ? "!border-[#479e71] !bg-[#254936] !text-[#9de6bb]" : "!text-[#9e9e9e]"}`}><Grid3X3 size={12} /> 그리드</button>
                <button type="button" aria-pressed={snapEnabled} onClick={() => setSnapEnabled((value) => !value)}
                  title={selectedLayer?.resourceType === "GMRAssetLayer" ? "에셋 배치·이동 중 Alt 또는 Ctrl로 스냅 해제" : "Alt 배치 또는 중심 피벗 · Ctrl 스냅 해제 · Alt+Shift 겹침 허용"}
                  className={`secondary-button !h-8 !min-h-8 shrink-0 whitespace-nowrap !px-2 ${snapEnabled && !controlPressed ? "!border-[#479e71] !bg-[#254936] !text-[#9de6bb]" : controlPressed ? "!border-[#b88b3b] !bg-[#3d3018] !text-[#f0c267]" : "!text-[#9e9e9e]"}`}><Magnet size={12} /> Snap{controlPressed ? " (Ctrl 자유)" : ""}</button>
                <button
                  ref={gridButtonRef}
                  type="button"
                  onClick={() => setGridSettingsOpen((open) => !open)}
                  className={`secondary-button !h-8 !min-h-8 shrink-0 whitespace-nowrap !px-2 ${gridSettingsOpen ? "border-[#36A364] text-[#A9DAB7]" : ""}`}
                  title="룸 그리드 설정"
                >
                  <Settings size={12} /> 그리드 설정
                </button>
                {!view3d && <><button type="button" onClick={fitRoom} className="secondary-button !h-8 !min-h-8 shrink-0 whitespace-nowrap !px-2"><Crosshair size={12} /> 맞추기</button>
                <button type="button" onClick={() => {
                  const nextView = { ...viewRef.current, zoom: 1 };
                  viewRef.current = nextView;
                  setView(nextView);
                }} className="secondary-button !h-8 !min-h-8 shrink-0 whitespace-nowrap !px-2">100%</button></>}
                {autoSaveStatus === "dirty" && <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-[2px] border border-[#A67C32] bg-[#4B4027] px-2 py-1 text-[9px] font-bold text-[#F1C66D]">수정됨</span>}
                {autoSaveStatus === "saving" && <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-[2px] border border-[#4B7188] bg-[#2A4352] px-2 py-1 text-[9px] font-bold text-[#87C8EA]">저장 중...</span>}
                {autoSaveStatus === "saved" && <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-[2px] border border-[#4B694F] bg-[#2E3B31] px-2 py-1 text-[9px] font-bold text-[#91C69B]">저장됨</span>}
                {autoSaveStatus === "error" && <button type="button" onClick={() => void saveRoomNow(selectedNameRef.current)} className="secondary-button !h-8 !min-h-8 shrink-0 whitespace-nowrap !px-2 text-[9px] text-[#F0A8A8]">저장 실패 · 재시도</button>}
              </header>

              <div className="flex min-h-0 flex-1 overflow-hidden">
                <div ref={canvasWrapperRef} className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-[#171717]" style={{ touchAction: "none" }}>
                  {view3d && <Suspense fallback={<div className="p-4 text-xs text-[#aaa]">3D 뷰 로딩 중…</div>}>
                    <RoomViewport3D key={selectedName} active={active} draft={draft} models={models3d}
                      objectMappings={objectMappings3d}
                      gameView={detail?.viewSettings?.enableViews ? detail.views?.[0] : null}
                      sprites={spriteItems} objects={objectItems} selected={selectedInstanceName} selectedIds={selectedInstanceIds} placement={layer3d && placement3d}
                      grid={gridSettings} snap={snapEnabled} initialCamera={camera3d.current}
                      onPlane={floorPlane=>commitDraft({...draftRef.current,floorPlane})}
                      onCamera={cameraChanged} onSelect={spatialPick} onBoxSelect={spatialBoxSelect} onPlace={placeSpatial} onEdit={editSpatial} onEditBatch={editSpatialBatch}
                      blocked={!!creationCodeModal || createOpen} floorLayers={renderLayers} tilesets={tileSetItems}
                      graphics={graphics} resources={resources} drawObjectIcon={drawObjectIcon}
                      image={getSpriteImage} revision={imageRevision} abgrToCss={abgrToCss}/>
                  </Suspense>}
                  {roomView==="XY" && effects.length > 0 && (
                    <div className="absolute right-2 top-2 z-10 flex max-h-[25%] max-w-[65%] flex-wrap justify-end gap-1 overflow-y-auto text-[10px] text-[#cce9d4]">
                      <label className="flex items-center gap-1 rounded border border-[#4b715b] bg-[#24362df5] px-2 py-1">
                        <input type="checkbox" checked={previewFx} onChange={event => setPreviewFx(event.target.checked)}/>
                        FX 미리보기
                      </label>
                      {effects.map(layer => <span key={layer[layerKey]} className="truncate rounded bg-[#242b32f5] px-2 py-1"
                        title={previewEffects.has(layer.effectType) ? "아래 레이어에 근사 적용" : "미리보기 미지원"}>
                        FX: {layer.effectType} (depth {layer.depth}){!previewEffects.has(layer.effectType) && " · 배지만"}
                      </span>)}
                    </div>
                  )}
                  <canvas
                    ref={canvasRef}
                    className="block h-full w-full [image-rendering:pixelated] [image-rendering:crisp-edges]"
                    style={{ width: "100%", height: "100%", display: view3d ? "none" : "block", touchAction: "none", userSelect: "none", imageRendering: "pixelated", cursor: spacePressed ? "grab" : (placement3d || paletteGraphic || (altPressed && placementObjectName)) ? "crosshair" : ENABLE_3D_QWE_MODES ? (transformMode === "scale" ? "nwse-resize" : transformMode === "rotate" ? "crosshair" : "default") : canvasHoverCursor }}
                    onPointerDown={onCanvasPointerDown}
                    onPointerMove={onCanvasPointerMove}
                    onPointerUp={onCanvasPointerUp}
                    onPointerCancel={onCanvasPointerUp}
                    onDoubleClick={(event) => {
                      if (view3d || placement3d || placementObjectName || paletteGraphic) return;
                      if (!autoSelectInstances && selectedLayer?.resourceType !== "GMRInstanceLayer") return;
                      const rect = canvasRef.current?.getBoundingClientRect();
                      if (!rect) return;
                      const world = screenToWorld(event.clientX - rect.left, event.clientY - rect.top);
                      const hit = findInstanceAtWorld(world);
                      const inst = hit?.instance;
                      if (!inst?.objectId?.name) return;
                      setSelectedLayerName(hit.layerName);
                      if (hit.layerUid) setSelectedLayerUid(hit.layerUid);
                      setSelectedInstanceName(inst.name);
                      setSelectedInstanceIds([inst.name]);
                      openObjectTab(inst.objectId.name);
                    }}
                    onPointerLeave={() => {
                      setHoverScreen(null);
                      setCanvasHoverCursor("default");
                      setPlacementTransformHover(false);
                      setShiftPressed(false);
                      setTileHoverCell(null);
                    }}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      const paint = paintRef.current;
                      if (paint?.placedAny) pushDragHistory(paint.before);
                      paintRef.current = null;
                      setTileRectangleEnd(null);
                      setTransformMode("move");
                      setHoverScreen(null);
                    }}
                  />
                  {gridSettingsOpen && (
                    <div
                      ref={gridPopoverRef}
                      className="absolute left-[150px] top-[56px] z-[40] w-[260px] rounded-[4px] border border-[#505050] bg-[#282828] p-3 text-[10px] text-[#ECECEC] shadow-xl"
                      onPointerDown={(event) => event.stopPropagation()}
                      onPointerMove={(event) => event.stopPropagation()}
                      onPointerUp={(event) => event.stopPropagation()}
                        onWheel={event => event.stopPropagation()}
                    >
                      <div className="mb-2 font-bold text-[#5CD68D]">룸 픽셀 그리드</div>
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={gridSettings.visible}
                          onChange={(event) => setGridSettings((value) => ({ ...value, visible: event.target.checked }))}
                        />
                        표시
                      </label>
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        <label>
                          가로 간격 (Grid X)
                            <DeferredNumberInput min={1} max={512} integer className="compact-input mt-1"
                              value={gridSettings.gridX} onCommit={gridX => setGridSettings(value => ({ ...value, gridX }))}/>
                        </label>
                        <label>
                          세로 간격 (Grid Y)
                            <DeferredNumberInput min={1} max={512} integer className="compact-input mt-1"
                              value={gridSettings.gridY} onCommit={gridY => setGridSettings(value => ({ ...value, gridY }))}/>
                        </label>
                      </div>
                      <div className="mt-2 grid grid-cols-4 gap-1">
                        {[8, 16, 32, 64].map((size) => (
                          <button
                            key={size}
                            type="button"
                            onClick={() => setGridSettings((value) => ({ ...value, gridX: size, gridY: size }))}
                            className="h-7 rounded-[3px] border border-[#424242] bg-[#303030] hover:bg-[#3A3A3A]"
                          >
                            {size}
                          </button>
                        ))}
                      </div>
                      <label className="mt-3 block">
                        선 색상
                        <input
                          type="color"
                          className="ml-2 h-6 w-10 align-middle"
                          value={gridSettings.gridColor}
                          onChange={(event) => setGridSettings((value) => ({ ...value, gridColor: event.target.value }))}
                        />
                      </label>
                      <label className="mt-2 block">
                        불투명도 {gridSettings.gridOpacity.toFixed(2)}
                        <input
                          type="range"
                          min="0.1"
                          max="1"
                          step="0.05"
                          className="mt-1 block w-full"
                          value={gridSettings.gridOpacity}
                          onChange={(event) => setGridSettings((value) => ({ ...value, gridOpacity: Number(event.target.value) }))}
                        />
                      </label>
                    </div>
                  )}
                  {!view3d && needsModels && <div className="pointer-events-none absolute bottom-2 left-2 rounded bg-[#191919]/90 px-2 py-1 font-mono text-[11px] text-[#b8c8cd]">
                    {plane==="YZ"?(zUp?"→ +Y":"→ −Z"):"→ +X"}　{plane==="XZ" || (zUp && plane==="YZ")?"↓ −Z":"↓ +Y"}
                  </div>}
                  {!view3d && selectedLayer?.resourceType === "GMRInstanceLayer" && <div
                    className="absolute left-[10px] top-[10px] z-[20]"
                    onPointerDown={(event) => event.stopPropagation()}
                    onPointerMove={(event) => event.stopPropagation()}
                    onPointerUp={(event) => event.stopPropagation()}
                    onPointerCancel={(event) => event.stopPropagation()}
                    onWheel={event => event.stopPropagation()}
                    onClick={(event) => event.stopPropagation()}
                  >
                    {instanceOrderPanelOpen ? (
                      <aside
                        className="flex max-h-[calc(100%-20px)] w-[250px] flex-col overflow-hidden rounded-[6px] border border-[#4A4A4A] bg-[#292929]/95"
                        style={{ boxShadow: "0 10px 26px rgba(0,0,0,0.38)" }}
                      >
                        <header className="flex h-10 shrink-0 items-center gap-2 border-b border-[#171717] px-2">
                          <span className="grid h-5 w-5 shrink-0 place-items-center rounded-[2px] border border-[#4A6A55] bg-[#26352D] text-[9px] font-bold text-[#95CDA4]">I</span>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[10px] font-bold text-[#E5E5E5]">
                              {selectedLayer?.resourceType === "GMRInstanceLayer" ? selectedLayer.name : "인스턴스 순서"}
                            </div>
                          </div>
                          {selectedLayer?.resourceType === "GMRInstanceLayer" && (
                            <span className="shrink-0 rounded-full border border-[#4A4A4A] bg-[#353535] px-1.5 py-0.5 text-[8px] text-[#CFCFCF]">
                              {orderedActiveInstanceCards.length}
                            </span>
                          )}
                          <button
                            type="button"
                            title="인스턴스 순서 패널 접기"
                            onClick={() => setInstanceOrderPanelOpen(false)}
                            className="grid h-7 w-7 shrink-0 place-items-center rounded text-[16px] text-[#AFAFAF] hover:bg-[#3A3A3A]"
                          >
                            <ChevronLeft size={14} />
                          </button>
                        </header>
                        <div className="min-h-[64px] max-h-[calc(100vh-180px)] flex-1 overflow-y-auto p-1.5">
                          {selectedLayer?.resourceType !== "GMRInstanceLayer" ? (
                            <div className="grid h-16 place-items-center px-3 text-center text-[10px] text-[#888]">
                              인스턴스 레이어를 선택하세요
                            </div>
                          ) : orderedActiveInstanceCards.length === 0 ? (
                            <div className="grid h-16 place-items-center px-3 text-center text-[10px] text-[#888]">
                              배치된 인스턴스가 없습니다
                            </div>
                          ) : orderedActiveInstanceCards.map((instance, index) => {
                            const objectName = instance.objectId?.name || "";
                            const objectItem = objectItems.find((item) => item.name === objectName);
                            const spriteName = objectItem?.spriteName || null;
                            const drag = instanceOrderDragAnimation;
                            let transform = "none";
                            let transition = "none";
                            let cardStyle = {};
                            if (drag) {
                              if (index === drag.fromIndex) {
                                transform = `translate3d(0, ${drag.deltaY}px, 0) scale(${drag.isDropping ? 1 : 1.02})`;
                                transition = drag.isDropping
                                  ? "transform 150ms cubic-bezier(0.2, 0, 0, 1)"
                                  : "none";
                                cardStyle = {
                                  position: "relative",
                                  zIndex: 30,
                                  boxShadow: "0 8px 20px rgba(0, 0, 0, 0.42)",
                                  borderColor: "#58A978"
                                };
                              } else if (drag.fromIndex < drag.overIndex && index > drag.fromIndex && index <= drag.overIndex) {
                                transform = `translate3d(0, ${-drag.rowStep}px, 0)`;
                                transition = "transform 180ms cubic-bezier(0.2, 0, 0, 1)";
                              } else if (drag.fromIndex > drag.overIndex && index >= drag.overIndex && index < drag.fromIndex) {
                                transform = `translate3d(0, ${drag.rowStep}px, 0)`;
                                transition = "transform 180ms cubic-bezier(0.2, 0, 0, 1)";
                              }
                            }
                            const selected = selectedInstanceSet.has(instance.name);
                            return (
                              <div
                                key={instance.name}
                                data-instance-order-index={index}
                                onPointerDown={(event) => startInstanceOrderDrag(event, instance.name, index)}
                                onDoubleClick={(event) => {
                                  event.stopPropagation();
                                  openObjectTab(objectName);
                                }}
                                title="더블클릭: 오브젝트 탭에서 열기"
                                onLostPointerCapture={() => {
                                  if (!instanceOrderDragRef.current?.isDropping) cancelInstanceOrderDrag();
                                }}
                                className={`mb-1 flex h-11 w-full touch-none cursor-grab items-center gap-2 rounded-[4px] border px-1.5 active:cursor-grabbing ${selected ? "border-[#70B88B] bg-[#314036]" : "border-[#3C3C3C] bg-[#303030] hover:border-[#555] hover:bg-[#353535]"}`}
                                style={{
                                  transform,
                                  transition,
                                  willChange: drag ? "transform" : "auto",
                                  ...cardStyle
                                }}
                              >
                                <ObjectThumbnail spriteName={spriteName} />
                                <div className="min-w-0 flex-1">
                                  <div className="truncate text-[10px] font-bold text-[#E5E5E5]" title={instance.name}>{instance.name}</div>
                                  <div className="truncate text-[9px] text-[#AFAFAF]" title={objectName}>{objectName}</div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </aside>
                    ) : (
                      <button
                        type="button"
                        title="인스턴스 순서 패널 펼치기"
                        onClick={() => setInstanceOrderPanelOpen(true)}
                        className="flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[4px] border border-[#4A4A4A] bg-[#292929]/95 px-2 text-[10px] text-[#DCDCDC] shadow-[0_6px_18px_rgba(0,0,0,0.32)]"
                      >
                        <span className="grid h-5 w-5 place-items-center rounded-[2px] border border-[#4A6A55] bg-[#26352D] text-[9px] font-bold text-[#95CDA4]">I</span>
                        인스턴스 순서
                        {selectedLayer?.resourceType === "GMRInstanceLayer" && (
                          <span className="rounded-full border border-[#4A4A4A] bg-[#353535] px-1.5 py-0.5 text-[8px] text-[#CFCFCF]">
                            {orderedActiveInstanceCards.length}
                          </span>
                        )}
                      </button>
                    )}
                  </div>}
                  {!view3d && placementObjectName && (
                    <div className="pointer-events-none absolute left-3 top-3 rounded-[3px] border border-[#4B9D67] bg-[#24382B]/95 px-2 py-1 text-[10px] font-bold text-[#A8DDB8]">
                      배치: {placementObjectName} · Alt 배치 · Alt+Shift 겹침 허용 · Esc 해제
                    </div>
                  )}
                  {!view3d && placementSpriteName && selectedLayer?.resourceType === "GMRAssetLayer" && (
                    <div className="pointer-events-none absolute left-3 top-3 rounded-[3px] border border-[#4B9D67] bg-[#24382B]/95 px-2 py-1 text-[10px] font-bold text-[#A8DDB8]">
                      {placementSpriteName} · 클릭 배치 · Alt 스냅 해제 · Esc 해제
                    </div>
                  )}
                </div>


                {resourcePaletteCollapsed ? (
                  <aside className="flex w-9 shrink-0 flex-col items-center border-l border-[#141414] bg-[#292929] py-2">
                    <button type="button" title="리소스 패널 펼치기"
                      onClick={() => setResourcePaletteCollapsed(false)}
                      className="grid h-7 w-7 place-items-center rounded text-[#AFAFAF] hover:bg-[#3A3A3A]">
                      <ChevronLeft size={14} />
                    </button>
                  </aside>
                ) : (
                  <div className="flex min-h-0 shrink-0">
                    <PanelResizeHandle
                      width={resourcePaletteWidth}
                      defaultWidth={300}
                      minWidth={240}
                      maxWidth={420}
                      direction="right"
                      label="리소스 패널 너비 조절"
                      onWidthChange={changeResourcePaletteWidth}
                    />
                    <aside ref={resourcePanelRef} className="flex min-h-0 shrink-0 flex-col border-l border-[#141414] bg-[#292929]"
                      style={{ width: resourcePaletteWidth, flexBasis: resourcePaletteWidth, height: "100%" }}>
                    <header className="flex h-[46px] shrink-0 items-center gap-2 border-b border-[#171717] px-2">
                      <span className="min-w-0 flex-1 truncate rounded-[2px] border border-[#4A5F50] bg-[#27352C] px-2 py-1 text-[9px] font-bold text-[#A9CDB3]">
                        {resourcePaletteBadge}
                      </span>
                      <button type="button" title="리소스 패널 접기"
                        onClick={() => setResourcePaletteCollapsed(true)}
                        className="grid h-7 w-7 shrink-0 place-items-center rounded text-[#AFAFAF] hover:bg-[#3A3A3A]">
                        <ChevronRight size={14} />
                      </button>
                    </header>

                    <div className="flex min-h-0 flex-1 flex-col">

                  {selectedLayer?.resourceType === "GMREffectLayer" ? (
                    <div className="min-h-0 flex-1 overflow-y-auto p-2">
                      <EffectFields key={selectedLayer[layerKey]} layer={selectedLayer} update={patch => updateLayer(selectedLayer.name, patch)}/>
                    </div>
                  ) : selectedLayer?.resourceType === "GMRTileLayer" ? (
                      <div
                        className="flex min-h-[120px] flex-1 flex-col gap-2 overflow-hidden p-2 text-[10px] text-[#DDD]"
                        onPointerDown={(event) => event.stopPropagation()}
                        onPointerMove={(event) => event.stopPropagation()}
                        onPointerUp={(event) => event.stopPropagation()}
                        onWheel={(event) => event.stopPropagation()}
                        onClick={(event) => event.stopPropagation()}
                      >
                <div className="grid shrink-0 grid-cols-3 gap-1 whitespace-nowrap">
                  {[
                    ["library", "타일 라이브러리"],
                    ["autotile", "오토타일"],
                    ["brush", "브러시"]
                  ].map(([mode, label]) => (
                    <button key={mode} type="button"
                      className={`secondary-button h-7 min-h-7 !px-1 text-[9px] whitespace-nowrap ${tilePaletteMode === mode ? "!border-[#65A879] !bg-[#365942] !text-[#CDEBD5]" : ""}`}
                      onClick={() => setTilePaletteMode(mode)}>
                      {label}
                    </button>
                  ))}
                </div>
                {tilePaletteMode === "autotile" && (
                  <div className="shrink-0 max-h-28 overflow-y-auto space-y-1 rounded-[3px] border border-[#454545] bg-[#202020] p-1">
                    {Array.isArray(selectedTileSet?.autoTileSets) && selectedTileSet.autoTileSets.length ? (
                      selectedTileSet.autoTileSets.map((autoTile, index) => (
                        <button key={`${autoTile.name}-${index}`} type="button"
                          className={`flex h-8 w-full items-center gap-1 rounded-[2px] border px-2 text-left ${selectedRoomAutoTile === index ? "border-[#65A879] bg-[#314239]" : "border-transparent hover:bg-[#2D2D2D]"}`}
                          onClick={() => setSelectedRoomAutoTile(index)}>
                          <span className="min-w-0 flex-1 truncate text-[9px] text-[#DCDCDC]">{autoTile.name || `오토타일 ${index + 1}`}</span>
                          <span className="shrink-0 rounded-[2px] border border-[#555] px-1 text-[8px] text-[#AAA]">{autoTile.tiles?.length || 0}</span>
                        </button>
                      ))
                    ) : (
                      <div className="p-2 text-[9px] text-[#888]">타일셋 탭에서 오토타일을 추가하세요</div>
                    )}
                  </div>
                )}
                {tilePaletteMode === "brush" && (
                  <div className="shrink-0 max-h-32 overflow-y-auto space-y-1 rounded-[3px] border border-[#454545] bg-[#202020] p-1">
                    {Array.isArray(selectedTileSet?.brushes) && selectedTileSet.brushes.length ? (
                      selectedTileSet.brushes.map((brush, index) => (
                        <button key={brush.id || `${brush.name}-${index}`} type="button"
                          className={`flex h-8 w-full items-center gap-1 rounded-[2px] border px-2 text-left ${selectedRoomBrush === index ? "border-[#65A879] bg-[#314239]" : "border-transparent hover:bg-[#2D2D2D]"}`}
                          onClick={() => {
                            setSelectedRoomBrush(index);
                            setTileMirror(brush.mirror === true);
                            setTileFlip(brush.flip === true);
                            setTileRotate(brush.rotate === true);
                            let cells = [[0]];
                            if (Array.isArray(brush.cells) && brush.cells.length) {
                              if (brush.cells.some((value) => value && typeof value === "object" && !Array.isArray(value))) {
                                let minX = Infinity;
                                let minY = Infinity;
                                let maxX = -Infinity;
                                let maxY = -Infinity;
                                brush.cells.forEach((cell) => {
                                  const x = Number(cell.x);
                                  const y = Number(cell.y);
                                  if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) return;
                                  minX = Math.min(minX, x);
                                  minY = Math.min(minY, y);
                                  maxX = Math.max(maxX, x);
                                  maxY = Math.max(maxY, y);
                                });
                                if (Number.isFinite(minX) && Number.isFinite(minY)) {
                                  const rows = Array.from({ length: maxY - minY + 1 }, () =>
                                    Array(maxX - minX + 1).fill(0));
                                  brush.cells.forEach((cell) => {
                                    const x = Number(cell.x);
                                    const y = Number(cell.y);
                                    const tile = Number(cell.tile ?? cell.index) >>> 0;
                                    if (Number.isSafeInteger(x) && Number.isSafeInteger(y) && tile !== 0) {
                                      rows[y - minY][x - minX] = tile;
                                    }
                                  });
                                  cells = rows;
                                }
                              } else {
                                cells = brush.cells.map((row) => Array.isArray(row)
                                  ? row.map((value) => Number(value) >>> 0)
                                  : [0]);
                              }
                            }
                            setTileStamp(cells);
                          }}>
                          <span className="min-w-0 flex-1 truncate text-[9px] text-[#DCDCDC]">{brush.name || `브러시 ${index + 1}`}</span>
                          <span className="shrink-0 rounded-[2px] border border-[#555] px-1 text-[8px] text-[#AAA]">
                            {brush.width || cellsWidth(brush.cells)}×{brush.height || cellsHeight(brush.cells)}
                          </span>
                        </button>
                      ))
                    ) : (
                      <div className="p-2 text-[9px] text-[#888]">타일셋 탭의 Brush Builder에서 브러시를 추가하세요</div>
                    )}
                  </div>
                )}
                        <div className="grid shrink-0 grid-cols-[minmax(72px,1fr)_58px_58px] gap-1.5">
                          <select
                            className="field h-8 min-w-0"
                            value={selectedLayer.tilesetId?.name || ""}
                            onChange={(event) => {
                              const value = event.target.value;
                              const tileSet = tileSetItems.find((item) => item.name === value);
                              if (!tileSet) {
                                updateLayer(selectedLayer.name, { tilesetId: null });
                                return;
                              }
                              updateLayer(selectedLayer.name, {
                                tilesetId: { name: tileSet.name, path: tileSet.path }
                              });
                            }}
                          >
                            <option value="">타일셋 없음</option>
                            {tileSetItems.map((item) => (
                              <option key={item.name} value={item.name}>{item.name}</option>
                            ))}
                          </select>
                          <label className="field-label text-center">X
                            <DeferredNumberInput className="field mt-1 h-8 text-center"
                              value={finiteNumber(selectedLayer.x)} onCommit={x => updateLayer(selectedLayer.name, { x })}/>
                          </label>
                          <label className="field-label text-center">Y
                            <DeferredNumberInput className="field mt-1 h-8 text-center"
                              value={finiteNumber(selectedLayer.y)} onCommit={y => updateLayer(selectedLayer.name, { y })}/>
                          </label>
                        </div>

                        <TileDrawToolsPanel
                          activeTool={tileTool}
                          onToolChange={setTileTool}
                          mirror={tileMirror}
                          flip={tileFlip}
                          rotate={tileRotate}
                          onToggleMirror={() => setTileMirror((current) => !current)}
                          onToggleFlip={() => setTileFlip((current) => !current)}
                          onToggleRotate={() => setTileRotate((current) => !current)}
                        />

                        {(tilePaletteMode === "library" || tilePaletteMode === "brush") && selectedTileSet ? (
                          (() => {
                            const tileWidth = Math.max(1, Number(selectedTileSet.tileWidth) || 32);
                            const tileHeight = Math.max(1, Number(selectedTileSet.tileHeight) || 32);
                            const spriteName = selectedTileSet.spriteId?.name;
                            const image = spriteName ? getSpriteImage(spriteName, 0) : null;
                            const paletteWidth = image?.naturalWidth ? image.naturalWidth * tilePaletteZoom : tileWidth * tilePaletteZoom;
                            const paletteHeight = image?.naturalHeight ? image.naturalHeight * tilePaletteZoom : tileHeight * tilePaletteZoom;
                            const tileXOff = Number(selectedTileSet.tilexoff) || 0;
                            const tileYOff = Number(selectedTileSet.tileyoff) || 0;
                            const tileHSep = Number(selectedTileSet.tilehsep) || 0;
                            const tileVSep = Number(selectedTileSet.tilevsep) || 0;
                            const stampRows = Array.isArray(tileStamp) ? tileStamp.length : 1;
                            const stampColumns = Array.isArray(tileStamp)
                              ? Math.max(1, ...tileStamp.map((row) => (Array.isArray(row) ? row.length : 0)))
                              : 1;
                            const stampIndex = Array.isArray(tileStamp?.[0]) ? Number(tileStamp[0][0] ?? 0) : 0;
                            return (
                              <section className="flex min-h-0 flex-1 flex-col gap-1.5">
                                <div className="flex shrink-0 items-center gap-1 whitespace-nowrap">
                                  <span className="min-w-0 flex-1 truncate text-[9px] font-bold text-[#CFCFCF]">
                                    {stampIndex === 0
                                      ? "빈 타일"
                                      : stampRows === 1 && stampColumns === 1
                                        ? `타일 #${stampIndex}`
                                        : `${stampColumns}×${stampRows} 스탬프`}
                                  </span>
                                  {[1, 2, 3, 4].map((zoom) => (
                                    <button
                                      key={zoom}
                                      type="button"
                                      className={`secondary-button h-6 min-h-6 !px-1.5 text-[9px] whitespace-nowrap ${tilePaletteZoom === zoom ? "!border-[#65A879] !bg-[#365942]" : ""}`}
                                      onClick={() => setTilePaletteZoom(zoom)}
                                    >
                                      {zoom}x
                                    </button>
                                  ))}
                                  <button
                                    type="button"
                                    title="빈 타일 선택"
                                    className="secondary-button h-6 min-h-6 !px-1.5 text-[9px] whitespace-nowrap"
                                    onClick={() => {
                                      setTileStamp([[0]]);
                                      setTileSelection({ startCol: 0, startRow: 0, endCol: 0, endRow: 0 });
                                    }}
                                  >
                                    0
                                  </button>
                                </div>
                                <div className="min-h-0 flex-1 overflow-auto border border-[#454545] bg-[#1E1E1E] p-1">
                                  {image?.naturalWidth ? (
                                    <div
                                      ref={tilePaletteRef}
                                      className="relative"
                                      style={{ width: paletteWidth, height: paletteHeight }}
                                      onPointerDown={onTilePalettePointerDown}
                                      onPointerMove={onTilePalettePointerMove}
                                      onPointerUp={onTilePalettePointerUp}
                                      onPointerCancel={onTilePalettePointerUp}
                                      onContextMenu={(event) => event.preventDefault()}
                                    >
                                      <img
                                        src={image.src}
                                        alt={selectedTileSet.name}
                                        draggable={false}
                                        className="absolute left-0 top-0 max-w-none"
                                        style={{ width: paletteWidth, height: paletteHeight, imageRendering: "pixelated" }}
                                      />
                                      <div
                                        className="pointer-events-none absolute inset-0"
                                        style={{
                                          backgroundSize: `${(tileWidth + tileHSep) * tilePaletteZoom}px ${(tileHeight + tileVSep) * tilePaletteZoom}px`,
                                          backgroundPosition: `${tileXOff * tilePaletteZoom}px ${tileYOff * tilePaletteZoom}px`,
                                          backgroundImage: "linear-gradient(rgba(255,255,255,.35) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,.35) 1px, transparent 1px)"
                                        }}
                                      />
                                      {tileSelection && (
                                        <div
                                          className="pointer-events-none absolute border-2 border-[#65D6A0] bg-[#65D6A0]/10"
                                          style={{
                                            left: (tileXOff + tileSelection.startCol * (tileWidth + tileHSep)) * tilePaletteZoom,
                                            top: (tileYOff + tileSelection.startRow * (tileHeight + tileVSep)) * tilePaletteZoom,
                                            width: ((tileSelection.endCol - tileSelection.startCol + 1) * (tileWidth + tileHSep) - tileHSep) * tilePaletteZoom,
                                            height: ((tileSelection.endRow - tileSelection.startRow + 1) * (tileHeight + tileVSep) - tileVSep) * tilePaletteZoom
                                          }}
                                        />
                                      )}
                                    </div>
                                  ) : (
                                    <div className="grid h-24 place-items-center text-[9px] text-[#777]">타일셋 이미지를 불러오는 중...</div>
                                  )}
                                </div>
                              </section>
                            );
                          })()
                        ) : (
                          <div className="grid min-h-0 flex-1 place-items-center text-center text-[10px] text-[#888]">
                            상단에서 타일셋을 선택하세요
                          </div>
                        )}
                      </div>
                    ) : (
                    <div className="flex min-h-[120px] flex-1 flex-col overflow-hidden">
                    <>
                    <div className="border-b border-[#171717] p-2">
                      <div className="flex items-center gap-1">
                        <label className="relative min-w-0 flex-1">
                          <Search size={12} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[#777]" />
                          <input
                            className="field !h-7 !min-h-7 w-full !pl-7 !pr-2 !text-[11px]"
                            value={paletteSearch}
                            onChange={(event) => setPaletteSearch(event.target.value)}
                            placeholder="이름 검색"
                          />
                        </label>
                        {visiblePaletteFolderPaths.length > 0 && (
                          <button
                            type="button"
                            onClick={toggleAllVisiblePaletteFolders}
                            className="secondary-button !h-7 !min-h-7 shrink-0 whitespace-nowrap !px-2 !text-[10px]"
                            title={allVisibleFoldersExpanded ? "표시 폴더 모두 접기" : "표시 폴더 모두 펼침"}
                          >
                            {allVisibleFoldersExpanded ? "모두 접기" : "모두 펼침"}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="min-h-0 flex-1 overflow-y-auto p-2">
                      {layer3d ? (
                        <div className="flex flex-col gap-2">
                          <div className="grid grid-cols-2 gap-1 rounded border border-[#171717] bg-[#1e1e1e] p-0.5">
                            {[
                              ["models", "모델"],
                              ["objects", "오브젝트"]
                            ].map(([tabId, label]) => (
                              <button
                                key={tabId}
                                type="button"
                                aria-pressed={palette3dTab === tabId}
                                onClick={() => setPalette3dTab(tabId)}
                                className={`h-7 rounded-[2px] text-[10px] font-semibold transition-colors ${palette3dTab === tabId ? "bg-[#30493b] text-[#b6f5ca]" : "text-[#a8a8a8] hover:bg-[#2d2d2d] hover:text-[#e5e5e5]"}`}
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                          {palette3dTab === "models" ? (
                            <Palette3D models={models3d} runtime={runtime3d} placement={placement3d} upAxis={draft?.upAxis}
                              choose={value=>{setPlacement3d(value);setPlacementObjectName("");}} onOpenModel={openModelTab} search={paletteSearch}/>
                          ) : (
                            renderPaletteResourceTree(
                              objectItems,
                              objectFolders,
                              (object) => {
                                const mappedName = view3d ? (object.modelName || objectMappings3d[object.name]?.model || "") : "";
                                const mappedModel = mappedName ? models3d.get(mappedName) : null;
                                if (mappedModel?.build) {
                                  return <ModelPreviewThumb name={mappedName} model={mappedModel} upAxis={draft?.upAxis} size={24} />;
                                }
                                return <ObjectThumbnail spriteName={object.spriteName} />;
                              },
                              (object) => {
                                setSelectedPaletteAsset(null);
                                setPlacementObjectName("");
                                setPlacement3d((current) => current?.object === object.name ? null : { object: object.name });
                              },
                              (object) => placement3d?.object === object.name,
                              (object) => openObjectTab(object.name)
                            )
                          )}
                        </div>
                      ) :
                        selectedLayer?.resourceType === "GMRInstanceLayer" && (
                        renderPaletteResourceTree(
                          objectItems,
                          objectFolders,
                          (object) => <ObjectThumbnail spriteName={object.spriteName} />,
                          (object) => {
                            if (projection) switchRoomView("XY");
                            setSelectedPaletteAsset(null);
                            setPlacementObjectName((current) => current === object.name ? "" : object.name);
                          },
                          (object) => placementObjectName === object.name,
                          (object) => openObjectTab(object.name)
                        )
                      )}

                      {selectedLayer?.resourceType === "GMRBackgroundLayer" && (
                        <div className="space-y-1">
                          {(!paletteSearch.trim() || "없음 (단색)".toLocaleLowerCase().includes(paletteSearch.trim().toLocaleLowerCase())) && (
                            <button type="button"
                              onClick={() => updateLayer(selectedLayer.name, { spriteId: null })}
                              className={`flex h-8 w-full items-center gap-2 border-l-2 px-2 text-left ${!selectedLayer.spriteId ? "border-[#36A364] bg-[#303D36]" : "border-transparent hover:bg-[#2D2D2D]"}`}>
                              <span className="h-6 w-6 shrink-0 rounded-[2px] border border-[#666] bg-[linear-gradient(45deg,#3A3A3A_25%,transparent_25%,transparent_75%,#3A3A3A_75%)] bg-[length:8px_8px]" />
                              <span className="min-w-0 flex-1 truncate text-[10px] text-[#DCDCDC]">없음 (단색)</span>
                            </button>
                          )}
                          {renderPaletteResourceTree(
                            spriteItems,
                            spriteFolders,
                            (sprite) => (
                              <img src={`/local/sprites/${encodeURIComponent(sprite.name)}/frame/0`}
                                alt="" className="h-6 w-6 shrink-0 object-contain [image-rendering:pixelated]" />
                            ),
                            (sprite) => updateLayer(selectedLayer.name, {
                              spriteId: { name: sprite.name, path: `sprites/${sprite.name}/${sprite.name}.yy` }
                            }),
                            (sprite) => selectedLayer.spriteId?.name === sprite.name
                          )}
                        </div>
                      )}

                      {selectedLayer?.resourceType === "GMRAssetLayer" && (
                        <div>
                          <div className="mb-2 flex gap-1">
                            {[
                              ["sprites", "Sprites"],
                                ["sequences", "Sequences"]
                            ].map(([value, label]) => (
                              <button key={value} type="button"
                                onClick={() => { setAssetFilter(value); setSelectedPaletteAsset(null); }}
                                className={`min-w-0 flex-1 rounded-[2px] border px-1 py-1 text-[8px] ${assetFilter === value ? "border-[#5A8467] bg-[#304536] text-[#B0D9BA]" : "border-[#454545] bg-[#303030] text-[#AAA]"}`}>
                                {label}
                              </button>
                            ))}
                          </div>
                          {renderPaletteResourceTree(
                            assetFilter === "sequences" ? sequenceItems : spriteItems,
                            assetFilter === "sprites" ? spriteFolders : paletteFolders,
                            (item) => assetFilter === "sprites" ? (
                              <img src={`/local/sprites/${encodeURIComponent(item.name)}/frame/0`}
                                alt="" className="h-6 w-6 shrink-0 object-contain [image-rendering:pixelated]" />
                            ) : (
                              <span className="grid h-6 w-6 shrink-0 place-items-center rounded-[2px] border border-[#666] bg-[#252525] text-[8px] text-[#AAA]">
                                {assetFilter === "sequences" ? "S" : "P"}
                              </span>
                            ),
                            (item) => {
                              if (selectedLayer.hierarchyFrozen || !selectedLayer.visible) return showNotice("레이어의 표시와 잠금을 확인하세요.");
                              if (projection) switchRoomView("XY");
                              setSelectedPaletteAsset({ type: assetFilter, name: item.name });
                              setPlacementObjectName("");
                              setSelectedInstanceIds([]);
                              setSelectedInstanceName("");
                              setSelectedAssetIds([]);
                              setSelectedAssetName("");
                            },
                            (item) => selectedPaletteAsset?.name === item.name && selectedPaletteAsset?.type === assetFilter
                          )}
                          {selectedPaletteAsset && (
                            <div className="mt-2 rounded-[3px] border border-[#455E4B] bg-[#28352C] px-2 py-1.5 text-[9px] text-[#B7CEBC]">
                              선택됨: {selectedPaletteAsset.name}
                            </div>
                          )}
                        </div>
                      )}

                      {selectedLayer?.resourceType === "GMRPathLayer" && (
                        renderPaletteResourceTree(
                          pathItems,
                          pathFolders,
                          () => <span className="grid h-6 w-6 shrink-0 place-items-center rounded-[2px] border border-[#666] bg-[#252525] text-[8px] text-[#AAA]">P</span>,
                          (path) => updateLayer(selectedLayer.name, {
                            pathId: { ...selectedLayer.pathId, name: path.name, path: `paths/${path.name}/${path.name}.yy` }
                          }),
                          (path) => selectedLayer.pathId?.name === path.name
                        )
                      )}

                      {(!selectedLayer ||
                        (selectedLayer.resourceType !== "GMRInstanceLayer" &&
                          selectedLayer.resourceType !== "GMRBackgroundLayer" &&
                          selectedLayer.resourceType !== "GMRAssetLayer" &&
                          selectedLayer.resourceType !== "GMRTileLayer" &&
                          selectedLayer.resourceType !== "GMRPathLayer")) && (
                        <div className="rounded-[3px] border border-[#454545] bg-[#303030] p-3 text-[10px] leading-5 text-[#AAA]">
                          이 레이어 타입은 외부 리소스 배치가 필요 없습니다.
                        </div>
                      )}
                    </div>
                    </>
                    </div>
                    )}
                    {inspectorVisible && (
                      <>
                        <div
                          role="separator"
                          aria-label="리소스 패널과 인스펙터 높이 조절"
                          aria-orientation="horizontal"
                          tabIndex={0}
                          className="group relative z-10 h-[5px] shrink-0 cursor-row-resize touch-none bg-[#171717]"
                          onPointerDown={handleBottomInspectorResizePointerDown}
                          onPointerUp={finishBottomInspectorResize}
                          onPointerCancel={finishBottomInspectorResize}
                          onLostPointerCapture={finishBottomInspectorResize}
                          onDoubleClick={() => changeBottomInspectorHeight(220)}
                        >
                          <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-[#454545] group-hover:bg-[#36A364]" />
                        </div>
                        <aside
                          className="shrink-0 overflow-y-auto border-t border-[#171717] bg-[#292929] p-2"
                          style={{ height: bottomInspectorHeight, flexBasis: bottomInspectorHeight }}
                          onPointerDown={(event) => event.stopPropagation()}
                          onPointerMove={(event) => event.stopPropagation()}
                          onPointerUp={(event) => event.stopPropagation()}
                          onWheel={(event) => event.stopPropagation()}
                          onClick={(event) => event.stopPropagation()}
                        >
                          {selectedAssetIds.length > 1 ? (
                            <section>
                              <header className="mb-1 flex h-7 items-center gap-2 border-b border-[#454545] pb-1 text-[10px] font-bold text-[#EFEFEF]">
                                <span className="truncate">{selectedAssetIds.length}개 선택 에셋</span>
                                <button type="button" onClick={deleteSelectedAssets} className="danger-button ml-auto h-7 shrink-0 !px-2">
                                  <Trash2 size={11} /> 삭제
                                </button>
                              </header>
                              <div className="max-h-24 space-y-1 overflow-y-auto">
                                {selectedAssetIds.map((name) => (
                                  <div key={name} className="truncate rounded-[2px] bg-[#303030] px-2 py-1 text-[9px] text-[#CFCFCF]">{name}</div>
                                ))}
                              </div>
                            </section>
                          ) : selectedAsset ? (
                            <AssetFields key={selectedAsset.name} asset={selectedAsset} locked={assetLocked} sprites={spriteItems}
                              sequences={sequenceItems} update={updateSelectedAsset} remove={deleteSelectedAssets}/>
                          ) : selectedInstanceIds.length > 1 ? (
                            <section>
                              <header className="mb-1 flex h-7 items-center gap-2 border-b border-[#454545] pb-1 text-[10px] font-bold text-[#EFEFEF]">
                                <span className="truncate">{selectedInstanceIds.length}개 선택</span>
                                <button type="button" onClick={deleteSelectedInstances} className="danger-button ml-auto h-7 shrink-0 !px-2">
                                  <Trash2 size={11} /> 삭제
                                </button>
                              </header>
                              <div className="max-h-24 space-y-1 overflow-y-auto">
                                {selectedInstanceIds.map((name) => (
                                  <div key={name} className="truncate rounded-[2px] bg-[#303030] px-2 py-1 text-[9px] text-[#CFCFCF]">{name}</div>
                                ))}
                              </div>
                            </section>
                          ) : selectedInstance ? (
                            <section>
                              <header className="mb-1 flex h-7 items-center gap-2 border-b border-[#454545] pb-1">
                                <span className="shrink-0 text-[9px] font-bold text-[#EFEFEF]">선택 인스턴스</span>
                                <span className="min-w-0 flex-1 truncate text-[9px] text-[#AFAFAF]" title={selectedInstance.name}>
                                  {selectedInstance.objectId?.name || selectedInstance.name} · {selectedInstance.name}
                                </span>
                              </header>
                              {isSpatial(selectedInstance) ? <SpatialInspector zUp={zUp} key={selectedInstance.name} instance={selectedInstance}
                                objectMap={object3dMap}
                                surfaceReady={runtime3d?.resources.some(r=>r.name===CAMERA && r.installed && r.version>=3)}
                                colliderReady={runtime3d?.resources.some(r=>r.name===PROP && r.installed && r.version>=4)}
                                room={draft.roomSettings} view={detail?.viewSettings?.enableViews ? detail.views?.[0] : null}
                                disabled={selectedInstance.frozen || selectedLayer?.hierarchyFrozen} models={models3d}
                                update={patch=>editSpatial(selectedInstance.name,patch)}/> : <div className="grid grid-cols-2 gap-[6px]">
                                {[
                                  ["x", "X"], ["y", "Y"], ["scaleX", "Scale X"], ["scaleY", "Scale Y"],
                                  ["rotation", "Rotation"], ["imageIndex", "Image Index"]
                                ].map(([key, label]) => (
                                  <label key={key} className="field-label !text-[9px]">{label}
                                    <DeferredNumberInput
                                      className="field !mt-0.5 h-7 !px-1.5"
                                      value={finiteNumber(selectedInstance[key], key === "scaleX" || key === "scaleY" ? 1 : 0)}
                                      onCommit={nextValue => {
                                        if (Number.isFinite(nextValue)) {
                                          const normalized = (key === "scaleX" || key === "scaleY")
                                            ? (Math.abs(nextValue) < 0.05
                                              ? (nextValue < 0 ? -0.05 : 0.05)
                                              : nextValue)
                                            : nextValue;
                                          updateSelectedInstance({ [key]: normalized });
                                        }
                                      }}
                                    />
                                  </label>
                                ))}
                                <label className="field-label !text-[9px]">Colour
                                  <DeferredNumberInput integer min={0} max={4294967295}
                                    className="field !mt-0.5 h-7 !px-1.5"
                                    value={finiteNumber(selectedInstance.colour, 4294967295)}
                                    onCommit={colour => updateSelectedInstance({ colour })}
                                  />
                                </label>
                                <label className="field-label !text-[9px]">Alpha (0~255)
                                  <DeferredNumberInput integer min={0} max={255}
                                    className="field !mt-0.5 h-7 !px-1.5"
                                    value={(finiteNumber(selectedInstance.colour, 4294967295) >>> 24) & 255}
                                    onCommit={alpha => {
                                      const rgb = finiteNumber(selectedInstance.colour, 4294967295) & 0x00ffffff;
                                      updateSelectedInstance({ colour: (rgb + (alpha * 0x1000000)) >>> 0 });
                                    }}
                                  />
                                </label>
                              </div>}
                              {!isSpatial(selectedInstance) && (layer3d || draft?.instanceTransforms?.[selectedInstance.name]) && (() => {
                                const t = draft?.instanceTransforms?.[selectedInstance.name] ?? { z: 0, rotX: 0, rotY: 0, scaleZ: 1 };
                                const locked3d = selectedInstance.frozen || selectedLayer?.hierarchyFrozen;
                                return (
                                  <div className="mt-2 space-y-1.5 rounded border border-[#3e4f47] bg-[#232b27] p-2">
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="text-[10px] font-bold text-[#a5dfcd]">3D 변환 (Z · 회전 · 깊이)</span>
                                      <button
                                        type="button"
                                        className="rounded border border-[#4f645a] bg-[#2c3832] px-1.5 py-0.5 text-[9px] text-[#cce9d4] hover:bg-[#384a41]"
                                        title="Creation Code에 붙여넣을 z 변수 초기화 코드를 복사합니다"
                                        onClick={() => {
                                          const zVal = finiteNumber(t.z, 0);
                                          void navigator.clipboard?.writeText(`z = ${zVal};`);
                                          showNotice(`클립보드에 복사됨: z = ${zVal};`);
                                        }}
                                      >
                                        z 코드 복사
                                      </button>
                                    </div>
                                    <div className="grid grid-cols-2 gap-[6px]">
                                      {[
                                        ["z", "Z (높이)", 0],
                                        ["scaleZ", "Scale Z", 1],
                                        ["rotX", "Rot X", 0],
                                        ["rotY", "Rot Y", 0]
                                      ].map(([key, label, fallback]) => (
                                        <label key={key} className="field-label !text-[9px]">{label}
                                          <DeferredNumberInput
                                            className="field !mt-0.5 h-7 !px-1.5"
                                            disabled={locked3d}
                                            value={finiteNumber(t[key], fallback)}
                                            onCommit={nextValue => {
                                              if (Number.isFinite(nextValue)) {
                                                editSpatial(selectedInstance.name, { [key]: nextValue });
                                              }
                                            }}
                                          />
                                        </label>
                                      ))}
                                    </div>
                                    <p className="text-[9px] text-[#9bb3a7]">
                                      .gm_cache/room_3d에 저장되어 .yy 원본을 보존합니다. 런타임에서 z 변수를 쓰려면 Creation Code에 z 값을 반영하세요.
                                    </p>
                                  </div>
                                );
                              })()}
                              {!isSpatial(selectedInstance) && selectedInstance.objectId?.name && (
                                <div className="mt-2 space-y-1.5 rounded border border-[#3B4A42] bg-[#1F2723] p-2">
                                  <div className="text-[10px] font-bold text-[#9de6bb]">3D 오브젝트로 전환</div>
                                  <p className="text-[9px] leading-snug text-[#B7C7BE]">
                                    <code>{selectedInstance.objectId.name}</code>에 <code>obj_gma_3d_prop</code> 템플릿을 적용하면 실제 게임에 3D 모델·3축 회전·스케일이 반영됩니다.
                                  </p>
                                  <button
                                    type="button"
                                    disabled={convertingObject3d || selectedInstance.frozen || selectedLayer?.hierarchyFrozen}
                                    onClick={() => void convertObjectTo3dFromRoom(selectedInstance.objectId.name)}
                                    className="primary-button !h-7 !min-h-7 w-full justify-center text-[10px]"
                                  >
                                    {convertingObject3d ? "전환 중..." : "3D 오브젝트로 전환"}
                                  </button>
                                </div>
                              )}
                              {!isSpatial(selectedInstance) && selectedInstance.objectId?.name && (
                                <ObjectModelMappingInspector
                                  objectName={selectedInstance.objectId.name}
                                  mapping={objectMappings3d[selectedInstance.objectId.name]}
                                  models={models3d}
                                  onSave={saveObjectMapping3d}
                                  disabled={selectedInstance.frozen || selectedLayer?.hierarchyFrozen}
                                />
                              )}
                              {selectedInstance.objectId?.name && selectedInstance.objectId.name !== PROP && selectedInstance.objectId.name !== CAMERA && (
                                <RoomInstanceVariablesPanel
                                  instance={selectedInstance}
                                  disabled={selectedInstance.frozen || selectedLayer?.hierarchyFrozen}
                                  onChangeProperties={(properties) => updateSelectedInstance({ properties })}
                                />
                              )}
                              <div className="mt-1.5 flex gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => openInstanceCreationCode(selectedInstance.name)}
                                  className="secondary-button inline-flex !h-7 !min-h-7 flex-1 items-center justify-center gap-1 whitespace-nowrap !px-2 !text-[10px]"
                                >
                                  Creation Code 편집
                                  {instanceCreationCodeExists[selectedInstance.name] && (
                                    <span className="ml-auto rounded-full bg-[#4B7C5A] px-1.5 py-0.5 text-[8px] text-white">●</span>
                                  )}
                                </button>
                                <button
                                  type="button"
                                  title="인스턴스 삭제"
                                  onClick={deleteSelectedInstances}
                                  className="danger-button inline-flex !h-7 !min-h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap !px-2 !text-[10px]"
                                >
                                  <Trash2 size={11} /> 삭제
                                </button>
                              </div>
                            </section>
                          ) : selectedLayer?.resourceType === "GMRPathLayer" ? (
                            <PathFields key={selectedLayer[layerKey]} layer={selectedLayer} items={pathItems}
                              path={resources.get("paths", selectedLayer.pathId?.name)}
                              update={patch => updateLayer(selectedLayer.name, patch)}/>
                          ) : selectedLayer?.resourceType === "GMRBackgroundLayer" ? (
                            <section>
                              <header className="mb-1 flex h-7 items-center border-b border-[#454545] pb-1 text-[10px] font-bold text-[#EFEFEF]">
                                배경 레이어
                              </header>
                              <div className="grid grid-cols-2 gap-[6px]">
                                <label className="field-label !text-[9px]">배경색
                                  <input type="color" className="field !mt-0.5 h-7 w-full" value={abgrToHex(selectedLayer.colour ?? 4278190080)}
                                    onChange={(event) => {
                                      const abgr = cssToAbgr(event.target.value);
                                      if (abgr !== null) updateLayer(selectedLayer.name, { colour: abgr });
                                    }} />
                                </label>
                                <label className="field-label !text-[9px]">배경 스프라이트
                                  <select className="field !mt-0.5 h-7 min-w-0" value={selectedLayer.spriteId?.name || ""}
                                    onChange={(event) => updateLayer(selectedLayer.name, {
                                      spriteId: event.target.value
                                        ? { name: event.target.value, path: `sprites/${event.target.value}/${event.target.value}.yy` }
                                        : null
                                    })}>
                                    <option value="">없음</option>
                                    {spriteItems.map((sprite) => <option key={sprite.name} value={sprite.name}>{sprite.name}</option>)}
                                  </select>
                                </label>
                              </div>
                              <div className="mt-1.5 grid grid-cols-3 gap-1 text-[9px] text-[#DCDCDC]">
                                {["htiled", "vtiled", "stretch"].map((key) => (
                                  <label key={key} className="flex items-center gap-1 whitespace-nowrap">
                                    <input type="checkbox" checked={selectedLayer[key] === true}
                                      onChange={(event) => updateLayer(selectedLayer.name, { [key]: event.target.checked })} />
                                    {key === "htiled" ? "H Tile" : key === "vtiled" ? "V Tile" : "Stretch"}
                                  </label>
                                ))}
                              </div>
                            </section>
                          ) : null}
                        </aside>
                      </>
                    )}
                    </div>
                  </aside>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="grid h-full place-items-center text-[12px] text-[#777]">
              {floating ? loadError || "룸을 불러오는 중…" : "왼쪽에서 룸을 선택하거나 새 룸을 생성하세요."}
            </div>
          )}
        </section>
      </Explorer>

      {layerMenuOpen && draft && (
        <aside
          ref={layerMenuPopoverRef}
          className="fixed z-[10020] w-[220px] rounded-[5px] border border-[#555] bg-[#292929] p-1.5 shadow-2xl"
          style={{ top: layerMenuPosition.top, left: layerMenuPosition.left }}
        >
          {[
            { type: "GMRInstanceLayer", icon: "I", title: "인스턴스 레이어", description: "오브젝트 배치" },
            { type: "3D", icon: "3D", title: "3D Layer", description: "3D 모델 및 카메라 배치" },
            { type: "GMRBackgroundLayer", icon: "B", title: "배경 레이어", description: "단색/배경 스프라이트" },
            { type: "GMRTileLayer", icon: "T", title: "타일 레이어", description: "타일셋 맵" },
            { type: "GMRAssetLayer", icon: "A", title: "에셋 레이어", description: "스프라이트/시퀀스" },
            { type: "GMRPathLayer", icon: "P", title: "패스 레이어", description: "패스 연결" },
            { type: "GMREffectLayer", icon: "E", title: "이펙트 레이어", description: "필터/이펙트" }
          ].map((item) => (
            <button
              key={item.type}
              type="button"
              onClick={() => addLayer(item.type)}
              className="flex h-9 w-full items-center gap-2 rounded-[3px] px-2 text-left hover:bg-[#3A3A3A]"
            >
              <span className="grid h-6 w-6 shrink-0 place-items-center rounded-[2px] border border-[#555] bg-[#303030] text-[9px] font-bold text-[#AFAFAF]">{item.icon}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[10px] font-semibold text-[#E5E5E5]">{item.title}</span>
                <span className="block truncate text-[8px] text-[#999]">{item.description}</span>
              </span>
            </button>
          ))}
        </aside>
      )}

      {roomSettingsOpen && draft && (
        <aside
          ref={roomSettingsPopoverRef}
          className="fixed z-[10020] w-[260px] rounded-[5px] border border-[#555] bg-[#292929] p-3 shadow-2xl"
          style={{ top: roomSettingsPosition.top, left: roomSettingsPosition.left }}
        >
          <h3 className="mb-3 text-[11px] font-bold text-[#EFEFEF]">룸 속성</h3>
          <div className="grid grid-cols-2 gap-2">
            <label className="field-label">Width
              <DeferredNumberInput min={1} max={65535} integer className="field mt-1 h-8" value={draft.roomSettings.Width}
                onCommit={Width => updateRoomSettings({ Width })}/>
            </label>
            <label className="field-label">Height
              <DeferredNumberInput min={1} max={65535} integer className="field mt-1 h-8" value={draft.roomSettings.Height}
                onCommit={Height => updateRoomSettings({ Height })}/>
            </label>
          </div>
          <label className="mt-3 flex items-center gap-2 text-[11px] text-[#DCDCDC]">
            <input type="checkbox" checked={draft.roomSettings.persistent === true}
              onChange={(event) => updateRoomSettings({ persistent: event.target.checked })} /> Persistent
          </label>
          <button type="button"
            onClick={() => openRoomCreationCode()}
            className="secondary-button mt-3 h-8 w-full !px-2">
            룸 Creation Code 편집
            {roomCreationCodeExists && (
              <span className="ml-auto rounded-full bg-[#4B7C5A] px-1.5 py-0.5 text-[8px] text-white">●</span>
            )}
          </button>
        </aside>
      )}

      {creationCodeModal && (
        <div className="fixed inset-0 z-[10050] flex items-center justify-center bg-black/70 p-6" data-code-editor>
          <section className="flex h-[min(620px,82vh)] w-[min(760px,92vw)] flex-col overflow-hidden rounded-[6px] border border-[#555] bg-[#292929] shadow-2xl">
            <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[#171717] px-4">
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-bold text-[#EFEFEF]">
                  {creationCodeModal.kind === "room" ? "룸 Creation Code" : "인스턴스 Creation Code"}
                </div>
                <div className="truncate text-[9px] text-[#999]">
                  {creationCodeModal.kind === "room" ? creationCodeModal.name : `${creationCodeModal.roomName} / ${creationCodeModal.name}`}
                </div>
              </div>
              {creationCodeModal.exists && (
                <span className="rounded-full border border-[#4B7C5A] bg-[#2E4936] px-2 py-0.5 text-[9px] text-[#A9D5B5]">파일 있음</span>
              )}
              {!floating && <OpenFloatingButton codeOnly
                disabled={creationCodeModal.loading || creationCodeModal.saving}
                onClick={async () => {
                  const modal = creationCodeModal;
                  if (modal.code !== (modal.originalCode ?? "")) {
                    const ok = await flushCreationCode();
                    if (!ok) return;
                  }
                  openFloatingCodeWindow(
                    modal.kind === "room"
                      ? { kind: "room-creation", roomName: modal.name, roomKind: "room" }
                      : { kind: "room-creation", roomName: modal.roomName, roomKind: "instance", instanceName: modal.name }
                  );
                  creationCodeRequestRef.current += 1;
                  setCreationCodeModal(null);
                }}
                title="Creation Code를 플로팅 창으로 띄우기"/>}
              <button type="button" onClick={closeCreationCodeModal} className="secondary-button !h-8 !min-h-8 shrink-0 whitespace-nowrap !px-3">닫기</button>
            </header>
            <div className="min-h-0 flex-1">
              {creationCodeModal.loading ? (
                <div className="grid h-full place-items-center text-[11px] text-[#999]">불러오는 중...</div>
              ) : (
                <GmGmlEditor
                  value={creationCodeModal.code}
                  fileName={creationCodeModal.kind === "room"
                    ? "RoomCreationCode.gml"
                    : `InstanceCreationCode_${creationCodeModal.name}.gml`}
                  relativePath={creationPath}
                  onChange={(code) => setCreationCodeModal((current) => current ? { ...current, code } : current)}
                  onSave={saveCreationCode}
                />
              )}
            </div>
            <footer className="flex h-14 shrink-0 items-center justify-end gap-2 border-t border-[#171717] px-4">
              <button type="button" onClick={closeCreationCodeModal} className="secondary-button !h-9 !min-h-9 !px-4">닫기 (Esc)</button>
              {(() => {
                const creationCodeDirty = creationCodeModal.code !== (creationCodeModal.originalCode ?? "");
                return (
                  <button
                    type="button"
                    onClick={saveCreationCode}
                    disabled={creationCodeModal.loading || creationCodeModal.saving || !creationCodeDirty}
                    className="primary-button !h-9 !min-h-9 !px-4"
                  >
                    {creationCodeModal.saving ? "저장 중..." : creationCodeDirty ? "저장 (Ctrl+S)" : "저장됨"}
                  </button>
                );
              })()}
            </footer>
          </section>
        </div>
      )}

      {notice && (
        <div className="fixed bottom-4 left-1/2 z-[10030] -translate-x-1/2 rounded-[4px] border border-[#555] bg-[#2A2A2A] px-4 py-2 text-[11px] text-[#EFEFEF] shadow-xl">{notice}</div>
      )}

      {createOpen && (
        <div className="fixed inset-0 z-[10040] flex items-center justify-center bg-black/65 p-4">
          <form onSubmit={createRoom} className="w-[440px] max-w-full rounded-[6px] border border-[#555] bg-[#292929] shadow-2xl">
            <header className="flex h-12 items-center border-b border-[#171717] px-4 text-[14px] font-bold text-[#EFEFEF]">새 룸</header>
            <div className="p-4">
              <div className="mb-3 text-[11px] text-[#AFAFAF]">생성 위치 <strong className="text-[#DCDCDC]">{createFolderPath || "(루트)"}</strong></div>
              <label className="field-label">룸 이름
                <input data-explorer-focus className="field mt-1.5 h-9" value={createName} onChange={(event) => setCreateName(event.target.value)} autoFocus />
              </label>
              {createName && resourceNameError(createName, items, "룸") && <div className="mt-1 text-[10px] text-[#FF9C9C]">{resourceNameError(createName, items, "룸")}</div>}
            </div>
            <footer className="flex h-14 items-center justify-end gap-2 border-t border-[#171717] px-4">
              <button type="button" onClick={() => setCreateOpen(false)} disabled={creating} className="secondary-button !min-h-9 !px-4">취소</button>
              <button type="submit" disabled={creating || !createName || Boolean(resourceNameError(createName, items, "룸"))} className="primary-button !min-h-9 !px-4">생성</button>
            </footer>
          </form>
        </div>
      )}
    </div>
  );
}
