import { useAgentResource } from "../utils/agentChanges";
import { resourceItems } from "../utils/resourceItems";
import { hasEditingFocus } from "../utils/editorKeys";
import { DeferredInput } from "./DeferredInput";
import { useAutoSaveResource } from "../utils/useAutoSaveResource";
import { watchCanvasContext } from "../utils/canvasContext";
import { useStableHandlers } from "../utils/useStableHandlers";
import { useTabEffect } from "../utils/tabActivity";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Crosshair,
  Eye,
  EyeOff,
  Lock,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  Unlock,
  Zap
} from "lucide-react";
import ResourceExplorerTree, { ResourceExplorerDialog, resourceNameError } from "./ResourceExplorerTree";
import {
  createExplorerFolder,
  deleteExplorerFolder,
  explorerRequest,
  moveExplorerResource,
  readFolderContents
} from "./resourceExplorerApi";
import PanelResizeHandle from "./PanelResizeHandle";
import { abgrUint32ToRgba, rgbaToAbgrUint32 } from "../utils/particleColors";
import {
  PARTICLE_FIXED_STEP_MS,
  ParticleFixedStepSimulation,
  getBuiltinParticleTextureSource
} from "../particleSim";

const readParticleFolderContents = (folderPath) => readFolderContents("particle", folderPath);
const clone = (value) => value == null ? value : JSON.parse(JSON.stringify(value));
const finiteNumber = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;

const MODE_LABELS = ["Stream", "Burst"];
const SHAPE_LABELS = ["Rectangle", "Ellipse", "Diamond", "Line"];
const DISTRIBUTION_LABELS = ["Linear", "Gaussian", "InvGaussian"];
const UNIT_LABELS = ["Seconds", "Frames"];
const TEXTURE_LABELS = [
  "Pixel", "Disk", "Square", "Line", "Star", "Circle", "Ring", "Sphere",
  "Flare", "Spark", "Explosion", "Cloud", "Smoke", "Snow"
];

function particleEmitterName(emitter, index) {
  return typeof emitter?.name === "string" && emitter.name ? emitter.name : `Emitter ${index + 1}`;
}

function buildEmitter(index) {
  return {
    "$GMPSEmitter": "",
    "%Name": `Emitter${index + 1}`,
    additiveBlend: false,
    directionIncrease: 0,
    directionMax: 100,
    directionMin: 80,
    directionWiggle: 0,
    distribution: 0,
    editorColour: 1090519039,
    editorDrawShape: true,
    emitCount: 1,
    emitDelayMax: 0,
    emitDelayMin: 0,
    emitDelayUnits: 0,
    emitIntervalMax: 0,
    emitIntervalMin: 0,
    emitIntervalUnits: 0,
    enabled: true,
    endColour: 4294967295,
    GMPresetName: null,
    gravityDirection: 270,
    gravityForce: 0,
    headPosition: 0,
    lifetimeMax: 80,
    lifetimeMin: 80,
    linkedEmitter: null,
    locked: false,
    midColour: 4294967295,
    mode: 0,
    name: `Emitter${index + 1}`,
    orientationIncrease: 0,
    orientationMax: 0,
    orientationMin: 0,
    orientationRelative: false,
    orientationWiggle: 0,
    regionH: 64,
    regionW: 64,
    regionX: 0,
    regionY: 0,
    resourceType: "GMPSEmitter",
    resourceVersion: "2.0",
    scaleX: 1,
    scaleY: 1,
    shape: 0,
    sizeIncrease: 0,
    sizeMax: 1,
    sizeMin: 1,
    sizeWiggle: 0,
    spawnOnDeathCount: 1,
    spawnOnDeathGMPreset: "",
    spawnOnUpdateCount: 1,
    spawnOnUpdateGMPreset: "",
    speedIncrease: 0,
    speedMax: 5,
    speedMin: 5,
    speedWiggle: 0,
    spriteAnimate: false,
    spriteId: null,
    spriteRandom: false,
    spriteStretch: true,
    startColour: 4294967295,
    texture: 7
  };
}

function rgbaCss(value) {
  const rgba = abgrUint32ToRgba(value);
  return `rgba(${rgba.r}, ${rgba.g}, ${rgba.b}, ${rgba.a / 255})`;
}

function hexToAbgr(hex, fallback) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(hex || ""));
  if (!match) return fallback;
  const red = Number.parseInt(match[1].slice(0, 2), 16);
  const green = Number.parseInt(match[1].slice(2, 4), 16);
  const blue = Number.parseInt(match[1].slice(4, 6), 16);
  const rgba = abgrUint32ToRgba(fallback);
  return rgbaToAbgrUint32({ r: red, g: green, b: blue, a: rgba.a });
}

function abgrToHex(value) {
  const rgba = abgrUint32ToRgba(value);
  return `#${[rgba.r, rgba.g, rgba.b].map((component) =>
    component.toString(16).padStart(2, "0")
  ).join("")}`;
}

function withAbgrAlpha(value, alpha) {
  const rgba = abgrUint32ToRgba(value);
  return rgbaToAbgrUint32({ r: rgba.r, g: rgba.g, b: rgba.b, a: alpha });
}

function mixAbgr(start, end, amount) {
  const from = abgrUint32ToRgba(start);
  const to = abgrUint32ToRgba(end);
  const clamp = Math.max(0, Math.min(1, amount));
  return {
    r: Math.round(from.r + (to.r - from.r) * clamp),
    g: Math.round(from.g + (to.g - from.g) * clamp),
    b: Math.round(from.b + (to.b - from.b) * clamp),
    a: Math.round(from.a + (to.a - from.a) * clamp)
  };
}

function Field({ label, children, className = "" }) {
  return (
    <label className={`block ${className}`}>
      <span className="field-label mb-1 block">{label}</span>
      {children}
    </label>
  );
}

export function DeferredNumberInput({ value, onCommit, min, max, integer = false, className = "field h-8", fallback = 0, disabled = false }) {
  const [draft, setDraft] = useState(String(value ?? fallback));
  const focusedRef = useRef(false);
  const cancelRef = useRef(false);

  useEffect(() => {
    if (!focusedRef.current) setDraft(String(value ?? fallback));
  }, [value, fallback]);

  const commit = () => {
    focusedRef.current = false;
    if (cancelRef.current) {
      cancelRef.current = false;
      setDraft(String(value ?? fallback));
      return;
    }

    const text = draft.trim();
    if (!text) {
      setDraft(String(value ?? fallback));
      return;
    }

    const parsed = Number(text);
    if (!Number.isFinite(parsed)) {
      setDraft(String(value ?? fallback));
      return;
    }

    let finalValue = integer ? Math.round(parsed) : parsed;
    if (typeof min === "number" && Number.isFinite(min)) finalValue = Math.max(min, finalValue);
    if (typeof max === "number" && Number.isFinite(max)) finalValue = Math.min(max, finalValue);
    setDraft(String(finalValue));
    if (finalValue !== (value ?? fallback)) onCommit(finalValue);
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      className={className}
      value={draft}
      disabled={disabled}
      onFocus={() => {
        focusedRef.current = true;
        cancelRef.current = false;
      }}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          event.preventDefault();
          cancelRef.current = true;
          setDraft(String(value ?? fallback));
          event.currentTarget.blur();
        }
      }}
    />
  );
}

const renderItemIcon = () => <Sparkles size={16} aria-hidden="true" className="shrink-0 text-[#84C9A1]" />;
const renderItemMeta = (item) => <span className="rounded-[2px] border border-[#555] px-1 text-[9px] text-[#AAA]">{item.emitterCount ?? 0}</span>;

export default function ParticleSystemsTab({ active }) {
  const [items, setItems] = useState([]);
  const [folders, setFolders] = useState([]);
  const [selectedName, setSelectedName] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [detailLoading, setDetailLoading] = useState(false);
  const [draft, setDraft] = useState(null);
  const [savedSignature, setSavedSignature] = useState("");
  const [saving, setSaving] = useState(false);
  const [selectedEmitter, setSelectedEmitter] = useState(0);
  const [sprites, setSprites] = useState([]);
  const [create, setCreate] = useState(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState("");
  const [explorerWidth, setExplorerWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_particle_explorer_width"));
      return Number.isFinite(saved) ? Math.min(480, Math.max(180, saved)) : 220;
    } catch {
      return 220;
    }
  });
  const [inspectorWidth, setInspectorWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_particle_inspector_width"));
      return Number.isFinite(saved) ? Math.min(420, Math.max(220, saved)) : 300;
    } catch {
      return 300;
    }
  });
  const [leftPanelWidth, setLeftPanelWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_particle_left_width"));
      return Number.isFinite(saved) ? Math.min(340, Math.max(180, saved)) : 220;
    } catch {
      return 220;
    }
  });
  const [canvasMeta, setCanvasMeta] = useState({ zoom: 1, panX: 0, panY: 0, grid: true });
  const [playing, setPlaying] = useState(true);
  const [simSpeed, setSimSpeed] = useState(1);
  const [showEmitterShape, setShowEmitterShape] = useState(true);
  const [showOrigin, setShowOrigin] = useState(true);
  const [particleCount, setParticleCount] = useState(0);
  const [fps, setFps] = useState(60);
  const [emitterNameEdit, setEmitterNameEdit] = useState("");
  const canvasRef = useRef(null);
  const canvasWrapRef = useRef(null);
  const panRef = useRef(null);
  const dragRef = useRef(null);
  const spaceRef = useRef(false);
  const sizeRef = useRef({ width: 1, height: 1 });
  const simulationRef = useRef(null);
  if (!simulationRef.current) simulationRef.current = new ParticleFixedStepSimulation();
  const accumulatorRef = useRef(0);
  const lastFrameRef = useRef(performance.now());
  const spriteImageCacheRef = useRef(new Map());
  const particleScratchRef = useRef(null);
  const emitterNameCancelRef = useRef(false);
  const explorerRef = useRef(null);
  const noticeTimer = useRef(null);
  const requestRef = useRef(0);
  const selectedNameRef = useRef("");
  const draftRef = useRef(null);
  const savingRef = useRef(false);

  selectedNameRef.current = selectedName;
  draftRef.current = draft;
  const selected = items.find((item) => item.name === selectedName);
  const draftSignature = useMemo(() => draft && JSON.stringify(draft), [draft]);
  const dirty = Boolean(draft) && draftSignature !== savedSignature;
  const emitters = Array.isArray(draft?.emitters) ? draft.emitters : [];
  const emitter = emitters[selectedEmitter] || null;

  const showNotice = useCallback((message) => {
    window.clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 3000);
  }, []);

  const reload = useCallback(async () => {
    const request = ++requestRef.current;
    setLoading(true);
    setLoadError("");
    try {
      const data = await explorerRequest("/local/particles");
      if (request === requestRef.current) {
        setItems(resourceItems(data.items));
        setFolders(data.folders || data.virtualFolders || []);
        setSelectedName((current) => data.items?.some((item) => item.name === current) ? current : "");
      }
    } catch (error) {
      if (request === requestRef.current) setLoadError(error.message);
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    reload();
    const controller = new AbortController();
    explorerRequest("/local/sprites", undefined, controller.signal)
      .then(data => { if (!controller.signal.aborted) setSprites(resourceItems(data.items)); })
      .catch(() => { if (!controller.signal.aborted) setSprites([]); });
    return () => controller.abort();
  }, [active, reload]);

  const agentRevision = useAgentResource("particles", selectedName, reload,
    () => dirty || savingRef.current, showNotice);

  useEffect(() => () => {
    requestRef.current++;
    window.clearTimeout(noticeTimer.current);
  }, []);

  useEffect(() => {
    setDraft(null);
    setSavedSignature("");
    if (!selectedName) {
      setDetailLoading(false);
      setSelectedEmitter(0);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    fetch(`/local/particles/${encodeURIComponent(selectedName)}`, { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "파티클 시스템 정보를 불러오지 못했습니다.");
        if (!cancelled) {
          const nextDraft = clone(data.raw);
          if (!nextDraft || (nextDraft.emitters != null && (!Array.isArray(nextDraft.emitters) ||
            nextDraft.emitters.some(emitter => !emitter || typeof emitter !== "object")))) {
            throw new Error("파티클 에미터 데이터가 올바르지 않습니다.");
          }
          setDraft(nextDraft);
          setSavedSignature(JSON.stringify(nextDraft));
          setSelectedEmitter(0);
          try {
            const saved = JSON.parse(localStorage.getItem(`gm_particle_meta_${selectedName}`) || "null");
            setCanvasMeta(saved && typeof saved === "object"
              ? { zoom: Math.max(0.01, Math.min(64, finiteNumber(saved.zoom, 1))), panX: finiteNumber(saved.panX, 0), panY: finiteNumber(saved.panY, 0), grid: saved.grid !== false }
              : { zoom: 1, panX: 0, panY: 0, grid: true });
          } catch {
            setCanvasMeta({ zoom: 1, panX: 0, panY: 0, grid: true });
          }
        }
      })
      .catch((error) => {
        if (!cancelled) showNotice(error.message);
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => { cancelled = true; };
  }, [selectedName, showNotice, agentRevision]);

  const saveDraft = useCallback(async (silent = true) => {
    const name = selectedNameRef.current;
    const snapshot = draftRef.current;
    if (!name || !snapshot || savingRef.current) return false;
    const payload = JSON.stringify(snapshot);
    if (payload === savedSignature) {
      return true;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const response = await fetch(`/local/particles/${encodeURIComponent(name)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: payload
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "파티클 시스템을 저장하지 못했습니다.");
      setSavedSignature(payload);
      await reload();
      if (!silent) showNotice(`"${name}" 파티클 시스템을 저장했습니다.`);
      return true;
    } catch (error) {
      showNotice(error.message);
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [reload, savedSignature, showNotice]);

  const { flush: flushParticle, status: particleStatus } = useAutoSaveResource({
    resourceKey: draft ? selectedName : "", revision: draft, active, isDirty: dirty, save: saveDraft, onError: showNotice
  });

  useEffect(() => {
    setEmitterNameEdit(emitter ? particleEmitterName(emitter, selectedEmitter) : "");
  }, [selectedEmitter, emitter?.name]);

  useEffect(() => {
    simulationRef.current.reset();
    accumulatorRef.current = 0;
  }, [selectedName]);

  useEffect(() => {
    const handleBeforeUnload = () => {
      if (!dirty || !selectedNameRef.current || !draftRef.current) return;
      void fetch(`/local/particles/${encodeURIComponent(selectedNameRef.current)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draftRef.current),
        keepalive: true
      }).catch(() => {});
    };
    const handleKeyDown = (event) => {
      if (hasEditingFocus(event)) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void flushParticle();
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    if (active) window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [active, dirty, saveDraft]);

  const updateDraft = (patch) => setDraft((current) => current ? { ...current, ...patch } : current);
  const updateEmitterFields = (patch) => {
    setDraft((current) => {
      if (!current || !Array.isArray(current.emitters) || !current.emitters[selectedEmitter]) return current;
      const emittersNext = [...current.emitters];
      emittersNext[selectedEmitter] = { ...emittersNext[selectedEmitter], ...patch };
      return { ...current, emitters: emittersNext };
    });
  };
  const updateEmitter = (field, value) => {
    updateEmitterFields({ [field]: value });
  };

  const updateEmitterAt = (index, field, value) => {
    setDraft((current) => {
      if (!current || !Array.isArray(current.emitters) || !current.emitters[index]) return current;
      const emittersNext = [...current.emitters];
      emittersNext[index] = { ...emittersNext[index], [field]: value };
      return { ...current, emitters: emittersNext };
    });
  };

  const addEmitter = () => {
    setDraft((current) => {
      if (!current) return current;
      const next = [...(Array.isArray(current.emitters) ? current.emitters : [])];
      const emitterNext = buildEmitter(next.length);
      next.push(emitterNext);
      setSelectedEmitter(next.length - 1);
      return { ...current, emitters: next };
    });
  };

  const removeEmitter = () => {
    removeEmitterAt(selectedEmitter);
  };

  const removeEmitterAt = (index) => {
    if (index < 0) return;
    setDraft((current) => {
      if (!current || !Array.isArray(current.emitters)) return current;
      const next = current.emitters.filter((_, emitterIndex) => emitterIndex !== index);
      setSelectedEmitter((currentIndex) => {
        if (currentIndex === index) return Math.max(0, Math.min(index, next.length - 1));
        if (currentIndex > index) return currentIndex - 1;
        return Math.min(currentIndex, Math.max(0, next.length - 1));
      });
      return { ...current, emitters: next };
    });
  };

  const duplicateEmitter = () => {
    if (!emitter) return;
    setDraft((current) => {
      if (!current) return current;
      const next = [...current.emitters];
      const copy = clone(emitter);
      let index = 1;
      let name = `${copy.name || "Emitter"}_copy`;
      while (next.some((entry) => entry.name === name)) name = `${copy.name || "Emitter"}_copy${++index}`;
      copy.name = name;
      copy["%Name"] = name;
      next.splice(selectedEmitter + 1, 0, copy);
      setSelectedEmitter(selectedEmitter + 1);
      return { ...current, emitters: next };
    });
  };

  const toggleEmitterField = (field) => {
    if (!emitter) return;
    updateEmitter(field, emitter[field] !== true);
  };

  const moveEmitter = (direction, indexOverride = selectedEmitter) => {
    setDraft((current) => {
      if (!current || !Array.isArray(current.emitters)) return current;
      const next = [...current.emitters];
      const sourceIndex = indexOverride;
      const targetIndex = sourceIndex + direction;
      if (targetIndex < 0 || targetIndex >= next.length) return current;
      [next[sourceIndex], next[targetIndex]] = [next[targetIndex], next[sourceIndex]];
      setSelectedEmitter(targetIndex);
      return { ...current, emitters: next };
    });
  };

  const commitEmitterName = () => {
    if (!emitter) return;
    if (emitterNameCancelRef.current) {
      emitterNameCancelRef.current = false;
      return;
    }
    const nextName = emitterNameEdit.trim();
    if (!nextName) {
      setEmitterNameEdit(particleEmitterName(emitter, selectedEmitter));
      showNotice("에미터 이름은 비워둘 수 없습니다.");
      return;
    }
    if (emitters.some((entry, index) => index !== selectedEmitter && particleEmitterName(entry, index) === nextName)) {
      setEmitterNameEdit(particleEmitterName(emitter, selectedEmitter));
      showNotice("중복된 에미터 이름입니다.");
      return;
    }
    setDraft((current) => {
      if (!current || !Array.isArray(current.emitters)) return current;
      const next = [...current.emitters];
      next[selectedEmitter] = { ...next[selectedEmitter], name: nextName, "%Name": nextName };
      return { ...current, emitters: next };
    });
  };

  const nameError = create ? resourceNameError(create.name, items, "파티클 시스템") : "";
  const createParticle = async (event) => {
    event.preventDefault();
    if (creating || !create?.name || nameError) return;
    setCreating(true);
    try {
      const data = await explorerRequest("/local/particles", { name: create.name, folderPath: create.folderPath });
      setCreate(null);
      await reload();
      setSelectedName(data.particle.name);
      explorerRef.current?.expandFolderPath(create.folderPath);
      showNotice(`"${data.particle.name}" 파티클 시스템을 생성했습니다.`);
    } catch (error) {
      showNotice(error.message);
    } finally {
      setCreating(false);
    }
  };

  const duplicateParticle = async (item, newName) => {
    const data = await explorerRequest("/local/particles/duplicate", { sourceName: item.name, newName });
    await reload();
    setSelectedName(data.particle.name);
    showNotice(`"${data.particle.name}" 파티클 시스템을 복제했습니다.`);
  };

  const renameParticle = async (item, newName) => {
    const data = await explorerRequest("/local/particles/rename", { sourceName: item.name, newName });
    await reload();
    setSelectedName(data.particle.name);
    showNotice(`"${item.name}"을(를) "${data.particle.name}"으로 이름 변경했습니다.`);
  };

  const deleteParticle = async (item) => {
    const response = await fetch(`/local/particles/${encodeURIComponent(item.name)}`, { method: "DELETE" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "파티클 시스템을 삭제하지 못했습니다.");
    await reload();
    if (selectedName === item.name) setSelectedName("");
    showNotice(`"${item.name}" 파티클 시스템을 삭제했습니다.`);
  };

  const createFolder = async (name, parentPath) => {
    const folder = await createExplorerFolder(name, parentPath);
    await reload();
    showNotice(`"${folder.name}" 폴더를 생성했습니다.`);
    return folder;
  };

  const deleteFolder = async (path, deleteContents) => {
    await deleteExplorerFolder("particle", path, deleteContents);
    await reload();
    showNotice(`"${path}" 폴더를 삭제했습니다.`);
  };

  const move = async (item, target) => {
    const result = await moveExplorerResource(item, target);
    if (result.moved) await reload();
    return result;
  };

  const persistCanvasMeta = (next) => {
    setCanvasMeta(next);
    if (selectedName) {
      try { localStorage.setItem(`gm_particle_meta_${selectedName}`, JSON.stringify(next)); } catch {}
    }
  };

  const requestPreview = useRef(/** @type {((force?: boolean) => void) | null} */ (null));
  const resetSimulation = () => {
    requestPreview.current?.();
    simulationRef.current.reset();
    accumulatorRef.current = 0;
    lastFrameRef.current = performance.now();
    setParticleCount(0);
  };

  const burstSimulation = () => {
    if (!draft) return;
    requestPreview.current?.();
    simulationRef.current.burst(draft, emitter ? [selectedEmitter] : undefined);
    setParticleCount(simulationRef.current.count);
  };

  const previewRef = useRef(null);
  const spriteIndex = useMemo(() => new Map(sprites.map(item => [item.name, item])), [sprites]);
  useLayoutEffect(() => {
    if (playing && !previewRef.current?.playing) lastFrameRef.current = performance.now();
    if (!playing) setFps(0);
    requestPreview.current?.();
    previewRef.current = { draft, selectedEmitter, canvasMeta, playing, simSpeed, showEmitterShape, showOrigin };
  }, [draft, selectedEmitter, canvasMeta, playing, simSpeed, showEmitterShape, showOrigin]);

  useTabEffect(() => {
    const canvas = canvasRef.current;
    const wrap = canvasWrapRef.current;
    if (!draft || !canvas || !wrap) return undefined;

    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) sizeRef.current = { width: Math.max(1, rect.width), height: Math.max(1, rect.height) };
      invalidate();
    });
    observer.observe(wrap);

    let animationFrame = 0;
    const invalidate = () => {
      if (!animationFrame && !context.lost) animationFrame = requestAnimationFrame(draw);
    };
    const context = watchCanvasContext(canvas, () => {
      lastFrameRef.current = performance.now();
      invalidate();
    }, () => { cancelAnimationFrame(animationFrame); animationFrame = 0; }, "2d");
    let fpsFrames = 0;
    let fpsStart = performance.now();
    lastFrameRef.current = performance.now();

    const getSpriteImage = (name, frameIndex) => {
      const item = spriteIndex.get(name);
      const frameCount = Math.max(1, Number(item?.frameCount || 1));
      const safeIndex = ((frameIndex % frameCount) + frameCount) % frameCount;
      const key = `${name}:${safeIndex}`;
      let image = spriteImageCacheRef.current.get(key);
      if (!image) {
        image = new Image();
        image.decoding = "async";
        image.onload = invalidate;
        image.src = `/local/sprites/${encodeURIComponent(name)}/frame/${safeIndex}`;
        spriteImageCacheRef.current.set(key, image);
      }
      return image;
    };

    const particles = [];
    const draw = (now) => {
      animationFrame = 0;
      if (context.lost) return;
      const preview = previewRef.current;
      const { selectedEmitter, playing, simSpeed, showEmitterShape, showOrigin } = preview;
      const draft = dragRef.current?.preview ?? preview.draft;
      const emitters = draft?.emitters ?? [];
      const canvasMeta = panRef.current?.preview ?? preview.canvasMeta;
      const width = sizeRef.current.width;
      const height = sizeRef.current.height;
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = "#181818";
      ctx.fillRect(0, 0, width, height);

      const zoom = canvasMeta.zoom;
      const backdropWidth = Math.max(1, finiteNumber(draft?.backdropWidth, 1366));
      const backdropHeight = Math.max(1, finiteNumber(draft?.backdropHeight, 768));
      const backdropX = (width - backdropWidth * zoom) / 2 + canvasMeta.panX;
      const backdropY = (height - backdropHeight * zoom) / 2 + canvasMeta.panY;

      if (canvasMeta.grid) {
        ctx.strokeStyle = "#303030";
        ctx.lineWidth = 1;
        const grid = Math.max(8, 32 * zoom);
        for (let x = backdropX % grid; x < width; x += grid) {
          ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke();
        }
        for (let y = backdropY % grid; y < height; y += grid) {
          ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke();
        }
      }

      if (draft?.showBackdrop) {
        ctx.fillStyle = `rgba(238,238,238,${finiteNumber(draft?.backdropImageOpacity, 0.5)})`;
        ctx.fillRect(backdropX, backdropY, backdropWidth * zoom, backdropHeight * zoom);
        ctx.strokeStyle = "#777777";
        ctx.strokeRect(backdropX, backdropY, backdropWidth * zoom, backdropHeight * zoom);
      }

      if (showOrigin) {
        const originX = backdropX + backdropWidth * zoom / 2 - finiteNumber(draft?.xorigin, 0) * zoom;
        const originY = backdropY + backdropHeight * zoom / 2 - finiteNumber(draft?.yorigin, 0) * zoom;
        ctx.save();
        ctx.strokeStyle = "#58A7FF";
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(originX - 12, originY); ctx.lineTo(originX + 12, originY); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(originX, originY - 12); ctx.lineTo(originX, originY + 12); ctx.stroke();
        ctx.restore();
      }

      if (draft && playing) {
        const elapsed = Math.min(250, now - lastFrameRef.current) * simSpeed;
        accumulatorRef.current += elapsed / PARTICLE_FIXED_STEP_MS;
        while (accumulatorRef.current >= 1) {
          simulationRef.current.update(PARTICLE_FIXED_STEP_MS / 1000, draft);
          accumulatorRef.current -= 1;
        }
      }
      lastFrameRef.current = now;

      // Reuse the draw list. Sorting the simulation itself changes spawn order.
      const live = simulationRef.current.particles;
      particles.length = live.length;
      for (let i = 0; i < live.length; i++) particles[i] = live[i];
      if (draft?.drawOrder === 1) particles.sort((a, b) => b.ageSteps - a.ageSteps);
      else particles.sort((a, b) => a.ageSteps - b.ageSteps);

      if (!particleScratchRef.current) {
        particleScratchRef.current = document.createElement("canvas");
        particleScratchRef.current.width = 64;
        particleScratchRef.current.height = 64;
      }
      const scratchCanvas = particleScratchRef.current;
      const scratchCtx = scratchCanvas.getContext("2d");

      for (const particle of particles) {
        const emitter = draft?.emitters?.[particle.emitterIndex];
        if (!emitter || emitter.enabled === false) continue;
        const ratio = Math.max(0, Math.min(1, particle.ageSteps / particle.lifetimeSteps));
        let rgba;
        if (ratio <= 0.5) rgba = mixAbgr(particle.startColour, particle.midColour, ratio * 2);
        else rgba = mixAbgr(particle.midColour, particle.endColour, (ratio - 0.5) * 2);
        const px = backdropX + backdropWidth * zoom / 2 - finiteNumber(draft?.xorigin, 0) * zoom + particle.x * zoom;
        const py = backdropY + backdropHeight * zoom / 2 - finiteNumber(draft?.yorigin, 0) * zoom + particle.y * zoom;
        const baseSize = Math.max(0.5, particle.size) * Math.sqrt(zoom);
        const widthSize = baseSize * particle.scaleX;
        const heightSize = baseSize * particle.scaleY;
        ctx.save();
        ctx.globalCompositeOperation = particle.additiveBlend ? "lighter" : "source-over";
        ctx.globalAlpha = rgba.a / 255;
        ctx.translate(px, py);
        ctx.rotate(((particle.orientationRelative ? particle.angle : 0) + particle.orientation) * Math.PI / 180);

        if (particle.spriteName) {
          const spriteItem = spriteIndex.get(particle.spriteName);
          const frameCount = Math.max(1, Number(spriteItem?.frameCount || 1));
          const frameIndex = emitter?.spriteAnimate
            ? Math.floor(ratio * frameCount) % frameCount
            : particle.spriteFrame % frameCount;
          const image = getSpriteImage(particle.spriteName, frameIndex);
          if (image.complete && image.naturalWidth > 0) {
            if (scratchCtx) {
              scratchCtx.clearRect(0, 0, 64, 64);
              scratchCtx.globalCompositeOperation = "source-over";
              if (emitter?.spriteStretch) {
                scratchCtx.drawImage(image, 0, 0, 64, 64);
              } else {
                const aspect = image.naturalHeight ? image.naturalWidth / image.naturalHeight : 1;
                if (aspect >= 1) {
                  const height = 64 / aspect;
                  scratchCtx.drawImage(image, 0, (64 - height) / 2, 64, height);
                } else {
                  const width = 64 * aspect;
                  scratchCtx.drawImage(image, (64 - width) / 2, 0, width, 64);
                }
              }
              scratchCtx.globalCompositeOperation = "source-in";
              scratchCtx.fillStyle = `rgb(${rgba.r}, ${rgba.g}, ${rgba.b})`;
              scratchCtx.fillRect(0, 0, 64, 64);
            }
            if (emitter?.spriteStretch) {
              ctx.drawImage(scratchCanvas, -widthSize, -heightSize, widthSize * 2, heightSize * 2);
            } else {
              const aspect = image.naturalHeight ? image.naturalWidth / image.naturalHeight : 1;
              ctx.drawImage(scratchCanvas, -widthSize * aspect, -heightSize, widthSize * 2 * aspect, heightSize * 2);
            }
          }
        } else {
          const texture = getBuiltinParticleTextureSource(particle.texture);
          const drawWidth = widthSize * 2 + 8;
          const drawHeight = heightSize * 2 + 8;
          if (scratchCtx) {
            scratchCtx.clearRect(0, 0, 64, 64);
            scratchCtx.globalCompositeOperation = "source-over";
            scratchCtx.drawImage(texture, 0, 0, 64, 64);
            scratchCtx.globalCompositeOperation = "source-in";
            scratchCtx.fillStyle = `rgb(${rgba.r}, ${rgba.g}, ${rgba.b})`;
            scratchCtx.fillRect(0, 0, 64, 64);
          }
          ctx.drawImage(scratchCanvas, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
        }
        ctx.restore();
      }

      if (showEmitterShape) {
        emitters.forEach((entry, index) => {
          if (entry.enabled === false) return;
          const rx = finiteNumber(entry.regionX, 0) * zoom;
          const ry = finiteNumber(entry.regionY, 0) * zoom;
          const rw = Math.max(1, finiteNumber(entry.regionW, 64)) * zoom;
          const rh = Math.max(1, finiteNumber(entry.regionH, 64)) * zoom;
          const cx = backdropX + backdropWidth * zoom / 2 - finiteNumber(draft?.xorigin, 0) * zoom + rx - rw / 2;
          const cy = backdropY + backdropHeight * zoom / 2 - finiteNumber(draft?.yorigin, 0) * zoom + ry - rh / 2;
          ctx.save();
          ctx.strokeStyle = index === selectedEmitter ? "#57C78A" : "rgba(180,180,180,0.75)";
          ctx.fillStyle = index === selectedEmitter ? "rgba(87,199,138,0.08)" : "rgba(255,255,255,0.025)";
          ctx.lineWidth = index === selectedEmitter ? 2 : 1;
          if (entry.shape === 1) {
            ctx.beginPath(); ctx.ellipse(cx + rw / 2, cy + rh / 2, rw / 2, rh / 2, 0, 0, Math.PI * 2);
          } else if (entry.shape === 2) {
            ctx.beginPath(); ctx.moveTo(cx + rw / 2, cy); ctx.lineTo(cx + rw, cy + rh / 2);
            ctx.lineTo(cx + rw / 2, cy + rh); ctx.lineTo(cx, cy + rh / 2); ctx.closePath();
          } else if (entry.shape === 3) {
            ctx.beginPath(); ctx.moveTo(cx, cy + rh / 2); ctx.lineTo(cx + rw, cy + rh / 2);
          } else {
            ctx.beginPath(); ctx.rect(cx, cy, rw, rh);
          }
          ctx.fill();
          ctx.stroke();
          if (index === selectedEmitter && entry.locked !== true) {
            ctx.fillStyle = "#57C78A";
            [[cx, cy], [cx + rw, cy], [cx, cy + rh], [cx + rw, cy + rh]].forEach(([x, y]) => {
              ctx.fillRect(x - 4, y - 4, 8, 8);
            });
          }
          ctx.restore();
        });
      }

      fpsFrames += 1;
      if (now - fpsStart >= 500) {
        if (playing) setFps(Math.round(fpsFrames * 1000 / (now - fpsStart)));
        setParticleCount(simulationRef.current.count);
        fpsFrames = 0;
        fpsStart = now;
      }
      if (playing) invalidate();
    };

    requestPreview.current = invalidate;
    invalidate();
    return () => {
      requestPreview.current = null;
      for (const image of spriteImageCacheRef.current.values()) image.onload = null;
      spriteImageCacheRef.current.clear();
      particleScratchRef.current = null;
      context.dispose();
      cancelAnimationFrame(animationFrame);
      observer.disconnect();
    };
  }, [Boolean(draft), selectedName, spriteIndex]);

  useTabEffect(() => {
    const handleKeyDown = (event) => {
      if (hasEditingFocus(event)) return;
      if (event.code === "Space" && !event.repeat) {
        spaceRef.current = true;
      }
    };
    const handleKeyUp = (event) => {
      if (event.code === "Space") spaceRef.current = false;
    };
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      spaceRef.current = false;
      panRef.current = dragRef.current = null;
      window.removeEventListener("keyup", handleKeyUp);
    };
  }, []);

  const handleCanvasWheel = (event) => {
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    const cursorX = event.clientX - rect.left;
    const cursorY = event.clientY - rect.top;
    const oldZoom = canvasMeta.zoom;
    const nextZoom = Math.min(4, Math.max(0.2, oldZoom * (event.deltaY < 0 ? 1.1 : 0.9)));
    const worldX = (cursorX - rect.width / 2 - canvasMeta.panX) / oldZoom;
    const worldY = (cursorY - rect.height / 2 - canvasMeta.panY) / oldZoom;
    persistCanvasMeta({
      ...canvasMeta,
      zoom: nextZoom,
      panX: cursorX - rect.width / 2 - worldX * nextZoom,
      panY: cursorY - rect.height / 2 - worldY * nextZoom
    });
  };

  const { wheel } = useStableHandlers({ wheel: handleCanvasWheel });
  useTabEffect(() => {
    const wrap = canvasWrapRef.current;
    if (!wrap) return;
    wrap.addEventListener("wheel", wheel, { passive: false });
    return () => wrap.removeEventListener("wheel", wheel);
  }, [wheel, Boolean(draft)]);

  const handleCanvasPointerDown = (event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const localX = event.clientX - rect.left;
    const localY = event.clientY - rect.top;
    event.currentTarget.setPointerCapture?.(event.pointerId);

    if (event.button === 1 || spaceRef.current || event.button === 2) {
      panRef.current = { x: event.clientX, y: event.clientY, panX: canvasMeta.panX, panY: canvasMeta.panY };
      if (event.button === 2) event.preventDefault();
      return;
    }
    if (event.button !== 0 || !emitter || emitter.locked === true) {
      panRef.current = { x: event.clientX, y: event.clientY, panX: canvasMeta.panX, panY: canvasMeta.panY };
      return;
    }

    const zoom = canvasMeta.zoom;
    const backdropWidth = Math.max(1, finiteNumber(draft?.backdropWidth, 1366));
    const backdropHeight = Math.max(1, finiteNumber(draft?.backdropHeight, 768));
    const rx = finiteNumber(emitter.regionX, 0) * zoom;
    const ry = finiteNumber(emitter.regionY, 0) * zoom;
    const rw = Math.max(1, finiteNumber(emitter.regionW, 64)) * zoom;
    const rh = Math.max(1, finiteNumber(emitter.regionH, 64)) * zoom;
    const regionLeft = (rect.width - backdropWidth * zoom) / 2 + canvasMeta.panX + backdropWidth * zoom / 2 - finiteNumber(draft?.xorigin, 0) * zoom + rx - rw / 2;
    const regionTop = (rect.height - backdropHeight * zoom) / 2 + canvasMeta.panY + backdropHeight * zoom / 2 - finiteNumber(draft?.yorigin, 0) * zoom + ry - rh / 2;

    const handles = [
      { name: "nw", x: regionLeft, y: regionTop },
      { name: "ne", x: regionLeft + rw, y: regionTop },
      { name: "sw", x: regionLeft, y: regionTop + rh },
      { name: "se", x: regionLeft + rw, y: regionTop + rh }
    ];
    for (const handle of handles) {
      if (Math.abs(localX - handle.x) <= 8 && Math.abs(localY - handle.y) <= 8) {
        dragRef.current = {
          mode: `resize-${handle.name}`,
          x: event.clientX,
          y: event.clientY,
          regionX: finiteNumber(emitter.regionX, 0),
          regionY: finiteNumber(emitter.regionY, 0),
          regionW: finiteNumber(emitter.regionW, 64),
          regionH: finiteNumber(emitter.regionH, 64),
          zoom
        };
        return;
      }
    }
    if (localX >= regionLeft && localX <= regionLeft + rw && localY >= regionTop && localY <= regionTop + rh) {
      dragRef.current = {
        mode: "move",
        x: event.clientX,
        y: event.clientY,
        regionX: finiteNumber(emitter.regionX, 0),
        regionY: finiteNumber(emitter.regionY, 0),
        regionW: finiteNumber(emitter.regionW, 64),
        regionH: finiteNumber(emitter.regionH, 64),
        zoom
      };
      return;
    }
    panRef.current = { x: event.clientX, y: event.clientY, panX: canvasMeta.panX, panY: canvasMeta.panY };
  };

  const handleCanvasPointerMove = (event) => {
    if (dragRef.current && emitter) {
      const drag = dragRef.current;
      const dx = (event.clientX - drag.x) / drag.zoom;
      const dy = (event.clientY - drag.y) / drag.zoom;
      const preview = patch => {
        const next = draft.emitters.slice();
        next[selectedEmitter] = { ...emitter, ...patch };
        drag.patch = patch;
        requestPreview.current?.();
        drag.preview = { ...draft, emitters: next };
      };
      if (drag.mode === "move") {
        preview({ regionX: drag.regionX + dx, regionY: drag.regionY + dy });
        return;
      }
      const west = drag.mode.endsWith("w");
      const east = drag.mode.endsWith("e");
      const north = drag.mode.startsWith("resize-n");
      const south = drag.mode.startsWith("resize-s");
      let regionX = drag.regionX;
      let regionY = drag.regionY;
      let regionW = drag.regionW;
      let regionH = drag.regionH;
      if (east) regionW = Math.max(1, drag.regionW + dx);
      if (west) {
        regionW = Math.max(1, drag.regionW - dx);
        regionX = drag.regionX + dx;
      }
      if (south) regionH = Math.max(1, drag.regionH + dy);
      if (north) {
        regionH = Math.max(1, drag.regionH - dy);
        regionY = drag.regionY + dy;
      }
      preview({ regionX, regionY, regionW, regionH });
      return;
    }
    const pan = panRef.current;
    if (!pan) return;
    requestPreview.current?.();
    pan.preview = {
      ...canvasMeta,
      panX: pan.panX + event.clientX - pan.x,
      panY: pan.panY + event.clientY - pan.y
    };
  };

  useTabEffect(() => {
    const cancel = () => { requestPreview.current?.(); panRef.current = dragRef.current = null; };
    window.addEventListener("blur", cancel);
    return () => { window.removeEventListener("blur", cancel); cancel(); };
  }, []);

  const handleCanvasPointerUp = event => {
    requestPreview.current?.();
    const pan = panRef.current;
    const drag = dragRef.current;
    panRef.current = dragRef.current = null;
    if (event.type !== "pointerup") return;
    if (pan?.preview) persistCanvasMeta(pan.preview);
    if (drag?.patch && Object.keys(drag.patch).some(key => drag.patch[key] !== drag[key])) {
      updateEmitterFields(drag.patch);
    }
  };

  const changeExplorerWidth = (width) => {
    setExplorerWidth(width);
    try { localStorage.setItem("gm_particle_explorer_width", String(width)); } catch {}
  };
  const changeInspectorWidth = (width) => {
    setInspectorWidth(width);
    try { localStorage.setItem("gm_particle_inspector_width", String(width)); } catch {}
  };
  const changeLeftPanelWidth = (width) => {
    setLeftPanelWidth(width);
    try { localStorage.setItem("gm_particle_left_width", String(width)); } catch {}
  };
  const statusText = particleStatus === "error" ? "저장 실패" : saving ? "저장 중..." : dirty ? "수정됨" : "저장됨";

  return (
    <div className="h-full min-h-0">
      <ResourceExplorerTree
        ref={explorerRef}
        storageKey="gm_particle_explorer"
        resourceType="particle"
        resourceLabel="파티클 시스템"
        createActionLabel="새 파티클 시스템"
        items={items}
        folders={folders}
        selectedName={selectedName}
        renderItemIcon={renderItemIcon}
        renderItemMeta={renderItemMeta}
        onSelect={(item) => setSelectedName(item.name)}
        onOpenCreateModal={(folderPath, options) => setCreate({ folderPath, options, name: "" })}
        onDuplicate={duplicateParticle}
        onRename={renameParticle}
        onDelete={deleteParticle}
        onCreateFolder={createFolder}
        onDeleteFolder={deleteFolder}
        onLoadFolderContents={readParticleFolderContents}
        onMove={move}
        onNotice={showNotice}
        emptyMessage={loadError || "아직 파티클 시스템이 없습니다. '+ 새 파티클 시스템'으로 만들거나 '모든 폴더 보기'를 켜보세요."}
        loading={loading}
        toolbar={
          <div className="ml-auto flex items-center gap-1.5">
            <button type="button" onClick={() => void reload()} className="secondary-button !h-8 !min-h-8 !px-2" title="새로고침"><RefreshCw size={14} /> 새로고침</button>
            <button type="button" onClick={() => void flushParticle()} disabled={!dirty || saving} className="secondary-button !h-8 !min-h-8 !px-2"><Save size={14} /> 저장</button>
          </div>
        }
        listFooter={loading && <p role="status" className="p-3 text-center text-xs text-[#9E9E9E]">파티클 시스템 불러오는 중...</p>}
        splitPanelWidth={explorerWidth}
        splitPanelDefaultWidth={220}
        splitPanelMinWidth={180}
        splitPanelMaxWidth={480}
        splitPanelLabel="파티클 탐색기 너비 조절"
        onSplitPanelWidthChange={changeExplorerWidth}
      >
        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          <section className="flex shrink-0 flex-col overflow-hidden border-l border-[#141414] bg-[#242424]" style={{ width: leftPanelWidth }}>
            <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[#141414] px-3">
              <Sparkles size={16} className="shrink-0 text-[#84C9A1]" />
              <div className="min-w-0">
                <h2 className="truncate text-[13px] font-bold text-[#EFEFEF]">{selectedName || "Particle System"}</h2>
                <p className="truncate text-[10px] text-[#9E9E9E]">{selected?.folderPath || "(루트)"} · {statusText}</p>
              </div>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              {detailLoading ? (
                <div className="grid h-32 place-items-center text-[11px] text-[#9E9E9E]">불러오는 중...</div>
              ) : !draft ? (
                <div className="text-center text-[11px] text-[#9E9E9E]">파티클 시스템을 선택하세요.</div>
              ) : (
                <div className="space-y-3">
                  <details open className="rounded-[3px] border border-[#3A3A3A]">
                    <summary className="cursor-pointer select-none px-2 py-2 text-[11px] font-bold text-[#D8D8D8]">System</summary>
                    <div className="space-y-3 border-t border-[#3A3A3A] p-2">
                  <div className="grid grid-cols-2 gap-2">
                    <Field label="Backdrop Width"><DeferredNumberInput value={draft.backdropWidth ?? 1366} min={0} integer className="field h-8 !px-1.5" fallback={1366} onCommit={(value) => updateDraft({ backdropWidth: value })} /></Field>
                    <Field label="Backdrop Height"><DeferredNumberInput value={draft.backdropHeight ?? 768} min={0} integer className="field h-8 !px-1.5" fallback={768} onCommit={(value) => updateDraft({ backdropHeight: value })} /></Field>
                    <Field label="X Origin"><DeferredNumberInput value={draft.xorigin ?? 0} className="field h-8 !px-1.5" onCommit={(value) => updateDraft({ xorigin: value })} /></Field>
                    <Field label="Y Origin"><DeferredNumberInput value={draft.yorigin ?? 0} className="field h-8 !px-1.5" onCommit={(value) => updateDraft({ yorigin: value })} /></Field>
                    <Field label="X Offset"><DeferredNumberInput value={draft.backdropXOffset ?? 0} className="field h-8 !px-1.5" onCommit={(value) => updateDraft({ backdropXOffset: value })} /></Field>
                    <Field label="Y Offset"><DeferredNumberInput value={draft.backdropYOffset ?? 0} className="field h-8 !px-1.5" onCommit={(value) => updateDraft({ backdropYOffset: value })} /></Field>
                  </div>
                  <Field label="Draw Order">
                    <select className="field h-8" value={draft.drawOrder ?? 0} onChange={(event) => updateDraft({ drawOrder: Number(event.target.value) })}>
                      <option value={0}>0 — Oldest First</option>
                      <option value={1}>1 — Newest First</option>
                    </select>
                  </Field>
                  <Field label="Backdrop Image">
                    <input className="field h-8" value={draft.backdropImagePath ?? ""} onChange={(event) => updateDraft({ backdropImagePath: event.target.value })} />
                  </Field>
                  <Field label="Backdrop Image Opacity">
                    <DeferredNumberInput value={draft.backdropImageOpacity ?? 0.5} min={0} max={1} fallback={0.5} onCommit={(value) => updateDraft({ backdropImageOpacity: value })} />
                  </Field>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      ["showBackdrop", "Show Backdrop"],
                      ["showBackdropImage", "Show Image"]
                    ].map(([field, label]) => (
                      <label key={field} className="flex h-8 items-center gap-2 rounded-[3px] border border-[#3A3A3A] px-2 text-[11px] text-[#CCCCCC]">
                        <input type="checkbox" checked={draft[field] === true} onChange={(event) => updateDraft({ [field]: event.target.checked })} />
                        {label}
                      </label>
                    ))}
                  </div>
                    </div>
                  </details>

                  <div className="border-t border-[#3A3A3A] pt-3">
                    <div className="mb-2 flex items-center gap-1.5">
                      <span className="field-label">Emitters ({emitters.length})</span>
                      <button type="button" onClick={addEmitter} className="secondary-button ml-auto !h-7 !min-h-7 !px-2"><Plus size={12} /> Add</button>
                    </div>
                    <div className="space-y-1">
                      {emitters.map((entry, index) => (
                        <div
                          key={`${entry.name || "Emitter"}-${index}`}
                          onClick={() => setSelectedEmitter(index)}
                          className={`flex h-8 w-full items-center gap-1 rounded-[3px] border px-1 text-left text-[11px] ${index === selectedEmitter ? "border-[#5A9773] bg-[#344A3E] text-[#E9F4EE]" : "border-[#3A3A3A] bg-[#202020] text-[#CCCCCC] hover:bg-[#343434]"}`}
                        >
                          <button
                            type="button"
                            className="grid h-4 w-4 shrink-0 place-items-center"
                            title={entry.enabled === false ? "Enable emitter" : "Disable emitter"}
                            onClick={(event) => { event.stopPropagation(); updateEmitterAt(index, "enabled", entry.enabled !== true); }}
                          >
                            {entry.enabled === false ? <EyeOff size={12} className="text-[#777]" /> : <Eye size={12} className="text-[#84C9A1]" />}
                          </button>
                          <button
                            type="button"
                            className="grid h-4 w-4 shrink-0 place-items-center"
                            title={entry.locked === true ? "Unlock emitter" : "Lock emitter"}
                            onClick={(event) => { event.stopPropagation(); updateEmitterAt(index, "locked", entry.locked !== true); }}
                          >
                            {entry.locked === true ? <Lock size={12} className="text-[#D3A45C]" /> : <Unlock size={12} className="text-[#888]" />}
                          </button>
                          <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: rgbaCss(entry.editorColour ?? entry.startColour) }} />
                          {index === selectedEmitter ? (
                            <input
                              className="h-6 min-w-0 flex-1 border-0 bg-transparent px-1 text-[11px] text-inherit outline-none"
                              value={emitterNameEdit}
                              onFocus={(event) => event.stopPropagation()}
                              onChange={(event) => setEmitterNameEdit(event.target.value)}
                              onBlur={commitEmitterName}
                              onKeyDown={(event) => {
                                if (event.nativeEvent.isComposing) return;
                                if (event.key === "Enter") {
                                  event.preventDefault();
                                  event.currentTarget.blur();
                                } else if (event.key === "Escape") {
                                  event.preventDefault();
                                  emitterNameCancelRef.current = true;
                                  setEmitterNameEdit(particleEmitterName(entry, index));
                                  event.currentTarget.blur();
                                }
                              }}
                            />
                          ) : (
                            <span className="min-w-0 flex-1 truncate">{particleEmitterName(entry, index)}</span>
                          )}
                          <button type="button" className="grid h-4 w-4 shrink-0 place-items-center text-[#AAA]" title="Move up" onClick={(event) => { event.stopPropagation(); moveEmitter(-1, index); }} disabled={index === 0}><ArrowUp size={10} /></button>
                          <button type="button" className="grid h-4 w-4 shrink-0 place-items-center text-[#AAA]" title="Move down" onClick={(event) => { event.stopPropagation(); moveEmitter(1, index); }} disabled={index === emitters.length - 1}><ArrowDown size={10} /></button>
                          <button type="button" className="grid h-4 w-4 shrink-0 place-items-center text-[#B77A7A] hover:text-[#E18A8A]" title="Remove emitter" onClick={(event) => { event.stopPropagation(); removeEmitterAt(index); }}><Trash2 size={10} /></button>
                        </div>
                      ))}
                      {!emitters.length && <div className="py-3 text-center text-[10px] text-[#777777]">No emitters</div>}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </section>
          <PanelResizeHandle
            width={leftPanelWidth}
            defaultWidth={220}
            minWidth={180}
            maxWidth={340}
            direction="left"
            label="파티클 시스템 패널 너비 조절"
            onWidthChange={changeLeftPanelWidth}
          />

          <section className="flex min-h-0 min-w-[240px] flex-1 flex-col overflow-hidden bg-[#1D1D1D]">
            <header className="flex h-10 shrink-0 items-center gap-2 border-b border-[#343434] px-2">
              <button type="button" onClick={() => setPlaying((value) => !value)} className="secondary-button !h-7 !min-h-7 !px-2" title={playing ? "Pause" : "Play"}>
                {playing ? <Pause size={12} /> : <Play size={12} />}
              </button>
              <button type="button" onClick={resetSimulation} className="secondary-button !h-7 !min-h-7 !px-2" title="Reset"><RotateCcw size={12} /></button>
              {emitter?.mode === 1 && (
                <button type="button" onClick={burstSimulation} className="secondary-button !h-7 !min-h-7 !px-2 text-[10px]" title="Burst">
                  <Zap size={12} /> Burst
                </button>
              )}
              <select className="field !h-7 !min-h-7 !px-1 text-[10px]" value={simSpeed} onChange={(event) => setSimSpeed(Number(event.target.value))}>
                {[0.25, 0.5, 1, 2].map((speed) => <option key={speed} value={speed}>{speed}x</option>)}
              </select>
              <button type="button" onClick={() => persistCanvasMeta({ ...canvasMeta, grid: !canvasMeta.grid })} className="secondary-button !h-7 !min-h-7 !px-2 text-[10px]">{canvasMeta.grid ? "Grid On" : "Grid Off"}</button>
              <button type="button" onClick={() => setShowEmitterShape((value) => !value)} className="secondary-button !h-7 !min-h-7 !px-2" title="Emitter shape"><Sparkles size={12} /></button>
              <button type="button" onClick={() => setShowOrigin((value) => !value)} className="secondary-button !h-7 !min-h-7 !px-2" title="Origin"><Crosshair size={12} /></button>
              <button type="button" onClick={() => persistCanvasMeta({ zoom: 1, panX: 0, panY: 0, grid: canvasMeta.grid })} className="secondary-button !h-7 !min-h-7 !px-2 text-[10px]">Center</button>
              <span className="ml-auto whitespace-nowrap text-[10px] text-[#999999]">{particleCount} particles · {fps} FPS · {Math.round(canvasMeta.zoom * 100)}%</span>
            </header>
            <div
              ref={canvasWrapRef}
              className="relative min-h-0 flex-1 overflow-hidden"
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerUp}
              onPointerCancel={handleCanvasPointerUp}
              onLostPointerCapture={handleCanvasPointerUp}
            >
              <canvas ref={canvasRef} className="block h-full w-full" />
            </div>
          </section>

          <PanelResizeHandle
            width={inspectorWidth}
            defaultWidth={300}
            minWidth={220}
            maxWidth={420}
            direction="right"
            label="파티클 에미터 인스펙터 너비 조절"
            onWidthChange={changeInspectorWidth}
          />
          <section className="flex shrink-0 flex-col overflow-hidden border-l border-[#343434] bg-[#242424]" style={{ width: inspectorWidth }}>
            <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[#141414] px-3">
              <div className="min-w-0">
                <h2 className="truncate text-[13px] font-bold text-[#EFEFEF]">{emitter ? particleEmitterName(emitter, selectedEmitter) : "Emitter"}</h2>
                <p className="text-[10px] text-[#9E9E9E]">{emitter ? `GMPSEmitter · ${MODE_LABELS[emitter.mode] || "Stream"}` : "선택된 에미터 없음"}</p>
              </div>
              {emitter && (
                <div className="ml-auto flex items-center gap-1">
                  <button type="button" onClick={duplicateEmitter} className="secondary-button !h-7 !min-h-7 !px-2" title="에미터 복제"><Copy size={12} /></button>
                  <button type="button" onClick={removeEmitter} className="secondary-button !h-7 !min-h-7 !px-2" title="에미터 삭제"><Trash2 size={12} /></button>
                </div>
              )}
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              {!emitter ? (
                <div className="text-center text-[11px] text-[#9E9E9E]">에미터를 추가하거나 선택하세요.</div>
              ) : (
                <div className="space-y-3">
                  <details open className="rounded-[3px] border border-[#3A3A3A]">
                    <summary className="cursor-pointer select-none px-2 py-2 text-[11px] font-bold text-[#D8D8D8]">Emitter & Timing</summary>
                    <div className="space-y-3 border-t border-[#3A3A3A] p-2">
                  <Field label="Name">
                    <input className="field h-8" value={emitter.name || ""} onChange={(event) => {
                      updateEmitter("name", event.target.value);
                      setDraft((current) => {
                        if (!current) return current;
                        const next = [...current.emitters];
                        next[selectedEmitter] = { ...next[selectedEmitter], ["%Name"]: event.target.value };
                        return { ...current, emitters: next };
                      });
                    }} />
                  </Field>
                  <div className="grid grid-cols-2 gap-2">
                    <Field label="Mode">
                      <select className="field h-8" value={emitter.mode ?? 0} onChange={(event) => updateEmitter("mode", Number(event.target.value))}>
                        {MODE_LABELS.map((label, index) => <option key={label} value={index}>{label}</option>)}
                      </select>
                    </Field>
                    <Field label="Shape">
                      <select className="field h-8" value={emitter.shape ?? 0} onChange={(event) => updateEmitter("shape", Number(event.target.value))}>
                        {SHAPE_LABELS.map((label, index) => <option key={label} value={index}>{label}</option>)}
                      </select>
                    </Field>
                    <Field label="Distribution">
                      <select className="field h-8" value={emitter.distribution ?? 0} onChange={(event) => updateEmitter("distribution", Number(event.target.value))}>
                        {DISTRIBUTION_LABELS.map((label, index) => <option key={label} value={index}>{label}</option>)}
                      </select>
                    </Field>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      ["enabled", "Enabled"], ["locked", "Locked"], ["additiveBlend", "Additive"],
                      ["editorDrawShape", "Editor Shape"], ["spriteAnimate", "Animate"],
                      ["spriteRandom", "Random"], ["spriteStretch", "Stretch"], ["orientationRelative", "Orientation Relative"]
                    ].map(([field, label]) => (
                      <label key={field} className="flex h-8 items-center gap-2 rounded-[3px] border border-[#3A3A3A] px-2 text-[10px] text-[#CCCCCC]">
                        <input type="checkbox" checked={emitter[field] === true} onChange={(event) => updateEmitter(field, event.target.checked)} />
                        {label}
                      </label>
                    ))}
                  </div>
                    </div>
                  </details>

                  <details open className="rounded-[3px] border border-[#3A3A3A]">
                    <summary className="cursor-pointer select-none px-2 py-2 text-[11px] font-bold text-[#D8D8D8]">Region & Shape</summary>
                    <div className="border-t border-[#3A3A3A] p-2">
                    <div className="grid grid-cols-2 gap-2">
                      {[
                        ["regionX", "X"], ["regionY", "Y"], ["regionW", "Width"], ["regionH", "Height"]
                      ].map(([field, label]) => (
                        <Field key={field} label={label}>
                          <DeferredNumberInput
                            value={emitter[field] ?? 0}
                            min={field === "regionW" || field === "regionH" ? 0 : undefined}
                            fallback={0}
                            onCommit={(value) => updateEmitter(field, value)}
                          />
                        </Field>
                      ))}
                    </div>
                  </div>
                  </details>

                  <details open className="rounded-[3px] border border-[#3A3A3A]">
                    <summary className="cursor-pointer select-none px-2 py-2 text-[11px] font-bold text-[#D8D8D8]">Colour & Life</summary>
                    <div className="border-t border-[#3A3A3A] p-2">
                    <div className="grid grid-cols-2 gap-2">
                      {[
                        ["lifetimeMin", "Lifetime Min"], ["lifetimeMax", "Lifetime Max"],
                        ["emitCount", "Emit Count"], ["emitDelayMin", "Delay Min"], ["emitDelayMax", "Delay Max"],
                        ["emitIntervalMin", "Interval Min"], ["emitIntervalMax", "Interval Max"]
                      ].map(([field, label]) => (
                        <Field key={field} label={label}>
                          <DeferredNumberInput
                            value={emitter[field] ?? (field === "emitCount" ? 1 : 0)}
                            min={field === "emitCount" ? undefined : 0}
                            integer={field === "emitCount"}
                            fallback={field === "emitCount" ? 1 : 0}
                            onCommit={(value) => updateEmitter(field, value)}
                          />
                        </Field>
                      ))}
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      <Field label="Head Position"><DeferredNumberInput value={emitter.headPosition ?? 0} min={0} max={1} fallback={0} onCommit={(value) => updateEmitter("headPosition", value)} /></Field>
                      <Field label="Delay Units"><select className="field h-8" value={emitter.emitDelayUnits ?? 0} onChange={(event) => updateEmitter("emitDelayUnits", Number(event.target.value))}>{UNIT_LABELS.map((label, index) => <option key={label} value={index}>{label}</option>)}</select></Field>
                      <Field label="Interval Units"><select className="field h-8" value={emitter.emitIntervalUnits ?? 0} onChange={(event) => updateEmitter("emitIntervalUnits", Number(event.target.value))}>{UNIT_LABELS.map((label, index) => <option key={label} value={index}>{label}</option>)}</select></Field>
                    </div>
                  </div>

                  </details>

                  <details open className="rounded-[3px] border border-[#3A3A3A]">
                    <summary className="cursor-pointer select-none px-2 py-2 text-[11px] font-bold text-[#D8D8D8]">Movement & Gravity</summary>
                    <div className="border-t border-[#3A3A3A] p-2">
                    <div className="grid grid-cols-2 gap-2">
                      {[
                        ["directionMin", "Direction Min"], ["directionMax", "Direction Max"], ["directionIncrease", "Direction Increase"], ["directionWiggle", "Direction Wiggle"],
                        ["speedMin", "Speed Min"], ["speedMax", "Speed Max"], ["speedIncrease", "Speed Increase"], ["speedWiggle", "Speed Wiggle"],
                        ["gravityDirection", "Gravity Direction"], ["gravityForce", "Gravity Force"]
                      ].map(([field, label]) => (
                        <Field key={field} label={label}>
                          <DeferredNumberInput
                            value={emitter[field] ?? 0}
                            min={field.endsWith("Wiggle") ? 0 : undefined}
                            fallback={0}
                            onCommit={(value) => updateEmitter(field, value)}
                          />
                        </Field>
                      ))}
                    </div>
                  </div>
                  </details>

                  <details className="rounded-[3px] border border-[#3A3A3A]">
                    <summary className="cursor-pointer select-none px-2 py-2 text-[11px] font-bold text-[#D8D8D8]">Size & Scale</summary>
                    <div className="border-t border-[#3A3A3A] p-2">
                    <div className="grid grid-cols-2 gap-2">
                      {[
                        ["sizeMin", "Size Min"], ["sizeMax", "Size Max"], ["sizeIncrease", "Size Increase"], ["sizeWiggle", "Size Wiggle"],
                        ["scaleX", "Scale X"], ["scaleY", "Scale Y"], ["orientationMin", "Orientation Min"], ["orientationMax", "Orientation Max"],
                        ["orientationIncrease", "Orientation Increase"], ["orientationWiggle", "Orientation Wiggle"]
                      ].map(([field, label]) => (
                        <Field key={field} label={label}>
                          <DeferredNumberInput
                            value={emitter[field] ?? (field === "scaleX" || field === "scaleY" ? 1 : field === "sizeMin" || field === "sizeMax" ? 1 : 0)}
                            min={field === "sizeMin" || field === "sizeMax" || field === "sizeWiggle" || field === "orientationWiggle" ? 0 : undefined}
                            fallback={field === "scaleX" || field === "scaleY" ? 1 : field === "sizeMin" || field === "sizeMax" ? 1 : 0}
                            onCommit={(value) => updateEmitter(field, value)}
                          />
                        </Field>
                      ))}
                    </div>
                  </div>
                  </details>

                  <details open className="rounded-[3px] border border-[#3A3A3A]">
                    <summary className="cursor-pointer select-none px-2 py-2 text-[11px] font-bold text-[#D8D8D8]">Colour & Life</summary>
                    <div className="border-t border-[#3A3A3A] p-2">
                    <div className="grid grid-cols-2 gap-2">
                      {[
                        ["startColour", "Start"], ["midColour", "Middle"], ["endColour", "End"], ["editorColour", "Editor"]
                      ].map(([field, label]) => (
                        <Field key={field} label={label}>
                          <input type="color" className="h-8 w-full rounded-[3px] border border-[#4A4A4A] bg-[#202020] p-1" value={abgrToHex(emitter[field] ?? 4294967295)} onChange={(event) => updateEmitter(field, hexToAbgr(event.target.value, emitter[field] ?? 4294967295))} />
                        </Field>
                      ))}
                    </div>
                    <div className="mt-2 h-5 rounded-[3px] border border-[#454545]" style={{ background: `linear-gradient(90deg, ${rgbaCss(emitter.startColour)}, ${rgbaCss(emitter.midColour)}, ${rgbaCss(emitter.endColour)})` }} />
                    <div className="mt-2 space-y-2">
                      {[
                        ["startColour", "Start"], ["midColour", "Middle"], ["endColour", "End"]
                      ].map(([field, label]) => {
                        const rgba = abgrUint32ToRgba(emitter[field] ?? 4294967295);
                        return (
                          <Field key={field} label={`${label} Alpha ${rgba.a}`}>
                            <input type="range" min="0" max="255" value={rgba.a} onChange={(event) => updateEmitter(field, withAbgrAlpha(emitter[field] ?? 4294967295, Number(event.target.value)))} />
                          </Field>
                        );
                      })}
                    </div>
                  </div>
                  </details>

                  <details className="rounded-[3px] border border-[#3A3A3A]">
                    <summary className="cursor-pointer select-none px-2 py-2 text-[11px] font-bold text-[#D8D8D8]">Texture & Sprite</summary>
                    <div className="border-t border-[#3A3A3A] p-2">
                    <div className="mb-2 grid grid-cols-4 gap-1.5">
                      {TEXTURE_LABELS.map((label, index) => (
                        <button
                          type="button"
                          key={label}
                          title={`${index}: ${label}`}
                          onClick={() => updateEmitterFields({ texture: index, spriteId: null })}
                          className={`flex min-w-0 flex-col items-center rounded-[3px] border bg-[#1E1E1E] px-1 py-1 ${emitter.spriteId == null && emitter.texture === index ? "border-[#64B98A] ring-1 ring-[#64B98A]/40" : "border-[#454545]"}`}
                        >
                          <img
                            src={`/particle_shapes/${index}.png`}
                            alt={label}
                            className="h-9 w-9 object-contain"
                            draggable="false"
                          />
                          <span className="mt-0.5 w-full truncate text-center text-[10px] leading-4 text-[#D8D8D8]">{label}</span>
                        </button>
                      ))}
                    </div>
                    <select
                      className="field h-8"
                      value={emitter.spriteId?.name || ""}
                      onChange={(event) => {
                        const sprite = sprites.find((item) => item.name === event.target.value);
                        updateEmitter("spriteId", sprite ? { name: sprite.name, path: sprite.path || `sprites/${sprite.name}/${sprite.name}.yy` } : null);
                      }}
                    >
                      <option value="">None</option>
                      {sprites.map((sprite) => <option key={sprite.name} value={sprite.name}>{sprite.name}</option>)}
                    </select>
                  </div>
                  </details>

                  <details className="rounded-[3px] border border-[#3A3A3A]">
                    <summary className="cursor-pointer select-none px-2 py-2 text-[11px] font-bold text-[#D8D8D8]">Sub-Emitters / Links</summary>
                    <div className="border-t border-[#3A3A3A] p-2">
                    <div className="space-y-2">
                      <Field label="GMPresetName"><DeferredInput className="field h-8" value={emitter.GMPresetName ?? ""} onCommit={(rawValue) => updateEmitter("GMPresetName", rawValue || null)} /></Field>
                      <Field label="Linked Emitter"><input className="field h-8" value={emitter.linkedEmitter ?? ""} onChange={(event) => updateEmitter("linkedEmitter", event.target.value || null)} /></Field>
                      <Field label="Spawn On Update Count"><DeferredNumberInput value={emitter.spawnOnUpdateCount ?? 1} min={0} integer fallback={1} onCommit={(value) => updateEmitter("spawnOnUpdateCount", value)} /></Field>
                      <Field label="Spawn On Update Preset"><input className="field h-8" value={emitter.spawnOnUpdateGMPreset ?? ""} onChange={(event) => updateEmitter("spawnOnUpdateGMPreset", event.target.value)} /></Field>
                      <Field label="Spawn On Death Count"><DeferredNumberInput value={emitter.spawnOnDeathCount ?? 1} min={0} integer fallback={1} onCommit={(value) => updateEmitter("spawnOnDeathCount", value)} /></Field>
                      <Field label="Spawn On Death Preset"><input className="field h-8" value={emitter.spawnOnDeathGMPreset ?? ""} onChange={(event) => updateEmitter("spawnOnDeathGMPreset", event.target.value)} /></Field>
                    </div>
                  </div>
                  </details>
                </div>
              )}
            </div>
          </section>
        </div>
      </ResourceExplorerTree>

      {create && (
        <ResourceExplorerDialog
          title="새 파티클 시스템"
          action="생성"
          busy={creating}
          disabled={!create.name || Boolean(nameError)}
          onClose={() => setCreate(null)}
          onSubmit={createParticle}
        >
          <div className="space-y-4">
            <label className="block">
              <span className="field-label mb-1.5">파티클 시스템 이름</span>
              <input className="field h-9" data-explorer-focus placeholder="ParticleSystem1" value={create.name}
                onChange={(event) => setCreate({ ...create, name: event.target.value })} />
              {nameError && <div className="mt-1 text-[10px] text-[#FF9C9C]">{nameError}</div>}
            </label>
            <label className="block">
              <span className="field-label mb-1.5">폴더</span>
              <select className="field h-9" value={create.folderPath} onChange={(event) => setCreate({ ...create, folderPath: event.target.value })}>
                {create.options.map((path) => <option key={path} value={path}>{path || "(루트)"}</option>)}
              </select>
            </label>
          </div>
        </ResourceExplorerDialog>
      )}

      {notice && <div role="status" className="fixed bottom-4 right-4 z-[10060] rounded-[3px] border border-[#36A364] bg-[#252525] px-3 py-2 text-[11px] text-[#DCDCDC] shadow-lg">{notice}</div>}
    </div>
  );
}
