import { readMetadata, writeMetadata } from "../utils/workspace";
import { useAgentResource } from "../utils/agentChanges";
import { resourceItems } from "../utils/resourceItems";
import { hasEditingFocus } from "../utils/editorKeys";
import { DeferredInput } from "./DeferredInput";
import { useWorkspaceSave } from "../utils/useAutoSaveResource";
import { buildSmoothPolyline } from "../utils/pathPolyline";
import { useTabEffect } from "../utils/tabActivity";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Crosshair,
  Grid3X3,
  Magnet,
  Plus,
  RefreshCw,
  Route,
  Trash2,
  X
} from "lucide-react";
import ResourceExplorerTree, { resourceNameError } from "./ResourceExplorerTree";
import PanelResizeHandle from "./PanelResizeHandle";
import {
  createExplorerFolder,
  deleteExplorerFolder,
  explorerRequest,
  moveExplorerResource,
  readFolderContents
} from "./resourceExplorerApi";

const readPathFolderContents = (path) => readFolderContents("path", path);

function draftSignature(draft) {
  if (!draft) return "";
  return JSON.stringify({
    kind: draft.kind,
    closed: draft.closed,
    precision: draft.precision,
    points: draft.points.map((point) => ({
      x: point.x,
      y: point.y,
      speed: point.speed
    }))
  });
}

function nameError(name, items) {
  if (!name) return "패스 이름을 입력하세요.";
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) return "영문, 숫자, 언더스코어만 사용할 수 있으며 첫 글자는 문자 또는 언더스코어여야 합니다.";
  if (items.some((item) => item.name.toLocaleLowerCase() === name.toLocaleLowerCase())) return "이미 존재하는 패스 이름입니다.";
  return "";
}

function arrowTriangle(polyline, ratio) {
  if (polyline.length < 2) return null;
  const target = Math.min(polyline.length - 1, Math.max(1, Math.round((polyline.length - 1) * ratio)));
  const current = polyline[target];
  const previous = polyline[Math.max(0, target - 1)];
  const angle = Math.atan2(current.y - previous.y, current.x - previous.x);
  const size = 7;
  const tip = current;
  const left = {
    x: tip.x - Math.cos(angle) * size - Math.sin(angle) * size * 0.65,
    y: tip.y - Math.sin(angle) * size + Math.cos(angle) * size * 0.65
  };
  const right = {
    x: tip.x - Math.cos(angle) * size + Math.sin(angle) * size * 0.65,
    y: tip.y - Math.sin(angle) * size - Math.cos(angle) * size * 0.65
  };
  return `${tip.x},${tip.y} ${left.x},${left.y} ${right.x},${right.y}`;
}

function nearestPointOnSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return { x: ax, y: ay, distance: Math.hypot(px - ax, py - ay) };
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSquared));
  const x = ax + dx * t;
  const y = ay + dy * t;
  return { x, y, distance: Math.hypot(px - x, py - y) };
}

const renderItemIcon = () => <Route size={14} aria-hidden="true" className="shrink-0 text-[#BFC6DF]" />;
const renderItemMeta = (item) => (
  <span className="mr-2 shrink-0 text-[9px] text-[#8E8E8E]">
    포인트 {Number(item.pointsCount ?? 0)}개 · {Number(item.kind) === 1 ? "곡선" : "직선"}
  </span>
);

export default function PathsTab({ active }) {
  const [items, setItems] = useState([]);
  const [folders, setFolders] = useState([]);
  const [selectedName, setSelectedName] = useState("");
  const [detail, setDetail] = useState(null);
  const [draft, setDraft] = useState(null);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createFolderPath, setCreateFolderPath] = useState("");
  const [creating, setCreating] = useState(false);
  const [autoSaveStatus, setAutoSaveStatus] = useState("saved");
  const [selectedPoint, setSelectedPoint] = useState(-1);
  const [dragPoint, setDragPoint] = useState(-1);
  const [pointHandleDragging, setPointHandleDragging] = useState(-1);
  const [pointDragAnimation, setPointDragAnimation] = useState(null);
  const [spacePressed, setSpacePressed] = useState(false);
  const [altPressed, setAltPressed] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [gridSize, setGridSize] = useState(16);
  function updateGridSize(size) {
    setGridSize(size);
    writeMetadata("path_grid", selectedName, size);
  }
  const [hoverGhost, setHoverGhost] = useState(null);
  const [segmentHover, setSegmentHover] = useState(null);
  const [view, setView] = useState({ x: 0, y: 0, zoom: 1 });
  const [canvasSize, setCanvasSize] = useState({ width: 800, height: 600 });
  const [explorerWidth, setExplorerWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_path_explorer_width"));
      return Number.isFinite(saved) ? Math.min(480, Math.max(180, saved)) : 260;
    } catch {
      return 260;
    }
  });
  const [rightPanelWidth, setRightPanelWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_paths_right_panel_width"));
      return Number.isFinite(saved) ? Math.min(560, Math.max(280, saved)) : 340;
    } catch {
      return 340;
    }
  });
  const explorerRef = useRef(null);

  const noticeTimer = useRef(null);
  const canvasRef = useRef(null);
  const detailRequestRef = useRef(0);
  const lastSavedSnapshotRef = useRef(new Map());
  const selectedNameRef = useRef("");
  const draftRef = useRef(null);
  const debounceTimerRef = useRef(null);
  const savingNamesRef = useRef(new Set());
  const activeSavePromisesRef = useRef(new Map());
  const deletingNamesRef = useRef(new Set());
  const panRef = useRef(null);
  const pointListRef = useRef(null);
  const pointHandleDragRef = useRef(null);
  const pointUidCounterRef = useRef(0);
  const pointDragTimerRef = useRef(null);
  const pointHandleWindowMoveRef = useRef(null);
  const pointHandleWindowUpRef = useRef(null);
  const pointHandleWindowCancelRef = useRef(null);
  const pointHandleWindowBlurRef = useRef(null);
  const canvasObserverRef = useRef(null);
  const wheelCleanupRef = useRef(null);
  const altPressedRef = useRef(false);
  const lastCanvasMouseRef = useRef(null);

  const showNotice = useCallback((message) => {
    window.clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 3000);
  }, []);

  const listVersion = useRef(0);
  const reload = useCallback(async (options = {}) => {
    const version = ++listVersion.current;
    if (!options.silent) setLoading(true);
    setLoadError("");
    try {
      const data = await explorerRequest("/local/paths");
      if (version !== listVersion.current) return;
      const nextItems = resourceItems(data.items);
      setItems(nextItems);
      setFolders(Array.isArray(data.folders) ? data.folders : []);
      setSelectedName((current) => nextItems.some((item) => item.name === current) ? current : "");
    } catch (error) {
      if (version !== listVersion.current) return;
      setLoadError(error instanceof Error ? error.message : "패스 목록을 불러오지 못했습니다.");
    } finally {
      if (version === listVersion.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) void reload();
  }, [active, reload]);

  const agentRevision = useAgentResource("paths", selectedName, reload,
    () => autoSaveStatus !== "saved", showNotice);

  useEffect(() => {
    if (!selectedName) {
      detailRequestRef.current++;
      setDetailLoading(false);
      window.clearTimeout(debounceTimerRef.current);
      selectedNameRef.current = "";
      draftRef.current = null;
      setDetail(null);
      setDraft(null);
      setSelectedPoint(-1);
      setAutoSaveStatus("saved");
      return;
    }

    selectedNameRef.current = selectedName;
    window.clearTimeout(debounceTimerRef.current);
    setAutoSaveStatus("saved");
    setSelectedPoint(-1);
    draftRef.current = null;
    setDraft(null);
    const request = ++detailRequestRef.current;
    setDetailLoading(true);
    fetch(`/local/paths/${encodeURIComponent(selectedName)}?v=${Date.now()}`, { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "패스 정보를 불러오지 못했습니다.");
        const saved = await readMetadata("path_grid", selectedName);
        if (request !== detailRequestRef.current) return;
        const nextDraft = {
          kind: Number(data.kind) === 1 ? 1 : 0,
          closed: data.closed === true,
          precision: Math.min(8, Math.max(1, Number(data.precision ?? 4))),
          points: (Array.isArray(data.points) ? data.points : []).map((point) => ({
            x: Number(point.x) || 0,
            y: Number(point.y) || 0,
            speed: Number(point.speed) || 100,
            uid: `path-point-${++pointUidCounterRef.current}`
          }))
        };
        const hSnap = Number(data.hsnap ?? data.hSnap);
        const vSnap = Number(data.vsnap ?? data.vSnap);
        const storedGrid = Number(saved);
        const loadedGridSize = [storedGrid, hSnap, vSnap].find((value) =>
          Number.isInteger(value) && value >= 4 && value <= 512
        ) || 16;
        setGridSize(loadedGridSize);
        const snapshot = draftSignature(nextDraft);
        lastSavedSnapshotRef.current.set(selectedName, snapshot);
        draftRef.current = nextDraft;
        setDetail(data);
        setDraft(nextDraft);
        setAutoSaveStatus("saved");
        window.requestAnimationFrame(() => {
          if (request !== detailRequestRef.current) return;
          if (nextDraft.points.length) fitViewToPoints(nextDraft.points);
          else setView({ x: canvasSize.width / 2, y: canvasSize.height / 2, zoom: 1 });
        });
      })
      .catch((error) => {
        if (request === detailRequestRef.current) {
          window.clearTimeout(debounceTimerRef.current);
          draftRef.current = null;
          setDetail(null);
          setDraft(null);
          showNotice(error instanceof Error ? error.message : "패스 정보를 불러오지 못했습니다.");
        }
      })
      .finally(() => {
        if (request === detailRequestRef.current) setDetailLoading(false);
      });
  }, [selectedName, showNotice, agentRevision]);

  useEffect(() => () => {
    detailRequestRef.current++;
    window.clearTimeout(noticeTimer.current);
    window.clearTimeout(debounceTimerRef.current);
    if (wheelCleanupRef.current) {
      wheelCleanupRef.current();
      wheelCleanupRef.current = null;
    }
    if (canvasObserverRef.current) {
      canvasObserverRef.current.disconnect();
      canvasObserverRef.current = null;
    }
  }, []);

  useTabEffect(() => {
    const onKeyDown = (event) => {
      if (hasEditingFocus(event)) return;
      if (event.key === "Alt" || event.altKey) {
        if (event.altKey && event.key !== "Alt") {
          event.preventDefault();
        } else if (event.key === "Alt") {
          event.preventDefault();
        }
        altPressedRef.current = true;
        setAltPressed(true);
      }
      if (event.code === "Space" && !event.repeat) {
        spacePressedRef.current = true;
        setSpacePressed(true);
      }
      if (active && (event.ctrlKey || event.metaKey) && event.key.toLocaleLowerCase() === "s") {
        event.preventDefault();
        window.clearTimeout(debounceTimerRef.current);
        const name = selectedNameRef.current;
        const snapshot = draftRef.current ? draftSignature(draftRef.current) : "";
        if (name && snapshot && snapshot !== lastSavedSnapshotRef.current.get(name)) {
          void savePathNow(name, snapshot);
        }
      }
      if (active && selectedPoint >= 0 && (event.key === "Delete" || event.key === "Backspace")) {
        if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
        event.preventDefault();
        deletePoint(selectedPoint);
      }
    };
    const onKeyUp = (event) => {
      if (event.key === "Alt" || event.code === "AltLeft" || event.code === "AltRight") {
        altPressedRef.current = false;
        setAltPressed(false);
      }
      if (event.code === "Space") {
        spacePressedRef.current = false;
        setSpacePressed(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [active, selectedPoint, gridSize]);

  const spacePressedRef = useRef(false);

  useTabEffect(() => {
    const stopPointerInteraction = (event) => {
      const pan = panRef.current;
      if (pan && (!event.pointerId || pan.pointerId === event.pointerId)) {
        panRef.current = null;
        if (event.type !== "blur") {
          const canvas = canvasRef.current;
          if (canvas && canvas.hasPointerCapture?.(pan.pointerId)) {
            canvas.releasePointerCapture(pan.pointerId);
          }
        }
      }
      setDragPoint(-1);
      if (event.type === "blur") {
        spacePressedRef.current = false;
        setSpacePressed(false);
        altPressedRef.current = false;
        setAltPressed(false);
        lastCanvasMouseRef.current = null;
      }
    };
    const onBlur = () => stopPointerInteraction({ type: "blur" });
    window.addEventListener("pointerup", stopPointerInteraction);
    window.addEventListener("pointercancel", stopPointerInteraction);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointerup", stopPointerInteraction);
      window.removeEventListener("pointercancel", stopPointerInteraction);
      window.removeEventListener("blur", onBlur);
      panRef.current = null;
    };
  }, []);

  const savePathNow = useCallback((name, snapshotOverride = null, keepalive = false) => {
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
    const payload = JSON.parse(snapshot);
    const promise = (async () => {
      try {
        const response = await fetch(`/local/paths/${encodeURIComponent(name)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          ...(keepalive ? { keepalive: true } : {})
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "패스를 저장하지 못했습니다.");
        lastSavedSnapshotRef.current.set(name, snapshot);
        if (selectedNameRef.current === name) {
          const currentSnapshot = draftRef.current ? draftSignature(draftRef.current) : "";
          if (currentSnapshot === snapshot) setAutoSaveStatus("saved");
          else {
            setAutoSaveStatus("dirty");
            window.clearTimeout(debounceTimerRef.current);
            debounceTimerRef.current = window.setTimeout(() => {
              const latestSnapshot = draftRef.current ? draftSignature(draftRef.current) : "";
              if (selectedNameRef.current === name && latestSnapshot && latestSnapshot !== lastSavedSnapshotRef.current.get(name)) {
                void savePathNow(name, latestSnapshot);
              }
            }, 700);
          }
          setDetail((current) => current ? { ...current, ...payload } : current);
          setItems((current) => current.map((item) =>
            item.name === name
              ? { ...item, kind: payload.kind, closed: payload.closed, precision: payload.precision, pointsCount: payload.points.length }
              : item
          ));
        }
        return true;
      } catch (error) {
        if (selectedNameRef.current === name) {
          setAutoSaveStatus("error");
          showNotice(error instanceof Error ? error.message : "패스를 저장하지 못했습니다.");
        }
        return false;
      } finally {
        savingNamesRef.current.delete(name);
        activeSavePromisesRef.current.delete(name);
      }
    })();
    activeSavePromisesRef.current.set(name, promise);
    return promise;
  }, [gridSize, showNotice]);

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
        void savePathNow(selectedName, latestSnapshot);
      }
    }, 700);
  }, [draft, gridSize, selectedName, active, savePathNow]);

  const flushCurrentPath = useCallback(() => {
    const name = selectedNameRef.current;
    const snapshot = draftRef.current ? draftSignature(draftRef.current) : "";
    if (!name || !snapshot || deletingNamesRef.current.has(name)) return;
    if (snapshot === lastSavedSnapshotRef.current.get(name)) return;
    window.clearTimeout(debounceTimerRef.current);
    const payload = JSON.parse(snapshot);
    void fetch(`/local/paths/${encodeURIComponent(name)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: true
    }).then((response) => {
      if (response.ok) lastSavedSnapshotRef.current.set(name, snapshot);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    if (!active) {
      window.clearTimeout(debounceTimerRef.current);
      flushCurrentPath();
    }
  }, [active, flushCurrentPath]);

  useEffect(() => {
    const onPageHide = () => flushCurrentPath();
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, [flushCurrentPath]);

  useEffect(() => () => {
    detailRequestRef.current++;
    flushCurrentPath();
  }, [flushCurrentPath]);

  useWorkspaceSave(async () => {
    const name = selectedNameRef.current;
    if (!name || !draftRef.current) return true;
    window.clearTimeout(debounceTimerRef.current);
    const writing = activeSavePromisesRef.current.get(name);
    if (writing && !await writing) return false;
    while (draftRef.current && name === selectedNameRef.current) {
      const snapshot = draftSignature(draftRef.current);
      if (lastSavedSnapshotRef.current.get(name) === snapshot) break;
      if (!await savePathNow(name, snapshot)) return false;
    }
    return name === selectedNameRef.current;
  }, draft ? autoSaveStatus : "idle");

  const switchToPath = useCallback(async (nextName) => {
    if (!nextName || nextName === selectedNameRef.current) return;
    const previousName = selectedNameRef.current;
    window.clearTimeout(debounceTimerRef.current);
    if (previousName) {
      const previousSnapshot = draftRef.current ? draftSignature(draftRef.current) : "";
      const savedSnapshot = lastSavedSnapshotRef.current.get(previousName) || "";
      if (previousSnapshot && previousSnapshot !== savedSnapshot && !deletingNamesRef.current.has(previousName)) {
        if (!await savePathNow(previousName, previousSnapshot)) return;
        window.clearTimeout(debounceTimerRef.current);
      }
    }
    selectedNameRef.current = nextName;
    setSelectedName(nextName);
  }, [gridSize, savePathNow]);

  const setDraftField = (field, value) => {
    setDraft((current) => {
      if (!current) return current;
      const next = { ...current, [field]: value };
      draftRef.current = next;
      return next;
    });
  };

  const setPoints = (points, nextSelected = selectedPoint) => {
    setDraft((current) => {
      if (!current) return current;
      const next = { ...current, points };
      draftRef.current = next;
      return next;
    });
    setSelectedPoint(nextSelected);
  };

  const snapValue = (value, altOverride = altPressedRef.current) =>
    snapEnabled && !altOverride
      ? Math.round(value / gridSize) * gridSize
      : Math.round(value);

  const screenToWorld = useCallback((clientX, clientY) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    const screenX = clientX - rect.left;
    const screenY = clientY - rect.top;
    return {
      x: (screenX - view.x) / view.zoom,
      y: (screenY - view.y) / view.zoom
    };
  }, [view]);

  const worldToScreen = useCallback((wx, wy) => ({
    x: wx * view.zoom + view.x,
    y: wy * view.zoom + view.y
  }), [view]);


  const fitViewToPoints = useCallback((points = draftRef.current?.points || []) => {
    if (!points.length) {
      setView({ x: canvasSize.width / 2, y: canvasSize.height / 2, zoom: 1 });
      return;
    }
    const xs = points.map((point) => point.x);
    const ys = points.map((point) => point.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const spanX = Math.max(64, maxX - minX);
    const spanY = Math.max(64, maxY - minY);
    const zoom = Math.min(
      8,
      Math.max(0.1, Math.min((canvasSize.width - 80) / spanX, (canvasSize.height - 80) / spanY))
    );
    const centerWorldX = (minX + maxX) / 2;
    const centerWorldY = (minY + maxY) / 2;
    setView({
      x: canvasSize.width / 2 - centerWorldX * zoom,
      y: canvasSize.height / 2 - centerWorldY * zoom,
      zoom
    });
  }, [canvasSize]);

  const resetView = () => setView({
    x: canvasSize.width / 2,
    y: canvasSize.height / 2,
    zoom: 1
  });

  const onCanvasPointerDown = (event) => {
    if (event.altKey) {
      altPressedRef.current = true;
      setAltPressed(true);
    }
    setHoverGhost(null);
    setSegmentHover(null);
    if (event.button === 1 || (event.button === 0 && spacePressedRef.current)) {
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
    if (event.button !== 0 || !draft) return;
    if (segmentHover) {
      event.preventDefault();
      event.stopPropagation();
      const prevIndex = segmentHover.insertIndex > 0
        ? (segmentHover.insertIndex === draft.points.length ? draft.points.length - 1 : segmentHover.insertIndex - 1)
        : draft.points.length - 1;
      const nextIndex = segmentHover.insertIndex < draft.points.length
        ? segmentHover.insertIndex
        : 0;
      const prevPoint = draft.points[prevIndex];
      const nextPoint = draft.points[nextIndex];
      const averageSpeed = prevPoint && nextPoint
        ? Math.round((Number(prevPoint.speed) + Number(nextPoint.speed)) / 2)
        : 100;
      const altFree = Boolean(event.altKey || altPressedRef.current);
      const effectiveSnap = snapEnabled && !altFree;
      const insertedX = effectiveSnap
        ? Math.round(segmentHover.projectedX / gridSize) * gridSize
        : Math.round(segmentHover.projectedX);
      const insertedY = effectiveSnap
        ? Math.round(segmentHover.projectedY / gridSize) * gridSize
        : Math.round(segmentHover.projectedY);
      const point = {
        x: insertedX,
        y: insertedY,
        speed: averageSpeed,
        uid: `path-point-${++pointUidCounterRef.current}`
      };
      const nextPoints = [...draft.points];
      nextPoints.splice(segmentHover.insertIndex, 0, point);
      setPoints(nextPoints, segmentHover.insertIndex);
      setDragPoint(segmentHover.insertIndex);
      canvasRef.current?.setPointerCapture?.(event.pointerId);
      setSegmentHover(null);
      return;
    }
    const world = screenToWorld(event.clientX, event.clientY);
    const altFree = Boolean(event.altKey || altPressedRef.current);
    const point = {
      x: snapValue(world.x, altFree),
      y: snapValue(world.y, altFree),
      speed: 100,
      uid: `path-point-${++pointUidCounterRef.current}`
    };
    const nextPoints = [...draft.points, point];
    setPoints(nextPoints, nextPoints.length - 1);
  };

  const onCanvasPointerMove = (event) => {
    const pan = panRef.current;
    if (pan && pan.pointerId === event.pointerId) {
      setHoverGhost(null);
      setSegmentHover(null);
      lastCanvasMouseRef.current = null;
      const dx = event.clientX - pan.startX;
      const dy = event.clientY - pan.startY;
      setView((current) => ({
        ...current,
        x: pan.viewX + dx,
        y: pan.viewY + dy
      }));
      return;
    }
    const world = screenToWorld(event.clientX, event.clientY);
    if (dragPoint >= 0 && draft) {
      const altFree = Boolean(event.altKey || altPressedRef.current);
      const points = draft.points.map((point, index) =>
        index === dragPoint
          ? { ...point, x: snapValue(world.x, altFree), y: snapValue(world.y, altFree) }
          : point
      );
      setPoints(points, dragPoint);
      setHoverGhost(null);
      setSegmentHover(null);
      lastCanvasMouseRef.current = null;
      return;
    }
    if (dragPoint < 0 && draft) {
      updateCanvasHover(
        event.clientX,
        event.clientY,
        Boolean(event.altKey || altPressedRef.current)
      );
    }
  };

  const onCanvasPointerUp = (event) => {
    const pan = panRef.current;
    if (pan && pan.pointerId === event.pointerId) {
      panRef.current = null;
      const canvas = canvasRef.current;
      if (canvas?.hasPointerCapture?.(event.pointerId)) {
        canvas.releasePointerCapture(event.pointerId);
      }
    }
    if (dragPoint >= 0) setDragPoint(-1);
    setHoverGhost(null);
    setSegmentHover(null);
    if (event.pointerType !== "touch") {
      lastCanvasMouseRef.current = { clientX: event.clientX, clientY: event.clientY };
      updateCanvasHover(
        event.clientX,
        event.clientY,
        Boolean(event.altKey || altPressedRef.current)
      );
    }
  };

  const onCanvasWheel = useCallback((event) => {
    event.preventDefault();
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const screenX = event.clientX - rect.left;
    const screenY = event.clientY - rect.top;
    const factor = event.deltaY > 0 ? 0.9 : 1.1;
    setView((current) => {
      const zoom = Math.min(8, Math.max(0.1, current.zoom * factor));
      const worldX = (screenX - current.x) / current.zoom;
      const worldY = (screenY - current.y) / current.zoom;
      return {
        zoom,
        x: screenX - worldX * zoom,
        y: screenY - worldY * zoom
      };
    });
  }, []);

  const setCanvasRef = useCallback((canvas) => {
    if (wheelCleanupRef.current) {
      wheelCleanupRef.current();
      wheelCleanupRef.current = null;
    }
    if (canvasObserverRef.current) {
      canvasObserverRef.current.disconnect();
      canvasObserverRef.current = null;
    }
    canvasRef.current = canvas;
    if (!active || !canvas) return;

    const updateCanvasSize = () => {
      const rect = canvas.getBoundingClientRect();
      setCanvasSize({
        width: Math.max(1, rect.width),
        height: Math.max(1, rect.height)
      });
    };
    updateCanvasSize();
    const observer = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(updateCanvasSize)
      : null;
    observer?.observe(canvas);
    canvasObserverRef.current = observer;
    canvas.addEventListener("wheel", onCanvasWheel, { passive: false });
    wheelCleanupRef.current = () => canvas.removeEventListener("wheel", onCanvasWheel);
  }, [active, onCanvasWheel]);

  const deletePoint = useCallback((index) => {
    setDraft((current) => {
      if (!current || index < 0 || index >= current.points.length) return current;
      const points = current.points.filter((_point, pointIndex) => pointIndex !== index);
      const next = { ...current, points };
      draftRef.current = next;
      setSelectedPoint(Math.min(index, points.length - 1));
      return next;
    });
  }, []);

  const movePoint = (index, offset) => {
    if (!draft) return;
    const target = index + offset;
    if (target < 0 || target >= draft.points.length) return;
    const points = [...draft.points];
    [points[index], points[target]] = [points[target], points[index]];
    setPoints(points, target);
  };

  const reorderPoint = (fromIndex, toIndex) => {
    if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return;
    setDraft((current) => {
      if (!current || toIndex >= current.points.length) return current;
      const points = [...current.points];
      const [point] = points.splice(fromIndex, 1);
      if (!point) return current;
      points.splice(toIndex, 0, point);
      const next = { ...current, points };
      draftRef.current = next;
      setSelectedPoint(toIndex);
      return next;
    });
  };

  const clearPointHandleWindowListeners = () => {
    if (pointHandleWindowMoveRef.current) {
      window.removeEventListener("pointermove", pointHandleWindowMoveRef.current);
      pointHandleWindowMoveRef.current = null;
    }
    if (pointHandleWindowUpRef.current) {
      window.removeEventListener("pointerup", pointHandleWindowUpRef.current);
      pointHandleWindowUpRef.current = null;
    }
    if (pointHandleWindowCancelRef.current) {
      window.removeEventListener("pointercancel", pointHandleWindowCancelRef.current);
      pointHandleWindowCancelRef.current = null;
    }
    if (pointHandleWindowBlurRef.current) {
      window.removeEventListener("blur", pointHandleWindowBlurRef.current);
      pointHandleWindowBlurRef.current = null;
    }
  };

  const cancelPointHandleDrag = () => {
    window.clearTimeout(pointDragTimerRef.current);
    pointDragTimerRef.current = null;
    clearPointHandleWindowListeners();
    const drag = pointHandleDragRef.current;
    if (drag?.captureElement?.hasPointerCapture?.(drag.pointerId)) {
      drag.captureElement.releasePointerCapture(drag.pointerId);
    }
    pointHandleDragRef.current = null;
    setPointHandleDragging(-1);
    setPointDragAnimation(null);
  };

  const startPointHandleDrag = (event, index) => {
    if (pointHandleDragRef.current?.isDropping) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const row = event.currentTarget.closest("[data-path-point-index]");
    const rect = row?.getBoundingClientRect();
    let rowStep = rect ? rect.height : 32;
    if (row) {
      const nextRow = row.nextElementSibling?.matches("[data-path-point-index]")
        ? row.nextElementSibling
        : null;
      if (nextRow) {
        const nextRect = nextRow.getBoundingClientRect();
        rowStep = Math.max(1, nextRect.top - rect.top);
      } else {
        const previousRow = row.previousElementSibling?.matches("[data-path-point-index]")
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
    pointHandleDragRef.current = drag;
    setPointHandleDragging(index);
    setPointDragAnimation(drag);
    setSelectedPoint(index);

    const handleWindowMove = (moveEvent) => movePointHandleDrag(moveEvent);
    const handleWindowUp = () => settlePointHandleDrag();
    const handleWindowCancel = () => cancelPointHandleDrag();
    const handleWindowBlur = () => cancelPointHandleDrag();
    pointHandleWindowMoveRef.current = handleWindowMove;
    pointHandleWindowUpRef.current = handleWindowUp;
    pointHandleWindowCancelRef.current = handleWindowCancel;
    pointHandleWindowBlurRef.current = handleWindowBlur;
    window.addEventListener("pointermove", handleWindowMove);
    window.addEventListener("pointerup", handleWindowUp);
    window.addEventListener("pointercancel", handleWindowCancel);
    window.addEventListener("blur", handleWindowBlur);
  };

  const movePointHandleDrag = (event) => {
    const drag = pointHandleDragRef.current;
    if (!drag || drag.isDropping || drag.pointerId !== event.pointerId) return;
    const deltaY = event.clientY - drag.startY;
    const pointCount = draftRef.current?.points?.length || 0;
    if (!pointCount) return;
    const overIndex = Math.min(
      pointCount - 1,
      Math.max(0, drag.fromIndex + Math.round(deltaY / drag.rowStep))
    );
    const nextDrag = { ...drag, deltaY, overIndex };
    pointHandleDragRef.current = nextDrag;
    setPointDragAnimation(nextDrag);
  };

  const settlePointHandleDrag = (event) => {
    const drag = pointHandleDragRef.current;
    if (!drag || drag.isDropping) return;
    if (drag.captureElement?.hasPointerCapture?.(drag.pointerId)) {
      drag.captureElement.releasePointerCapture(drag.pointerId);
    }
    clearPointHandleWindowListeners();
    const targetY = (drag.overIndex - drag.fromIndex) * drag.rowStep;
    const droppingDrag = { ...drag, deltaY: targetY, isDropping: true };
    pointHandleDragRef.current = droppingDrag;
    setPointDragAnimation(droppingDrag);

    window.clearTimeout(pointDragTimerRef.current);
    pointDragTimerRef.current = window.setTimeout(() => {
      if (drag.fromIndex !== drag.overIndex) {
        reorderPoint(drag.fromIndex, drag.overIndex);
      }
      pointHandleDragRef.current = null;
      pointDragTimerRef.current = null;
      setPointHandleDragging(-1);
      setPointDragAnimation(null);
    }, 150);
  };

  useTabEffect(() => () => {
    window.clearTimeout(pointDragTimerRef.current);
    pointDragTimerRef.current = null;
    clearPointHandleWindowListeners();
    pointHandleDragRef.current = null;
  }, []);

  const updatePointField = (index, field, value) => {
    if (!draft) return;
    const number = Number(value);
    if (!Number.isFinite(number)) return;
    const points = draft.points.map((point, pointIndex) =>
      pointIndex === index ? { ...point, [field]: number } : point
    );
    setPoints(points, index);
  };

  const addTablePoint = () => {
    if (!draft) return;
    const last = draft.points[draft.points.length - 1];
    const altFree = altPressedRef.current;
    const nextPoint = last
      ? { x: snapValue(last.x + gridSize, altFree), y: snapValue(last.y, altFree), speed: 100, uid: `path-point-${++pointUidCounterRef.current}` }
      : { x: 0, y: 0, speed: 100, uid: `path-point-${++pointUidCounterRef.current}` };
    setPoints([...draft.points, nextPoint], draft.points.length);
  };

  const createPath = async (event) => {
    event.preventDefault();
    const error = nameError(createName, items);
    if (creating || error) return;
    setCreating(true);
    try {
      const data = await explorerRequest("/local/paths", {
        name: createName,
        folderPath: createFolderPath
      });
      setCreateOpen(false);
      setCreateName("");
      setCreateFolderPath("");
      await reload({ silent: true });
      setSelectedName(data.path.name);
      explorerRef.current?.expandFolderPath(data.path.folderPath || "");
      showNotice(`"${data.path.name}" 패스를 생성했습니다.`);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "패스를 생성하지 못했습니다.");
    } finally {
      setCreating(false);
    }
  };

  const deletePath = async (item) => {
    window.clearTimeout(debounceTimerRef.current);
    deletingNamesRef.current.add(item.name);
    lastSavedSnapshotRef.current.delete(item.name);
    try {
      const response = await fetch(`/local/paths/${encodeURIComponent(item.name)}`, {
        method: "DELETE",
        cache: "no-store"
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "패스를 삭제하지 못했습니다.");
      if (selectedName === item.name) setSelectedName("");
      await reload({ silent: true });
      showNotice(`"${item.name}" 패스를 삭제했습니다.`);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "패스를 삭제하지 못했습니다.");
    } finally {
      deletingNamesRef.current.delete(item.name);
    }
  };

  const createFolder = async (name, parentPath) => {
    const folder = await createExplorerFolder(name, parentPath);
    await reload({ silent: true });
    showNotice(`"${folder.name}" 폴더를 생성했습니다.`);
    return folder;
  };

  const deleteFolder = async (path, deleteContents) => {
    await deleteExplorerFolder("path", path, deleteContents);
    await reload({ silent: true });
    showNotice(`"${path}" 폴더를 삭제했습니다.`);
  };

  const move = async (item, target) => {
    const result = await moveExplorerResource(item, target);
    if (result.moved) await reload({ silent: true });
    return result;
  };

  const changeExplorerWidth = (width) => {
    setExplorerWidth(width);
    try { localStorage.setItem("gm_path_explorer_width", String(width)); } catch {}
  };

  const changeRightPanelWidth = (width) => {
    setRightPanelWidth(width);
    try { localStorage.setItem("gm_paths_right_panel_width", String(width)); } catch {}
  };

  const polyline = useMemo(() => {
    if (!draft?.points?.length) return [];
    if (draft.kind === 1) return buildSmoothPolyline(draft.points, draft.closed, draft.precision);
    const points = draft.points.map((point) => ({ x: point.x, y: point.y }));
    if (draft.closed && points.length > 2) points.push({ ...points[0] });
    return points;
  }, [draft]);

  const smoothedScreenPoints = useMemo(
    () => polyline.map((point) => worldToScreen(point.x, point.y)),
    [polyline, worldToScreen]
  );

  const updateCanvasHover = useCallback((clientX, clientY, altOverride = altPressedRef.current) => {
    lastCanvasMouseRef.current = { clientX, clientY };
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect || !draft) {
      setHoverGhost(null);
      setSegmentHover(null);
      return;
    }

    const mouseX = clientX - rect.left;
    const mouseY = clientY - rect.top;
    const overExistingPoint = draft.points.some((point) => {
      const screen = worldToScreen(point.x, point.y);
      return Math.hypot(screen.x - mouseX, screen.y - mouseY) <= 9;
    });
    if (overExistingPoint) {
      setHoverGhost(null);
      setSegmentHover(null);
      return;
    }

    let bestHit = null;
    if (draft.kind === 1 && smoothedScreenPoints.length > 1) {
      const steps = 8 + draft.precision * 8;
      const segmentCount = draft.closed ? draft.points.length : draft.points.length - 1;
      for (let sampleIndex = 0; sampleIndex < smoothedScreenPoints.length - 1; sampleIndex += 1) {
        const a = smoothedScreenPoints[sampleIndex];
        const b = smoothedScreenPoints[sampleIndex + 1];
        const hit = nearestPointOnSegment(mouseX, mouseY, a.x, a.y, b.x, b.y);
        if (hit.distance <= 10 && (!bestHit || hit.distance < bestHit.distance)) {
          const controlIndex = Math.min(segmentCount - 1, Math.floor(sampleIndex / steps));
          const insertIndex = draft.closed && controlIndex === draft.points.length - 1
            ? draft.points.length
            : controlIndex + 1;
          bestHit = { ...hit, insertIndex, segmentIndex: controlIndex, kind: "curve" };
        }
      }
    } else if (draft.points.length > 1) {
      const segmentCount = draft.closed ? draft.points.length : draft.points.length - 1;
      for (let index = 0; index < segmentCount; index += 1) {
        const a = worldToScreen(draft.points[index].x, draft.points[index].y);
        const b = worldToScreen(draft.points[(index + 1) % draft.points.length].x, draft.points[(index + 1) % draft.points.length].y);
        const hit = nearestPointOnSegment(mouseX, mouseY, a.x, a.y, b.x, b.y);
        if (hit.distance <= 10 && (!bestHit || hit.distance < bestHit.distance)) {
          const insertIndex = draft.closed && index === draft.points.length - 1
            ? draft.points.length
            : index + 1;
          bestHit = { ...hit, insertIndex, segmentIndex: index, kind: "line" };
        }
      }
    }

    if (bestHit) {
      const projectedWorld = {
        x: (bestHit.x - view.x) / view.zoom,
        y: (bestHit.y - view.y) / view.zoom
      };
      const effectiveSnap = snapEnabled && !altOverride;
      setSegmentHover({
        ...bestHit,
        projectedX: projectedWorld.x,
        projectedY: projectedWorld.y,
        x: effectiveSnap ? Math.round(projectedWorld.x / gridSize) * gridSize : Math.round(projectedWorld.x),
        y: effectiveSnap ? Math.round(projectedWorld.y / gridSize) * gridSize : Math.round(projectedWorld.y)
      });
      setHoverGhost(null);
      return;
    }

    setSegmentHover(null);
    const world = screenToWorld(clientX, clientY);
    const effectiveSnap = snapEnabled && !altOverride;
    setHoverGhost({
      x: effectiveSnap ? Math.round(world.x / gridSize) * gridSize : Math.round(world.x),
      y: effectiveSnap ? Math.round(world.y / gridSize) * gridSize : Math.round(world.y)
    });
  }, [draft, gridSize, smoothedScreenPoints, snapEnabled, view, worldToScreen, screenToWorld]);

  useEffect(() => {
    const mouse = lastCanvasMouseRef.current;
    if (mouse && !panRef.current && dragPoint < 0) {
      updateCanvasHover(mouse.clientX, mouse.clientY, altPressed);
    }
  }, [altPressed, updateCanvasHover, dragPoint]);
  const arrowMid = smoothedScreenPoints.length >= 2
    ? arrowTriangle(smoothedScreenPoints, 0.5)
    : null;
  const arrowLate = smoothedScreenPoints.length >= 2
    ? arrowTriangle(smoothedScreenPoints, 0.75)
    : null;

  const gridLines = useMemo(() => {
    if (!showGrid) return { vertical: [], horizontal: [] };
    const minWorldX = (0 - view.x) / view.zoom;
    const maxWorldX = (canvasSize.width - view.x) / view.zoom;
    const minWorldY = (0 - view.y) / view.zoom;
    const maxWorldY = (canvasSize.height - view.y) / view.zoom;
    const vertical = [];
    const horizontal = [];
    for (let wx = Math.floor(minWorldX / gridSize) * gridSize; wx <= maxWorldX; wx += gridSize) {
      vertical.push(worldToScreen(wx, 0).x);
    }
    for (let wy = Math.floor(minWorldY / gridSize) * gridSize; wy <= maxWorldY; wy += gridSize) {
      horizontal.push(worldToScreen(0, wy).y);
    }
    return { vertical, horizontal };
  }, [canvasSize, gridSize, showGrid, view, worldToScreen]);

  const originScreen = worldToScreen(0, 0);
  const originVisible = originScreen.x >= -20 && originScreen.x <= canvasSize.width + 20
    && originScreen.y >= -20 && originScreen.y <= canvasSize.height + 20;
  const hoverGhostScreen = hoverGhost ? worldToScreen(hoverGhost.x, hoverGhost.y) : null;
  const segmentHoverScreen = segmentHover
    ? worldToScreen(
        segmentHover.projectedX ?? segmentHover.x,
        segmentHover.projectedY ?? segmentHover.y
      )
    : null;
  const segmentHighlightScreen = segmentHover && draft
    ? segmentHover.kind === "line"
      ? {
          kind: "line",
          start: worldToScreen(
            draft.points[segmentHover.segmentIndex]?.x || 0,
            draft.points[segmentHover.segmentIndex]?.y || 0
          ),
          end: worldToScreen(
            draft.points[(segmentHover.segmentIndex + 1) % draft.points.length]?.x || 0,
            draft.points[(segmentHover.segmentIndex + 1) % draft.points.length]?.y || 0
          )
        }
      : {
          kind: "curve",
          points: smoothedScreenPoints.slice(
            segmentHover.segmentIndex * (8 + draft.precision * 8),
            (segmentHover.segmentIndex + 1) * (8 + draft.precision * 8) + 1
          )
        }
    : null;

  const createError = nameError(createName, items);

  return (
    <div className="h-full min-h-0">
      <ResourceExplorerTree
        ref={explorerRef}
        storageKey="gm-path-expanded-folders"
        resourceType="path"
        resourceLabel="패스"
        createActionLabel="새 패스"
        items={items}
        folders={folders}
        selectedName={selectedName}
        renderItemIcon={renderItemIcon}
        renderItemMeta={renderItemMeta}
        onSelect={(item) => void switchToPath(item.name)}
        onOpenCreateModal={(folderPath) => {
          setCreateName("");
          setCreateFolderPath(folderPath);
          setCreateOpen(true);
        }}
        onDelete={deletePath}
        onCreateFolder={createFolder}
        onDeleteFolder={deleteFolder}
        onLoadFolderContents={readPathFolderContents}
        onMove={move}
        onNotice={showNotice}
        emptyMessage={loadError || "아직 패스가 없습니다. '+ 새 패스'로 만들어 주세요."}
        loading={loading}
        toolbar={<button type="button" onClick={() => reload()} className="secondary-button ml-auto !min-h-8 !px-2" title="새로고침"><RefreshCw size={14} /> 새로고침</button>}
        splitPanelWidth={explorerWidth}
        splitPanelDefaultWidth={260}
        splitPanelMinWidth={180}
        splitPanelMaxWidth={480}
        splitPanelReserveWidth={0}
        splitPanelLabel="패스 탐색기 너비 조절"
        onSplitPanelWidthChange={changeExplorerWidth}
      >
      <section className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {selectedName && draft ? (
          <>
            <header className="paths-toolbar shrink-0 border-b border-[#141414] bg-[#292929]">
              <div className="min-w-[140px] flex-[1_1_140px]">
                <div className="truncate text-[12px] font-bold text-[#EFEFEF]">{selectedName}</div>
                <div className="mt-0.5 truncate text-[9px] text-[#8E8E8E]">
                  {detailLoading ? "정보 불러오는 중..." : `${draft.points.length}개 포인트 · ${draft.kind === 1 ? "부드러운 곡선" : "직선"}${draft.closed ? " · 닫힘" : ""}`}
                </div>
              </div>
              <div className="paths-toolbar-controls">
                <button type="button" onClick={() => setShowGrid((value) => !value)}
                  className={`paths-toolbar-button secondary-button shrink-0 whitespace-nowrap px-2 ${showGrid ? "text-[#70D697]" : ""}`} title="그리드 표시">
                  <Grid3X3 size={12} /> 그리드
                </button>
                <button type="button" onClick={() => setSnapEnabled((value) => !value)}
                  className={`paths-toolbar-button secondary-button shrink-0 whitespace-nowrap px-2 ${snapEnabled && !altPressed ? "text-[#70D697]" : altPressed ? "text-[#F0C267]" : ""}`} title={altPressed ? "그리드 스냅 임시 해제 (Alt)" : "그리드 스냅"}>
                  <Magnet size={12} /> Snap{altPressed ? " (자유)" : ""}
                </button>
                <select
                  value={[8, 16, 32, 64, 128].includes(gridSize) ? gridSize : "custom"}
                  onChange={(event) => {
                    if (event.target.value !== "custom") updateGridSize(Number(event.target.value));
                  }}
                  className="shrink-0 flex-none text-[9px]"
                  style={{ width: "78px", minWidth: "78px", maxWidth: "78px", height: "30px", minHeight: "30px", boxSizing: "border-box", padding: "0 24px 0 8px", lineHeight: "30px" }}
                  title="그리드 크기 프리셋"
                >
                  {[8, 16, 32, 64, 128].map((size) => <option key={size} value={size}>{size}px</option>)}
                  {![8, 16, 32, 64, 128].includes(gridSize) && <option value="custom">{gridSize}px</option>}
                </select>
                <DeferredInput
                  numeric
                  min="4"
                  max="512"
                  step="1"
                  value={gridSize}
                  onCommit={(rawValue) => {
                    const value = Number(rawValue);
                    if (Number.isFinite(value)) updateGridSize(Math.min(512, Math.max(4, Math.round(value))));
                  }}
                  className="field shrink-0 flex-none text-right text-[9px]"
                  style={{ width: "60px", minWidth: "60px", maxWidth: "60px", flex: "0 0 60px", height: "30px", minHeight: "30px", padding: "0 8px", textAlign: "right", boxSizing: "border-box" }}
                  title="그리드 크기 직접 입력 (4~512px)"
                />
                <button type="button" onClick={() => fitViewToPoints(draft.points)}
                  className="paths-toolbar-button secondary-button shrink-0 whitespace-nowrap px-2" title="뷰 맞추기">
                  <Crosshair size={12} /> 맞추기
                </button>
                <button type="button" onClick={resetView}
                  className="paths-toolbar-button secondary-button shrink-0 whitespace-nowrap px-2" title="100% 리셋">
                  100%
                </button>
                {autoSaveStatus === "dirty" && <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-[2px] border border-[#A67C32] bg-[#4B4027] px-2 text-[9px] font-bold text-[#F1C66D]">수정됨</span>}
                {autoSaveStatus === "saving" && <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-[2px] border border-[#4B7188] bg-[#2A4352] px-2 text-[9px] font-bold text-[#87C8EA]">저장 중...</span>}
                {autoSaveStatus === "saved" && <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-[2px] border border-[#4B694F] bg-[#2E3B31] px-2 text-[9px] font-bold text-[#91C69B]">저장됨</span>}
                {autoSaveStatus === "error" && (
                  <>
                    <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-[2px] border border-[#8A5050] bg-[#4B3030] px-2 text-[9px] font-bold text-[#F0A8A8]">저장 실패</span>
                    <button type="button"
                      onClick={() => {
                        window.clearTimeout(debounceTimerRef.current);
                        const snapshot = draftRef.current ? draftSignature(draftRef.current) : "";
                        if (snapshot) void savePathNow(selectedNameRef.current, snapshot);
                      }}
                      className="paths-toolbar-button secondary-button shrink-0 whitespace-nowrap px-2 text-[9px]">재시도</button>
                  </>
                )}
              </div>
            </header>

            <div className="flex min-h-0 flex-1 overflow-hidden">
              <div
                className={`relative min-h-0 min-w-0 flex-1 overflow-hidden ${spacePressed ? "cursor-grabbing" : segmentHover ? "cursor-copy" : "cursor-crosshair"} bg-[#202020]`}
              >
                <svg
                  ref={setCanvasRef}
                  width="100%"
                  height="100%"
                  viewBox={`0 0 ${canvasSize.width} ${canvasSize.height}`}
                  className="block select-none"
                  style={{
                    backgroundColor: "#202020",
                    touchAction: "none",
                    userSelect: "none",
                    display: "block"
                  }}
                  onPointerDown={onCanvasPointerDown}
                  onPointerMove={onCanvasPointerMove}
                  onPointerUp={onCanvasPointerUp}
                  onPointerCancel={onCanvasPointerUp}
                  onPointerLeave={() => {
                    lastCanvasMouseRef.current = null;
                    setHoverGhost(null);
                    setSegmentHover(null);
                  }}
                  onContextMenu={(event) => event.preventDefault()}
                >
                  {showGrid && gridLines.vertical.map((x, index) => (
                    <line
                      key={`gx-${index}`}
                      x1={x}
                      y1={0}
                      x2={x}
                      y2={canvasSize.height}
                      stroke="rgba(150,150,150,.16)"
                      strokeWidth="1"
                      pointerEvents="none"
                    />
                  ))}
                  {showGrid && gridLines.horizontal.map((y, index) => (
                    <line
                      key={`gy-${index}`}
                      x1={0}
                      y1={y}
                      x2={canvasSize.width}
                      y2={y}
                      stroke="rgba(150,150,150,.16)"
                      strokeWidth="1"
                      pointerEvents="none"
                    />
                  ))}
                  {originScreen.y >= 0 && originScreen.y <= canvasSize.height && (
                    <line
                      x1={0}
                      y1={originScreen.y}
                      x2={canvasSize.width}
                      y2={originScreen.y}
                      stroke="rgba(239,68,68,.55)"
                      strokeWidth="1.5"
                      pointerEvents="none"
                    />
                  )}
                  {originScreen.x >= 0 && originScreen.x <= canvasSize.width && (
                    <line
                      x1={originScreen.x}
                      y1={0}
                      x2={originScreen.x}
                      y2={canvasSize.height}
                      stroke="rgba(34,197,94,.55)"
                      strokeWidth="1.5"
                      pointerEvents="none"
                    />
                  )}
                  {originVisible && (
                    <g pointerEvents="none">
                      <circle cx={originScreen.x} cy={originScreen.y} r="5" fill="#202020" stroke="#D8D8D8" strokeWidth="1" />
                      <line x1={originScreen.x - 8} y1={originScreen.y} x2={originScreen.x + 8} y2={originScreen.y} stroke="#D8D8D8" strokeWidth="1" />
                      <line x1={originScreen.x} y1={originScreen.y - 8} x2={originScreen.x} y2={originScreen.y + 8} stroke="#D8D8D8" strokeWidth="1" />
                      <text x={originScreen.x + 10} y={originScreen.y - 8} fill="#CFCFCF" fontSize="9" paintOrder="stroke" stroke="#202020" strokeWidth="3">0, 0</text>
                    </g>
                  )}
                  {segmentHighlightScreen?.kind === "line" && (
                    <line
                      x1={segmentHighlightScreen.start.x}
                      y1={segmentHighlightScreen.start.y}
                      x2={segmentHighlightScreen.end.x}
                      y2={segmentHighlightScreen.end.y}
                      stroke="#F0C267"
                      strokeWidth="4"
                      strokeOpacity="0.42"
                      pointerEvents="none"
                    />
                  )}
                  {segmentHighlightScreen?.kind === "curve" && segmentHighlightScreen.points.length > 1 && (
                    <polyline
                      points={segmentHighlightScreen.points.map((point) => `${point.x},${point.y}`).join(" ")}
                      fill="none"
                      stroke="#F0C267"
                      strokeWidth="4"
                      strokeOpacity="0.42"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      pointerEvents="none"
                    />
                  )}
                  {segmentHoverScreen && (
                    <g pointerEvents="none">
                      <circle cx={segmentHoverScreen.x} cy={segmentHoverScreen.y} r="8" fill="#F0C267" fillOpacity="0.22" stroke="#F7D58B" strokeWidth="1.5" strokeDasharray="3 3" />
                      <line x1={segmentHoverScreen.x - 4} y1={segmentHoverScreen.y} x2={segmentHoverScreen.x + 4} y2={segmentHoverScreen.y} stroke="#FFF1C2" strokeWidth="1.5" />
                      <line x1={segmentHoverScreen.x} y1={segmentHoverScreen.y - 4} x2={segmentHoverScreen.x} y2={segmentHoverScreen.y + 4} stroke="#FFF1C2" strokeWidth="1.5" />
                      <text
                        x={segmentHoverScreen.x + 11}
                        y={segmentHoverScreen.y - 9}
                        fill="#F7D58B"
                        fontSize="9"
                        paintOrder="stroke"
                        stroke="#202020"
                        strokeWidth="3"
                      >
                        ({segmentHover.x}, {segmentHover.y}){altPressed ? " (자유)" : ""}
                      </text>
                    </g>
                  )}
                  {hoverGhostScreen && !segmentHover && draft.points.length > 0 && (
                    <line
                      x1={worldToScreen(draft.points[draft.points.length - 1].x, draft.points[draft.points.length - 1].y).x}
                      y1={worldToScreen(draft.points[draft.points.length - 1].x, draft.points[draft.points.length - 1].y).y}
                      x2={hoverGhostScreen.x}
                      y2={hoverGhostScreen.y}
                      stroke="#AFC4D3"
                      strokeWidth="1"
                      strokeDasharray="5 5"
                      pointerEvents="none"
                    />
                  )}
                  {hoverGhostScreen && !segmentHover && draft.closed && draft.points.length > 0 && (
                    <line
                      x1={hoverGhostScreen.x}
                      y1={hoverGhostScreen.y}
                      x2={worldToScreen(draft.points[0].x, draft.points[0].y).x}
                      y2={worldToScreen(draft.points[0].x, draft.points[0].y).y}
                      stroke="#AFC4D3"
                      strokeWidth="1"
                      strokeDasharray="5 5"
                      pointerEvents="none"
                    />
                  )}
                  {hoverGhostScreen && !segmentHover && (
                    <g pointerEvents="none" opacity="0.8">
                      <circle cx={hoverGhostScreen.x} cy={hoverGhostScreen.y} r="6" fill="#8EB6D4" fillOpacity="0.28" stroke="#AFC4D3" strokeWidth="1" strokeDasharray="3 3" />
                      <text
                        x={hoverGhostScreen.x + 10}
                        y={hoverGhostScreen.y - 8}
                        fill="#C8D5DE"
                        fontSize="9"
                        paintOrder="stroke"
                        stroke="#202020"
                        strokeWidth="3"
                      >
                        ({hoverGhost.x}, {hoverGhost.y}){altPressed ? " (자유)" : ""}
                      </text>
                    </g>
                  )}
                  {smoothedScreenPoints.length > 1 && (
                    <polyline
                      points={smoothedScreenPoints.map((point) => `${point.x},${point.y}`).join(" ")}
                      fill="none"
                      stroke="#75B9F3"
                      strokeWidth="2"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      pointerEvents="none"
                    />
                  )}
                  {draft.closed && smoothedScreenPoints.length > 2 && draft.kind === 0 && (
                    <line
                      x1={smoothedScreenPoints[smoothedScreenPoints.length - 1].x}
                      y1={smoothedScreenPoints[smoothedScreenPoints.length - 1].y}
                      x2={smoothedScreenPoints[0].x}
                      y2={smoothedScreenPoints[0].y}
                      stroke="#75B9F3"
                      strokeWidth="2"
                      strokeDasharray="6 4"
                      pointerEvents="none"
                    />
                  )}
                  {arrowMid && <polygon points={arrowMid} fill="#9DCCF4" stroke="#1B4F78" strokeWidth="1" pointerEvents="none" />}
                  {arrowLate && smoothedScreenPoints.length > 12 && <polygon points={arrowLate} fill="#9DCCF4" stroke="#1B4F78" strokeWidth="1" pointerEvents="none" />}
                  {draft.points.map((point, index) => {
                    const screen = worldToScreen(point.x, point.y);
                    const selected = selectedPoint === index;
                    return (
                      <g
                        key={point.uid || `path-point-${index}`}
                        onPointerDown={(event) => {
                          event.stopPropagation();
                          event.preventDefault();
                          if (event.altKey) {
                            altPressedRef.current = true;
                            setAltPressed(true);
                          }
                          setSelectedPoint(index);
                          setDragPoint(index);
                          canvasRef.current?.setPointerCapture(event.pointerId);
                        }}
                        onContextMenu={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          deletePoint(index);
                        }}
                        className="cursor-move"
                      >
                        <circle
                          cx={screen.x}
                          cy={screen.y}
                          r={selected ? 8 : 6}
                          fill={index === 0 ? "#57C98A" : selected ? "#F0C267" : "#75B9F3"}
                          stroke={selected ? "#FFF4C2" : "#1E2630"}
                          strokeWidth={selected ? 3 : 2}
                        />
                        <circle cx={screen.x} cy={screen.y} r="13" fill="transparent" />
                        <text
                          x={screen.x + 10}
                          y={screen.y - 10}
                          fill="#E9E9E9"
                          stroke="#202020"
                          strokeWidth="3"
                          paintOrder="stroke"
                          fontSize="10"
                          fontWeight="700"
                          pointerEvents="none"
                        >
                          {index}
                        </text>
                      </g>
                    );
                  })}
                </svg>
                <div className="pointer-events-none absolute bottom-2 left-2 rounded-[3px] border border-[#444444] bg-[#252525]/90 px-2 py-1 text-[9px] text-[#AFAFAF]">
                  줌 {Math.round(view.zoom * 100)}% · 스페이스/휠 드래그
                </div>
              </div>

              <PanelResizeHandle
                width={rightPanelWidth}
                defaultWidth={340}
                minWidth={280}
                maxWidth={560}
                direction="right"
                label="패스 속성 및 포인트 패널 너비 조절"
                onWidthChange={changeRightPanelWidth}
                onResizeEnd={() => window.dispatchEvent(new CustomEvent("gm-path-editor-resize"))}
              />

              <aside
                className="flex min-h-0 flex-col overflow-hidden bg-[#272727]"
                style={{ width: `${rightPanelWidth}px`, minWidth: `${rightPanelWidth}px`, maxWidth: `${rightPanelWidth}px`, flex: `0 0 ${rightPanelWidth}px` }}
              >
                <div className="border-b border-[#141414] p-3">
                  <div className="mb-2 text-[10px] font-bold text-[#CFCFCF]">패스 속성</div>
                  <label className="field-label block">
                    연결 방식
                    <select
                      className="field mt-1 h-9 w-full text-[10px]"
                      value={draft.kind}
                      onChange={(event) => setDraftField("kind", Number(event.target.value))}
                    >
                      <option value={0}>직선 (0)</option>
                      <option value={1}>부드러운 곡선 (1)</option>
                    </select>
                  </label>
                  <label className="mt-2 flex items-center gap-2 text-[10px] text-[#BEBEBE]">
                    <input type="checkbox" checked={draft.closed}
                      onChange={(event) => setDraftField("closed", event.target.checked)} />
                    경로 닫기
                  </label>
                  <label className="field-label mt-3 block">
                    정밀도 <span className="text-[#777777]">({draft.precision})</span>
                    <input type="range" min="1" max="8" step="1"
                      disabled={draft.kind !== 1}
                      value={draft.precision}
                      onChange={(event) => setDraftField("precision", Number(event.target.value))}
                      className="mt-2 w-full disabled:opacity-40" />
                  </label>
                </div>

                <div className="flex h-10 shrink-0 items-center justify-between border-b border-[#141414] px-3">
                  <span className="text-[10px] font-bold text-[#CFCFCF]">포인트 ({draft.points.length})</span>
                  <button type="button" onClick={addTablePoint}
                    className="secondary-button h-7 min-h-7 px-2 text-[9px]">
                    <Plus size={11} className="mr-1" /> 포인트 추가
                  </button>
                </div>
                <div ref={pointListRef} className="min-h-0 flex-1 overflow-auto px-2 py-1" style={{ fontFamily: "inherit" }}>
                  <div
                    className="sticky top-0 z-10 grid h-8 items-center gap-1 bg-[#303030] px-1"
                    style={{ gridTemplateColumns: "20px 24px minmax(52px, 1fr) minmax(52px, 1fr) minmax(52px, 1fr) auto", fontFamily: "inherit" }}
                  >
                    <span />
                    <span className="text-center" style={{ fontSize: "11px", fontWeight: 500, color: "rgba(255, 255, 255, 0.55)" }}>#</span>
                    <span style={{ fontSize: "11px", fontWeight: 500, color: "rgba(255, 255, 255, 0.55)" }}>X</span>
                    <span style={{ fontSize: "11px", fontWeight: 500, color: "rgba(255, 255, 255, 0.55)" }}>Y</span>
                    <span style={{ fontSize: "11px", fontWeight: 500, color: "rgba(255, 255, 255, 0.55)" }}>Speed</span>
                    <span />
                  </div>
                  {draft.points.map((point, index) => (
                    (() => {
                      const drag = pointDragAnimation;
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
                            border: "1px solid rgba(240, 194, 103, 0.55)",
                            borderRadius: "3px",
                            background: "#3B3A32"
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
                      key={point.uid || `path-point-${index}`}
                      data-path-point-index={index}
                      onClick={() => setSelectedPoint(index)}
                      className={`grid min-h-8 items-center gap-1 px-1 py-1 ${selectedPoint === index ? "bg-[#344A3B]" : "hover:bg-[#303030]"}`}
                      style={{
                        gridTemplateColumns: "20px 24px minmax(52px, 1fr) minmax(52px, 1fr) minmax(52px, 1fr) auto",
                        fontFamily: "inherit",
                        transform,
                        transition,
                        willChange: drag ? "transform" : "auto",
                        ...rowStyle
                      }}
                    >
                      <div
                        role="button"
                        aria-label={`포인트 ${index} 순서 이동`}
                        title="드래그하여 순서 이동"
                        onPointerDown={(event) => startPointHandleDrag(event, index)}
                        onPointerMove={movePointHandleDrag}
                        onPointerUp={settlePointHandleDrag}
                        onPointerCancel={cancelPointHandleDrag}
                        onLostPointerCapture={() => {
                          if (!pointHandleDragRef.current?.isDropping) cancelPointHandleDrag();
                        }}
                        className={`path-grip grid h-7 w-[20px] touch-none place-items-center ${pointHandleDragging === index ? "cursor-grabbing" : "cursor-grab"}`}
                      >
                        <svg width="12" height="14" viewBox="0 0 12 14" fill="currentColor" aria-hidden="true">
                          <circle cx="3" cy="3" r="1.25" />
                          <circle cx="9" cy="3" r="1.25" />
                          <circle cx="3" cy="7" r="1.25" />
                          <circle cx="9" cy="7" r="1.25" />
                          <circle cx="3" cy="11" r="1.25" />
                          <circle cx="9" cy="11" r="1.25" />
                        </svg>
                      </div>
                      <div className="text-center text-[#BDBDBD]" style={{ fontSize: "12px", fontVariantNumeric: "tabular-nums" }}>{index}</div>
                      <DeferredInput numeric step="1" value={Math.round(point.x)}
                        onCommit={(rawValue) => updatePointField(index, "x", rawValue)}
                        className="path-point-number field h-7 text-right"
                        style={{ width: "100%", minWidth: 0, padding: "4px 6px", boxSizing: "border-box", fontFamily: "inherit", fontSize: "12px", fontVariantNumeric: "tabular-nums" }} />
                      <DeferredInput numeric step="1" value={Math.round(point.y)}
                        onCommit={(rawValue) => updatePointField(index, "y", rawValue)}
                        className="path-point-number field h-7 text-right"
                        style={{ width: "100%", minWidth: 0, padding: "4px 6px", boxSizing: "border-box", fontFamily: "inherit", fontSize: "12px", fontVariantNumeric: "tabular-nums" }} />
                      <DeferredInput numeric min="0" step="1" value={Math.round(point.speed)}
                        onCommit={(rawValue) => updatePointField(index, "speed", rawValue)}
                        className="path-point-number field h-7 text-right"
                        style={{ width: "100%", minWidth: 0, padding: "4px 6px", boxSizing: "border-box", fontFamily: "inherit", fontSize: "12px", fontVariantNumeric: "tabular-nums" }} />
                      <div className="flex justify-end gap-0.5">
                        <button type="button" title="위로 이동" disabled={index === 0}
                          onClick={(event) => { event.stopPropagation(); movePoint(index, -1); }}
                          className="grid h-5 w-5 place-items-center rounded-[2px] text-[#999999] hover:bg-[#454545] disabled:opacity-30">
                          <ArrowUp size={11} />
                        </button>
                        <button type="button" title="아래로 이동" disabled={index === draft.points.length - 1}
                          onClick={(event) => { event.stopPropagation(); movePoint(index, 1); }}
                          className="grid h-5 w-5 place-items-center rounded-[2px] text-[#999999] hover:bg-[#454545] disabled:opacity-30">
                          <ArrowDown size={11} />
                        </button>
                        <button type="button" title="삭제"
                          onClick={(event) => { event.stopPropagation(); deletePoint(index); }}
                          className="grid h-5 w-5 place-items-center rounded-[2px] text-[#999999] hover:bg-[#563232] hover:text-[#FF9C9C]">
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </div>
                      );
                    })()
                  ))}
                  {!draft.points.length && (
                    <p className="px-3 py-6 text-center text-[9px] text-[#777777]">
                      캔버스를 클릭하거나 포인트를 추가하세요.
                    </p>
                  )}
                </div>
              </aside>
            </div>
          </>
        ) : (
          <div className="grid min-w-0 flex-1 place-items-center text-xs text-[#9E9E9E]">
            왼쪽에서 패스를 선택하세요.
          </div>
        )}
      </section>
      </ResourceExplorerTree>

      {createOpen && (
        <div className="fixed inset-0 z-[10050] grid place-items-center bg-black/50 p-4" onPointerDown={() => setCreateOpen(false)}>
          <form onSubmit={createPath}
            onPointerDown={(event) => event.stopPropagation()}
            className="w-[360px] rounded-[4px] border border-[#4B4B4B] bg-[#292929] shadow-2xl">
            <div className="flex h-11 items-center border-b border-[#141414] px-3">
              <span className="text-[12px] font-bold text-[#E9E9E9]">새 패스</span>
              <button type="button" onClick={() => setCreateOpen(false)}
                className="ml-auto grid h-7 w-7 place-items-center rounded-[3px] text-[#999999] hover:bg-[#404040]">
                <X size={14} />
              </button>
            </div>
            <div className="p-4">
              <div className="mb-3 rounded-[3px] border border-[#454545] bg-[#232323] px-3 py-2 text-[10px] text-[#AFAFAF]">
                생성 위치 <strong className="text-[#DCDCDC]">{createFolderPath || "(루트)"}</strong>
              </div>
              <label className="block">
                <span className="field-label mb-1.5">패스 이름</span>
                <input className="field h-9" data-explorer-focus placeholder="path_"
                  value={createName} onChange={(event) => setCreateName(event.target.value)} />
                {createError && <div className="mt-1 text-[10px] text-[#FF9C9C]">{createError}</div>}
              </label>
            </div>
            <div className="flex justify-end gap-2 border-t border-[#141414] px-3 py-3">
              <button type="button" className="secondary-button h-8 px-3" onClick={() => setCreateOpen(false)}>취소</button>
              <button type="submit" className="primary-button h-8 px-3" disabled={creating || Boolean(createError)}>
                {creating ? "생성 중..." : "생성"}
              </button>
            </div>
          </form>
        </div>
      )}

      {notice && (
        <div role="status" className="fixed bottom-4 right-4 z-[10060] rounded-[3px] border border-[#36A364] bg-[#252525] px-3 py-2 text-[11px] text-[#DCDCDC] shadow-lg">
          {notice}
        </div>
      )}
    </div>
  );
}
