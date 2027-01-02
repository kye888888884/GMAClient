import { projectSetting } from "../utils/workspace";
import { readMetadata, writeMetadata } from "../utils/workspace";
import { useAgentResource, useAgentChanges } from "../utils/agentChanges";
import { resourceItems } from "../utils/resourceItems";
import { hasEditingFocus } from "../utils/editorKeys";
import { useWorkspaceSave } from "../utils/useAutoSaveResource";
import { useStableHandlers } from "../utils/useStableHandlers";
import { memo, useLayoutEffect, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Eye,
  EyeOff,
  Grid3X3,
  Image,
  Pause,
  Play,
  Plus,
  RotateCw,
  RefreshCw,
  Redo2,
  Repeat,
  Save,
  SkipBack,
  SkipForward,
  Trash2,
  Undo2
} from "lucide-react";
import ResourceExplorerTree, { ResourceExplorerDialog, resourceNameError } from "./ResourceExplorerTree";
import { createExplorerFolder, deleteExplorerFolder, explorerRequest, moveExplorerResource, readFolderContents } from "./resourceExplorerApi";
import { SequenceNumberInput as DeferredNumberInput, PropertyIcon, SequenceColourPicker } from "./SequencePropertyFields";
import {
  evaluateRealTrack,
  keyHasEmbeddedCurve,
  evaluateGraphicTrack,
  getGraphicClipKeyframes,
  getGraphicSpriteName,
  findSubTrack
} from "../utils/sequenceEval";

import { buildSpriteTrack } from "../../project/sequenceTracks.js";
import { realChannel, colourChannel, realKeyframe, colourKeyframe, normalizeSequenceKey } from "../../project/sequenceKeyframes.js";

import { audio, container, createAudioPreview, group, makeAudio, makeGroup, movable, paintHierarchy, reparent, replaceTrack, rowKey, trackTree } from "../utils/sequenceTracks";
import { curveProperty, embedded } from "../utils/sequenceCurves";
import { CurveCanvas, CurveChannels, CurveInspector, EasingBar, useSequenceCurve } from "./SequenceCurveEditor";
import { MarkerLanes, MarkerInspector } from "./SequenceMarkers";
import SequenceTrackPicker from "./SequenceTrackPicker";
import SequencePanelHandle from "./SequencePanelHandle";
import { frameAtX, frameX, seekFrame } from "../utils/sequenceTimeline";

const readSequenceFolderContents = (folderPath) => readFolderContents("sequence", folderPath);
const finiteNumber = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;

export { buildSpriteTrack };

function trackKeyframes(track) {
  if (Array.isArray(track?.keyframes?.Keyframes)) return track.keyframes.Keyframes;
  if (Array.isArray(track?.Keyframes)) return track.Keyframes;
  return [];
}

function keyframeAtFrame(track, frame) {
  const rounded = Math.round(frame);
  return trackKeyframes(track).find((keyframe) => Math.round(finiteNumber(keyframe.Key, -100000)) === rounded) || null;
}

const legacyIds = new WeakMap();
function keyId(key) {
  if (key.id) return key.id;
  if (!legacyIds.has(key)) legacyIds.set(key, crypto.randomUUID());
  return legacyIds.get(key);
}

function keyIdentity(trackIndex, subtrackIndex, key) {
  return `${trackIndex}:${subtrackIndex}:${keyId(key)}`;
}

const editableProperty = (track) => track?.resourceType === "GMRealTrack" || track?.resourceType === "GMColourTrack";
const graphic = (track) => track?.resourceType === "GMGraphicTrack";

// Copy only the edited path. Unchanged tracks and keys remain valid cache keys
// and previous drafts can be used directly as undo snapshots.
function editKeys(draft, index, childIndex, modify) {
  const parent = trackTree(draft).tracks[index];
  if (!graphic(parent) && !(audio(parent) && childIndex == null)) return draft;
  const track = childIndex == null ? parent : parent.tracks?.[childIndex];
  if (embedded(track)) return draft;
  if (!track || (childIndex != null && !editableProperty(track))) return draft;
  const keys = track.keyframes?.Keyframes;
  if (!Array.isArray(keys)) return draft;
  const updated = modify(keys, track);
  if (!updated || updated === keys) return draft;
  const edited = { ...track, keyframes: { ...track.keyframes, Keyframes: updated } };
  if (childIndex == null) return replaceTrack(draft,index,edited);
  const children = parent.tracks.slice();
  children[childIndex] = edited;
  return replaceTrack(draft,index,{ ...parent, tracks: children });
}

const byFrame = (a, b) => a.Key - b.Key;

function propertyValues(parent, name, time) {
  const values = evaluateGraphicTrack(parent, time, time);
  switch (name) {
    case "position": return [values.positionX, values.positionY];
    case "scale": return [values.scaleX, values.scaleY];
    case "origin": return [values.originX, values.originY];
    case "rotation": return [values.rotation];
    case "image_index": return [values.imageIndex ?? 0];
    case "image_speed": return [values.imageSpeed];
    case "blend_multiply": return values.colour;
  }
}

function editProperty(draft, index, name, frame, autoKey, selection, changes) {
  const parent = trackTree(draft).tracks[index];
  if (!graphic(parent)) return;
  const track = findSubTrack(parent, [name]);
  if (!track || embedded(track)) return;
  const child = parent.tracks.indexOf(track);
  let time = Math.round(frame);
  if (subtrackHasCurveAtFrame(track, time)) return;
  const colour = name === "blend_multiply";
  if (track.resourceType !== (colour ? "GMColourTrack" : "GMRealTrack")) return;
  const toggle = changes == null;
  let target = keyframeAtFrame(track, time);
  let initial = propertyValues(parent, name, time);
  if (!initial) return;
  if (!toggle) {
    // Avoid auto-keying unchanged values, including a gizmo returning to its start.
    if (Object.entries(changes).every(([channel, value]) => initial[channel] === value)) return;
    if (!autoKey && !target) return { error: "먼저 ◆로 키프레임을 추가하거나 Auto-Key를 켜세요." };
    if (autoKey && target && !selection.includes(keyIdentity(index, child, target))) {
      const occupied = new Set(trackKeyframes(track).map(key => Math.round(key.Key)));
      while (occupied.has(time)) time++;
      if (time > draft.length || subtrackHasCurveAtFrame(track, time)) {
        return { error: "뒤에 빈 프레임이 없습니다. 편집할 키를 선택하거나 시퀀스 길이를 늘려 주세요." };
      }
      target = null;
      initial = propertyValues(parent, name, time);
    }
  }
  let key;
  const next = editKeys(draft, index, child, (keys) => {
    if (target && (keyHasEmbeddedCurve(target) ||
        Object.values(target.Channels ?? {}).some((ch) => ch?.AnimCurveId != null))) return keys;
    if (toggle && target) return keys.filter((item) => item !== target);
    if (target) {
      key = normalizeSequenceKey(target, colour);
      key.id = keyId(target);
    } else {
      key = colour ? colourKeyframe(time, initial) : realKeyframe(time, initial);
    }
    if (!toggle) {
      if (colour) {
        key.Channels[0] = colourChannel(changes, key.Channels[0]);
      } else {
        for (const [channel, value] of Object.entries(changes)) {
          key.Channels[channel] = realChannel(value, key.Channels[channel]);
        }
      }
    }
    if (target) return keys.map((item) => item === target ? key : item);
    return [...keys, key].sort(byFrame);
  });
  if (next !== draft) return { next, child, key, created: !target };
}

function subtrackHasCurveAtFrame(subtrack, frame) {
  return trackKeyframes(subtrack).some((keyframe) => {
    const key = finiteNumber(keyframe?.Key, 0);
    const length = Math.max(1, finiteNumber(keyframe?.Length, 1));
    return frame >= key && frame < key + length && keyHasEmbeddedCurve(keyframe);
  });
}

const renderItemIcon = () => <Clapperboard size={16} aria-hidden="true" className="shrink-0 text-[#84C9A1]" />;
const renderItemMeta = (item) => <span className="rounded-[2px] border border-[#555] px-1 text-[9px] text-[#AAA]">{item.trackCount ?? 0}</span>;

export default function SequencesTab({ active }) {
  const [items, setItems] = useState([]);
  const [folders, setFolders] = useState([]);
  const [selectedName, setSelectedName] = useState("");
  const [curves, setCurves] = useState(false);
  const [marker,setMarker] = useState(null);
  const scrollRef = useRef(null);
  const labelsRef = useRef(null);
  const maskPool = useRef([]);
  const tintBuffer = useRef(null);
  const [draft, setDraft] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [detailLoading, setDetailLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState("saved");
  const [create, setCreate] = useState(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState("");
  const [explorerWidth, setExplorerWidth] = useState(() => finiteNumber(localStorage.getItem("gm_sequence_explorer_width") || 200, 200));
  const propertiesRef = useRef(null);
  const contextRef = useRef(null);
  const centerRef = useRef(null);
  const timelineRef = useRef(null);
  const [selectedTrackIndex, setSelectedTrackIndex] = useState(-1);
  const [folded, setFolded] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(projectSetting("gm_sequence_track_folded")) || "{}");
      return saved && typeof saved === "object" ? saved : {};
    } catch {
      return {};
    }
  });
  const [hiddenTracks, setHiddenTracks] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(projectSetting("gm_sequence_hidden_tracks")) || "{}");
      return saved && typeof saved === "object" ? saved : {};
    } catch {
      return {};
    }
  });
  const fitMeta = data => {
    // Fit the furthest edge on each axis while keeping the sequence origin fixed.
    const x = finiteNumber(data.xorigin), y = finiteNumber(data.yorigin);
    const rx = Math.max(1, Math.abs(x), Math.abs(finiteNumber(data.backdropWidth, 1366) - x));
    const ry = Math.max(1, Math.abs(y), Math.abs(finiteNumber(data.backdropHeight, 768) - y));
    const { width, height } = sizeRef.current;
    const zoom = Math.min(1, (width / 2 - 12) / rx, (height / 2 - 52) / ry);
    return { zoom: Math.max(.001, zoom), panX: 0, panY: 0, grid: true, autoFit: true };
  };
  const [canvasMeta, setCanvasMeta] = useState({ zoom: 1, panX: 0, panY: 0, grid: true });
  const [timelineZoom, setTimelineZoom] = useState(() => {
    const saved = finiteNumber(localStorage.getItem("gm_sequence_timeline_zoom") || 8, 8);
    return Math.min(30, Math.max(3, saved));
  });
  const [playing, setPlaying] = useState(false);
  const [currentFrame, setCurrentFrame] = useState(0);
  const currentFrameRef = useRef(0);
  const isPlayingRef = useRef(false);
  const fpsRef = useRef(60);
  const playheadRef = useRef(null);
  const viewRef = useRef(null);
  const fps = Math.round(draft?.playbackSpeedType === 1 ? 60 : Math.max(1, finiteNumber(draft?.playbackSpeed, 60)));
  const [autoKey, setAutoKey] = useState(true);
  const [motionPath, setMotionPath] = useState(false);
  const [selectedKeyframes, setSelectedKeyframes] = useState([]);
  const [inputReset, setInputReset] = useState(0);

  const canvasRef = useRef(null);
  const requestPreview = useRef(/** @type {((force?: boolean) => void) | null} */ (null));
  const canvasWrapRef = useRef(null);
  const dopeSheetRef = useRef(null);
  const sizeRef = useRef({ width: 800, height: 500 });
  const scrubPointerRef = useRef(null);
  const panRef = useRef(null);
  const spriteCacheRef = useRef(new Map());
  const gizmoBoundsRef = useRef([]);
  const gizmoDragRef = useRef(null);
  const keyframeDragRef = useRef(null);
  const keyframeClipboardRef = useRef([]);
  const undoStackRef = useRef([]);
  const redoStackRef = useRef([]);
  const explorerRef = useRef(null);
  const noticeTimer = useRef(null);
  const requestRef = useRef(0);
  const selectedNameRef = useRef("");
  const draftRef = useRef(null);
  const savedDraftRef = useRef(null);
  const isDirtyRef = useRef(false);
  const savingRef = useRef(null);
  const dragClipRef = useRef(null);
  const canvasMetaRef = useRef(canvasMeta);
  const timelineZoomRef = useRef(timelineZoom);

  useLayoutEffect(() => { canvasMetaRef.current = canvasMeta; }, [canvasMeta]);
  timelineZoomRef.current = timelineZoom;

  selectedNameRef.current = selectedName;
  const dirty = isDirtyRef.current;
  const { rows, tracks } = useMemo(() => trackTree(draft), [draft?.tracks]);
  const currentRow = rows[selectedTrackIndex];
  const visibleRows = useMemo(() => {
    const visible = [];
    for (const { parent } of rows) {
      visible.push(!parent || (visible[parent.index] && !folded[rowKey(selectedName, parent)]));
    }
    return visible;
  }, [rows, folded, selectedName]);
  const groups = useMemo(() => rows.filter(row => group(row.track)), [rows]);
  const hasInlineFields = useMemo(() => rows.some(row => visibleRows[row.index] &&
    !container(row.track) && row.track.tracks?.length && folded[rowKey(selectedName, row)] === false
  ), [rows, visibleRows, selectedName, folded]);
  const selectedTrack = graphic(tracks[selectedTrackIndex]) ? tracks[selectedTrackIndex] : null;
  const selected = items.find((item) => item.name === selectedName);

  const showNotice = useCallback((message) => {
    window.clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 3000);
  }, []);

  const soundPreview = useMemo(() => createAudioPreview(showNotice), [showNotice]);
  const reload = useCallback(async () => {
    const request = ++requestRef.current;
    setLoading(true);
    setLoadError("");
    try {
      const data = await explorerRequest("/local/sequences");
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
    void reload();
  }, [active, reload]);

  const [spriteRevision, refreshSprites] = useState(0);
  useAgentChanges(({ paths }) => {
    if (paths.some(path => path.startsWith("sprites/"))) refreshSprites(n => n + 1);
  });
  const agentRevision = useAgentResource("sequences", selectedName, reload,
    () => isDirtyRef.current || savingRef.current, showNotice);

  useEffect(() => {
    setMarker(null);
    setCurves(false);
    undoStackRef.current = [];
    redoStackRef.current = [];
    setSelectedKeyframes([]);
    keyframeClipboardRef.current = [];
  }, [selectedName]);

  useEffect(() => () => {
    requestRef.current++;
    window.clearTimeout(noticeTimer.current);
  }, []);

  useEffect(() => {
    undoStackRef.current = [];
    redoStackRef.current = [];
    setMarker(null);
    setSelectedKeyframes([]);
    const retainedFrame = draftRef.current?.name === selectedName ? currentFrameRef.current : 0;
    setDraft(null);
    draftRef.current = savedDraftRef.current = null;
    isDirtyRef.current = false;
    setSaveStatus("saved");
    setSelectedTrackIndex(-1);
    seek(retainedFrame);
    if (!selectedName) {
      setDetailLoading(false);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    fetch(`/local/sequences/${encodeURIComponent(selectedName)}`, { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "시퀀스 정보를 불러오지 못했습니다.");
        const saved = await readMetadata("sequence_meta", selectedName);
        if (!cancelled) {
          const nextDraft = data.raw;
          function validTracks(tracks) {
            return tracks == null || (Array.isArray(tracks) && tracks.every(track =>
              track && typeof track === "object" && validTracks(track.tracks) &&
              (track.keyframes?.Keyframes == null || (Array.isArray(track.keyframes.Keyframes) && track.keyframes.Keyframes.every(Boolean)))));
          }
          if (!nextDraft || !validTracks(nextDraft.tracks)) throw new Error("시퀀스 트랙 또는 키 데이터가 올바르지 않습니다.");
          nextDraft.tracks ??= [];
          setDraft(nextDraft);
          draftRef.current = nextDraft;
          savedDraftRef.current = nextDraft;
          isDirtyRef.current = false;
          setSaveStatus("saved");
          try {
            setCanvasMeta({ ...fitMeta(nextDraft), grid: saved?.grid !== false });
          } catch {
            setCanvasMeta(fitMeta(nextDraft));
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

  const pushUndoSnapshot = useCallback((snapshot) => {
    undoStackRef.current = [...undoStackRef.current.slice(-49), snapshot];
    redoStackRef.current = [];
  }, []);

  const publishDraft = useCallback((next) => {
    draftRef.current = next;
    isDirtyRef.current = next !== savedDraftRef.current;
    setSaveStatus(isDirtyRef.current ? "unsaved" : "saved");
    setDraft(next);
  }, []);

  const changeDraft = useCallback((transform) => {
    const current = draftRef.current;
    if (!current) return;
    const next = transform(current);
    if (next === current) return;
    pushUndoSnapshot(current);
    publishDraft(next);
  }, [publishDraft, pushUndoSnapshot]);

  const undo = useCallback(() => {
    if (!undoStackRef.current.length || !draftRef.current) return;
    redoStackRef.current.push(draftRef.current);
    setMarker(null);
    publishDraft(undoStackRef.current.pop());
    setSelectedKeyframes([]);
  }, [publishDraft]);

  const redo = useCallback(() => {
    if (!redoStackRef.current.length || !draftRef.current) return;
    undoStackRef.current.push(draftRef.current);
    setMarker(null);
    publishDraft(redoStackRef.current.pop());
    setSelectedKeyframes([]);
  }, [publishDraft]);

  const saveDraft = useCallback(async (silent = true) => {
    const name = selectedNameRef.current;
    if (savingRef.current) return savingRef.current;
    if (!isDirtyRef.current) return true;
    if (!name || !draftRef.current) return false;
    setSaving(true);
    setSaveStatus("saving");
    // A flush joins the active write, including edits made while it was in flight.
    const write = async () => {
      try {
        while (name === selectedNameRef.current && isDirtyRef.current) {
          const snapshot = draftRef.current;
          const response = await fetch(`/local/sequences/${encodeURIComponent(name)}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(snapshot)
          });
          const data = await response.json();
          if (!response.ok || !data.ok) throw new Error(data.error || "시퀀스를 저장하지 못했습니다.");
          if (name !== selectedNameRef.current) return false;
          savedDraftRef.current = snapshot;
          isDirtyRef.current = draftRef.current !== snapshot;
        }
        setSaveStatus("saved");
        if (!silent) showNotice(`"${name}" 시퀀스를 저장했습니다.`);
        return true;
      } catch (error) {
        setSaveStatus("error");
        showNotice(`저장 실패 · ${error.message}`);
        return false;
      } finally {
        savingRef.current = null;
        setSaving(false);
      }
    };
    savingRef.current = Promise.resolve().then(write);
    return savingRef.current;
  }, [showNotice]);

  useEffect(() => {
    if (!active || !dirty) return;
    const timer = window.setTimeout(() => { void saveDraft(true); }, 700);
    return () => window.clearTimeout(timer);
  }, [active, draft, dirty, saveDraft]);

  useEffect(() => {
    if (!active && dirty) void saveDraft(true);
  }, [active, dirty, saveDraft]);

  useEffect(() => {
    const handleBeforeUnload = (event) => {
      if (!isDirtyRef.current || !selectedNameRef.current || !draftRef.current) return;
      const body = JSON.stringify(draftRef.current);
      if (new Blob([body]).size > 60_000) {
        event.preventDefault();
        return;
      }
      void fetch(`/local/sequences/${encodeURIComponent(selectedNameRef.current)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body,
        keepalive: true
      }).catch(() => {});
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, []);

  const updatePlayhead = useCallback(() => {
    if (playheadRef.current) {
      playheadRef.current.style.transform = `translateX(${frameX(currentFrameRef.current, timelineZoomRef.current)}px)`;
    }
  }, []);

  const seek = useCallback((frame) => {
    soundPreview.stop();
    isPlayingRef.current = false;
    currentFrameRef.current = frame;
    requestPreview.current?.();
    setCurrentFrame(frame);
    setPlaying(false);
    updatePlayhead();
  }, [updatePlayhead, soundPreview]);

  const togglePlayback = useCallback(() => {
    if (!draftRef.current) return;
    if (isPlayingRef.current) return seek(currentFrameRef.current);
    if (currentFrameRef.current >= draftRef.current.length) seek(0);
    soundPreview.sync(viewRef.current, currentFrameRef.current, fpsRef.current);
    isPlayingRef.current = true;
    requestPreview.current?.();
    setPlaying(true);
  }, [seek,soundPreview]);

  useLayoutEffect(() => {
    if (!active) {
      scrubPointerRef.current = null;
      endKeyframeDrag();
      endClipDrag();
      if (panRef.current) persistCanvasMeta(canvasMetaRef.current);
      panRef.current = gizmoDragRef.current = keyframeDragRef.current = dragClipRef.current = null;
      seek(currentFrameRef.current);
    }
  }, [active, seek]);

  useLayoutEffect(() => {
    fpsRef.current = draft?.playbackSpeedType === 1 ? 60 : Math.max(1, finiteNumber(draft?.playbackSpeed, 60));
    if (draft && currentFrameRef.current > draft.length) seek(draft.length);
    updatePlayhead();
  }, [draft, timelineZoom, seek, updatePlayhead]);


  useEffect(() => {
    if (!active) return;
    const handleKeyDown = (event) => {
      if (hasEditingFocus(event)) return;
      const target = event.target;
      const isTextInput = target instanceof HTMLElement && (
        target.matches("input, textarea, select")
        || target.isContentEditable
      );
      if (event.target?.closest?.("[role=dialog]")) return;
      if (event.key === "Tab" && target?.closest?.("[role=separator]")) return;
      if (!isTextInput && event.key === "Tab" && draftRef.current && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        setMarker(null);
        setCurves(value=>!value);
        return;
      }
      if (event.code === "Space") {
        if (isTextInput) return;
        event.preventDefault();
        if (!event.repeat) togglePlayback();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void saveDraft(false);
        return;
      }
      if (!isTextInput && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if (!isTextInput && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
        event.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [active, saveDraft, togglePlayback, undo, redo]);

  const updateDraft = (patch) => changeDraft((current) => {
    let next = { ...current, ...patch };
    if (patch.length != null && patch.length !== current.length) {
      for (const {track,index} of trackTree(current).rows) {
        if (!graphic(track)) continue;
        let changed=false;
        const children=track.tracks.map(t=>{
          const curve=curveProperty(t) && embedded(t);
          const key=t.keyframes?.Keyframes?.[0];
          if (!curve || key.Key!==0 || key.Length!==current.length) return t;
          changed=true;
          return { ...t,keyframes:{...t.keyframes, Keyframes:[{...key,Length:patch.length}]} };
        });
        if (changed) next=replaceTrack(next,index,{...track,tracks:children});
      }
    }
    return next;
  });

  const persistCanvasMeta = (next) => {
    canvasMetaRef.current = next;
    setCanvasMeta(next);
    const name = selectedNameRef.current;
    if (name) {
      writeMetadata("sequence_meta", name, next);
    }
  };

  useEffect(() => {
    if (!active || !canvasWrapRef.current) return;
    const observer = new ResizeObserver(() => {
      const rect = canvasWrapRef.current?.getBoundingClientRect();
      if (rect) sizeRef.current = { width: Math.max(1, rect.width), height: Math.max(1, rect.height) };
      requestPreview.current?.();
    });
    observer.observe(canvasWrapRef.current);
    return () => observer.disconnect();
  }, [active]);

  useEffect(() => () => {
    for (const cached of spriteCacheRef.current.values()) {
      cached.controller?.abort();
      cached.images?.forEach(image => { image.onload = image.onerror = null; });
    }
    spriteCacheRef.current.clear();
  }, [active, selectedName, spriteRevision]);

  useEffect(() => {
    if (!active || !draft) return;
    const names = [...new Set(tracks.filter(graphic).flatMap((track) => getGraphicClipKeyframes(track)
      .map((clip) => getGraphicSpriteName(track, clip))
      .filter(Boolean)))];
    names.forEach((name) => {
      if (spriteCacheRef.current.has(name)) return;
      const controller = new AbortController();
      spriteCacheRef.current.set(name, { controller });
      const metadataUrl = `/local/sprites/${encodeURIComponent(name)}`;
      fetch(metadataUrl, { cache: "no-store", signal: controller.signal })
        .then(async (response) => {
          if (!response.ok) throw new Error(`Failed to load sprite metadata: ${name}`);
          return response.json();
        })
        .then((metadata) => {
          if (controller.signal.aborted) return;
          const frameCount = Math.max(1, Math.floor(finiteNumber(metadata.frameCount, 1)));
          const width = Math.max(1, finiteNumber(metadata.width, 32));
          const height = Math.max(1, finiteNumber(metadata.height, 32));
          const origin = metadata.origin || {};
          const xorig = finiteNumber(origin.x, width / 2);
          const yorig = finiteNumber(origin.y, height / 2);
          spriteCacheRef.current.set(name, { images: new Map(), frameCount, width, height, xorig, yorig });
          requestPreview.current?.(true);
        })
        .catch(error => {
          if (controller.signal.aborted) return;
          console.warn("[Sequences]", error.message);
          spriteCacheRef.current.set(name, { failed: true });
        });
    });
  }, [active, draft, tracks, spriteRevision]);

  const length = Math.max(1, finiteNumber(draft?.length, 60));
  const curveModel = useSequenceCurve({active:active && curves && !marker, sequence:selectedName,
    index:selectedTrackIndex, track:selectedTrack, length, changeDraft, showNotice});
  const showCurves = (index, name) => {
    setMarker(null);
    setSelectedTrackIndex(index);
    if (name) curveModel.setProperty(name);
    setCurves(true);
  };
  useLayoutEffect(()=>{
    if (curves && !selectedTrack) {
      const first = tracks.findIndex(graphic);
      if (first >= 0) setSelectedTrackIndex(first);
    }
    if (scrollRef.current) scrollRef.current.scrollTop=0;
    updatePlayhead();
  },[curves]);
  const positionTrack = motionPath && graphic(selectedTrack) ? findSubTrack(selectedTrack, ["position"]) : null;
  const pathSamples = useMemo(() => {
    if (!positionTrack) return null;
    const sample = (time) => ({
      x: evaluateRealTrack(positionTrack, time, 0),
      y: evaluateRealTrack(positionTrack, time, 1)
    });
    const count = Math.min(120, Math.ceil(length));
    return {
      line: Array.from({ length: count + 1 }, (_, i) => sample(length * i / count)),
      keys: trackKeyframes(positionTrack).map((key) => sample(key.Key))
    };
  }, [positionTrack, length]);

  useLayoutEffect(() => {
    viewRef.current = { draft, canvasMeta: canvasMetaRef.current, selectedName, hiddenTracks, selectedTrackIndex, pathSamples, length };
    requestPreview.current?.();
  }, [draft, canvasMeta, selectedName, hiddenTracks, selectedTrackIndex, pathSamples, length]);

  const hasDraft = !!draft;
  useLayoutEffect(() => {
    if (!active || !hasDraft) return;
    let animationFrame = 0;
    let lastTime = performance.now();
    let lastUiUpdate = lastTime;
    let accumulator = 0;
    let direction = 1;
    let lastView, lastSize, lastFrame, lastPreview;
    const draw = (view, currentFrame) => {
      const { draft, canvasMeta, selectedName, hiddenTracks, selectedTrackIndex, pathSamples } = view;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = sizeRef.current;
      if (canvas.width !== Math.round(rect.width)) canvas.width = Math.round(rect.width);
      if (canvas.height !== Math.round(rect.height)) canvas.height = Math.round(rect.height);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#171717";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      const width = Math.max(1, finiteNumber(draft.backdropWidth, 1366));
      const height = Math.max(1, finiteNumber(draft.backdropHeight, 768));
      const zoom = canvasMeta.autoFit ? fitMeta(draft).zoom : canvasMeta.zoom;
      const originX = canvas.width / 2 + canvasMeta.panX;
      const originY = canvas.height / 2 + canvasMeta.panY;
      const backdropX = originX - finiteNumber(draft.xorigin) * zoom;
      const backdropY = originY - finiteNumber(draft.yorigin) * zoom;
      if (draft.showBackdrop !== false) {
        ctx.fillStyle = "#22282a";
        ctx.fillRect(backdropX, backdropY, width * zoom, height * zoom);
      }
      ctx.lineWidth = 1;
      if (canvasMeta.grid) {
        let step = 32 * zoom;
        while (step < 10) step *= 2;
        ctx.strokeStyle = "rgba(180,192,204,0.15)";
        ctx.beginPath();
        for (let x = originX % step; x < canvas.width; x += step) {
          const px = Math.floor(x) + .5;
          ctx.moveTo(px, 0); ctx.lineTo(px, canvas.height);
        }
        for (let y = originY % step; y < canvas.height; y += step) {
          const py = Math.floor(y) + .5;
          ctx.moveTo(0, py); ctx.lineTo(canvas.width, py);
        }
        ctx.stroke();
      }
      if (draft.showBackdrop !== false) {
        ctx.strokeStyle = "#81b8cd";
        ctx.strokeRect(Math.floor(backdropX) + .5, Math.floor(backdropY) + .5,
          Math.round(width * zoom), Math.round(height * zoom));
      }

      ctx.strokeStyle = "#E5C86A";
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(originX - 12, originY); ctx.lineTo(originX + 12, originY); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(originX, originY - 12); ctx.lineTo(originX, originY + 12); ctx.stroke();

      const nextGizmoBounds = [];
      paintHierarchy(view, currentFrame, ctx, maskPool.current, (ctx,trackIndex,spriteName,values,alphaOnly) => {
        if (!spriteName) return;
        const preview = gizmoDragRef.current;
        if (preview?.bounds.trackIndex === trackIndex && preview.values) {
          const [a,b] = preview.values;
          values = { ...values, ...(preview.name==="position" ? {positionX:a,positionY:b} :
            preview.name==="scale" ? {scaleX:a,scaleY:b} : {rotation:a}) };
        }
        const cached = spriteCacheRef.current.get(spriteName);
        const frameCount = cached?.frameCount || 1;
        const imageIndex = values.imageIndex !== null
          ? Math.max(0, Math.floor(values.imageIndex) % frameCount)
          : Math.max(0, Math.floor(currentFrame * values.imageSpeed) % frameCount);
        let image = cached?.images?.get(imageIndex);
        if (!image && cached?.images && Number.isFinite(imageIndex)) {
          // Decode only frames encountered by the playhead.
          if (cached.images.size >= 64) {
            const oldest = cached.images.keys().next().value;
            const evicted = cached.images.get(oldest);
            evicted.onload = evicted.onerror = null;
            cached.images.delete(oldest);
          }
          image = new window.Image();
          image.decoding = "async";
          image.onload = () => requestPreview.current?.(true);
          image.src = `/local/sprites/${encodeURIComponent(spriteName)}/frame/${imageIndex}`;
          cached.images.set(imageIndex, image);
        }
        const spriteWidth = finiteNumber(cached?.width, image?.naturalWidth || 32);
        const spriteHeight = finiteNumber(cached?.height, image?.naturalHeight || 32);
        const spriteXOrigin = finiteNumber(cached?.xorig, spriteWidth / 2);
        const spriteYOrigin = finiteNumber(cached?.yorig, spriteHeight / 2);
        const sx = Number.isFinite(values.scaleX) && values.scaleX !== 0 ? values.scaleX : 1;
        const sy = Number.isFinite(values.scaleY) && values.scaleY !== 0 ? values.scaleY : 1;
        const trackOriginX = values.originX;
        const trackOriginY = values.originY;
        const centerX = originX + values.positionX * zoom;
        const centerY = originY + values.positionY * zoom;
        const boundsWidth = spriteWidth * Math.abs(sx) * zoom;
        const boundsHeight = spriteHeight * Math.abs(sy) * zoom;
        const rotation = values.rotation * Math.PI / 180;

        nextGizmoBounds.push({
          trackIndex,
          centerX,
          centerY,
          width: boundsWidth,
          height: boundsHeight,
          sx,
          sy,
          zoom,
          rotation,
          spriteWidth,
          spriteHeight,
          spriteXOrigin,
          spriteYOrigin,
          trackOriginX,
          trackOriginY
        });

        ctx.save();
        ctx.translate(centerX, centerY);
        ctx.rotate(rotation);
        ctx.scale(sx * zoom, sy * zoom);
        ctx.globalAlpha = values.colour.a / 255;
        const drawX = -(spriteXOrigin + trackOriginX);
        const drawY = -(spriteYOrigin + trackOriginY);
        if (image && image.complete && image.naturalWidth > 0) {
          const { r, g, b } = values.colour;
          let source = image;
          if (!alphaOnly && (r !== 255 || g !== 255 || b !== 255)) {
            // Isolate multiply from the scene and restore the sprite's original alpha.
            source = tintBuffer.current ??= document.createElement("canvas");
            if (source.width !== image.naturalWidth) source.width = image.naturalWidth;
            if (source.height !== image.naturalHeight) source.height = image.naturalHeight;
            const tint = source.getContext("2d");
            tint.globalCompositeOperation = "copy";
            tint.drawImage(image, 0, 0);
            tint.globalCompositeOperation = "multiply";
            tint.fillStyle = `rgb(${r}, ${g}, ${b})`;
            tint.fillRect(0, 0, source.width, source.height);
            tint.globalCompositeOperation = "destination-in";
            tint.drawImage(image, 0, 0);
          }
          ctx.drawImage(source, drawX, drawY, spriteWidth, spriteHeight);
        } else if (!alphaOnly) {
          ctx.restore();
          ctx.save();
          ctx.translate(centerX, centerY);
          ctx.rotate(rotation);
          ctx.strokeStyle = "#F6A";
          ctx.setLineDash([5, 4]);
          ctx.lineWidth = 1;
          ctx.strokeRect((-spriteWidth / 2) * Math.abs(sx) * zoom, (-spriteHeight / 2) * Math.abs(sy) * zoom, boundsWidth, boundsHeight);
          ctx.setLineDash([]);
        }
        ctx.restore();
      });
      gizmoBoundsRef.current = nextGizmoBounds;

      if (pathSamples) {
        ctx.save();
        ctx.setLineDash([4, 5]);
        ctx.strokeStyle = "rgba(132, 201, 161, 0.72)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (const point of pathSamples.line) ctx.lineTo(originX + point.x * zoom, originY + point.y * zoom);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = "#84C9A1";
        for (const point of pathSamples.keys) {
          ctx.beginPath();
          ctx.arc(originX + point.x * zoom, originY + point.y * zoom, 3, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      if (selectedTrackIndex >= 0) {
        const selectedBounds = nextGizmoBounds.find((bounds) => bounds.trackIndex === selectedTrackIndex);
        if (selectedBounds) {
          ctx.save();
          ctx.translate(selectedBounds.centerX, selectedBounds.centerY);
          ctx.rotate(selectedBounds.rotation);
          ctx.strokeStyle = "#84C9A1";
          ctx.fillStyle = "#84C9A1";
          ctx.lineWidth = 1;
          ctx.setLineDash([4, 3]);
          ctx.strokeRect(-selectedBounds.width / 2, -selectedBounds.height / 2, selectedBounds.width, selectedBounds.height);
          ctx.setLineDash([]);
          const halfWidth = selectedBounds.width / 2;
          const halfHeight = selectedBounds.height / 2;
          [[-halfWidth, -halfHeight], [halfWidth, -halfHeight], [-halfWidth, halfHeight], [halfWidth, halfHeight]].forEach(([x, y]) => {
            ctx.fillStyle = "#242424";
            ctx.fillRect(x - 4, y - 4, 8, 8);
            ctx.strokeRect(x - 4, y - 4, 8, 8);
          });
          ctx.beginPath();
          ctx.moveTo(0, -halfHeight);
          ctx.lineTo(0, -halfHeight - 18);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(0, -halfHeight - 24, 6, 0, Math.PI * 2);
          ctx.fillStyle = "#242424";
          ctx.fill();
          ctx.strokeStyle = "#84C9A1";
          ctx.stroke();
          ctx.restore();
        }
      }
    };

    const tick = (now) => {
      animationFrame = 0;
      const view = viewRef.current;
      const { length, draft } = view;
      if (isPlayingRef.current) {
        accumulator += Math.max(0, now - lastTime) * fpsRef.current / 1000;
        const steps = Math.floor(accumulator + 1e-9);
        if (steps > 0) {
          accumulator -= steps;
          let frame = currentFrameRef.current + steps;
          if (draft.playback === 1) {
            frame %= length;
          } else if (draft.playback === 2) {
            const end = Math.max(0, length - 1);
            const phase = end ? ((direction > 0 ? currentFrameRef.current : 2 * end - currentFrameRef.current) + steps) % (2 * end) : 0;
            direction = phase < end ? 1 : -1;
            frame = direction > 0 ? phase : 2 * end - phase;
          } else if (frame >= length) {
            frame = length;
            isPlayingRef.current = false;
            queueMicrotask(() => seek(length));
          }
          currentFrameRef.current = frame;
          if (isPlayingRef.current) soundPreview.sync(view, frame, fpsRef.current);
          updatePlayhead();
        }
      } else {
        accumulator = 0;
      }
      lastTime = now;
      if ((isPlayingRef.current || scrubPointerRef.current !== null) && now - lastUiUpdate >= 80) {
        lastUiUpdate = now;
        setCurrentFrame(currentFrameRef.current);
      }
      if (lastFrame !== currentFrameRef.current || lastView !== view || lastSize !== sizeRef.current || lastPreview !== gizmoDragRef.current?.values) {
        lastPreview = gizmoDragRef.current?.values;
        lastView = view;
        lastSize = sizeRef.current;
        lastFrame = currentFrameRef.current;
        draw(view, lastFrame);
      }
      if (isPlayingRef.current) animationFrame = requestAnimationFrame(tick);
    };
    requestPreview.current = (force = false) => {
      if (force) lastView = null;
      if (animationFrame) return;
      lastTime = performance.now();
      animationFrame = requestAnimationFrame(tick);
    };
    requestPreview.current();
    return () => {
      requestPreview.current = null;
      cancelAnimationFrame(animationFrame);
      soundPreview.stop();
      maskPool.current = [];
      tintBuffer.current = null;
    };
  }, [active, hasDraft, seek, updatePlayhead, soundPreview]);

  const handleCanvasWheel = (event) => {
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    const cursorX = event.clientX - rect.left;
    const cursorY = event.clientY - rect.top;
    const latestMeta = canvasMetaRef.current;
    if (!draftRef.current) return;
    const oldZoom = latestMeta.autoFit ? fitMeta(draftRef.current).zoom : latestMeta.zoom;
    const nextZoom = Math.min(4, Math.max(0.001, oldZoom * (event.deltaY < 0 ? 1.1 : 0.9)));
    const worldX = (cursorX - rect.width / 2 - latestMeta.panX) / oldZoom;
    const worldY = (cursorY - rect.height / 2 - latestMeta.panY) / oldZoom;
    persistCanvasMeta({
      ...latestMeta,
      autoFit: false, zoom: nextZoom,
      panX: cursorX - rect.width / 2 - worldX * nextZoom,
      panY: cursorY - rect.height / 2 - worldY * nextZoom
    });
  };

  useEffect(() => {
    const canvasWrap = canvasWrapRef.current;
    if (!active || !canvasWrap) return undefined;
    const handleNativeCanvasWheel = (event) => handleCanvasWheel(event);
    canvasWrap.addEventListener("wheel", handleNativeCanvasWheel, { passive: false });
    return () => canvasWrap.removeEventListener("wheel", handleNativeCanvasWheel);
  }, [active]);

  const zoomAnchor = useRef(null);
  const zoomAt = useCallback((value,x=0) => {
    const scroll=scrollRef.current;
    if (scroll) zoomAnchor.current={time:frameAtX(scroll.scrollLeft+x,timelineZoomRef.current),x};
    timelineZoomRef.current=value;
    setTimelineZoom(value);
    try { localStorage.setItem("gm_sequence_timeline_zoom",String(value)); } catch {}
  },[]);
  useLayoutEffect(()=>{
    const anchor=zoomAnchor.current;
    if (anchor && scrollRef.current) scrollRef.current.scrollLeft=frameX(anchor.time,timelineZoom)-anchor.x;
    zoomAnchor.current=null;
  },[timelineZoom]);

  useEffect(() => {
    const dopeSheet = dopeSheetRef.current;
    if (!active || !dopeSheet) return undefined;
    const handleNativeDopeWheel = (event) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const nextZoom = Math.min(30, Math.max(3,
        timelineZoomRef.current * (event.deltaY < 0 ? 1.1 : 0.9)));
      zoomAt(nextZoom,Math.max(0,event.clientX-scrollRef.current.getBoundingClientRect().left));
    };
    dopeSheet.addEventListener("wheel", handleNativeDopeWheel, { passive: false });
    return () => dopeSheet.removeEventListener("wheel", handleNativeDopeWheel);
  }, [active]);

  const handleCanvasPointerDown = (event) => {
    if (event.button === 1 || event.button === 2) {
      event.currentTarget.setPointerCapture?.(event.pointerId);
      panRef.current = { x: event.clientX, y: event.clientY, panX: canvasMeta.panX, panY: canvasMeta.panY };
      if (event.button === 2) event.preventDefault();
      return;
    }
    if (event.button !== 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const screenX = event.clientX - rect.left;
    const screenY = event.clientY - rect.top;
    let hit = null;
    const boundsList = [...gizmoBoundsRef.current];
    for (let index = boundsList.length - 1; index >= 0; index -= 1) {
      const bounds = boundsList[index];
      const dx = screenX - bounds.centerX;
      const dy = screenY - bounds.centerY;
      const cos = Math.cos(-bounds.rotation);
      const sin = Math.sin(-bounds.rotation);
      const localX = dx * cos - dy * sin;
      const localY = dx * sin + dy * cos;
      const halfWidth = bounds.width / 2;
      const halfHeight = bounds.height / 2;
      if (Math.hypot(localX, localY + halfHeight + 24) <= 9) {
        hit = { bounds, mode: "rotate", localX, localY };
        break;
      }
      const corners = [
        { x: -halfWidth, y: -halfHeight, corner: "nw" },
        { x: halfWidth, y: -halfHeight, corner: "ne" },
        { x: -halfWidth, y: halfHeight, corner: "sw" },
        { x: halfWidth, y: halfHeight, corner: "se" }
      ];
      const cornerHit = corners.find((corner) => Math.abs(localX - corner.x) <= 8 && Math.abs(localY - corner.y) <= 8);
      if (cornerHit) {
        hit = { bounds, mode: "scale", corner: cornerHit.corner, localX, localY };
        break;
      }
      if (Math.abs(localX) <= halfWidth && Math.abs(localY) <= halfHeight) {
        hit = { bounds, mode: "translate", localX, localY };
        break;
      }
    }
    if (!hit) {
      setSelectedTrackIndex(-1);
      gizmoDragRef.current = null;
      return;
    }
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setSelectedTrackIndex(hit.bounds.trackIndex);
    const track = tracks[hit.bounds.trackIndex];
    seek(currentFrameRef.current);
    const values = track ? evaluateGraphicTrack(track, currentFrameRef.current, currentFrameRef.current) : null;
    gizmoDragRef.current = {
      ...hit,
      startX: screenX,
      startY: screenY,
      initialValues: values,
      moved: false
    };
  };
  const handleCanvasPointerMove = (event) => {
    if (panRef.current) {
      const latest = canvasMetaRef.current;
      const preview = {
        ...latest,
        autoFit: false, zoom: latest.autoFit ? fitMeta(draft).zoom : latest.zoom,
        panX: panRef.current.panX + event.clientX - panRef.current.x,
        panY: panRef.current.panY + event.clientY - panRef.current.y
      };
      canvasMetaRef.current = preview;
      viewRef.current = { ...viewRef.current, canvasMeta: preview };
      requestPreview.current?.();
      return;
    }
    const drag = gizmoDragRef.current;
    if (!drag) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const screenX = event.clientX - rect.left;
    const screenY = event.clientY - rect.top;
    const edit = (name, values) => {
      if (embedded(findSubTrack(tracks[drag.bounds.trackIndex],[name]))) return;
      drag.name=name;
      drag.values=values;
      requestPreview.current?.();
    };
      if (drag.mode === "translate") {
        let deltaX = (screenX - drag.startX) / drag.bounds.zoom;
        let deltaY = (screenY - drag.startY) / drag.bounds.zoom;
        if (event.shiftKey) {
          if (Math.abs(deltaX) >= Math.abs(deltaY)) deltaY = 0;
          else deltaX = 0;
        }
        const initial = drag.initialValues || { positionX: 0, positionY: 0 };
        return edit("position", [initial.positionX + deltaX, initial.positionY + deltaY]);
      } else if (drag.mode === "scale") {
        const dx = screenX - drag.startX;
        const dy = screenY - drag.startY;
        const cos = Math.cos(-drag.bounds.rotation);
        const sin = Math.sin(-drag.bounds.rotation);
        const localDx = dx * cos - dy * sin;
        const localDy = dx * sin + dy * cos;
        let nextScaleX = drag.initialValues?.scaleX || 1;
        let nextScaleY = drag.initialValues?.scaleY || 1;
        if (drag.corner.endsWith("e")) nextScaleX = (drag.initialValues?.scaleX || 1) * (1 + localDx / Math.max(8, drag.bounds.width));
        if (drag.corner.endsWith("w")) nextScaleX = (drag.initialValues?.scaleX || 1) * (1 - localDx / Math.max(8, drag.bounds.width));
        if (drag.corner.startsWith("s")) nextScaleY = (drag.initialValues?.scaleY || 1) * (1 + localDy / Math.max(8, drag.bounds.height));
        if (drag.corner.startsWith("n")) nextScaleY = (drag.initialValues?.scaleY || 1) * (1 - localDy / Math.max(8, drag.bounds.height));
        if (event.shiftKey) {
          const ratio = Math.abs(nextScaleX) >= Math.abs(nextScaleY) ? nextScaleX : nextScaleY;
          nextScaleX = ratio;
          nextScaleY = ratio;
        }
        return edit("scale", [nextScaleX, nextScaleY]);
      } else if (drag.mode === "rotate") {
        let angle = Math.atan2(screenY - drag.bounds.centerY, screenX - drag.bounds.centerX) * 180 / Math.PI + 90;
        if (event.shiftKey) angle = Math.round(angle / 15) * 15;
        return edit("rotation", [angle]);
      }
  };
  const handleCanvasPointerUp = event => {
    requestPreview.current?.();
    if (panRef.current) persistCanvasMeta(canvasMetaRef.current);
    panRef.current = null;
    const drag = gizmoDragRef.current;
    gizmoDragRef.current = null;
    if (drag?.values && event.type==="pointerup") {
      commitProperty(drag.bounds.trackIndex, drag.name, drag.values);
    }
  };

  const changeExplorerWidth = (width) => {
    setExplorerWidth(width);
    try { localStorage.setItem("gm_sequence_explorer_width", String(width)); } catch {}
  };
  const switchSequence = async (name) => {
    if (name === selectedName) return true;
    const ok = await saveDraft();
    if (!ok) return false;
    setSelectedName(name);
    return true;
  };

  const createSequence = async (event) => {
    event.preventDefault();
    if (creating || !create?.name || nameError) return;
    setCreating(true);
    try {
      const ok = await saveDraft();
      if (!ok) return;
      const data = await explorerRequest("/local/sequences", { name: create.name, folderPath: create.folderPath });
      setCreate(null);
      await reload();
      if (!await saveDraft()) return;
      setSelectedName(data.sequence.name);
      explorerRef.current?.expandFolderPath(create.folderPath);
      showNotice(`"${data.sequence.name}" 시퀀스를 생성했습니다.`);
    } catch (error) {
      showNotice(error.message);
    } finally {
      setCreating(false);
    }
  };

  const duplicateSequence = async (item, newName) => {
    if (!await saveDraft()) return;
    const data = await explorerRequest("/local/sequences/duplicate", { sourceName: item.name, newName });
    await reload();
    if (!await saveDraft()) return;
    setSelectedName(data.sequence.name);
    showNotice(`"${data.sequence.name}" 시퀀스를 복제했습니다.`);
  };
  const renameSequence = async (item, newName) => {
    if (!await saveDraft()) return;
    const data = await explorerRequest("/local/sequences/rename", { sourceName: item.name, newName });
    await reload();
    if (!await saveDraft()) return;
    setSelectedName(data.sequence.name);
    showNotice(`"${item.name}"을(를) "${data.sequence.name}"으로 이름 변경했습니다.`);
  };
  const deleteSequence = async (item) => {
    if (!await saveDraft()) return;
    const response = await fetch(`/local/sequences/${encodeURIComponent(item.name)}`, { method: "DELETE" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "시퀀스를 삭제하지 못했습니다.");
    await reload();
    if (selectedName === item.name) setSelectedName("");
    showNotice(`"${item.name}" 시퀀스를 삭제했습니다.`);
  };
  const createFolder = async (name, parentPath) => {
    const folder = await createExplorerFolder(name, parentPath);
    await reload();
    showNotice(`"${folder.name}" 폴더를 생성했습니다.`);
    return folder;
  };
  const deleteFolder = async (path, deleteContainedResources) => {
    if (!await saveDraft()) return;
    const result = await deleteExplorerFolder("sequence", path, deleteContainedResources);
    await reload();
    if (!deleteContainedResources) showNotice(`"${path}" 폴더에서 시퀀스를 상위 폴더로 이동했습니다.`);
    else showNotice(`"${path}" 폴더와 포함된 시퀀스를 삭제했습니다.`);
    return result;
  };
  const move = async (item, targetFolderPath) => {
    if (!await saveDraft()) return { moved: false };
    const result = await moveExplorerResource(item, targetFolderPath);
    await reload();
    return result;
  };

  const resetSelection = useCallback(index => {
    setSelectedTrackIndex(index);
    setSelectedKeyframes([]);
    keyframeClipboardRef.current = [];
    setMarker(null);
  }, []);

  const addTracks = useCallback(files => {
    if (!draft || !files.length) return;
    const audioTemplate = tracks.find(audio);
    const added = files.map(({kind, item}) => {
      if (kind === "audio") return makeAudio(item.name, length, audioTemplate);
      if (kind === "sprite") return buildSpriteTrack(item.name, length);
      let serial = 1;
      while (tracks.some(t => t.name === "Group" + serial)) serial++;
      return makeGroup("Group" + serial);
    });
    changeDraft(current => ({ ...current, tracks: [...current.tracks, ...added] }));
    setCurves(false);
    resetSelection(tracks.length + added.length - 1);
  }, [draft, tracks, length, changeDraft, resetSelection]);
  const moveTrack = (index,target) => {
    const next=reparent(draft,index,target);
    if (next===draft) return;
    changeDraft(()=>next);
    resetSelection(trackTree(next).tracks.indexOf(tracks[index]));
  };
  const deleteTrack = index => {
    changeDraft(current=>replaceTrack(current,index,null));
    resetSelection(-1);
  };

  const toggleFold = (key,wasFolded) => {
    setFolded(current => {
      const next = { ...current, [key]: !wasFolded };
      try { localStorage.setItem(projectSetting("gm_sequence_track_folded"), JSON.stringify(next)); } catch {}
      return next;
    });
  };
  const toggleHidden = (key) => {
    setHiddenTracks((current) => {
      const next = { ...current, [key]: !current[key] };
      try { localStorage.setItem(projectSetting("gm_sequence_hidden_tracks"), JSON.stringify(next)); } catch {}
      return next;
    });
  };

  const rulerFrames = useMemo(() => {
    const step = Math.max(1, Math.ceil(40 / timelineZoom));
    return Array.from({ length: Math.floor(length / step) + 1 }, (_, i) => i * step);
  }, [length, timelineZoom]);
  const timelineWidth = frameX(length, timelineZoom);
  const inspectorValues = useMemo(() => selectedTrack && (!curves || !curveModel.curve)
    ? evaluateGraphicTrack(selectedTrack, currentFrame, currentFrame) : null,
    [selectedTrack, curves, curveModel.curve, currentFrame]);
  const nameError = create ? resourceNameError(create.name, items, "시퀀스") : "";
  useWorkspaceSave(saveDraft, !draft ? "idle" : saveStatus === "unsaved" ? "dirty" : saveStatus);
  const statusText = saveStatus === "error" ? "저장 실패" : saveStatus === "saving" ? "저장 중..." : saveStatus === "unsaved" ? "수정됨" : "저장됨";

  const propertySubtrack = (subtrackName) => selectedTrack
    ? findSubTrack(selectedTrack, [subtrackName])
    : null;
  const pendingKeyRef = useRef(null);
  useLayoutEffect(() => {
    const identity = pendingKeyRef.current;
    if (!identity || curves) return;
    pendingKeyRef.current = null;
    const key = scrollRef.current?.querySelector(`[data-sequence-key="${CSS.escape(identity)}"]`);
    key?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [draft, curves, folded]);

  const focusKey = (index, child, key, selection) => {
    const identity = keyIdentity(index, child, key);
    setMarker(null);
    setSelectedTrackIndex(index);
    setSelectedKeyframes(selection ?? [identity]);
    seek(key.Key);
    const track = tracks[index].tracks[child];
    if (curveProperty(track)) curveModel.setProperty(track.name);
    setCurves(false);
    for (let row = rows[index]; row; row = row.parent) {
      const id = rowKey(selectedName, row);
      if (folded[id] ?? !container(row.track)) toggleFold(id, true);
    }
    pendingKeyRef.current = identity;
  };

  const commitProperty = (index, name, changes) => {
    const current = draftRef.current;
    if (!current) return;
    const result = editProperty(current, index, name, currentFrameRef.current, autoKey, selectedKeyframes, changes);
    if (!result) return;
    if (result.error) {
      // Reset deferred fields even when their backing values did not change.
      setInputReset(value => value + 1);
      return showNotice(result.error);
    }
    changeDraft(() => result.next);
    if (result.created) focusKey(index, result.child, result.key);
    else if (!result.key) setSelectedKeyframes([]);
  };
  const setInlineRealTrackChannel = (index, name, channel, value) =>
    commitProperty(index, name, { [channel]: value });
  const setInlineColour = (index, rgba) =>
    commitProperty(index, "blend_multiply", rgba);
  const setPropertyChannel = (name, channel, value) => setInlineRealTrackChannel(selectedTrackIndex, name, channel, value);
  const setPropertyColour = (rgba) => setInlineColour(selectedTrackIndex, rgba);
  const toggleInlinePropertyKey = (index, name) => commitProperty(index, name, null);
  const toggleInlineColourKey = (index) => toggleInlinePropertyKey(index, "blend_multiply");
  const togglePropertyKey = (name) => toggleInlinePropertyKey(selectedTrackIndex, name);
  const toggleColourKey = () => toggleInlineColourKey(selectedTrackIndex);

  const jumpToPropertyKey = (subtrackName, direction) => {
    const subtrack = propertySubtrack(subtrackName);
    if (!subtrack) return;
    const frames = trackKeyframes(subtrack).map((keyframe) => finiteNumber(keyframe.Key, 0)).sort((a, b) => a - b);
    const frame = direction < 0
      ? [...frames].reverse().find((candidate) => candidate < currentFrame)
      : frames.find((candidate) => candidate > currentFrame);
    if (frame !== undefined) seek(frame);
  };

  const scrubTimeline = clientX => {
    const scroll = scrollRef.current;
    if (!draft || !scroll) return;
    const x = clientX - scroll.getBoundingClientRect().left + scroll.scrollLeft;
    const frame = seekFrame(x, timelineZoom, length);
    if (frame === currentFrameRef.current && !isPlayingRef.current) return;
    if (isPlayingRef.current || !scrubPointerRef.current) return seek(frame);
    currentFrameRef.current = frame;
    requestPreview.current?.();
    updatePlayhead();
  };
  const startScrub = event => {
    if (!draft || event.button !== 0 || !event.isPrimary || event.target.closest("button")) return;
    // Key, clip and curve-handle drags claim the pointer before this bubbles up.
    scrubPointerRef.current = event.pointerId;
    event.target.setPointerCapture(event.pointerId);
    scrubTimeline(event.clientX);
    setCurrentFrame(currentFrameRef.current);
  };
  const stopScrub = event => {
    if (event.pointerId !== scrubPointerRef.current) return;
    scrubPointerRef.current = null;
    setCurrentFrame(currentFrameRef.current);
  };

  const startClipDrag = (event, trackIndex, clipIndex, mode) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const track = tracks[trackIndex];
    const clips = getGraphicClipKeyframes(track);
    const clip = clips[clipIndex];
    if (!clip) return;
    if (!graphic(track) && !audio(track)) return;
    setMarker(null);
    setSelectedTrackIndex(trackIndex);
    seek(currentFrameRef.current);
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragClipRef.current = {
      trackIndex,
      clipIndex,
      mode,
      startX: event.clientX,
      key: finiteNumber(clip.Key, 0),
      length: finiteNumber(clip.Length, length),
      element: event.currentTarget.closest("[data-sequence-clip]")
    };
  };

  const moveClipDrag = (event) => {
    const drag = dragClipRef.current;
    if (!drag) return;
    const deltaFrames = Math.round((event.clientX - drag.startX) / timelineZoom);
    if (deltaFrames === (drag.delta ?? 0)) return;
    drag.delta = deltaFrames;
    const start = drag.mode==="right" ? drag.key :
      Math.max(0,Math.min(drag.mode==="left" ? drag.key+drag.length-1 : length-1,drag.key+deltaFrames));
    const size = drag.mode==="left" ? drag.key+drag.length-start : drag.mode==="right"
      ? Math.max(1,Math.min(length-drag.key,drag.length+deltaFrames)) : drag.length;
    drag.patch={ Key:start,Length:size };
    drag.element.style.left=frameX(start,timelineZoom)+"px";
    drag.element.style.width=Math.max(12,size*timelineZoom)+"px";
  };
  const endClipDrag = event => {
    const drag=dragClipRef.current;
    dragClipRef.current=null;
    if (!drag?.patch) {
      if (drag?.mode === "move" && event?.type === "pointerup") scrubTimeline(drag.startX);
      return;
    }
    drag.element.style.left=frameX(drag.key,timelineZoom)+"px";
    drag.element.style.width=Math.max(12,drag.length*timelineZoom)+"px";
    if (event?.type==="pointerup" && drag.delta) changeDraft(current=>editKeys(current,drag.trackIndex,null,keys=>
      keys.map((key,i)=>i===drag.clipIndex?{...key,...drag.patch}:key)));
  };
  const editClip = (index, patch) => changeDraft((current) =>
    editKeys(current, selectedTrackIndex, null, (keys) =>
      keys.map((key, i) => i === index ? { ...key, ...patch } : key)));

  const selectedGroups = (identities) => {
    const groups = new Map();
    for (const identity of identities) {
      const [parent, child, id] = identity.split(":");
      const track = trackTree(draftRef.current).tracks[parent]?.tracks?.[child];
      if (!editableProperty(track)) continue;
      const key = trackKeyframes(track).find((item) => keyId(item) === id);
      if (!key) continue;
      const path = parent + ":" + child;
      if (!groups.has(path)) groups.set(path, {
        index: Number(parent), child: Number(child), track, originals: new Map()
      });
      groups.get(path).originals.set(id, key);
    }
    return [...groups.values()];
  };

  const startKeyframeDrag = (event, index, child, keyframe) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const track = tracks[index].tracks[child];
    seek(keyframe.Key);
    setSelectedTrackIndex(index);
    setMarker(null);
    if (!graphic(tracks[index]) || !editableProperty(track) || embedded(track)) return;
    if (curveProperty(track)) curveModel.setProperty(track.name);
    const identity = keyIdentity(index, child, keyframe);
    const selected = selectedKeyframes.includes(identity);
    const additive = event.ctrlKey || event.metaKey;
    const selection = additive
      ? selected ? selectedKeyframes.filter((item) => item !== identity) : [...selectedKeyframes, identity]
      : selected ? selectedKeyframes : [identity];
    setSelectedKeyframes(selection);
    if (additive && selected) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    keyframeDragRef.current = {
      frame: keyframe.Key,
      startX: event.clientX,
      elements: Array.from(dopeSheetRef.current.querySelectorAll("[data-sequence-key]")).filter(el=>selection.includes(el.dataset.sequenceKey)),
      groups: selectedGroups(selection).map((group) => ({
        ...group,
        occupied: new Set(trackKeyframes(group.track).filter((key) => !group.originals.has(keyId(key))).map((key) => key.Key))
      })),
      delta: 0
    };
  };

  const moveKeyframeDrag = (event) => {
    const drag = keyframeDragRef.current;
    if (!drag) return;
    const delta = Math.round((event.clientX - drag.startX) / timelineZoom);
    if (delta === drag.delta) return;
    // Reject a blocked group as a unit so offsets cannot drift.
    for (const { occupied, originals } of drag.groups) {
      for (const key of originals.values()) {
        const time = key.Key + delta;
        if (time < 0 || time > length || occupied.has(time)) return;
      }
    }
    drag.delta = delta;
    for(const el of drag.elements) el.style.left=frameX(Number(el.dataset.frame)+delta,timelineZoom)-6+"px";
  };

  const endKeyframeDrag = event => {
    const drag=keyframeDragRef.current;
    keyframeDragRef.current=null;
    if(!drag)return;
    for(const el of drag.elements) el.style.left=frameX(Number(el.dataset.frame),timelineZoom)-6+"px";
    const delta=drag.delta;
    if(!delta || event?.type!=="pointerup")return;
    seek(drag.frame + delta);
    changeDraft((current) => {
      let next = current;
      for (const { index, child, originals } of drag.groups) {
        next = editKeys(next, index, child, (keys, track) => keys.map((key) => {
          const id = keyId(key);
          const original = originals.get(id);
          if (!original) return key;
          const moved = normalizeSequenceKey(original, track.resourceType === "GMColourTrack");
          moved.id = id;
          moved.Key = original.Key + delta;
          return moved;
        }).sort(byFrame));
      }
      return next;
    });
  };

  const deleteSelectedKeyframes = () => {
    const groups = selectedGroups(selectedKeyframes);
    if (!groups.length) return;
    changeDraft((current) => groups.reduce((next, { index, child, originals }) =>
      editKeys(next, index, child, (keys) => keys.filter((key) => !originals.has(keyId(key)))), current));
    setSelectedKeyframes([]);
  };

  const copySelectedKeyframes = () => {
    keyframeClipboardRef.current = selectedGroups(selectedKeyframes);
  };

  const pasteSelectedKeyframes = () => {
    const groups = keyframeClipboardRef.current;
    if (!groups.length) return;
    let minKey = Infinity;
    for (const { originals } of groups) {
      for (const key of originals.values()) minKey = Math.min(minKey, key.Key);
    }
    const selection = [];
    let first;
    const frame = currentFrameRef.current;
    changeDraft((current) => groups.reduce((next, { index, child, originals, track }) =>
      editKeys(next, index, child, (keys, target) => {
        if (target.resourceType !== track.resourceType || target.name !== track.name) return keys;
        const added = [];
        const occupied = new Set();
        for (const key of originals.values()) {
          const copy = normalizeSequenceKey(key, track.resourceType === "GMColourTrack");
          copy.id = crypto.randomUUID();
          copy.Key = frame + (key.Key - minKey);
          copy.IsCreationKey = false;
          added.push(copy);
          occupied.add(copy.Key);
          selection.push(keyIdentity(index, child, copy));
          if (!first || copy.Key < first.key.Key) first = { index, child, key: copy };
        }
        return keys.filter((key) => !occupied.has(key.Key)).concat(added).sort(byFrame);
      }), current));
    if (first) focusKey(first.index, first.child, first.key, selection);
  };

  const toggleSubtrackInterpolation = (index, child) => {
    changeDraft((current) => {
      const parent = trackTree(current).tracks[index];
      const subtrack = parent.tracks[child];
      if (!graphic(parent) || !editableProperty(subtrack) || embedded(subtrack)) return current;
      const children = parent.tracks.slice();
      children[child] = { ...subtrack, interpolation: subtrack.interpolation === 1 ? 0 : 1 };
      return replaceTrack(current,index,{ ...parent, tracks: children });
    });
  };

  useEffect(() => {
    if (!active) return;
    const cancel = event => {
      handleCanvasPointerUp(event);
      endKeyframeDrag(event);
      endClipDrag(event);
      if (scrubPointerRef.current !== null) stopScrub({ pointerId: scrubPointerRef.current });
    };
    window.addEventListener("blur", cancel);
    return () => window.removeEventListener("blur", cancel);
  }, [active, timelineZoom]);

  const commandsRef = useRef(null);
  useLayoutEffect(() => {
    commandsRef.current = { deleteSelectedKeyframes, copySelectedKeyframes, pasteSelectedKeyframes };
  });
  useEffect(() => {
    if (!active || curves || marker) return;
    const handleKeyframeCommand = (event) => {
      if (hasEditingFocus(event)) return;
      const target = event.target;
      if (target instanceof HTMLElement && (
        target.matches("input, textarea, select")
        || target.isContentEditable
      )) return;
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        commandsRef.current.deleteSelectedKeyframes();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c") {
        event.preventDefault();
        commandsRef.current.copySelectedKeyframes();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v") {
        event.preventDefault();
        commandsRef.current.pasteSelectedKeyframes();
      }
    };
    window.addEventListener("keydown", handleKeyframeCommand);
    return () => window.removeEventListener("keydown", handleKeyframeCommand);
  }, [active, curves, marker]);

  const actions = useStableHandlers({
    setMarker, setSelectedTrackIndex, pause: () => seek(currentFrameRef.current),
    toggleFold, toggleHidden, moveTrack, deleteTrack, setProperty: curveModel.setProperty, showCurves, setInlineRealTrackChannel,
    setInlineColour, toggleInlineColourKey, toggleInlinePropertyKey, toggleSubtrackInterpolation,
    startClipDrag, moveClipDrag, endClipDrag, startKeyframeDrag, moveKeyframeDrag, endKeyframeDrag,
    changeDraft, editClip, jumpToPropertyKey, togglePropertyKey, setPropertyChannel, toggleColourKey, setPropertyColour
  });

  return (
    <div className="h-full min-h-0">
      <ResourceExplorerTree
        ref={explorerRef}
        storageKey="gm_sequence_explorer"
        resourceType="sequence"
        resourceLabel="시퀀스"
        createActionLabel="새 시퀀스"
        items={items}
        folders={folders}
        selectedName={selectedName}
        renderItemIcon={renderItemIcon}
        renderItemMeta={renderItemMeta}
        onSelect={(item) => void switchSequence(item.name)}
        onOpenCreateModal={(folderPath, options) => setCreate({ folderPath, options, name: "" })}
        onDuplicate={duplicateSequence}
        onRename={renameSequence}
        onDelete={deleteSequence}
        onCreateFolder={createFolder}
        onDeleteFolder={deleteFolder}
        onLoadFolderContents={readSequenceFolderContents}
        onMove={move}
        onNotice={showNotice}
        emptyMessage={loadError || "아직 시퀀스가 없습니다. '+ 새 시퀀스'로 만들거나 '모든 폴더 보기'를 켜보세요."}
        loading={loading}
        toolbar={
          <div className="ml-auto flex items-center gap-1.5">
            <button type="button" onClick={() => void reload()} className="secondary-button !h-8 !min-h-8 !px-2" title="새로고침"><RefreshCw size={14} /> 새로고침</button>
            <button type="button" onClick={() => void saveDraft(false)} disabled={!dirty || saving} className="secondary-button !h-8 !min-h-8 !px-2"><Save size={14} /> 저장</button>
          </div>
        }
        splitPanelWidth={explorerWidth}
        splitPanelDefaultWidth={260}
        splitPanelMinWidth={180}
        splitPanelMaxWidth={480}
        splitPanelReserveWidth={360}
        splitPanelLabel="시퀀스 탐색기 너비 조절"
        onSplitPanelWidthChange={changeExplorerWidth}
      >
        <div className="flex min-h-0 min-w-0 flex-1 overflow-x-auto overflow-y-hidden">
          <section ref={propertiesRef} className="flex w-[205px] min-w-[164px] flex-col border-r border-[#141414] bg-[#242424]">
            <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[#141414] px-3">
              <Clapperboard size={16} className="text-[#84C9A1]" />
              <div className="min-w-0">
                <h2 className="truncate text-[13px] font-bold text-[#EFEFEF]">{selectedName || "Sequence"}</h2>
                <p className="truncate text-[10px] text-[#9E9E9E]">{selected?.folderPath || "(루트)"} · {statusText}</p>
              </div>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              {detailLoading ? (
                <div className="grid h-32 place-items-center text-[11px] text-[#9E9E9E]">불러오는 중...</div>
              ) : !draft ? (
                <div className="text-center text-[11px] text-[#9E9E9E]">시퀀스를 선택하세요.</div>
              ) : (
                <div className="space-y-3">
                  <div className="rounded-[3px] border border-[#3A3A3A]">
                    <div className="border-b border-[#3A3A3A] px-2 py-2 text-[11px] font-bold text-[#D8D8D8]">Sequence Properties</div>
                    <div className="grid grid-cols-2 gap-2 p-2">
                      <label className="block"><span className="field-label mb-1 block">Volume</span><DeferredNumberInput value={draft.volume ?? 1} min={0} max={1} fallback={1} onCommit={value=>updateDraft({volume:value})}/></label>
                    <label className="block"><span className="field-label mb-1 block">Length</span><DeferredNumberInput value={draft.length ?? 60} min={1} fallback={60} onCommit={(value) => updateDraft({ length: value })} /></label>
                      <label className="block"><span className="field-label mb-1 block">FPS</span><DeferredNumberInput value={draft.playbackSpeed ?? 60} min={1} fallback={60} onCommit={(value) => updateDraft({ playbackSpeed: value })} /></label>
                      <label className="block"><span className="field-label mb-1 block">X Origin</span><DeferredNumberInput value={draft.xorigin ?? 0} fallback={0} onCommit={(value) => updateDraft({ xorigin: value })} /></label>
                      <label className="block"><span className="field-label mb-1 block">Y Origin</span><DeferredNumberInput value={draft.yorigin ?? 0} fallback={0} onCommit={(value) => updateDraft({ yorigin: value })} /></label>
                      <label className="block"><span className="field-label mb-1 block">Width</span><DeferredNumberInput value={draft.backdropWidth ?? 1366} min={1} integer fallback={1366} onCommit={(value) => updateDraft({ backdropWidth: value })} /></label>
                      <label className="block"><span className="field-label mb-1 block">Height</span><DeferredNumberInput value={draft.backdropHeight ?? 768} min={1} integer fallback={768} onCommit={(value) => updateDraft({ backdropHeight: value })} /></label>
                    </div>
                    <div className="space-y-2 border-t border-[#3A3A3A] p-2">
                      <label className="block"><span className="field-label mb-1 block">Playback</span>
                        <select className="field h-8" value={draft.playback ?? 0} onChange={(event) => updateDraft({ playback: Number(event.target.value) })}>
                          <option value={0}>Play Once</option><option value={1}>Loop</option><option value={2}>Ping Pong</option>
                        </select>
                      </label>
                      <label className="flex h-8 items-center gap-2 text-[11px] text-[#CCC]"><input type="checkbox" checked={draft.showBackdrop !== false} onChange={(event) => updateDraft({ showBackdrop: event.target.checked })} />Show Backdrop</label>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </section>

          <SequencePanelHandle side="left" panel={propertiesRef} center={centerRef}/>
          <section ref={centerRef} className="flex min-w-[400px] flex-1 flex-col overflow-x-hidden overflow-y-auto">
            <div ref={canvasWrapRef} className="relative min-h-[150px] flex-1 overflow-hidden border-b border-[#141414]"
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerUp}
              onPointerCancel={handleCanvasPointerUp}
              onLostPointerCapture={handleCanvasPointerUp}
              onContextMenu={(event) => event.preventDefault()}>
              <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
              {!draft && <div className="absolute inset-0 grid place-items-center text-[11px] text-[#888]">시퀀스를 선택하세요.</div>}
              {draft && (
                <div onPointerDown={(event) => event.stopPropagation()} className="absolute bottom-2 left-1/2 flex w-max max-w-[calc(100%-12px)] -translate-x-1/2 flex-wrap items-center justify-center gap-1 rounded-[4px] border border-[#4A4A4A] bg-[#242424]/95 px-2 py-[3px] shadow-lg">
                  <button type="button" title="처음" onClick={() => seek(0)} className="grid h-7 w-7 place-items-center rounded hover:bg-[#3A3A3A]"><SkipBack size={15} /></button>
                  <button type="button" title="재생/일시정지" onClick={togglePlayback} className="grid h-7 w-7 place-items-center rounded bg-[#3A3A3A] text-[#84C9A1]">{playing ? <Pause size={15} /> : <Play size={15} />}</button>
                  <button type="button" title="끝" onClick={() => seek(length)} className="grid h-7 w-7 place-items-center rounded hover:bg-[#3A3A3A]"><SkipForward size={15} /></button>
                  <button type="button" title="루프 모드" onClick={() => updateDraft({ playback: ((draft.playback ?? 0) + 1) % 3 })} className="flex h-7 items-center gap-1 rounded px-2 text-[10px] hover:bg-[#3A3A3A]"><Repeat size={13} />{draft.playback === 1 ? "Loop" : draft.playback === 2 ? "PingPong" : "Once"}</button>
                  <DeferredNumberInput
                    value={currentFrame}
                    min={0}
                    max={length}
                    integer
                    fallback={0}
                    className="field h-7 !w-14 !px-1 text-center"
                    onCommit={seek}
                  />
                  <span className="text-[10px] text-[#AAA]">/ {length}</span>
                  <span className="rounded border border-[#555] px-1.5 py-0.5 text-[9px] text-[#BDBDBD]">{fps} FPS</span>
                  <div className="flex shrink-0 items-center gap-1">
                  <button type="button" title="Undo (Ctrl+Z)" onClick={undo} disabled={undoStackRef.current.length === 0} className="grid h-7 w-7 place-items-center rounded disabled:opacity-30 hover:bg-[#3A3A3A]"><Undo2 size={14} /></button>
                  <button type="button" title="Redo (Ctrl+Y)" onClick={redo} disabled={redoStackRef.current.length === 0} className="grid h-7 w-7 place-items-center rounded disabled:opacity-30 hover:bg-[#3A3A3A]"><Redo2 size={14} /></button>
                  <button type="button" title="Auto-Key" onClick={() => setAutoKey((value) => !value)} className={`grid h-7 w-7 place-items-center rounded ${autoKey ? "bg-[#6B1F1F] text-[#FF8A8A]" : "hover:bg-[#3A3A3A] text-[#777]"}`}><span className={`h-3 w-3 rounded-full border ${autoKey ? "border-[#FF7777] bg-[#E44]" : "border-[#777]"}`} /></button>
                  <button type="button" title="Motion Path" onClick={() => setMotionPath((value) => !value)} className={`grid h-7 w-7 place-items-center rounded ${motionPath ? "bg-[#345943] text-[#84C9A1]" : "hover:bg-[#3A3A3A]"}`}><RotateCw size={14} /></button>
                  <button type="button" title="그리드" onClick={() => persistCanvasMeta({ ...canvasMeta, grid: !canvasMeta.grid })} className={`grid h-7 w-7 place-items-center rounded ${canvasMeta.grid ? "bg-[#3A4A40] text-[#84C9A1]" : "hover:bg-[#3A3A3A]"}`}><Grid3X3 size={14} /></button>
                  <button type="button" title="중앙 정렬" onClick={() => persistCanvasMeta({...fitMeta(draft),grid:canvasMeta.grid})} className="h-7 rounded px-2 text-[10px] hover:bg-[#3A3A3A]">Fit</button>
                  </div>
                </div>
              )}
            </div>

            <SequencePanelHandle side="bottom" panel={timelineRef} center={canvasWrapRef}/>
            <div ref={timelineRef} className={"flex max-h-[calc(100%-156px)] shrink-0 flex-col overflow-hidden bg-[#222] " +
              (curves ? "h-[58%] min-h-[300px]" : "h-[45%] min-h-[220px]")}>
              <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[#151515] bg-[#282828] px-2 py-1.5 text-[10px] text-[#ccc]">
                <div className="flex rounded bg-[#181818] p-0.5">
                  {["Dope Sheet","Curves"].map((label,i)=><button key={label} title={label+" (Tab)"}
                    className={"rounded px-2 py-1 font-semibold "+(curves===!!i?"bg-[#355a46] text-[#b5f1cd]":"hover:bg-[#333]")}
                    onClick={()=>{setMarker(null);setCurves(!!i);}}>{label}</button>)}
                </div>
                {active && draft && <SequenceTrackPicker key={selectedName} onAdd={addTracks}/>}
                {curves && <select className="field h-7 max-w-[135px]" aria-label="Curve track" value={selectedTrackIndex}
                  onChange={e=>showCurves(Number(e.target.value))}>
                  {rows.filter(r=>graphic(r.track)).map(r=><option key={r.index} value={r.index}>{r.track.name}</option>)}
                </select>}
                <label className="ml-auto flex items-center gap-1">Zoom
                  <input type="range" className="w-20" min={3} max={30} value={timelineZoom} onChange={e=>zoomAt(Number(e.target.value))}/>
                </label>
              </div>
              {curves && <EasingBar model={curveModel}/>}
              <div ref={dopeSheetRef} className="flex min-h-0 flex-1 overflow-hidden">
                <div className={"flex min-h-0 shrink-0 flex-col border-r border-[#141414] " + (curves ? "w-[min(236px,40%)]" : "w-[236px]")}>
                  {draft && <div className="shrink-0 bg-[#212427] px-2 text-[10px]">
                    <button className="flex h-5 w-full items-center justify-between text-[#e7c06a]" title="현재 프레임에 메시지 추가"
                      onClick={()=>{seek(currentFrameRef.current);setMarker({kind:"events",frame:currentFrameRef.current});}}>◆ Event <span>+ Message</span></button>
                    <div className="flex h-5 items-center text-[#ba9dff]">⚑ Moment</div>
                  </div>}
                  <div className="flex h-6 shrink-0 items-center justify-between bg-[#292929] px-2 text-[10px] text-[#aaa]">
                    {curves?"Channels":"Tracks"}<span>{currentFrame} f</span>
                  </div>
                  {curves ? <CurveChannels model={curveModel}/> :
                  <div ref={labelsRef} className="min-h-0 flex-1 overflow-y-auto [scrollbar-width:none]" onScroll={e=>{
                    if(scrollRef.current)scrollRef.current.scrollTop=e.currentTarget.scrollTop;
                  }}>
                  {<TrackLabels rows={rows} groups={groups} tracks={tracks} visibleRows={visibleRows}
                    selectedName={selectedName} selectedTrackIndex={selectedTrackIndex} selectedTrack={selectedTrack}
                    hiddenTracks={hiddenTracks} folded={folded} inputReset={inputReset} actions={actions}
                    inspectorValues={hasInlineFields ? inspectorValues : null} currentFrame={hasInlineFields ? currentFrame : 0}/>}
                  </div>}
                </div>
                <div ref={scrollRef} className="min-w-0 flex-1 overflow-auto [container-type:inline-size]"
                  onScroll={e=>{if(labelsRef.current)labelsRef.current.scrollTop=e.currentTarget.scrollTop;}}>
                  <div className={"relative select-none "+(curves?"flex h-full flex-col":"min-h-full")} style={{width:timelineWidth+16,minWidth:"100%"}}
                    onPointerDown={startScrub}
                    onPointerMove={e=>{if(e.pointerId===scrubPointerRef.current && (e.buttons & 1)) scrubTimeline(e.clientX);}}
                    onPointerUp={stopScrub} onPointerCancel={stopScrub} onLostPointerCapture={stopScrub}>
                    <div ref={playheadRef} className="pointer-events-none absolute left-0 top-0 z-20 h-full w-px bg-[#F05A5A]" />
                    <TimelineHeader draft={draft} timelineZoom={timelineZoom} rulerFrames={rulerFrames} seek={seek} setMarker={setMarker}/>
                    {curves ? (curveModel.curve ?
                      <CurveCanvas model={curveModel} active={active} zoom={timelineZoom} scrollRef={scrollRef} pause={actions.pause}/>
                      : <div className="sticky left-0 grid w-[100cqw] flex-1 place-items-center p-4 text-center text-[11px] text-[#aaa]">
                        {curveModel.param?"Convert to Curve로 키를 곡선으로 편집하세요.":"스프라이트 트랙을 추가하세요."}</div>)
                      : <DopeSheetRows rows={rows} tracks={tracks} visibleRows={visibleRows}
                          selectedName={selectedName} folded={folded} selectedTrackIndex={selectedTrackIndex}
                          selectedKeyframes={selectedKeyframes} timelineZoom={timelineZoom} actions={actions}/>}
                  </div>
                </div>
              </div>
            </div>
          </section>

          <SequencePanelHandle side="right" panel={contextRef} center={centerRef}/>
          <section ref={contextRef} className="flex w-[220px] min-w-[184px] flex-col border-l border-[#141414] bg-[#242424]">
            <header className="flex h-12 shrink-0 items-center border-b border-[#141414] px-3">
              <span className="text-[12px] font-bold text-[#DDD]">Context Inspector</span>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              <ContextInspector marker={marker} curves={curves} curveModel={curveModel} currentRow={currentRow}
                length={length} selectedTrack={selectedTrack} inspectorValues={inspectorValues}
                currentFrame={inspectorValues ? currentFrame : 0} inputReset={inputReset} actions={actions}/>
            </div>
            <div className="hidden" />
          </section>
        </div>
      </ResourceExplorerTree>

      {create && (
        <ResourceExplorerDialog
          title="새 시퀀스"
          action="생성"
          busy={creating}
          disabled={!create.name || Boolean(nameError)}
          onClose={() => setCreate(null)}
          onSubmit={createSequence}
        >
          <div className="space-y-4">
            <label className="block">
              <span className="field-label mb-1.5">시퀀스 이름</span>
              <input className="field h-9" data-explorer-focus placeholder="Sequence1" value={create.name}
                onChange={(event) => setCreate({ ...create, name: event.target.value })} />
              {nameError && <div className="mt-1 text-[10px] text-[#FF9C9C]">{nameError}</div>}
            </label>
            <label className="block">
              <span className="field-label mb-1.5">폴더</span>
              <select className="field h-9" value={create.folderPath} onChange={(event) => setCreate({ ...create, folderPath: event.target.value })}>
                {(create.options || folders).map((folder) => {
                  const value = typeof folder === "string" ? folder : folder.folderPath;
                  return <option key={value} value={value}>{value || "(루트)"}</option>;
                })}
              </select>
            </label>
          </div>
        </ResourceExplorerDialog>
      )}

      {notice && <div role="status" className="fixed bottom-4 left-1/2 z-[10060] -translate-x-1/2 rounded-[4px] border border-[#555] bg-[#2B2B2B] px-4 py-2 text-[12px] text-[#EEE] shadow-xl">{notice}</div>}
    </div>
  );
}

const TimelineHeader = memo(function TimelineHeader({ draft, timelineZoom, rulerFrames, seek, setMarker }) {
  return (
    <div className="sticky top-0 z-[15] shrink-0">
    {draft && <MarkerLanes draft={draft} zoom={timelineZoom} seek={seek} open={setMarker}/>}
    <div className="relative h-6 cursor-crosshair border-b border-[#141414] bg-[#292929]">
      {rulerFrames.map((frame) => (
        <div key={frame} className="absolute top-0 h-full border-l border-[#555]" style={{ left: frameX(frame,timelineZoom) }}>
          <span className="absolute left-1 top-0.5 text-[8px] text-[#999]">{frame}</span>
        </div>
      ))}

    </div>
    </div>
  );
});

const DopeSheetRows = memo(function DopeSheetRows({ rows, tracks, visibleRows, selectedName, folded,
  selectedTrackIndex, selectedKeyframes, timelineZoom, actions }) {
  const { setMarker, setSelectedTrackIndex,
    startClipDrag, moveClipDrag, endClipDrag, startKeyframeDrag, moveKeyframeDrag, endKeyframeDrag } = actions;
  const selectedKeys = new Set(selectedKeyframes);
  return tracks.map((track, trackIndex) => {
    const row = rows[trackIndex];
  if (!visibleRows[trackIndex]) return null;
  const key = rowKey(selectedName,row);
    const foldedTrack = folded[key] ?? !container(track);
    const subtracks = !container(track) && Array.isArray(track.tracks) ? track.tracks : [];
    const clips = graphic(track) || audio(track) ? getGraphicClipKeyframes(track) : [];
    return (
      <div key={key}>
        <div className={`relative h-7 border-b border-[#303030] ${selectedTrackIndex === trackIndex ? "bg-[#26352D]" : ""}`} onClick={() => {setMarker(null);setSelectedTrackIndex(trackIndex);}}>
          {clips.map((clip, clipIndex) => (
            <div
              key={clipIndex} data-sequence-clip
              className={"absolute top-1 h-5 cursor-ew-resize rounded-[3px] border "+(audio(track)?"border-[#779bc9] bg-[#385e89]":"border-[#64A982] bg-[#3E6E50]")}
              style={{ left: frameX(finiteNumber(clip.Key, 0), timelineZoom), width: Math.max(12, finiteNumber(clip.Length, 1) * timelineZoom) }}
              onPointerDown={(event) => startClipDrag(event, trackIndex, clipIndex, "move")}
              onPointerMove={moveClipDrag}
              onPointerUp={endClipDrag} onPointerCancel={endClipDrag}
            >
              <span
                className="absolute left-0 top-0 h-full w-2 cursor-w-resize border-r border-[#91CFA5]"
                onPointerDown={(event) => startClipDrag(event, trackIndex, clipIndex, "left")}
                onPointerMove={moveClipDrag}
                onPointerUp={endClipDrag} onPointerCancel={endClipDrag}
              />
              <span className="block truncate px-2 text-[9px] leading-5 text-[#DDF3E4]">{track.name || track["%Name"]}</span>
              <span
                className="absolute right-0 top-0 h-full w-2 cursor-e-resize border-l border-[#91CFA5]"
                onPointerDown={(event) => startClipDrag(event, trackIndex, clipIndex, "right")}
                onPointerMove={moveClipDrag}
                onPointerUp={endClipDrag} onPointerCancel={endClipDrag}
              />
            </div>
          ))}

        </div>
        {!foldedTrack && subtracks.map((subtrack, subIndex) => (
          <div key={`${key}:sheet:${subIndex}`} className="relative h-7 border-b border-[#2C2C2C] bg-[#252525]">
            {trackKeyframes(subtrack).map((keyframe) => (
              <span
                key={keyId(keyframe)} data-frame={keyframe.Key} data-sequence-key={keyIdentity(trackIndex,subIndex,keyframe)}
                title={`${finiteNumber(keyframe.Key, 0)}f`}
                onPointerDown={(event) => startKeyframeDrag(event, trackIndex, subIndex, keyframe)}
                onPointerMove={moveKeyframeDrag}
                onPointerUp={endKeyframeDrag}
                onLostPointerCapture={endKeyframeDrag}
                className={`absolute top-[7px] z-10 h-3 w-3 scroll-mt-[72px] scroll-mx-3 scroll-mb-2 cursor-ew-resize rotate-45 border ${selectedKeys.has(keyIdentity(trackIndex, subIndex, keyframe)) ? "border-[#DFFFF2] bg-[#84C9A1]" : "border-[#D8C96A] bg-[#A99A48]"}`}
                style={{ left: frameX(finiteNumber(keyframe.Key, 0),timelineZoom) - 6 }}
              />
            ))}
          </div>
        ))}
      </div>
    );
  });
});

const TrackLabels = memo(function TrackLabels({ rows, groups, tracks, visibleRows, selectedName,
  selectedTrackIndex, selectedTrack, hiddenTracks, folded, inputReset, actions, inspectorValues, currentFrame }) {
  const { setMarker, setSelectedTrackIndex, pause,
    toggleFold, toggleHidden, moveTrack, deleteTrack, setProperty, showCurves, setInlineRealTrackChannel,
    setInlineColour, toggleInlineColourKey, toggleInlinePropertyKey, toggleSubtrackInterpolation } = actions;
  return tracks.map((track, trackIndex) => {
    const row = rows[trackIndex];
    if (!visibleRows[trackIndex]) return null;
    const key = rowKey(selectedName,row);
    const foldedTrack = folded[key] ?? !container(track);
    const subtracks = !container(track) && Array.isArray(track.tracks) ? track.tracks : [];
    const inlineValues = foldedTrack || !subtracks.length ? null : track === selectedTrack
      ? inspectorValues : evaluateGraphicTrack(track, currentFrame, currentFrame);
    return (
      <div key={key}>
        <div style={{paddingLeft:4+row.depth*14}} className={`flex h-7 items-center gap-1 border-b border-[#303030] px-2 ${selectedTrackIndex === trackIndex ? "bg-[#2E4938]" : "hover:bg-[#2A2A2A]"}`} onClick={() => {setMarker(null);setSelectedTrackIndex(trackIndex);}}>
          <button type="button" onClick={(event) => { event.stopPropagation(); toggleFold(key,foldedTrack); }} className="grid h-5 w-5 shrink-0 place-items-center">{foldedTrack ? <ChevronRight size={12} /> : <ChevronDown size={12} />}</button>
          <button type="button" title="가시성" onClick={(event) => { event.stopPropagation(); toggleHidden(key); }} className="grid h-5 w-5 shrink-0 place-items-center">{hiddenTracks[key] ? <EyeOff size={12} /> : <Eye size={12} />}</button>
          {graphic(track) ? <Image size={12} className="shrink-0 text-[#84C9A1]" /> :
            <span className="shrink-0 text-[10px] text-[#90bde6]">{audio(track)?"♫":group(track)?"▤":container(track)?"◩":"◇"}</span>}
          <span title={track.resourceType+" · "+track.name} className="min-w-0 flex-1 truncate text-[10px] text-[#DCDCDC]">{track.name || track["%Name"] || track.resourceType}</span>
          {movable(track) && groups.length > 0 &&
            <select title="그룹 이동" aria-label="그룹 이동" value={row.parent?.index??-1}
              className="w-9 rounded bg-[#323232] text-[10px] text-[#ccc]" onClick={e=>e.stopPropagation()}
              onChange={e=>moveTrack(trackIndex,Number(e.target.value))}>
              <option value={-1}>Root</option>
              {groups.filter(r=>r!==row).map(r=><option key={r.index} value={r.index}>{r.track.name}</option>)}
            </select>}
          {(graphic(track)||audio(track)||(group(track)&&!row.children.length)) &&
            <button type="button" title="트랙 삭제" onClick={(event) => { event.stopPropagation(); deleteTrack(trackIndex); }} className="grid h-5 w-5 shrink-0 place-items-center text-[#B66] hover:text-[#F88]"><Trash2 size={11} /></button>}
        </div>
        {!foldedTrack && subtracks.map((subtrack, subIndex) => {
          const subKeyframes = trackKeyframes(subtrack);
          const subtrackName = String(subtrack.name || subtrack["%Name"] || "");
          const exactAtFrame = keyframeAtFrame(subtrack, currentFrame);
          const hasCurve = subtrackHasCurveAtFrame(subtrack, currentFrame);
          const readOnly = hasCurve || !!embedded(subtrack) || !graphic(track) || !editableProperty(subtrack);
          const compactInputClass = "field h-5 !w-[49px] !p-1 text-[9px]";
          return (
            <div
              key={`${key}:${subtrackName || subIndex}:${inputReset}`}
              className="flex h-7 items-center gap-1 border-b border-[#2C2C2C] pl-2 pr-1 text-[9px] text-[#AAA]"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {event.stopPropagation();setMarker(null);setSelectedTrackIndex(trackIndex); if(curveProperty(subtrack))setProperty(subtrack.name);}}
            >
              <PropertyIcon name={subtrackName}/>
              {graphic(track) && curveProperty(subtrack) &&
                <button title="Curves" className="rounded px-1 text-[12px] text-[#84c9a1] hover:bg-[#454545]" onClick={()=>showCurves(trackIndex,subtrackName)}>∿</button>}
              <span className="min-w-0 flex-1 truncate text-[9px]" title={subtrackName}>
                {subtrackName}
                {hasCurve && <span className="ml-1 rounded border border-[#A47A35] px-1 text-[8px] text-[#E5C86A]">Curve</span>}
              </span>
              {subtrackName === "position" || subtrackName === "origin" || subtrackName === "scale" ? (
                <div className="flex items-center gap-0.5">
                  <DeferredNumberInput
                    value={subtrackName === "position" ? inlineValues.positionX : subtrackName === "origin" ? inlineValues.originX : inlineValues.scaleX}
                    fallback={subtrackName === "scale" ? 1 : 0}
                    disabled={readOnly}
                    className={compactInputClass}
                    onCommit={(value) => setInlineRealTrackChannel(trackIndex, subtrackName, 0, value)}
                  />
                  <DeferredNumberInput
                    value={subtrackName === "position" ? inlineValues.positionY : subtrackName === "origin" ? inlineValues.originY : inlineValues.scaleY}
                    fallback={subtrackName === "scale" ? 1 : 0}
                    disabled={readOnly}
                    className={compactInputClass}
                    onCommit={(value) => setInlineRealTrackChannel(trackIndex, subtrackName, 1, value)}
                  />
                </div>
              ) : subtrackName === "rotation" || subtrackName === "image_speed" ? (
                <DeferredNumberInput
                  value={subtrackName === "rotation" ? inlineValues.rotation : inlineValues.imageSpeed}
                  fallback={subtrackName === "image_speed" ? 1 : 0}
                  disabled={readOnly}
                  className={compactInputClass}
                  onCommit={(value) => setInlineRealTrackChannel(trackIndex, subtrackName, 0, value)}
                />
              ) : subtrackName === "image_index" ? (
                <DeferredNumberInput
                  value={inlineValues.imageIndex ?? 0}
                  min={0}
                  integer
                  fallback={0}
                  disabled={readOnly}
                  className={compactInputClass}
                  onCommit={(value) => setInlineRealTrackChannel(trackIndex, subtrackName, 0, value)}
                />
              ) : subtrackName === "blend_multiply" ? (
                <SequenceColourPicker compact value={inlineValues.colour} disabled={readOnly}
                  onOpen={pause}
                  onCommit={rgba => setInlineColour(trackIndex, rgba)}/>
              ) : (
                <span className="w-[48px] text-right text-[8px] text-[#777]">—</span>
              )}
              <button
                type="button"
                title={exactAtFrame ? "키프레임 삭제" : "키프레임 추가"}
                onClick={(event) => {
                  event.stopPropagation();
                  if (hasCurve) return;
                  if (subtrackName === "blend_multiply") toggleInlineColourKey(trackIndex);
                  else toggleInlinePropertyKey(trackIndex, subtrackName);
                }}
                disabled={readOnly}
                className={`h-5 w-5 shrink-0 rounded border text-[11px] ${exactAtFrame ? "border-[#84C9A1] bg-[#355A46] text-[#DFF]" : "border-[#777] text-[#777] disabled:opacity-40"}`}
              >
                ◆
              </button>
              {(subtrack.resourceType === "GMRealTrack" || subtrack.resourceType === "GMColourTrack") && (
                <button
                  type="button"
                  disabled={!graphic(track)}
                  title="보간 모드 전환"
                  onClick={(event) => { event.stopPropagation(); toggleSubtrackInterpolation(trackIndex, subIndex); }}
                  className={`w-[42px] shrink-0 rounded px-1 text-[8px] ${finiteNumber(subtrack.interpolation, 1) === 1 ? "bg-[#355A46] text-[#9FE0BE]" : "bg-[#3A3A3A] text-[#AAA]"}`}
                >
                  {finiteNumber(subtrack.interpolation, 1) === 1 ? "Linear" : "Step"}
                </button>
              )}
              {subKeyframes.length > 0 && subtrackName !== "blend_multiply" && subtrackName !== "position" && subtrackName !== "origin" && subtrackName !== "scale" && subtrackName !== "rotation" && subtrackName !== "image_index" && subtrackName !== "image_speed" && (
                <span className="rounded bg-[#4A4A35] px-1 text-[#E9D890]">Key</span>
              )}
            </div>
          );
        })}
      </div>
    );
  });
});

const ContextInspector = memo(function ContextInspector({ marker, curves, curveModel, currentRow, length,
  selectedTrack, inspectorValues, currentFrame, inputReset, actions }) {
  const { setMarker, pause,
    changeDraft, editClip, jumpToPropertyKey, togglePropertyKey, setPropertyChannel, toggleColourKey, setPropertyColour } = actions;
  const propertySubtrack = (subtrackName) => selectedTrack
    ? findSubTrack(selectedTrack, [subtrackName])
    : null;
  const colourTrack = propertySubtrack("blend_multiply");
  const colourReadOnly = !colourTrack || !!embedded(colourTrack) || subtrackHasCurveAtFrame(colourTrack, currentFrame);

  const exactPropertyKeyframe = (subtrackName) => {
    const subtrack = propertySubtrack(subtrackName);
    return subtrack ? keyframeAtFrame(subtrack, currentFrame) : null;
  };

  return marker ? <MarkerInspector key={marker.key?.id || marker.kind+marker.frame} marker={marker} changeDraft={changeDraft} close={()=>setMarker(null)}/>
    : curves && curveModel.curve ? <CurveInspector model={curveModel}/>
    : audio(currentRow?.track) ? <div className="space-y-2 text-[11px] text-[#ddd]">
      <b>Audio · {currentRow.track.name}</b>
      {trackKeyframes(currentRow.track).map((clip,i)=><div key={clip.id||i} className="grid grid-cols-2 gap-1">
        <label>Key<DeferredNumberInput value={clip.Key} integer min={0} max={length-1} onCommit={v=>editClip(i,{Key:v})}/></label>
        <label>Length<DeferredNumberInput value={clip.Length} integer min={1} onCommit={v=>editClip(i,{Length:v})}/></label>
      </div>)}
    </div> : !selectedTrack ? (
    <div className="text-center text-[11px] text-[#888]">트랙을 선택하세요.</div>
  ) : (
    <div className="space-y-3">
      <div className="rounded-[3px] border border-[#3A3A3A] p-2">
        <div className="truncate text-[12px] font-bold text-[#EEE]">{selectedTrack.name || selectedTrack["%Name"]}</div>
        <div className="mt-1 text-[9px] text-[#999]">{selectedTrack.resourceType || "Track"}</div>
      </div>
      {getGraphicClipKeyframes(selectedTrack).map((clip, index) => (
        <div key={index} className="grid grid-cols-2 gap-2 text-[10px] text-[#CCC]">
          <label className="block"><span className="field-label mb-1 block">Key</span><DeferredNumberInput value={finiteNumber(clip.Key, 0)} min={0} integer fallback={0} onCommit={(value) => editClip(index, { Key: Math.max(0, Math.min(length, value)) })} /></label>
          <label className="block"><span className="field-label mb-1 block">Length</span><DeferredNumberInput value={finiteNumber(clip.Length, 1)} min={1} integer fallback={1} onCommit={(value) => editClip(index, { Length: Math.max(1, value) })} /></label>
        </div>
      ))}
      {inspectorValues && (
        <div className="rounded-[3px] border border-[#3A3A3A] p-2">
          <div className="mb-2 text-[10px] font-bold text-[#AAA]">Frame {currentFrame}</div>
          {[
            ["Position X", "position", 0, inspectorValues.positionX],
            ["Position Y", "position", 1, inspectorValues.positionY],
            ["Scale X", "scale", 0, inspectorValues.scaleX],
            ["Scale Y", "scale", 1, inspectorValues.scaleY],
            ["Rotation", "rotation", 0, inspectorValues.rotation],
            ["Origin X", "origin", 0, inspectorValues.originX],
            ["Origin Y", "origin", 1, inspectorValues.originY],
            ["Image Index", "image_index", 0, inspectorValues.imageIndex ?? 0],
            ["Image Speed", "image_speed", 0, inspectorValues.imageSpeed]
          ].map(([label, subtrackName, channelIndex, value]) => {
            const subtrack = propertySubtrack(subtrackName);
            const exact = subtrack ? exactPropertyKeyframe(subtrackName) : null;
            const activeCurveKey = subtrack ? trackKeyframes(subtrack).find((keyframe) => {
              const key = finiteNumber(keyframe.Key, 0);
              const segmentLength = Math.max(1, finiteNumber(keyframe.Length, 1));
              return currentFrame >= key && currentFrame < key + segmentLength && keyHasEmbeddedCurve(keyframe);
            }) : null;
            const hasCurve = Boolean((exact && keyHasEmbeddedCurve(exact)) || activeCurveKey);
            return (
              <div key={`${subtrackName}:${channelIndex}:${inputReset}`} className="mb-2">
                <div className="mb-1 flex items-center gap-1">
                  <PropertyIcon name={subtrackName}/>
                  <span className="flex-1 text-[9px] text-[#AAA]">{label}</span>
                  {hasCurve && <span className="rounded border border-[#A47A35] px-1 text-[8px] text-[#E5C86A]">Curve</span>}
                  <button type="button" title="이전 키" onClick={() => jumpToPropertyKey(subtrackName, -1)} className="h-5 rounded px-1 text-[9px] hover:bg-[#3A3A3A]">◀</button>
                  <button type="button" title="키프레임 토글" onClick={() => togglePropertyKey(subtrackName)} className={`h-5 w-5 rounded border text-[11px] ${exact ? "border-[#84C9A1] bg-[#355A46] text-[#DFF]" : "border-[#777] text-[#777] hover:border-[#84C9A1]"}`}>◆</button>
                  <button type="button" title="다음 키" onClick={() => jumpToPropertyKey(subtrackName, 1)} className="h-5 rounded px-1 text-[9px] hover:bg-[#3A3A3A]">▶</button>
                </div>
                <DeferredNumberInput
                  value={value}
                  disabled={hasCurve}
                  min={subtrackName === "image_index" ? 0 : undefined}
                  fallback={subtrackName === "scale" ? 1 : 0}
                  className="field h-8 w-full"
                  onCommit={(nextValue) => {
                    if (hasCurve) return;
                    setPropertyChannel(subtrackName, channelIndex, nextValue);
                  }}
                />
              </div>
            );
          })}
          <div className="mt-2 border-t border-[#3A3A3A] pt-2">
            <div className="mb-1 flex items-center gap-1">
              <PropertyIcon name="blend_multiply"/>
              <span className="flex-1 text-[9px] text-[#AAA]">Colour Multiply</span>
              {propertySubtrack("blend_multiply") && (() => {
                const subtrack = propertySubtrack("blend_multiply");
                const exact = exactPropertyKeyframe("blend_multiply");
                const active = trackKeyframes(subtrack).find((keyframe) => {
                  const key = finiteNumber(keyframe.Key, 0);
                  const segmentLength = Math.max(1, finiteNumber(keyframe.Length, 1));
                  return currentFrame >= key && currentFrame < key + segmentLength && keyHasEmbeddedCurve(keyframe);
                });
                return (exact && keyHasEmbeddedCurve(exact)) || active;
              })() && (
                <span className="rounded border border-[#A47A35] px-1 text-[8px] text-[#E5C86A]">Curve</span>
              )}
              <button type="button" title="이전 키" onClick={() => jumpToPropertyKey("blend_multiply", -1)} className="h-5 rounded px-1 text-[9px] hover:bg-[#3A3A3A]">◀</button>
              <button type="button" title="키프레임 토글" onClick={toggleColourKey} className={`h-5 w-5 rounded border text-[11px] ${propertySubtrack("blend_multiply") && exactPropertyKeyframe("blend_multiply") ? "border-[#84C9A1] bg-[#355A46] text-[#DFF]" : "border-[#777] text-[#777] hover:border-[#84C9A1]"}`}>◆</button>
              <button type="button" title="다음 키" onClick={() => jumpToPropertyKey("blend_multiply", 1)} className="h-5 rounded px-1 text-[9px] hover:bg-[#3A3A3A]">▶</button>
            </div>
            <div className="grid grid-cols-[44px_1fr] gap-2">
              <SequenceColourPicker value={inspectorValues.colour} disabled={colourReadOnly}
                onOpen={pause} onCommit={setPropertyColour}/>
              <input
                type="range"
                aria-label="Colour Multiply Alpha"
                disabled={colourReadOnly}
                min={0}
                max={255}
                value={inspectorValues.colour.a}
                onChange={(event) => setPropertyColour({
                  r: inspectorValues.colour.r,
                  g: inspectorValues.colour.g,
                  b: inspectorValues.colour.b,
                  a: Number(event.target.value)
                })}
                className="h-8 w-full"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
