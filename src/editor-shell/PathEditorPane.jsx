import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DeferredInput } from "../components/DeferredInput";
import { useTabEffect } from "../utils/tabActivity";
import { usePaneKeys } from "./usePaneKeys";
import { usePaneSize } from "./usePaneSize";
import { usePaneDocument, usePaneNotice } from "./usePaneDocument";
import { readMetadata, writeMetadata } from "../utils/workspace";
import { buildSmoothPolyline } from "../utils/pathPolyline";
import {
  ArrowDown,
  ArrowUp,
  Crosshair,
  Grid3X3,
  Magnet,
  Plus,
  Trash2,
} from "lucide-react";
import PanelResizeHandle from "../components/PanelResizeHandle";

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

export default function PathEditorPane(props) {
  const { resourceName: selectedName, isActive: active, hostMode } = props;
  const { notice, showNotice } = usePaneNotice(props);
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
  const [rightPanelWidth, setRightPanelWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_paths_right_panel_width"));
      return Number.isFinite(saved) ? Math.min(560, Math.max(280, saved)) : 340;
    } catch {
      return 340;
    }
  });
  const canvasRef = useRef(null);
  const panRef = useRef(null);
  const pointListRef = useRef(null);
  const pointHandleDragRef = useRef(null);
  const pointUidCounterRef = useRef(0);
  const pointDragTimerRef = useRef(null);
  const pointHandleWindowMoveRef = useRef(null);
  const pointHandleWindowUpRef = useRef(null);
  const pointHandleWindowCancelRef = useRef(null);
  const pointHandleWindowBlurRef = useRef(null);
  const altPressedRef = useRef(false);
  const lastCanvasMouseRef = useRef(null);

  const spacePressedRef = useRef(false);

  const { node, setNode, size: canvasSize } = usePaneSize(active);
  const setCanvasRef = useCallback(canvas => {
    canvasRef.current = canvas;
    setNode(canvas);
  }, [setNode]);
  const fitPending = useRef(true);
  const { draft, draftRef, setDraft, autoSaveStatus, saveNow, loading: detailLoading, error } =
    usePaneDocument({ ...props, showNotice }, "paths", draftSignature, async (data, signal) => {
      const saved = await readMetadata("path_grid", selectedName);
      if (signal.aborted) return;
      setSelectedPoint(-1);
      fitPending.current = true;
      const nextDraft = {
        kind: Number(data.kind) === 1 ? 1 : 0,
        closed: data.closed === true,
        precision: Math.min(8, Math.max(1, Number(data.precision ?? 4))),
        points: (Array.isArray(data.points) ? data.points : []).map((point) => ({
          x: Number(point.x) || 0,
          y: Number(point.y) || 0,
          speed: Number(point.speed ?? 100),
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
      return nextDraft;
    });

  usePaneKeys(props, event => {
    if (event.key === "Alt") {
      event.preventDefault();
      altPressedRef.current = true;
      setAltPressed(true);
    }
    if (event.code === "Space" && !event.repeat) {
      event.preventDefault();
      spacePressedRef.current = true;
      setSpacePressed(true);
    }
    if (active && selectedPoint >= 0 && (event.key === "Delete" || event.key === "Backspace")) {
      if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
      event.preventDefault();
      deletePoint(selectedPoint);
    }
  }, event => {
    if (event.key === "Alt" || event.code === "AltLeft" || event.code === "AltRight") {
      altPressedRef.current = false;
      setAltPressed(false);
    }
    if (event.code === "Space") {
      spacePressedRef.current = false;
      setSpacePressed(false);
    }
  }, () => {
    altPressedRef.current = spacePressedRef.current = false;
    setAltPressed(false);
    setSpacePressed(false);
    setDragPoint(-1);
    panRef.current = lastCanvasMouseRef.current = null;
    setHoverGhost(null);
    setSegmentHover(null);
    cancelPointHandleDrag();
  });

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
    };
    window.addEventListener("pointerup", stopPointerInteraction);
    window.addEventListener("pointercancel", stopPointerInteraction);
    return () => {
      window.removeEventListener("pointerup", stopPointerInteraction);
      window.removeEventListener("pointercancel", stopPointerInteraction);
    };
  }, []);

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


  useLayoutEffect(() => {
    if (!active || !node || !canvasSize.width || !draft || !fitPending.current) return;
    fitPending.current = false;
    fitViewToPoints(draft.points);
  }, [active, node, canvasSize, draft, fitViewToPoints]);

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

  useLayoutEffect(() => {
    if (!node || !active) return;
    node.addEventListener("wheel", onCanvasWheel, { passive: false });
    return () => node.removeEventListener("wheel", onCanvasWheel);
  }, [node, active, onCanvasWheel]);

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

  return (
    <section tabIndex={-1} data-host={hostMode} className="resource-pane path-pane flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {notice && <div role="status" className="pane-notice">{notice}</div>}
      {error ? <div role="alert" className="m-auto text-xs text-red-300">{error}</div> : draft ? (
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
                      onClick={() => void saveNow()}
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
        ) : <p className="m-auto text-xs">불러오는 중…</p>}
    </section>
  );
}
