import { useAgentResource } from "../utils/agentChanges";
import { resourceItems } from "../utils/resourceItems";
import { hasEditingFocus } from "../utils/editorKeys";
import { DeferredInput } from "./DeferredInput";
import { useAutoSaveResource } from "../utils/useAutoSaveResource";
import { useTabEffect } from "../utils/tabActivity";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Eye,
  EyeOff,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Redo2,
  Trash2,
  Undo2
} from "lucide-react";
import ResourceExplorerTree, { resourceNameError } from "./ResourceExplorerTree";
import {
  createExplorerFolder,
  deleteExplorerFolder,
  explorerRequest,
  moveExplorerResource,
  readFolderContents
} from "./resourceExplorerApi";
import { abgrUint32ToHexRgb, hexRgbToAbgrUint32 } from "../utils/animCurveColor";

const FUNCTION_LABELS = ["Linear", "Smooth", "Bezier"];
const readAnimCurveFolderContents = (folderPath) =>
  readFolderContents("animcurve", folderPath);

function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, value));
}

function finiteNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function sortPoints(points) {
  return [...points]
    .map((point, index) => ({ point, index }))
    .sort((a, b) => finiteNumber(a.point.x) - finiteNumber(b.point.x) || a.index - b.index)
    .map(({ point }) => point);
}

function cloneDraft(draft) {
  return draft ? JSON.parse(JSON.stringify(draft)) : null;
}

function draftChanged(before, after) {
  return draftSignature(before) !== draftSignature(after);
}

function niceIntegerStep(minimumScreenSpacing, plotHeight, ySpan) {
  if (!Number.isFinite(plotHeight) || plotHeight <= 1 || !Number.isFinite(ySpan) || ySpan <= 0) return 1;
  const rawStep = (minimumScreenSpacing * ySpan) / plotHeight;
  if (!Number.isFinite(rawStep) || rawStep <= 1) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const normalized = rawStep / magnitude;
  const niceNormalized = normalized <= 1
    ? 1
    : normalized <= 2
      ? 2
      : normalized <= 5
        ? 5
        : 10;
  return Math.max(1, Math.round(niceNormalized * magnitude));
}

function initializeBezierHandles(points) {
  const ordered = sortPoints(Array.isArray(points) ? points : []);
  if (ordered.length < 2) return ordered;
  return ordered.map((point, index) => {
    const x = clamp(finiteNumber(point.x), 0, 1);
    const leftGap = index > 0 ? x - clamp(finiteNumber(ordered[index - 1].x), 0, 1) : 0;
    const rightGap = index < ordered.length - 1
      ? clamp(finiteNumber(ordered[index + 1].x), 0, 1) - x
      : 0;
    const leftOffset = clamp(leftGap > 0 ? leftGap * 0.25 : rightGap * 0.25, 0.05, 0.12);
    const rightOffset = clamp(rightGap > 0 ? rightGap * 0.25 : leftGap * 0.25, 0.05, 0.12);
    const th0 = finiteNumber(point.th0);
    const tv0 = finiteNumber(point.tv0);
    const th1 = finiteNumber(point.th1);
    const tv1 = finiteNumber(point.tv1);
    return {
      ...point,
      th0: index === 0 ? 0 : (th0 === 0 && tv0 === 0 ? -leftOffset : th0),
      tv0: index === 0 ? 0 : (th0 === 0 && tv0 === 0 ? 0 : tv0),
      th1: index === ordered.length - 1 ? 0 : (th1 === 0 && tv1 === 0 ? rightOffset : th1),
      tv1: index === ordered.length - 1 ? 0 : (th1 === 0 && tv1 === 0 ? 0 : tv1)
    };
  });
}

function linearValue(points, t) {
  if (!points.length) return 0;
  if (points.length === 1) return finiteNumber(points[0].y);
  if (t <= points[0].x) return finiteNumber(points[0].y);
  if (t >= points[points.length - 1].x) return finiteNumber(points[points.length - 1].y);
  for (let index = 0; index < points.length - 1; index += 1) {
    const left = points[index];
    const right = points[index + 1];
    if (t >= left.x && t <= right.x) {
      const span = right.x - left.x;
      if (span <= 0) return finiteNumber(left.y);
      const ratio = (t - left.x) / span;
      return finiteNumber(left.y) + (finiteNumber(right.y) - finiteNumber(left.y)) * ratio;
    }
  }
  return 0;
}

function catmullRomValue(points, t) {
  if (!points.length) return 0;
  if (points.length === 1) return finiteNumber(points[0].y);
  if (t <= points[0].x) return finiteNumber(points[0].y);
  if (t >= points[points.length - 1].x) return finiteNumber(points[points.length - 1].y);

  for (let index = 0; index < points.length - 1; index += 1) {
    const p1 = points[index];
    const p2 = points[index + 1];
    if (t < p1.x || t > p2.x) continue;
    const p0 = points[index - 1] || p1;
    const p3 = points[index + 2] || p2;
    const span = p2.x - p1.x;
    if (span <= 0) return finiteNumber(p1.y);
    const ratio = clamp((t - p1.x) / span, 0, 1);
    const ratio2 = ratio * ratio;
    const ratio3 = ratio2 * ratio;
    return 0.5 * (
      (2 * finiteNumber(p1.y)) +
      (-finiteNumber(p0.y) + finiteNumber(p2.y)) * ratio +
      (2 * finiteNumber(p0.y) - 5 * finiteNumber(p1.y) + 4 * finiteNumber(p2.y) - finiteNumber(p3.y)) * ratio2 +
      (-finiteNumber(p0.y) + 3 * finiteNumber(p1.y) - 3 * finiteNumber(p2.y) + finiteNumber(p3.y)) * ratio3
    );
  }
  return 0;
}

function cubicBezierValue(p0, c1, c2, p1, t) {
  const oneMinusT = 1 - t;
  return (
    oneMinusT * oneMinusT * oneMinusT * p0 +
    3 * oneMinusT * oneMinusT * t * c1 +
    3 * oneMinusT * t * t * c2 +
    t * t * t * p1
  );
}

function solveBezierX(p0, c1, c2, p1, x) {
  let low = 0;
  let high = 1;
  let t = 0.5;
  for (let iteration = 0; iteration < 18; iteration += 1) {
    const oneMinusT = 1 - t;
    const currentX =
      oneMinusT * oneMinusT * oneMinusT * p0 +
      3 * oneMinusT * oneMinusT * t * c1 +
      3 * oneMinusT * t * t * c2 +
      t * t * t * p1;
    if (Math.abs(currentX - x) < 0.0001) break;
    if (currentX < x) low = t;
    else high = t;
    t = (low + high) * 0.5;
  }
  return t;
}

function bezierValue(points, t) {
  if (!points.length) return 0;
  if (points.length === 1) return finiteNumber(points[0].y);
  if (t <= points[0].x) return finiteNumber(points[0].y);
  if (t >= points[points.length - 1].x) return finiteNumber(points[points.length - 1].y);

  for (let index = 0; index < points.length - 1; index += 1) {
    const left = points[index];
    const right = points[index + 1];
    if (t < left.x || t > right.x) continue;
    const p0x = finiteNumber(left.x);
    const p1x = finiteNumber(right.x);
    const c1x = p0x + finiteNumber(left.th1);
    const c2x = p1x + finiteNumber(right.th0);
    const bezierT = solveBezierX(p0x, c1x, c2x, p1x, t);
    const c1y = finiteNumber(left.y) + finiteNumber(left.tv1);
    const c2y = finiteNumber(right.y) + finiteNumber(right.tv0);
    return cubicBezierValue(finiteNumber(left.y), c1y, c2y, finiteNumber(right.y), bezierT);
  }
  return 0;
}

function curveValue(functionValue, points, t) {
  const ordered = sortPoints(points).map((point) => ({
    ...point,
    x: clamp(finiteNumber(point.x), 0, 1),
    y: finiteNumber(point.y)
  }));
  if (functionValue === 1) return catmullRomValue(ordered, t);
  if (functionValue === 2) return bezierValue(ordered, t);
  return linearValue(ordered, t);
}

function draftSignature(draft) {
  return JSON.stringify({
    function: Number(draft?.function ?? 0),
    channels: draft?.channels ?? []
  });
}

function nameError(name, items) {
  if (!name) return "커브 이름을 입력하세요.";
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) return "영문, 숫자, 언더스코어만 사용할 수 있으며 첫 글자는 문자 또는 언더스코어여야 합니다.";
  if (items.some((item) => item.name.toLocaleLowerCase() === name.toLocaleLowerCase())) return "이미 존재하는 커브 이름입니다.";
  return "";
}

function createPreset(name) {
  const countByName = {
    "Linear": 2,
    "Ease In": 6,
    "Ease Out": 6,
    "Ease In-Out": 7,
    "Sine Wave": 9,
    "Bounce": 9
  };
  const count = countByName[name] || 2;
  const points = [];
  for (let index = 0; index < count; index += 1) {
    const x = index / (count - 1);
    let y = x;
    if (name === "Ease In") y = x * x;
    if (name === "Ease Out") y = 1 - (1 - x) * (1 - x);
    if (name === "Ease In-Out") y = x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
    if (name === "Sine Wave") y = (1 - Math.cos(2 * Math.PI * x)) * 0.5;
    if (name === "Bounce") {
      y = x < 0.5
        ? Math.abs(Math.sin(Math.PI * x * 4)) * (0.5 - x)
        : Math.abs(Math.sin(Math.PI * x * 3)) * (1 - x);
      y = clamp(y, 0, 1);
    }
    points.push({
      x: Number(x.toFixed(3)),
      y: Number(y.toFixed(3)),
      th0: 0,
      tv0: 0,
      th1: 0,
      tv1: 0
    });
  }
  if (name === "Linear") {
    points[0].y = 0;
    points[1].y = 1;
  }
  if (name === "Bounce") {
    points[0].y = 0;
    points[points.length - 1].y = 1;
  }
  return points;
}

const renderItemIcon = () => <ActivityIcon />;
const renderItemMeta = (item) => (
  <span className="mr-2 shrink-0 text-[9px] text-[#8E8E8E]">
    채널 {Number(item.channelsCount ?? 0)}개 · {FUNCTION_LABELS[Number(item.function) ?? 0] || "Linear"}
  </span>
);

export default function AnimCurvesTab({ active }) {
  const [items, setItems] = useState([]);
  const [folders, setFolders] = useState([]);
  const [selectedName, setSelectedName] = useState("");
  const [draft, setDraft] = useState(null);
  const [activeChannel, setActiveChannel] = useState(0);
  const [selectedPoint, setSelectedPoint] = useState(-1);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createFolderPath, setCreateFolderPath] = useState("");
  const [creating, setCreating] = useState(false);
  const [autoSaveStatus, setAutoSaveStatus] = useState("saved");
  const [hoverGhost, setHoverGhost] = useState(null);
  const [snapEnabled, setSnapEnabled] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [playTime, setPlayTime] = useState(0);
  const [canvasSize, setCanvasSize] = useState({ width: 800, height: 600 });
  const [canvasReady, setCanvasReady] = useState(false);
  const [xRange, setXRange] = useState({ min: 0, max: 1 });
  const [yRange, setYRange] = useState({ min: -1, max: 1 });
  const [spacePressed, setSpacePressed] = useState(false);
  const [panActive, setPanActive] = useState(false);
  const [undoStack, setUndoStack] = useState([]);
  const [redoStack, setRedoStack] = useState([]);
  const [explorerWidth, setExplorerWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_animcurves_explorer_width"));
      return Number.isFinite(saved) ? Math.min(480, Math.max(180, saved)) : 260;
    } catch {
      return 260;
    }
  });

  const explorerRef = useRef(null);
  const canvasRef = useRef(null);
  const detailRequestRef = useRef(0);
  const selectedNameRef = useRef("");
  const draftRef = useRef(null);
  const debounceTimerRef = useRef(null);
  const noticeTimerRef = useRef(null);
  const lastSavedSnapshotRef = useRef(new Map());
  const dragRef = useRef(null);
  const dprRef = useRef(1);
  const undoStackRef = useRef([]);
  const redoStackRef = useRef([]);
  const channelNameEditRef = useRef(null);
  const panRef = useRef(null);
  const spacePressedRef = useRef(false);

  const applyDraftLive = useCallback((updater) => {
    const current = draftRef.current;
    if (!current) return false;
    const next = typeof updater === "function" ? updater(cloneDraft(current)) : updater;
    if (!next) return false;
    draftRef.current = next;
    setDraft(next);
    return true;
  }, []);

  const commitDraftChange = useCallback((updater) => {
    const current = draftRef.current;
    if (!current) return false;
    const next = typeof updater === "function" ? updater(cloneDraft(current)) : updater;
    if (!next || !draftChanged(current, next)) return false;
    const nextUndo = [...undoStackRef.current.slice(-79), cloneDraft(current)];
    undoStackRef.current = nextUndo;
    setUndoStack(nextUndo);
    redoStackRef.current = [];
    setRedoStack([]);
    draftRef.current = next;
    setDraft(next);
    return true;
  }, []);

  const commitSnapshotEdit = useCallback((before) => {
    if (!before || !draftChanged(before, draftRef.current)) return false;
    const nextUndo = [...undoStackRef.current.slice(-79), cloneDraft(before)];
    undoStackRef.current = nextUndo;
    redoStackRef.current = [];
    setUndoStack(nextUndo);
    setRedoStack([]);
    return true;
  }, []);

  const undo = useCallback(() => {
    const stack = undoStackRef.current;
    if (!stack.length) return;
    const previous = stack[stack.length - 1];
    const current = cloneDraft(draftRef.current);
    const nextRedo = [...redoStackRef.current.slice(-79), current].filter(Boolean);
    const nextUndo = stack.slice(0, -1);
    redoStackRef.current = nextRedo;
    undoStackRef.current = nextUndo;
    setRedoStack(nextRedo);
    setUndoStack(nextUndo);
    const restored = cloneDraft(previous);
    draftRef.current = restored;
    setDraft(restored);
    setSelectedPoint(-1);
  }, []);

  const redo = useCallback(() => {
    const stack = redoStackRef.current;
    if (!stack.length) return;
    const next = stack[stack.length - 1];
    const current = cloneDraft(draftRef.current);
    const nextUndo = [...undoStackRef.current.slice(-79), current].filter(Boolean);
    const nextRedo = stack.slice(0, -1);
    undoStackRef.current = nextUndo;
    redoStackRef.current = nextRedo;
    setUndoStack(nextUndo);
    setRedoStack(nextRedo);
    const restored = cloneDraft(next);
    draftRef.current = restored;
    setDraft(restored);
    setSelectedPoint(-1);
  }, []);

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
      const data = await explorerRequest("/local/animcurves");
      if (version !== listVersion.current) return;
      const nextItems = resourceItems(data.items);
      setItems(nextItems);
      setFolders(Array.isArray(data.folders) ? data.folders : []);
      setSelectedName((current) => nextItems.some((item) => item.name === current) ? current : "");
    } catch (error) {
      if (version !== listVersion.current) return;
      setLoadError(error instanceof Error ? error.message : "애니메이션 커브 목록을 불러오지 못했습니다.");
    } finally {
      if (version === listVersion.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) void reload();
  }, [active, reload]);

  const agentRevision = useAgentResource("animcurves", selectedName, reload,
    () => dirtyCurve || autoSaveStatus === 'saving', showNotice);

  const writeCurve = useCallback(async (name = selectedNameRef.current) => {
    const currentDraft = draftRef.current;
    if (!name || !currentDraft) return false;
    const snapshot = draftSignature(currentDraft);
    if (lastSavedSnapshotRef.current.get(name) === snapshot) {
      setAutoSaveStatus("saved");
      return true;
    }
    setAutoSaveStatus("saving");
    try {
      const response = await fetch(`/local/animcurves/${encodeURIComponent(name)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          function: Number(currentDraft.function ?? 0),
          channels: currentDraft.channels
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "커브를 저장하지 못했습니다.");
      lastSavedSnapshotRef.current.set(name, snapshot);
      setAutoSaveStatus("saved");
      return true;
    } catch (error) {
      setAutoSaveStatus("error");
      showNotice(error instanceof Error ? error.message : "커브를 저장하지 못했습니다.");
      return false;
    }
  }, [showNotice]);

  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  useEffect(() => {
    selectedNameRef.current = selectedName;
  }, [selectedName]);

  const signature = useMemo(() => draft && draftSignature(draft), [draft]);
  const dirtyCurve = Boolean(draft) && lastSavedSnapshotRef.current.get(selectedName) !== signature;
  const { flush: saveNow } = useAutoSaveResource({
    resourceKey: draft ? selectedName : "", revision: draft, isDirty: dirtyCurve,
    save: () => writeCurve(), active, onError: showNotice
  });
  useEffect(() => { if (dirtyCurve) setAutoSaveStatus("modified"); }, [draft, dirtyCurve]);

  useEffect(() => {
    if (!selectedName) {
      selectedNameRef.current = "";
      detailRequestRef.current++;
      setDetailLoading(false);
      window.clearTimeout(debounceTimerRef.current);
      setDraft(null);
      draftRef.current = null;
      setSelectedPoint(-1);
      setXRange({ min: 0, max: 1 });
      setYRange({ min: -1, max: 1 });
      undoStackRef.current = [];
      redoStackRef.current = [];
      setUndoStack([]);
      setRedoStack([]);
      setAutoSaveStatus("saved");
      return;
    }
    const name = selectedName;
    selectedNameRef.current = name;
    setXRange({ min: 0, max: 1 });
    setYRange({ min: -1, max: 1 });
    undoStackRef.current = [];
    redoStackRef.current = [];
    setUndoStack([]);
    setRedoStack([]);
    window.clearTimeout(debounceTimerRef.current);
    draftRef.current = null;
    setDraft(null);
    const request = ++detailRequestRef.current;
    setDetailLoading(true);
    setSelectedPoint(-1);
    fetch(`/local/animcurves/${encodeURIComponent(name)}?v=${Date.now()}`, { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "커브 정보를 불러오지 못했습니다.");
        if (request !== detailRequestRef.current) return;
        const channels = (Array.isArray(data.channels) ? data.channels : []).map((channel, channelIndex) => ({
          ...channel,
          name: typeof channel.name === "string" ? channel.name : `curve${channelIndex + 1}`,
          visible: channel.visible !== false,
          colour: Number(channel.colour) >>> 0,
          points: (Array.isArray(channel.points) ? channel.points : []).map((point) => ({
            ...point,
            x: clamp(finiteNumber(point.x), 0, 1),
            y: finiteNumber(point.y),
            th0: finiteNumber(point.th0),
            tv0: finiteNumber(point.tv0),
            th1: finiteNumber(point.th1),
            tv1: finiteNumber(point.tv1)
          }))
        }));
        if (!channels.length) {
          channels.push({
            name: "curve1",
            visible: true,
            colour: 4290799884,
            points: [
              { x: 0, y: 0, th0: 0, tv0: 0, th1: 0, tv1: 0 },
              { x: 1, y: 1, th0: 0, tv0: 0, th1: 0, tv1: 0 }
            ]
          });
        }
        const nextDraft = {
          function: [0, 1, 2].includes(Number(data.function)) ? Number(data.function) : 0,
          channels: [0, 1, 2].includes(Number(data.function)) && Number(data.function) === 2
            ? channels.map((channel) => ({
              ...channel,
              points: initializeBezierHandles(channel.points)
            }))
            : channels
        };
        setDraft(nextDraft);
        draftRef.current = nextDraft;
        setActiveChannel((current) => clamp(current, 0, channels.length - 1));
        lastSavedSnapshotRef.current.set(name, draftSignature(nextDraft));
        setAutoSaveStatus("saved");
      })
      .catch((error) => {
        if (request === detailRequestRef.current) showNotice(String(error));
      })
      .finally(() => {
        if (request === detailRequestRef.current) setDetailLoading(false);
      });
  }, [selectedName, showNotice, agentRevision]);

  useTabEffect(() => {
    const handleKeyDown = (event) => {
      if (hasEditingFocus(event)) return;
      const target = event.target;
      const isTextInput = target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void saveNow(selectedNameRef.current);
        return;
      }
      if (isTextInput) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
        event.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [saveNow, undo, redo]);

  useEffect(() => {
    if (!active) return;
    return () => {
      window.clearTimeout(debounceTimerRef.current);
      void saveNow(selectedNameRef.current);
    };
  }, [active, saveNow]);

  useEffect(() => {
    const flushBeforeUnload = () => {
      const name = selectedNameRef.current;
      const currentDraft = draftRef.current;
      if (!name || !currentDraft) return;
      const snapshot = draftSignature(currentDraft);
      if (lastSavedSnapshotRef.current.get(name) === snapshot) return;
      fetch(`/local/animcurves/${encodeURIComponent(name)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ function: Number(currentDraft.function ?? 0), channels: currentDraft.channels }),
        keepalive: true
      }).catch(() => {});
    };
    window.addEventListener("beforeunload", flushBeforeUnload);
    return () => window.removeEventListener("beforeunload", flushBeforeUnload);
  }, []);

  useTabEffect(() => {
    if (!playing) return;
    const started = performance.now() - playTime * 1000;
    const timer = window.setInterval(() => {
      const next = ((performance.now() - started) / 1000) % 2;
      setPlayTime(next <= 1 ? next : 2 - next);
    }, 16);
    return () => window.clearInterval(timer);
  }, [playing]);

  const setCanvasRef = useCallback((node) => {
    canvasRef.current = node;
    setCanvasReady(Boolean(node));
  }, []);

  useTabEffect(() => {
    if (!canvasReady || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const updateSize = () => {
      const rect = canvas.getBoundingClientRect();
      const cssWidth = Math.max(1, rect.width);
      const cssHeight = Math.max(1, rect.height);
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      dprRef.current = dpr;
      setCanvasSize({ width: cssWidth, height: cssHeight });
    };
    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [canvasReady, active]);

  const graphToScreen = useCallback((x, y) => {
    const width = canvasSize.width;
    const height = canvasSize.height;
    const left = 64;
    const right = 64;
    const top = 24;
    const bottom = 32;
    const plotWidth = Math.max(1, width - left - right);
    const plotHeight = Math.max(1, height - top - bottom);
    const xSpan = Math.max(0.0001, xRange.max - xRange.min);
    return {
      x: left + ((finiteNumber(x) - xRange.min) / xSpan) * plotWidth,
      y: top + (1 - (finiteNumber(y) - yRange.min) / Math.max(0.0001, yRange.max - yRange.min)) * plotHeight
    };
  }, [canvasSize, xRange, yRange]);

  const screenToGraph = useCallback((screenX, screenY) => {
    const width = canvasSize.width;
    const height = canvasSize.height;
    const left = 64;
    const right = 64;
    const top = 24;
    const bottom = 32;
    const plotWidth = Math.max(1, width - left - right);
    const plotHeight = Math.max(1, height - top - bottom);
    const xSpan = Math.max(0.0001, xRange.max - xRange.min);
    return {
      x: clamp(xRange.min + ((screenX - left) / plotWidth) * xSpan, 0, 1),
      y: yRange.max - ((screenY - top) / plotHeight) * (yRange.max - yRange.min)
    };
  }, [canvasSize, xRange, yRange]);

  useTabEffect(() => {
    if (!canvasReady || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const onWheel = (event) => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const localY = event.clientY - rect.top;
      const top = 24;
      const bottom = 32;
      const plotHeight = Math.max(1, rect.height - top - bottom);
      const graphY = yRange.max - ((localY - top) / plotHeight) * (yRange.max - yRange.min);
      const zoomFactor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
      const span = (yRange.max - yRange.min) / zoomFactor;
      const ratio = (graphY - yRange.min) / (yRange.max - yRange.min);
      setYRange({ min: graphY - span * ratio, max: graphY + span * (1 - ratio) });
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [canvasReady, yRange]);

  useTabEffect(() => {
    const isEditableTarget = (target) => {
      if (!(target instanceof HTMLElement)) return false;
      return target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target.isContentEditable;
    };
    const clearPanState = () => {
      panRef.current = null;
      dragRef.current = null;
      spacePressedRef.current = false;
      setSpacePressed(false);
      setPanActive(false);
      setHoverGhost(null);
    };
    const handleKeyDown = (event) => {
      if (hasEditingFocus(event)) return;
      if (event.code !== "Space" || isEditableTarget(event.target)) return;
      event.preventDefault();
      spacePressedRef.current = true;
      setSpacePressed(true);
    };
    const handleKeyUp = (event) => {
      if (event.code !== "Space") return;
      spacePressedRef.current = false;
      setSpacePressed(false);
    };
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", clearPanState);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", clearPanState);
      clearPanState();
    };
  }, []);

  useTabEffect(() => {
    if (!canvasReady || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const preventMiddleButton = (event) => {
      if (event.button === 1) event.preventDefault();
    };
    canvas.addEventListener("mousedown", preventMiddleButton);
    canvas.addEventListener("auxclick", preventMiddleButton);
    return () => {
      canvas.removeEventListener("mousedown", preventMiddleButton);
      canvas.removeEventListener("auxclick", preventMiddleButton);
    };
  }, [canvasReady]);

  const drawCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !draft) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = dprRef.current;
    const bufferWidth = Math.round(canvasSize.width * dpr);
    const bufferHeight = Math.round(canvasSize.height * dpr);
    if (canvas.width !== bufferWidth) canvas.width = bufferWidth;
    if (canvas.height !== bufferHeight) canvas.height = bufferHeight;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvasSize.width, canvasSize.height);

    const width = canvasSize.width;
    const height = canvasSize.height;
    const left = 64;
    const right = 64;
    const top = 24;
    const bottom = 32;
    const plotWidth = Math.max(1, width - left - right);
    const plotHeight = Math.max(1, height - top - bottom);

    ctx.fillStyle = "#171717";
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top, plotWidth, plotHeight);
    ctx.clip();

    ctx.lineWidth = 1;
    ctx.font = "10px Segoe UI";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";

    const xSpan = xRange.max - xRange.min;
    const xStep = xSpan > 2 ? 0.5 : 0.1;
    for (let x = Math.ceil(xRange.min / xStep) * xStep; x <= xRange.max + 0.0001; x += xStep) {
      const screenX = graphToScreen(x, yRange.min).x;
      ctx.strokeStyle = Math.abs(x) < 0.0001 || Math.abs(x - 1) < 0.0001 ? "#9ECDB1" : "#343434";
      ctx.beginPath();
      ctx.moveTo(screenX, top);
      ctx.lineTo(screenX, top + plotHeight);
      ctx.stroke();
      if (Math.abs(x * 10 - Math.round(x * 10)) < 0.01) {
        ctx.fillStyle = "#A7A7A7";
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.fillText(x.toFixed(1), screenX, top + plotHeight + 7);
      }
    }

    const ySpan = yRange.max - yRange.min;
    const yStep = niceIntegerStep(30, plotHeight, ySpan);
    for (let y = Math.ceil(yRange.min / yStep) * yStep; y <= yRange.max + 0.0001; y += yStep) {
      const screenY = graphToScreen(0, y).y;
      const zeroTick = y === 0;
      ctx.strokeStyle = zeroTick ? "#D0D0D0" : "#343434";
      ctx.lineWidth = zeroTick ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(left, screenY);
      ctx.lineTo(left + plotWidth, screenY);
      ctx.stroke();
    }

    const functionValue = Number(draft.function ?? 0);
    draft.channels.forEach((channel, channelIndex) => {
      if (channel.visible === false) return;
      const points = sortPoints(Array.isArray(channel.points) ? channel.points : []).map((point) => ({
        ...point,
        x: clamp(finiteNumber(point.x), 0, 1),
        y: finiteNumber(point.y)
      }));
      if (points.length < 2) return;
      const red = finiteNumber(channel.colour) & 0xff;
      const green = (finiteNumber(channel.colour) >>> 8) & 0xff;
      const blue = (finiteNumber(channel.colour) >>> 16) & 0xff;
      ctx.strokeStyle = channelIndex === activeChannel
        ? `rgb(${red}, ${green}, ${blue})`
        : `rgba(${red}, ${green}, ${blue}, 0.55)`;
      ctx.lineWidth = channelIndex === activeChannel ? 2.5 : 1.5;
      ctx.beginPath();
      const steps = 180;
      for (let step = 0; step <= steps; step += 1) {
        const t = step / steps;
        const value = curveValue(functionValue, points, t);
        const screen = graphToScreen(t, value);
        if (step === 0) ctx.moveTo(screen.x, screen.y);
        else ctx.lineTo(screen.x, screen.y);
      }
      ctx.stroke();

      if (channelIndex === activeChannel) {
        points.forEach((point, pointIndex) => {
          const screen = graphToScreen(point.x, point.y);
          ctx.fillStyle = pointIndex === selectedPoint ? "#FFFFFF" : "#36A364";
          ctx.strokeStyle = "#101010";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(screen.x, screen.y, pointIndex === selectedPoint ? 6 : 4.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          if (functionValue === 2 && pointIndex === selectedPoint) {
            const leftHandle = graphToScreen(point.x + finiteNumber(point.th0), point.y + finiteNumber(point.tv0));
            const rightHandle = graphToScreen(point.x + finiteNumber(point.th1), point.y + finiteNumber(point.tv1));
            ctx.strokeStyle = "#CFCFCF";
            ctx.lineWidth = 1;
            if (pointIndex > 0) {
              ctx.beginPath();
              ctx.moveTo(screen.x, screen.y);
              ctx.lineTo(leftHandle.x, leftHandle.y);
              ctx.stroke();
              ctx.fillStyle = "#FFCC66";
              ctx.beginPath();
              ctx.arc(leftHandle.x, leftHandle.y, 4.25, 0, Math.PI * 2);
              ctx.fill();
              ctx.strokeStyle = "#3A2E16";
              ctx.lineWidth = 1;
              ctx.stroke();
            }
            if (pointIndex < points.length - 1) {
              ctx.beginPath();
              ctx.moveTo(screen.x, screen.y);
              ctx.lineTo(rightHandle.x, rightHandle.y);
              ctx.strokeStyle = "#CFCFCF";
              ctx.lineWidth = 1;
              ctx.stroke();
              ctx.fillStyle = "#FFCC66";
              ctx.beginPath();
              ctx.arc(rightHandle.x, rightHandle.y, 4.25, 0, Math.PI * 2);
              ctx.fill();
              ctx.strokeStyle = "#3A2E16";
              ctx.lineWidth = 1;
              ctx.stroke();
            }
          }
        });
      }
    });

    if (hoverGhost) {
      const ghost = graphToScreen(hoverGhost.x, hoverGhost.y);
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(ghost.x, ghost.y, 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "#E7E7E7";
      ctx.font = "10px Segoe UI";
      ctx.textAlign = "left";
      ctx.textBaseline = "bottom";
      ctx.fillText(`(${hoverGhost.x.toFixed(3)}, ${hoverGhost.y.toFixed(3)})`, ghost.x + 8, ghost.y - 8);
    }

    if (playing) {
      const scanX = graphToScreen(playTime, yRange.min).x;
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(scanX, top);
      ctx.lineTo(scanX, top + plotHeight);
      ctx.stroke();
      draft.channels.forEach((channel, channelIndex) => {
        if (channel.visible === false) return;
        const value = curveValue(functionValue, channel.points || [], playTime);
        const marker = graphToScreen(playTime, value);
        const red = finiteNumber(channel.colour) & 0xff;
        const green = (finiteNumber(channel.colour) >>> 8) & 0xff;
        const blue = (finiteNumber(channel.colour) >>> 16) & 0xff;
        ctx.fillStyle = `rgb(${red}, ${green}, ${blue})`;
        ctx.beginPath();
        ctx.arc(marker.x, marker.y, channelIndex === activeChannel ? 5 : 3.5, 0, Math.PI * 2);
        ctx.fill();
      });
    }

    ctx.restore();

    const ySpanForLabels = yRange.max - yRange.min;
    const yLabelStep = niceIntegerStep(30, plotHeight, ySpanForLabels);
    ctx.font = "11px Segoe UI";
    ctx.textBaseline = "middle";
    for (let y = Math.ceil(yRange.min / yLabelStep) * yLabelStep; y <= yRange.max + 0.0001; y += yLabelStep) {
      const screenY = graphToScreen(0, y).y;
      const zeroTick = y === 0;
      ctx.fillStyle = zeroTick ? "#F0F0F0" : "#A7A7A7";
      ctx.font = zeroTick ? "bold 11px Segoe UI" : "11px Segoe UI";
      ctx.textAlign = "right";
      ctx.fillText(String(y), left - 8, screenY);
      ctx.textAlign = "left";
      ctx.fillText(String(y), left + plotWidth + 8, screenY);
    }

    if (playing) {
      const previewWidth = 112;
      const previewHeight = 112;
      const previewX = width - previewWidth - 12;
      const previewY = top + 8;
      ctx.fillStyle = "rgba(20,20,20,0.92)";
      ctx.strokeStyle = "#555";
      ctx.fillRect(previewX, previewY, previewWidth, previewHeight);
      ctx.strokeRect(previewX, previewY, previewWidth, previewHeight);
      const activeChannelData = draft.channels[activeChannel];
      const value = activeChannelData
        ? curveValue(functionValue, activeChannelData.points || [], playTime)
        : 0;
      const normalized = clamp((value - yRange.min) / Math.max(0.0001, yRange.max - yRange.min), 0, 1);
      const boxSize = 18 + normalized * 28;
      const boxX = previewX + 10 + playTime * (previewWidth - boxSize - 20);
      const boxY = previewY + previewHeight - boxSize - 8 - normalized * (previewHeight - boxSize - 16);
      const alpha = 0.25 + normalized * 0.75;
      const red = finiteNumber(activeChannelData?.colour) & 0xff;
      const green = (finiteNumber(activeChannelData?.colour) >>> 8) & 0xff;
      const blue = (finiteNumber(activeChannelData?.colour) >>> 16) & 0xff;
      ctx.fillStyle = `rgba(${red}, ${green}, ${blue}, ${alpha})`;
      ctx.fillRect(boxX, boxY, boxSize, boxSize);
    }
  }, [draft, activeChannel, selectedPoint, hoverGhost, playing, playTime, canvasSize, xRange, yRange, graphToScreen]);

  useTabEffect(() => {
    drawCanvas();
  }, [drawCanvas, canvasReady]);

  const getCanvasPoint = (event) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    return {
      screenX: event.clientX - rect.left,
      screenY: event.clientY - rect.top
    };
  };

  const updateChannel = (channelIndex, patch) => {
    commitDraftChange((current) => ({
      ...current,
      channels: current.channels.map((channel, index) => index === channelIndex ? { ...channel, ...patch } : channel)
    }));
  };

  const updateActivePoint = (field, value) => {
    if (!draft || selectedPoint < 0) return;
    commitDraftChange((current) => ({
      ...current,
      channels: current.channels.map((channel, channelIndex) => {
        if (channelIndex !== activeChannel) return channel;
        const points = sortPoints(channel.points).map((point, pointIndex) => {
          if (pointIndex !== selectedPoint) return point;
          const number = finiteNumber(value);
          if (field === "x") return { ...point, x: clamp(number, 0, 1) };
          return { ...point, y: number };
        });
        return { ...channel, points: sortPoints(points) };
      })
    }));
  };

  const applyPreset = (preset) => {
    if (!draft) return;
    commitDraftChange((current) => ({
      ...current,
      channels: current.channels.map((channel, channelIndex) =>
        channelIndex === activeChannel
          ? {
            ...channel,
            points: Number(current.function) === 2
              ? initializeBezierHandles(createPreset(preset))
              : createPreset(preset)
          }
          : channel
      )
    }));
  };

  const addChannel = () => {
    if (!draft) return;
    commitDraftChange((current) => {
      const index = current.channels.length;
      const points = [
        { x: 0, y: 0, th0: 0, tv0: 0, th1: 0, tv1: 0 },
        { x: 1, y: 1, th0: 0, tv0: 0, th1: 0, tv1: 0 }
      ];
      const channel = {
        name: `curve${index + 1}`,
        visible: true,
        colour: hexRgbToAbgrUint32(["#4EA1FF", "#E06C75", "#98C379", "#E5C07B"][index % 4]),
        points: Number(current.function) === 2 ? initializeBezierHandles(points) : points
      };
      return { ...current, channels: [...current.channels, channel] };
    });
    setActiveChannel(draft.channels.length);
  };

  const deleteChannel = (index) => {
    if (!draft || draft.channels.length <= 1) return;
    commitDraftChange((current) => ({
      ...current,
      channels: current.channels.filter((_channel, channelIndex) => channelIndex !== index)
    }));
    setActiveChannel((current) => clamp(current >= index ? current - 1 : current, 0, draft.channels.length - 2));
  };

  const deleteSelectedPoint = () => {
    if (!draft || selectedPoint < 0) return;
    commitDraftChange((current) => ({
      ...current,
      channels: current.channels.map((channel, channelIndex) => {
        if (channelIndex !== activeChannel || channel.points.length <= 2) return channel;
        return {
          ...channel,
          points: sortPoints(channel.points).filter((_point, pointIndex) => pointIndex !== selectedPoint)
        };
      })
    }));
    setSelectedPoint(-1);
  };

  useTabEffect(() => {
    const handleDelete = (event) => {
      if (hasEditingFocus(event)) return;
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement) return;
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        deleteSelectedPoint();
      }
    };
    window.addEventListener("keydown", handleDelete);
    return () => window.removeEventListener("keydown", handleDelete);
  }, [selectedPoint, activeChannel, draft]);

  const handlePointerDown = (event) => {
    if (!draft) return;
    if (event.button === 1 || (event.button === 0 && spacePressedRef.current)) {
      event.preventDefault();
      const local = getCanvasPoint(event);
      if (!local) return;
      const left = 64;
      const right = 64;
      const top = 24;
      const bottom = 32;
      const plotWidth = Math.max(1, canvasSize.width - left - right);
      const plotHeight = Math.max(1, canvasSize.height - top - bottom);
      panRef.current = {
        startX: local.screenX,
        startY: local.screenY,
        xRange: { ...xRange },
        yRange: { ...yRange },
        plotWidth,
        plotHeight,
        pointerId: event.pointerId
      };
      setHoverGhost(null);
      setPanActive(true);
      canvasRef.current?.setPointerCapture(event.pointerId);
      return;
    }
    const local = getCanvasPoint(event);
    if (!local) return;
    const graph = screenToGraph(local.screenX, local.screenY);
    const channel = draft.channels[activeChannel];
    if (!channel) return;
    const points = sortPoints(Array.isArray(channel.points) ? channel.points : []);

    if (Number(draft.function) === 2 && selectedPoint >= 0) {
      const point = points[selectedPoint];
      if (point) {
        const pointScreen = graphToScreen(point.x, point.y);
        const leftScreen = graphToScreen(point.x + finiteNumber(point.th0), point.y + finiteNumber(point.tv0));
        const rightScreen = graphToScreen(point.x + finiteNumber(point.th1), point.y + finiteNumber(point.tv1));
        if (selectedPoint > 0 && Math.hypot(local.screenX - leftScreen.x, local.screenY - leftScreen.y) <= 8) {
          dragRef.current = {
            kind: "handle",
            index: selectedPoint,
            handle: "left",
            before: cloneDraft(draftRef.current)
          };
          canvasRef.current?.setPointerCapture(event.pointerId);
          return;
        }
        if (selectedPoint < points.length - 1 && Math.hypot(local.screenX - rightScreen.x, local.screenY - rightScreen.y) <= 8) {
          dragRef.current = {
            kind: "handle",
            index: selectedPoint,
            handle: "right",
            before: cloneDraft(draftRef.current)
          };
          canvasRef.current?.setPointerCapture(event.pointerId);
          return;
        }
      }
    }

    let nearestIndex = -1;
    let nearestDistance = 12;
    points.forEach((point, index) => {
      const pointScreen = graphToScreen(point.x, point.y);
      const distance = Math.hypot(local.screenX - pointScreen.x, local.screenY - pointScreen.y);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestIndex = index;
      }
    });

    if (nearestIndex >= 0) {
      setSelectedPoint(nearestIndex);
      dragRef.current = {
        kind: "point",
        index: nearestIndex,
        endpoint: nearestIndex === 0 ? "left" : nearestIndex === points.length - 1 ? "right" : null,
        before: cloneDraft(draftRef.current)
      };
      canvasRef.current?.setPointerCapture(event.pointerId);
      return;
    }

    const left = 64;
    const right = 64;
    const top = 24;
    const bottom = 32;
    if (local.screenX < left || local.screenX > canvasSize.width - right ||
        local.screenY < top || local.screenY > canvasSize.height - bottom) return;
    const x = snapEnabled ? Number((Math.round(graph.x * 20) / 20).toFixed(3)) : Number(graph.x.toFixed(3));
    const y = snapEnabled ? Number((Math.round(graph.y * 4) / 4).toFixed(3)) : Number(graph.y.toFixed(3));
    if (points.some((point) => Math.abs(finiteNumber(point.x) - x) < 0.001)) return;
    const before = cloneDraft(draftRef.current);
    const newPoint = {
      x,
      y,
      th0: 0,
      tv0: 0,
      th1: 0,
      tv1: 0
    };
    const changed = applyDraftLive((current) => ({
      ...current,
      channels: current.channels.map((channelData, channelIndex) => {
        if (channelIndex !== activeChannel) return channelData;
        const nextPoints = sortPoints([...channelData.points, newPoint]);
        const withHandles = Number(current.function) === 2
          ? initializeBezierHandles(nextPoints)
          : nextPoints;
        return { ...channelData, points: withHandles };
      })
    }));
    if (!changed) return;
    const nextPoints = sortPoints(draftRef.current.channels[activeChannel].points);
    const newIndex = nextPoints.findIndex((point) =>
      point.x === x &&
      point.y === y &&
      point.th0 === 0 &&
      point.tv0 === 0 &&
      point.th1 === 0 &&
      point.tv1 === 0
    );
    const fallbackIndex = nextPoints.findIndex((point) => point.x === x);
    const index = newIndex >= 0 ? newIndex : fallbackIndex;
    setSelectedPoint(index);
    dragRef.current = {
      kind: "new-point",
      index,
      before,
      startX: x
    };
    canvasRef.current?.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event) => {
    if (panRef.current) {
      const local = getCanvasPoint(event);
      if (!local) return;
      const pan = panRef.current;
      const deltaX = local.screenX - pan.startX;
      const deltaY = local.screenY - pan.startY;
      const ySpan = pan.yRange.max - pan.yRange.min;
      const yShift = +(deltaY / pan.plotHeight) * ySpan;
      setYRange({
        min: pan.yRange.min + yShift,
        max: pan.yRange.max + yShift
      });
      setHoverGhost(null);
      return;
    }
    if (!draft) return;
    const local = getCanvasPoint(event);
    if (!local) return;
    const graph = screenToGraph(local.screenX, local.screenY);
    if (!dragRef.current) {
      const left = 64;
      const right = 64;
      const top = 24;
      const bottom = 32;
      if (local.screenX >= left && local.screenX <= canvasSize.width - right &&
          local.screenY >= top && local.screenY <= canvasSize.height - bottom) {
        setHoverGhost({
          x: snapEnabled ? Number((Math.round(graph.x * 20) / 20).toFixed(3)) : Number(graph.x.toFixed(3)),
          y: snapEnabled ? Number((Math.round(graph.y * 4) / 4).toFixed(3)) : Number(graph.y.toFixed(3))
        });
      } else {
        setHoverGhost(null);
      }
      return;
    }

    const drag = dragRef.current;
    applyDraftLive((current) => ({
      ...current,
      channels: current.channels.map((channel, channelIndex) => {
        if (channelIndex !== activeChannel) return channel;
        const points = sortPoints(channel.points);
        const point = points[drag.index];
        if (!point) return channel;
        let nextPoint = { ...point };
        if (drag.kind === "point" || drag.kind === "new-point") {
          const endpointFixed = drag.kind === "point";
          const x = endpointFixed && drag.endpoint === "left" ? 0 :
            endpointFixed && drag.endpoint === "right" ? 1 :
            clamp(snapEnabled ? Math.round(graph.x * 20) / 20 : graph.x, 0, 1);
          const y = snapEnabled ? Math.round(graph.y * 4) / 4 : graph.y;
          nextPoint = { ...point, x: Number(x.toFixed(3)), y: Number(y.toFixed(3)) };
        } else if (drag.kind === "handle") {
          const handleX = clamp(graph.x - point.x, -1, 1);
          const handleY = graph.y - point.y;
          if (drag.handle === "left") {
            nextPoint = { ...point, th0: Number(handleX.toFixed(3)), tv0: Number(handleY.toFixed(3)) };
          } else {
            nextPoint = { ...point, th1: Number(handleX.toFixed(3)), tv1: Number(handleY.toFixed(3)) };
          }
        }
        const nextPoints = [...points];
        nextPoints[drag.index] = nextPoint;
        const sorted = sortPoints(nextPoints);
        if (drag.kind === "point" || drag.kind === "new-point") {
          const nextIndex = sorted.findIndex((candidate) => candidate === nextPoint);
          setSelectedPoint(nextIndex);
          if (dragRef.current) dragRef.current.index = nextIndex;
        }
        return { ...channel, points: sorted };
      })
    }));
  };

  const handlePointerUp = (event) => {
    if (panRef.current) {
      const pointerId = panRef.current.pointerId ?? event.pointerId;
      panRef.current = null;
      setPanActive(false);
      setHoverGhost(null);
      if (canvasRef.current?.hasPointerCapture?.(pointerId)) {
        canvasRef.current.releasePointerCapture(pointerId);
      }
      return;
    }
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag?.before && draftChanged(drag.before, draftRef.current)) {
      commitSnapshotEdit(drag.before);
    }
    if (canvasRef.current?.hasPointerCapture?.(event.pointerId)) {
      canvasRef.current.releasePointerCapture(event.pointerId);
    }
  };

  const handleContextMenu = (event) => {
    event.preventDefault();
    if (!draft) return;
    const local = getCanvasPoint(event);
    if (!local) return;
    const channel = draft.channels[activeChannel];
    if (!channel) return;
    let nearestIndex = -1;
    let nearestDistance = 12;
    channel.points.forEach((point, index) => {
      const screen = graphToScreen(point.x, point.y);
      const distance = Math.hypot(local.screenX - screen.x, local.screenY - screen.y);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestIndex = index;
      }
    });
    if (nearestIndex >= 0) {
      setSelectedPoint(nearestIndex);
      commitDraftChange((current) => ({
        ...current,
        channels: current.channels.map((channelData, channelIndex) => {
          if (channelIndex !== activeChannel || channelData.points.length <= 2) return channelData;
          return { ...channelData, points: channelData.points.filter((_point, pointIndex) => pointIndex !== nearestIndex) };
        })
      }));
      setSelectedPoint(-1);
    }
  };

  const autoFitY = () => {
    if (!draft) return;
    let minimum = -1;
    let maximum = 1;
    draft.channels.forEach((channel) => {
      (channel.points || []).forEach((point) => {
        minimum = Math.min(minimum, finiteNumber(point.y));
        maximum = Math.max(maximum, finiteNumber(point.y));
      });
    });
    if (minimum === maximum) {
      minimum -= 1;
      maximum += 1;
    } else {
      const padding = (maximum - minimum) * 0.1;
      minimum -= padding;
      maximum += padding;
    }
    setXRange({ min: 0, max: 1 });
    setYRange({ min: minimum, max: maximum });
  };

  const createCurve = async (event) => {
    event.preventDefault();
    const error = nameError(createName, items);
    if (creating || error) return;
    setCreating(true);
    try {
      const data = await explorerRequest("/local/animcurves", {
        name: createName,
        folderPath: createFolderPath
      });
      setCreateOpen(false);
      setCreateName("");
      setCreateFolderPath("");
      await reload({ silent: true });
      setSelectedName(data.path.name);
      explorerRef.current?.expandFolderPath(data.path.folderPath || "");
      showNotice(`"${data.path.name}" 애니메이션 커브를 생성했습니다.`);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "커브를 생성하지 못했습니다.");
    } finally {
      setCreating(false);
    }
  };

  const deleteCurve = async (item) => {
    window.clearTimeout(debounceTimerRef.current);
    try {
      const response = await fetch(`/local/animcurves/${encodeURIComponent(item.name)}`, {
        method: "DELETE",
        cache: "no-store"
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "커브를 삭제하지 못했습니다.");
      lastSavedSnapshotRef.current.delete(item.name);
      if (selectedName === item.name) setSelectedName("");
      await reload({ silent: true });
      showNotice(`"${item.name}" 커브를 삭제했습니다.`);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "커브를 삭제하지 못했습니다.");
    }
  };

  const createFolder = async (name, parentPath) => {
    const folder = await createExplorerFolder(name, parentPath);
    await reload({ silent: true });
    showNotice(`"${folder.name}" 폴더를 생성했습니다.`);
    return folder;
  };

  const deleteFolder = async (folderPath, deleteContents) => {
    await deleteExplorerFolder("animcurve", folderPath, deleteContents);
    await reload({ silent: true });
    showNotice(deleteContents ? "폴더와 포함된 커브를 삭제했습니다." : "폴더를 삭제하고 커브를 상위 폴더로 이동했습니다.");
  };

  const move = async (item, targetFolderPath) => {
    const result = await moveExplorerResource(item, targetFolderPath);
    await reload({ silent: true });
    return result;
  };

  const activeChannelData = draft?.channels?.[activeChannel] || null;
  const activePoints = activeChannelData?.points ? sortPoints(activeChannelData.points) : [];
  const selectedPointData = selectedPoint >= 0 ? activePoints[selectedPoint] : null;
  const createError = nameError(createName, items);
  const statusText = autoSaveStatus === "saving"
    ? "저장 중..."
    : autoSaveStatus === "error"
      ? "저장 실패"
      : autoSaveStatus === "modified"
        ? "수정됨"
        : "저장됨";

  return (
    <div className="h-full min-h-0">
      <ResourceExplorerTree
        ref={explorerRef}
        storageKey="gm-animcurve-expanded-folders"
        resourceType="animcurve"
        resourceLabel="애니메이션 커브"
        createActionLabel="새 커브"
        items={items}
        folders={folders}
        selectedName={selectedName}
        renderItemIcon={renderItemIcon}
        renderItemMeta={renderItemMeta}
        onSelect={(item) => setSelectedName(item.name)}
        onOpenCreateModal={(folderPath) => {
          setCreateName("");
          setCreateFolderPath(folderPath);
          setCreateOpen(true);
        }}
        onDelete={deleteCurve}
        onCreateFolder={createFolder}
        onDeleteFolder={deleteFolder}
        onLoadFolderContents={readAnimCurveFolderContents}
        onMove={move}
        onNotice={showNotice}
        emptyMessage={loadError || "아직 애니메이션 커브가 없습니다. '+ 새 커브'로 만들어 주세요."}
        loading={loading}
        toolbar={
          <button type="button" onClick={() => reload()} className="secondary-button ml-auto !min-h-8 !px-2" title="새로고침">
            <RefreshCw size={14} /> 새로고침
          </button>
        }
        splitPanelWidth={explorerWidth}
        splitPanelDefaultWidth={260}
        splitPanelMinWidth={180}
        splitPanelMaxWidth={480}
        splitPanelReserveWidth={0}
        splitPanelLabel="애니메이션 커브 탐색기 너비 조절"
        onSplitPanelWidthChange={(width) => {
          setExplorerWidth(width);
          try { localStorage.setItem("gm_animcurves_explorer_width", String(width)); } catch {}
        }}
      >
        <section className="gm-animcurve-editor flex min-w-0 flex-1 flex-col overflow-hidden">
          {selectedName && draft ? (
            <>
              <header className="paths-toolbar shrink-0 border-b border-[#141414] bg-[#292929]">
                <div className="paths-toolbar-controls">
                  <button
                    type="button"
                    onClick={() => setPlaying((current) => !current)}
                    className="secondary-button !h-[30px] !min-h-[30px] !min-w-[78px] !px-2"
                  >
                    {playing ? <Pause size={14} /> : <Play size={14} />}
                    {playing ? "일시정지" : "재생"}
                  </button>
                  <button
                    type="button"
                    onClick={autoFitY}
                    className="secondary-button !h-[30px] !min-h-[30px] !min-w-[82px] !px-2"
                  >
                    Y 자동 맞춤
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setXRange({ min: 0, max: 1 });
                      setYRange({ min: -1, max: 1 });
                    }}
                    className="secondary-button !h-[30px] !min-h-[30px] !min-w-[54px] !px-2"
                  >
                    리셋
                  </button>
                  <button
                    type="button"
                    onClick={() => setSnapEnabled((current) => !current)}
                    aria-pressed={snapEnabled}
                    className={`secondary-button !h-[30px] !min-h-[30px] !min-w-[64px] !px-2 ${snapEnabled ? "!border-[#36A364]" : ""}`}
                  >
                    스냅
                  </button>
                  <button
                    type="button"
                    onClick={undo}
                    disabled={!undoStack.length}
                    className="secondary-button !h-[30px] !min-h-[30px] !min-w-[82px] !px-2"
                    title="실행취소 (Ctrl+Z)"
                  >
                    <Undo2 size={14} /> 실행취소
                  </button>
                  <button
                    type="button"
                    onClick={redo}
                    disabled={!redoStack.length}
                    className="secondary-button !h-[30px] !min-h-[30px] !min-w-[82px] !px-2"
                    title="다시실행 (Ctrl+Y / Ctrl+Shift+Z)"
                  >
                    <Redo2 size={14} /> 다시실행
                  </button>
                  <span className="ml-1 inline-flex h-[30px] items-center whitespace-nowrap text-[11px] leading-none tabular-nums text-[#AFAFAF]">t: {playTime.toFixed(3)}</span>
                </div>
                <div className="paths-toolbar-controls">
                  <span
                    className={`inline-flex h-[30px] min-w-[78px] shrink-0 items-center justify-center whitespace-nowrap rounded-[3px] border px-2 text-[11px] font-bold ${
                      autoSaveStatus === "error"
                        ? "border-[#7A3C3C] bg-[#4A2929] text-[#FF9C9C]"
                        : autoSaveStatus === "saving"
                          ? "border-[#5C5C5C] bg-[#353535] text-[#DCDCDC]"
                          : "border-[#3E6B4F] bg-[#26352D] text-[#A8DDBC]"
                    }`}
                  >
                    {statusText}
                  </span>
                  <button
                    type="button"
                    onClick={() => void saveNow(selectedName)}
                    className="secondary-button !h-[30px] !min-h-[30px] !min-w-[64px] !px-2"
                  >
                    저장
                  </button>
                </div>
              </header>

              <div className="flex min-h-0 flex-1">
                <div className="relative min-w-0 flex-1 overflow-hidden">
                  {detailLoading && (
                    <div className="absolute inset-0 z-10 grid place-items-center bg-[#1B1B1B]/70 text-xs text-[#AFAFAF]">
                      커브 불러오는 중...
                    </div>
                  )}
                  <canvas
                    ref={setCanvasRef}
                    className="h-full w-full"
                    style={{
                      touchAction: "none",
                      cursor: panActive ? "grabbing" : spacePressed ? "grab" : "default"
                    }}
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerCancel={handlePointerUp}
                    onPointerLeave={() => { if (!dragRef.current && !panRef.current) setHoverGhost(null); }}
                    onContextMenu={handleContextMenu}
                  />
                </div>

                <aside className="w-[280px] shrink-0 overflow-y-auto border-l border-[#141414] bg-[#252525] p-3">
                  <div className="mb-3">
                    <label className="field-label mb-1" htmlFor="animcurve-function">커브 타입</label>
                    <select
                      id="animcurve-function"
                      className="field w-full shrink-0 whitespace-nowrap"
                      value={draft.function}
                      onChange={(event) => {
                        const nextFunction = Number(event.target.value);
                        commitDraftChange((current) => ({
                          ...current,
                          function: nextFunction,
                          channels: current.channels.map((channel) => ({
                            ...channel,
                            points: nextFunction === 2
                              ? initializeBezierHandles(channel.points)
                              : channel.points
                          }))
                        }));
                      }}
                    >
                      <option value={0}>Linear (0)</option>
                      <option value={1}>Smooth / Catmull-Rom (1)</option>
                      <option value={2}>Bezier (2)</option>
                    </select>
                  </div>

                  <div className="mb-3">
                    <div className="mb-1 flex items-center justify-between">
                      <span className="field-label">채널</span>
                      <button type="button" onClick={addChannel} className="secondary-button !h-7 !min-h-7 !px-2">
                        <Plus size={12} /> 채널 추가
                      </button>
                    </div>
                    <div className="space-y-1">
                      {draft.channels.map((channel, channelIndex) => (
                        <div
                          key={channelIndex}
                          className={`flex items-center gap-1 rounded-[3px] border p-1 ${
                            channelIndex === activeChannel ? "border-[#36A364] bg-[#303D36]" : "border-[#424242] bg-[#2B2B2B]"
                          }`}
                          onClick={() => setActiveChannel(channelIndex)}
                        >
                          <button
                            type="button"
                            className="grid h-7 w-7 shrink-0 place-items-center rounded-[3px] text-[#BEBEBE] hover:bg-[#3A3A3A]"
                            title={channel.visible === false ? "표시" : "숨김"}
                            onClick={(event) => {
                              event.stopPropagation();
                              updateChannel(channelIndex, { visible: channel.visible === false });
                            }}
                          >
                            {channel.visible === false ? <EyeOff size={14} /> : <Eye size={14} />}
                          </button>
                          <input
                            type="text"
                            className="field h-7 min-w-0 flex-1 px-2 py-1 text-[11px]"
                            value={channel.name || ""}
                            onFocus={() => {
                              channelNameEditRef.current = {
                                channelIndex,
                                before: cloneDraft(draftRef.current)
                              };
                            }}
                            onChange={(event) => {
                              applyDraftLive((current) => ({
                                ...current,
                                channels: current.channels.map((channel, index) =>
                                  index === channelIndex
                                    ? { ...channel, name: event.target.value }
                                    : channel
                                )
                              }));
                            }}
                            onBlur={() => {
                              const edit = channelNameEditRef.current;
                              if (edit?.channelIndex === channelIndex) {
                                commitSnapshotEdit(edit.before);
                              }
                              channelNameEditRef.current = null;
                            }}
                          />
                          <input
                            type="color"
                            className="h-7 w-7 shrink-0 cursor-pointer rounded border border-[#555]"
                            value={abgrUint32ToHexRgb(channel.colour)}
                            title="채널 색상"
                            onChange={(event) => updateChannel(channelIndex, {
                              colour: hexRgbToAbgrUint32(event.target.value)
                            })}
                          />
                          <button
                            type="button"
                            disabled={draft.channels.length <= 1}
                            className="grid h-7 w-7 shrink-0 place-items-center rounded-[3px] text-[#D99]"
                            title="채널 삭제"
                            onClick={(event) => {
                              event.stopPropagation();
                              deleteChannel(channelIndex);
                            }}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="mb-3">
                    <span className="field-label mb-1">프리셋</span>
                    <div className="grid grid-cols-2 gap-1.5">
                      {["Linear", "Ease In", "Ease Out", "Ease In-Out", "Sine Wave", "Bounce"].map((preset) => (
                        <button
                          type="button"
                          key={preset}
                          onClick={() => applyPreset(preset)}
                          title={`${preset} 프리셋 적용`}
                          className="secondary-button !h-9 !min-h-9 !justify-start gap-2 whitespace-nowrap !px-2 !font-medium"
                        >
                          <PresetCurveIcon name={preset} />
                          <span className="truncate text-[10px]">{preset}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="mb-1 flex items-center justify-between">
                      <span className="field-label">선택 포인트</span>
                      <button
                        type="button"
                        disabled={!selectedPointData || activePoints.length <= 2}
                        onClick={deleteSelectedPoint}
                        className="secondary-button !h-7 !min-h-7 !px-2 text-[#FF9C9C]"
                      >
                        <Trash2 size={12} /> 삭제
                      </button>
                    </div>
                    {selectedPointData ? (
                      <div className="grid grid-cols-2 gap-2">
                        <label className="text-[10px] text-[#AFAFAF]">
                          X (0~1)
                          <DeferredInput
                            numeric
                            min="0"
                            max="1"
                            step="0.001"
                            className="field mt-1 h-8 px-2 py-1 text-[11px]"
                            value={Number(selectedPointData.x).toFixed(3)}
                            onCommit={(rawValue) => updateActivePoint("x", rawValue)}
                          />
                        </label>
                        <label className="text-[10px] text-[#AFAFAF]">
                          Y
                          <DeferredInput
                            numeric
                            step="0.001"
                            className="field mt-1 h-8 px-2 py-1 text-[11px]"
                            value={Number(selectedPointData.y).toFixed(3)}
                            onCommit={(rawValue) => updateActivePoint("y", rawValue)}
                          />
                        </label>
                      </div>
                    ) : (
                      <div className="rounded-[3px] border border-[#3C3C3C] bg-[#292929] px-2 py-3 text-center text-[10px] text-[#8E8E8E]">
                        캔버스에서 포인트를 선택하세요.
                      </div>
                    )}
                  </div>
                </aside>
              </div>
            </>
          ) : (
            <div className="grid h-full place-items-center text-xs text-[#8E8E8E]">
              왼쪽에서 애니메이션 커브를 선택하세요.
            </div>
          )}
        </section>
      </ResourceExplorerTree>

      {createOpen && (
        <div className="fixed inset-0 z-[100] grid place-items-center bg-black/60 p-4">
          <form onSubmit={createCurve} className="w-[360px] rounded-[4px] border border-[#454545] bg-[#282828] p-4 shadow-2xl">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-bold text-[#DCDCDC]">새 애니메이션 커브</h2>
              <button type="button" onClick={() => setCreateOpen(false)} className="text-[#AFAFAF] hover:text-white">×</button>
            </div>
            <label className="field-label mb-1" htmlFor="animcurve-create-name">커브 이름</label>
            <input
              id="animcurve-create-name"
              className="field h-9"
              value={createName}
              onChange={(event) => setCreateName(event.target.value)}
              autoFocus
            />
            {createError && <div className="mt-2 text-[10px] text-[#D99]">{createError}</div>}
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setCreateOpen(false)} className="secondary-button !h-9 !min-h-9">취소</button>
              <button type="submit" disabled={Boolean(createError) || creating} className="primary-button !h-9 !min-h-9">
                {creating ? "생성 중..." : "생성"}
              </button>
            </div>
          </form>
        </div>
      )}

      {notice && (
        <div className="fixed bottom-4 right-4 z-[110] max-w-[420px] rounded-[3px] border border-[#4C4C4C] bg-[#303030] px-3 py-2 text-xs text-[#DCDCDC] shadow-lg">
          {notice}
        </div>
      )}
    </div>
  );
}

function PresetCurveIcon({ name }) {
  const path = useMemo(() => {
    const pts = createPreset(name);
    const samples = 24;
    const coords = [];
    for (let i = 0; i <= samples; i += 1) {
      const t = i / samples;
      const y = clamp(linearValue(pts, t), 0, 1);
      const sx = 2 + t * 20;
      const sy = 14 - y * 12;
      coords.push(`${sx.toFixed(1)},${sy.toFixed(1)}`);
    }
    return coords.join(" ");
  }, [name]);

  return (
    <span className="grid h-5 w-6 shrink-0 place-items-center rounded-[2px] border border-[#3E3E3E] bg-[#1C1C1C]" aria-hidden="true">
      <svg viewBox="0 0 24 16" width="22" height="14" className="block">
        <line x1="2" y1="14" x2="22" y2="14" stroke="#363636" strokeWidth="1" />
        <line x1="2" y1="2" x2="22" y2="2" stroke="#2D2D2D" strokeWidth="1" strokeDasharray="2 2" />
        <polyline points={path} fill="none" stroke="#5CD68D" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

function ActivityIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" className="shrink-0 text-[#BFC6DF]">
      <path d="M1 12 C4 12 4 4 8 4 C11 4 11 12 15 12" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}
