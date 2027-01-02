import { usePaneKeys } from "../editor-shell/usePaneKeys";
import { usePaneSize } from "../editor-shell/usePaneSize";
import { useAutoSaveResource } from "../utils/useAutoSaveResource";
import { useLayoutEffect, forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  Copy,
  Eraser,
  Minus,
  Pause,
  Play,
  Plus,
  Redo2,
  Repeat2,
  RotateCcw,
  Save,
  Scissors,
  Shuffle,
  SlidersHorizontal,
  Square,
  Trash2,
  Undo2,
  X
} from "lucide-react";
import {
  applyBitcrusher,
  applyFadeIn,
  applyFadeOut,
  applyGain,
  applyHighPass,
  applyLowPass,
  applySimpleReverb,
  autoTrimSilence,
  changePitchSpeed,
  deleteRegion,
  normalizeBuffer,
  reverseBuffer,
  silenceRegion,
  trimBuffer,
  getCachedChannelData
} from "../utils/gmSoundAudioEditor";
import { SoundAudioEngine } from "../utils/SoundAudioEngine";

type Selection = { start: number; end: number };

type Props = {
  name: string;
  audioBuffer: AudioBuffer | null;
  volume: number;
  hasAudioFile: boolean;
  onSaveBuffer: (targetName: string, buffer: AudioBuffer) => Promise<void>;
  onSaveCopy: (newName: string, buffer: AudioBuffer) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  onStatusChange?: (status: string) => void;
  hostMode: "embedded" | "floating";
  isFocused: boolean;
  isActive: boolean;
  onOpenAi?: () => void;
  onPlaybackStart?: () => void;
};

export type GmSoundWaveformPlayerHandle = {
  loadAudioBuffer: (buffer: AudioBuffer, loop?: boolean) => void;
  loadAndSaveAudioBuffer: (buffer: AudioBuffer, loop?: boolean) => Promise<void>;
  save: () => Promise<boolean>;
  stopPlayback: () => void;
};

function formatTime(value: number) {
  const safe = Number.isFinite(value) ? Math.max(0, value) : 0;
  const minutes = Math.floor(safe / 60);
  const seconds = safe - minutes * 60;
  return `${String(minutes).padStart(2, "0")}:${seconds.toFixed(2).padStart(5, "0")}`;
}

const GmSoundWaveformPlayer = forwardRef<GmSoundWaveformPlayerHandle, Props>(function GmSoundWaveformPlayer({
  name,
  audioBuffer,
  volume,
  hasAudioFile,
  onSaveBuffer,
  onSaveCopy,
  hostMode, isFocused, isActive: tabActive,
  onDirtyChange, onStatusChange,
  onOpenAi,
  onPlaybackStart
}, ref) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const { node: viewport, setNode, size, sizeRef } = usePaneSize(tabActive);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<SoundAudioEngine | null>(null);
  if (!engineRef.current) engineRef.current = new SoundAudioEngine();
  const volumeRef = useRef(volume);
  const bufferRef = useRef<AudioBuffer | null>(audioBuffer);
  const originalRef = useRef<AudioBuffer | null>(audioBuffer);
  const savedSelfRef = useRef<AudioBuffer | null>(null);
  const undoStackRef = useRef<AudioBuffer[]>([]);
  const redoStackRef = useRef<AudioBuffer[]>([]);
  const loadedNameRef = useRef("");
  const animationRef = useRef<number | null>(null);
  const playheadRef = useRef(0);
  const drawRef = useRef<(() => void) | null>(null);
  const offsetRef = useRef(0);
  const playbackRateRef = useRef(1);
  const dragRef = useRef<{ pointerStartX: number; startTime: number; dragged: boolean } | null>(null);

  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [draggingFile, setDraggingFile] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [zoom, setZoom] = useState(1);
  const [undoStack, setUndoStack] = useState<AudioBuffer[]>([]);
  const [redoStack, setRedoStack] = useState<AudioBuffer[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [bufferRevision, setBufferRevision] = useState(0);
  const [pitchOpen, setPitchOpen] = useState(false);
  const [pitchRate, setPitchRate] = useState(1);
  const [copyOpen, setCopyOpen] = useState(false);
  const [copyName, setCopyName] = useState(`${name}_edit`);
  const [status, setStatus] = useState("");

  useEffect(() => {
    const clampedVolume = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 1));
    volumeRef.current = clampedVolume;
    engineRef.current?.setVolume(clampedVolume);
  }, [volume]);


  const stopSource = useCallback((reset = false) => {
    engineRef.current?.stop();
    if (animationRef.current !== null) cancelAnimationFrame(animationRef.current);
    animationRef.current = null;
    if (reset) {
      offsetRef.current = 0;
      playheadRef.current = 0;
      setCurrentTime(0);
    }
    setPlaying(false);
  }, []);

  const getCurrentTime = useCallback(() => {
    if (!playing) return offsetRef.current;
    return engineRef.current?.getCurrentTime() ?? offsetRef.current;
  }, [playing]);

  const startPlayback = useCallback(async (offset?: number, rate = playbackRateRef.current, ignoreSelection = false) => {
    const buffer = bufferRef.current;
    if (!buffer || !tabActive) return;
    onPlaybackStart?.();
    stopSource(false);
    const region = !ignoreSelection && selection && selection.end > selection.start ? selection : null;
    const safeOffset = offset === undefined
      ? (region && (offsetRef.current < region.start || offsetRef.current >= region.end) ? region.start : offsetRef.current)
      : offset;
    const startOffset = region
      ? Math.max(region.start, Math.min(region.end, safeOffset))
      : Math.max(0, Math.min(safeOffset, buffer.duration));
    offsetRef.current = startOffset;
    playheadRef.current = startOffset;
    setCurrentTime(startOffset);
    playbackRateRef.current = rate;
    await engineRef.current?.play(buffer, {
      startSec: startOffset,
      endSec: region ? region.end : buffer.duration,
      loop,
      playbackRate: rate,
      volume: volumeRef.current
    });
    if (!engineRef.current?.isPlaying()) return;
    if (loop && region) {
      engineRef.current?.setLoop(true, region.start, region.end);
    }
    setPlaying(true);
  }, [tabActive, loop, onPlaybackStart, selection, stopSource]);

  const pausePlayback = useCallback(() => {
    offsetRef.current = getCurrentTime();
    playheadRef.current = offsetRef.current;
    setCurrentTime(offsetRef.current);
    stopSource(false);
  }, [getCurrentTime, stopSource]);

  useLayoutEffect(() => {
    if (!tabActive) {
      dragRef.current = null;
      stopSource(true);
      return;
    }
    // The initiating player also receives this event. Keep its scrub offset.
    const stop = () => stopSource(false);
    window.addEventListener("gma:stop-sound-previews", stop);
    return () => window.removeEventListener("gma:stop-sound-previews", stop);
  }, [tabActive, stopSource]);

  const stopPlayback = useCallback(() => stopSource(true), [stopSource]);

  const randomPitch = useCallback(() => {
    const rate = 0.90 + Math.random() * 0.20;
    void startPlayback(getCurrentTime(), rate);
  }, [getCurrentTime, startPlayback]);

  useEffect(() => {
    // When autosave writes the active edited buffer back to disk and updates the parent prop,
    // preserve the current editing buffer and Undo/Redo history instead of wiping it.
    if (name === loadedNameRef.current && audioBuffer && audioBuffer === savedSelfRef.current) {
      return;
    }
    engineRef.current?.stop();
    bufferRef.current = audioBuffer;
    originalRef.current = audioBuffer;
    savedSelfRef.current = null;
    loadedNameRef.current = name;
    setError("");
    setLoading(Boolean(hasAudioFile && !audioBuffer));
    setSelection(null);
    setZoom(1);
    undoStackRef.current = [];
    redoStackRef.current = [];
    setUndoStack([]);
    setRedoStack([]);
    setDirty(false);
    setPitchOpen(false);
    setCopyOpen(false);
    setStatus("");
    offsetRef.current = 0;
    playheadRef.current = 0;
    setCurrentTime(0);
    setPlaying(false);
    setBufferRevision((value) => value + 1);
  }, [audioBuffer, hasAudioFile, name]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setLoop(loop, selection?.start, selection?.end);
  }, [loop, selection]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setOnEnded(() => {
      setPlaying(false);
      setCurrentTime((current) => {
        const next = engine.getCurrentTime();
        playheadRef.current = Number.isFinite(next) ? next : current;
        return Number.isFinite(next) ? next : current;
      });
    });
  }, []);

  useLayoutEffect(() => () => {
    engineRef.current?.dispose();
  }, []);

  useLayoutEffect(() => {
    if (!tabActive || !playing) return;
    let lastUiUpdate = 0;
    const tick = (timestamp: number) => {
      const next = getCurrentTime();
      playheadRef.current = next;
      drawRef.current?.();
      if (timestamp - lastUiUpdate >= 100) {
        lastUiUpdate = timestamp;
        setCurrentTime(next);
      }
      const buffer = bufferRef.current;
      if (buffer && next >= (selection?.end ?? buffer.duration) && !loop) {
        setPlaying(false);
        return;
      }
      animationRef.current = window.requestAnimationFrame(tick);
    };
    animationRef.current = window.requestAnimationFrame(tick);
    return () => {
      if (animationRef.current !== null) window.cancelAnimationFrame(animationRef.current);
    };
  }, [tabActive, playing, loop, getCurrentTime, selection]);

  const commitBuffer = useCallback((next: AudioBuffer, clearSelection = false) => {
    const current = bufferRef.current;
    if (!current) return;
    stopSource(true);
    const nextUndo = [...undoStackRef.current.slice(-19), current];
    undoStackRef.current = nextUndo;
    redoStackRef.current = [];
    setUndoStack(nextUndo);
    setRedoStack([]);
    bufferRef.current = next;
    loadedNameRef.current = name;
    setDirty(true);
    setStatus("");
    if (clearSelection) setSelection(null);
    setBufferRevision((value) => value + 1);
  }, [name, stopSource]);

  const undo = useCallback(() => {
    const stack = undoStackRef.current;
    if (!stack.length) return;
    const previous = stack[stack.length - 1];
    const current = bufferRef.current;
    const nextUndo = stack.slice(0, -1);
    const nextRedo = current ? [...redoStackRef.current.slice(-19), current] : redoStackRef.current;
    undoStackRef.current = nextUndo;
    redoStackRef.current = nextRedo;
    stopSource(true);
    bufferRef.current = previous;
    setUndoStack(nextUndo);
    setRedoStack(nextRedo);
    setSelection(null);
    setDirty(previous !== savedSelfRef.current);
    setStatus("실행 취소했습니다.");
    setBufferRevision((value) => value + 1);
  }, [stopSource]);

  const redo = useCallback(() => {
    const stack = redoStackRef.current;
    if (!stack.length) return;
    const next = stack[stack.length - 1];
    const current = bufferRef.current;
    const nextRedo = stack.slice(0, -1);
    const nextUndo = current ? [...undoStackRef.current.slice(-19), current] : undoStackRef.current;
    redoStackRef.current = nextRedo;
    undoStackRef.current = nextUndo;
    stopSource(true);
    bufferRef.current = next;
    setRedoStack(nextRedo);
    setUndoStack(nextUndo);
    setSelection(null);
    setDirty(next !== savedSelfRef.current);
    setStatus("다시 실행했습니다.");
    setBufferRevision((value) => value + 1);
  }, [stopSource]);

  const restoreOriginal = useCallback(() => {
    const original = originalRef.current;
    if (!original) return;
    const current = bufferRef.current;
    if (current === original) return;
    stopSource(true);
    if (current) {
      const nextUndo = [...undoStackRef.current.slice(-19), current];
      undoStackRef.current = nextUndo;
      setUndoStack(nextUndo);
    }
    redoStackRef.current = [];
    setRedoStack([]);
    bufferRef.current = original;
    setSelection(null);
    setDirty(original !== savedSelfRef.current);
    setStatus("원본 오디오로 복원했습니다.");
    setBufferRevision((value) => value + 1);
  }, [stopSource]);

  const applySyncEdit = useCallback((edit: (buffer: AudioBuffer) => AudioBuffer, clearSelection = false) => {
    const buffer = bufferRef.current;
    if (!buffer || busy) return;
    commitBuffer(edit(buffer), clearSelection);
  }, [busy, commitBuffer]);

  const applyAsyncEdit = useCallback(async (edit: (buffer: AudioBuffer) => Promise<AudioBuffer>, clearSelection = false) => {
    const buffer = bufferRef.current;
    if (!buffer || busy) return;
    setBusy(true);
    try {
      const next = await edit(buffer);
      commitBuffer(next, clearSelection);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "오디오 효과를 적용하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }, [busy, commitBuffer]);

  const saveBuffer = useCallback(async () => {
    const buffer = bufferRef.current;
    if (!buffer || busy) return false;
    if (!buffer.length || buffer.numberOfChannels < 1) {
      setError("저장할 오디오 버퍼가 비어 있습니다.");
      return false;
    }
    let peak = 0;
    for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
      const data = getCachedChannelData(buffer)[channel];
      for (let index = 0; index < data.length; index += 1) {
        peak = Math.max(peak, Math.abs(data[index] || 0));
      }
    }
    if (!Number.isFinite(peak) || peak <= 0) {
      setError("저장할 PCM 진폭이 모두 0입니다.");
      return false;
    }
    setBusy(true);
    try {
      savedSelfRef.current = buffer;
      await onSaveBuffer(name, buffer);
      loadedNameRef.current = name;
      setDirty(bufferRef.current !== buffer);
      setStatus("WAV로 저장했습니다.");
      return true;
    } catch (caught) {
      savedSelfRef.current = null;
      setError(caught instanceof Error ? caught.message : "오디오를 저장하지 못했습니다.");
      return false;
    } finally {
      setBusy(false);
    }
  }, [busy, name, onSaveBuffer]);
  const { flush: flushAudio, status: saveStatus } = useAutoSaveResource({
    active: tabActive, enabled: !busy, resourceKey: name,
    revision: bufferRevision, isDirty: dirty, save: saveBuffer
  });
  useLayoutEffect(() => {
    onDirtyChange?.(dirty);
    onStatusChange?.(busy ? "saving" : saveStatus);
  }, [dirty, busy, saveStatus, onDirtyChange, onStatusChange]);

  useImperativeHandle(ref, () => ({
    loadAudioBuffer: (next: AudioBuffer, candidateLoop = false) => {
      if (!next.length || next.numberOfChannels < 1) {
        throw new Error("에디터에 적용할 오디오 버퍼가 비어 있습니다.");
      }
      const current = bufferRef.current;
      stopSource(true);
      if (current) {
        const nextUndo = [...undoStackRef.current.slice(-19), current];
        undoStackRef.current = nextUndo;
        setUndoStack(nextUndo);
      }
      redoStackRef.current = [];
      setRedoStack([]);
      bufferRef.current = next;
      loadedNameRef.current = name;
      if (candidateLoop) setLoop(true);
      setSelection(null);
      setZoom(1);
      setDirty(true);
      setStatus("AI 후보를 에디터로 불러왔습니다.");
      setError("");
      setLoading(false);
      setBufferRevision((value) => value + 1);
    },
    loadAndSaveAudioBuffer: async (next: AudioBuffer, candidateLoop = false) => {
      if (!next.length || next.numberOfChannels < 1) {
        throw new Error("에디터에 적용할 오디오 버퍼가 비어 있습니다.");
      }
      let peak = 0;
      const channels = getCachedChannelData(next);
      for (let channel = 0; channel < next.numberOfChannels; channel += 1) {
        const data = channels[channel];
        for (let index = 0; index < data.length; index += 1) {
          peak = Math.max(peak, Math.abs(data[index] || 0));
        }
      }
      if (!Number.isFinite(peak) || peak <= 0) {
        throw new Error("생성된 후보의 PCM 진폭이 모두 0입니다.");
      }
      const current = bufferRef.current;
      stopSource(true);
      if (current) {
        const nextUndo = [...undoStackRef.current.slice(-19), current];
        undoStackRef.current = nextUndo;
        setUndoStack(nextUndo);
      }
      redoStackRef.current = [];
      setRedoStack([]);
      bufferRef.current = next;
      loadedNameRef.current = name;
      if (candidateLoop) setLoop(true);
      setSelection(null);
      setZoom(1);
      setDirty(true);
      setError("");
      setLoading(false);
      setBusy(true);
      setStatus("AI 후보를 WAV로 저장하고 있습니다...");
      setBufferRevision((value) => value + 1);
      try {
        savedSelfRef.current = next;
        await onSaveBuffer(name, next);
        loadedNameRef.current = name;
        setDirty(bufferRef.current !== next);
        setStatus("AI 후보를 적용하고 WAV로 저장했습니다.");
      } catch (error) {
        savedSelfRef.current = null;
        throw error;
      } finally {
        setBusy(false);
      }
    },
    save: flushAudio,
    stopPlayback
  }), [name, onSaveBuffer, stopPlayback, stopSource, flushAudio]);

  useEffect(() => {
    setCopyName(`${name}_edit`);
  }, [name]);

  usePaneKeys({ isActive: tabActive, isFocused, hostMode }, event => {
    if (event.code === "Space") {
      event.preventDefault();
      if (event.repeat) return;
      if (playing) pausePlayback();
      else void startPlayback();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
      event.preventDefault();
      redo();
      return;
    }
  });

  const waveformCacheRef = useRef<{
    canvas: HTMLCanvasElement;
    buffer: AudioBuffer;
    bufferRevision: number;
    pixelWidth: number;
    pixelHeight: number;
    dpr: number;
    selectionKey: string;
  } | null>(null);

  const drawWaveform = useCallback(() => {
    const canvas = canvasRef.current;
    const buffer = bufferRef.current;
    const { width, height, dpr } = sizeRef.current;
    if (!canvas || !buffer || !width || !height) return;
    const cssWidth = Math.max(1, width * zoom);
    const cssHeight = Math.max(1, height);
    const pixelWidth = Math.max(1, Math.round(cssWidth * dpr));
    const pixelHeight = Math.max(1, Math.round(cssHeight * dpr));
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    if (canvas.style.width !== `${cssWidth}px`) canvas.style.width = `${cssWidth}px`;
    if (canvas.style.height !== `${cssHeight}px`) canvas.style.height = `${cssHeight}px`;

    const context = canvas.getContext("2d");
    if (!context) return;

    const selectionKey = selection ? `${selection.start}:${selection.end}` : "";
    let cached = waveformCacheRef.current;
    if (
      !cached ||
      cached.buffer !== buffer ||
      cached.bufferRevision !== bufferRevision ||
      cached.pixelWidth !== pixelWidth ||
      cached.pixelHeight !== pixelHeight ||
      cached.dpr !== dpr ||
      cached.selectionKey !== selectionKey
    ) {
      const offscreen = cached?.canvas ?? document.createElement("canvas");
      if (offscreen.width !== pixelWidth) offscreen.width = pixelWidth;
      if (offscreen.height !== pixelHeight) offscreen.height = pixelHeight;
      const offCtx = offscreen.getContext("2d");
      if (offCtx) {
        offCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        offCtx.clearRect(0, 0, cssWidth, cssHeight);
        offCtx.fillStyle = "#161616";
        offCtx.fillRect(0, 0, cssWidth, cssHeight);

        offCtx.strokeStyle = "#303030";
        offCtx.lineWidth = 1;
        for (let index = 1; index < 8; index += 1) {
          const y = (cssHeight / 8) * index;
          offCtx.beginPath();
          offCtx.moveTo(0, y);
          offCtx.lineTo(cssWidth, y);
          offCtx.stroke();
        }

        if (selection) {
          const duration = buffer.duration || 1;
          const startX = (selection.start / duration) * cssWidth;
          const endX = (selection.end / duration) * cssWidth;
          offCtx.fillStyle = "rgba(92, 214, 141, 0.22)";
          offCtx.fillRect(startX, 0, Math.max(1, endX - startX), cssHeight);
          offCtx.strokeStyle = "rgba(92, 214, 141, 0.85)";
          offCtx.beginPath();
          offCtx.moveTo(startX, 0);
          offCtx.lineTo(startX, cssHeight);
          offCtx.moveTo(endX, 0);
          offCtx.lineTo(endX, cssHeight);
          offCtx.stroke();
        }

        const channelCount = buffer.numberOfChannels;
        const channelHeight = cssHeight / Math.max(1, channelCount);
        const cols = Math.max(1, Math.ceil(cssWidth));
        const peaks = new Float32Array(cols);
        const channels = getCachedChannelData(buffer);
        for (let channel = 0; channel < channelCount; channel += 1) {
          const data = channels[channel];
          const baseY = channelHeight * channel + channelHeight / 2;
          for (let x = 0; x < cols; x += 1) {
            const start = Math.floor((x / cssWidth) * buffer.length);
            const end = Math.min(data.length, Math.max(start + 1, Math.floor(((x + 1) / cssWidth) * buffer.length)));
            let peak = 0;
            // Sample stride keeps multi-minute audio rendering smooth without altering peak envelope perceptibly.
            const step = Math.max(1, Math.floor((end - start) / 256));
            for (let index = start; index < end; index += step) {
              const abs = Math.abs(data[index]);
              if (abs > peak) peak = abs;
            }
            peaks[x] = peak;
          }
          offCtx.beginPath();
          for (let x = 0; x < cols; x += 1) {
            const y = baseY - peaks[x] * channelHeight * 0.48;
            if (x === 0) offCtx.moveTo(x, y);
            else offCtx.lineTo(x, y);
          }
          for (let x = cols - 1; x >= 0; x -= 1) {
            offCtx.lineTo(x, baseY + peaks[x] * channelHeight * 0.48);
          }
          offCtx.closePath();
          offCtx.fillStyle = "rgba(105,201,138,0.82)";
          offCtx.fill();
        }
        cached = { canvas: offscreen, buffer, bufferRevision, pixelWidth, pixelHeight, dpr, selectionKey };
        waveformCacheRef.current = cached;
      }
    }

    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (cached) {
      context.drawImage(cached.canvas, 0, 0, cssWidth, cssHeight);
    }

    const duration = buffer.duration || 1;
    const headX = (playheadRef.current / duration) * cssWidth;
    context.strokeStyle = "#FFFFFF";
    context.lineWidth = 1.5;
    context.beginPath();
    context.moveTo(headX, 0);
    context.lineTo(headX, cssHeight);
    context.stroke();
    context.fillStyle = "#FFFFFF";
    context.beginPath();
    context.moveTo(headX - 4, 0);
    context.lineTo(headX + 4, 0);
    context.lineTo(headX, 7);
    context.closePath();
    context.fill();
  }, [zoom, selection, audioBuffer, bufferRevision, sizeRef]);

  useLayoutEffect(() => {
    drawRef.current = drawWaveform;
    if (tabActive && viewport) drawWaveform();
  }, [drawWaveform, viewport, size, tabActive, currentTime]);

  useLayoutEffect(() => {
    if (!tabActive || !(viewport instanceof HTMLElement)) return;
    const handleWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      setZoom((currentZoom) => Math.max(1, Math.min(16, currentZoom * (event.deltaY < 0 ? 1.25 : 0.8))));
    };
    viewport.addEventListener("wheel", handleWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", handleWheel);
  }, [tabActive, viewport]);

  const timeAtClientX = useCallback((clientX: number) => {
    const canvas = canvasRef.current;
    const buffer = bufferRef.current;
    if (!canvas || !buffer) return 0;
    const bounds = canvas.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - bounds.left) / bounds.width));
    return ratio * buffer.duration;
  }, []);

  const isAudioAvailable = hasAudioFile || Boolean(bufferRef.current);
  const duration = bufferRef.current?.duration ?? 0;
  const selectionLength = selection ? Math.max(0, selection.end - selection.start) : 0;

  const submitCopy = async (event: FormEvent) => {
    event.preventDefault();
    const buffer = bufferRef.current;
    if (!buffer || !/^[_a-zA-Z][_a-zA-Z0-9]*$/.test(copyName) || busy) return;
    setBusy(true);
    try {
      await onSaveCopy(copyName, buffer);
      setCopyOpen(false);
      setDirty(false);
      setStatus("사본으로 저장했습니다.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "사본을 저장하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden">
      <div
        ref={wrapRef}
        className={`relative w-full min-w-0 min-h-0 flex-1 overflow-hidden border-b border-[#141414] ${draggingFile ? "ring-1 ring-inset ring-[#5CD68D]" : ""}`}
        onDragEnter={(event) => { event.preventDefault(); setDraggingFile(true); }}
        onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; setDraggingFile(true); }}
        onDragLeave={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node)) return;
          setDraggingFile(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDraggingFile(false);
        }}
      >
        {!isAudioAvailable ? (
          <div className="absolute inset-0 grid place-items-center p-6">
            <div className="rounded-[5px] border border-dashed border-[#555555] bg-[#202020] px-8 py-7 text-center text-xs text-[#AFAFAF]">
              오디오 파일을 이 영역에 드래그 앤 드롭하세요
              <div className="mt-2 text-[10px] text-[#777777]">.wav · .ogg · .mp3</div>
              {onOpenAi && (
                <button type="button" onClick={onOpenAi}
                  className="primary-button mt-4 h-9 !min-h-9 px-4 text-[11px]">
                  ✨ AI 효과음 생성
                </button>
              )}
            </div>
          </div>
        ) : loading ? (
          <div className="absolute inset-0 grid place-items-center text-xs text-[#9E9E9E]">파형 디코딩 중...</div>
        ) : error ? (
          <div className="absolute inset-0 grid place-items-center text-xs text-[#FF9C9C]">{error}</div>
        ) : (
          <div
            ref={setNode}
            className="absolute inset-0 w-full min-w-0 overflow-x-auto overflow-y-hidden"
          >
            <canvas
              ref={canvasRef}
              className="block h-full cursor-crosshair touch-none"
              onPointerDown={(event) => {
                event.currentTarget.setPointerCapture(event.pointerId);
                const time = timeAtClientX(event.clientX);
                dragRef.current = { pointerStartX: event.clientX, startTime: time, dragged: false };
                setSelection(null);
              }}
              onPointerMove={(event) => {
                const drag = dragRef.current;
                if (!drag || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
                if (Math.abs(event.clientX - drag.pointerStartX) >= 4) drag.dragged = true;
                if (!drag.dragged) return;
                const end = timeAtClientX(event.clientX);
                setSelection({
                  start: Math.min(drag.startTime, end),
                  end: Math.max(drag.startTime, end)
                });
              }}
              onPointerUp={(event) => {
                const drag = dragRef.current;
                if (!drag) return;
                const distance = Math.abs(event.clientX - drag.pointerStartX);
                if (distance < 4) {
                  const time = timeAtClientX(event.clientX);
                  setSelection(null);
                  offsetRef.current = time;
                  playheadRef.current = time;
                  setCurrentTime(time);
                  if (playing) void startPlayback(time, playbackRateRef.current, true);
                }
                dragRef.current = null;
                if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
              }}
            />
          </div>
        )}
      </div>

      <div className="sound-transport flex h-12 shrink-0 items-center gap-2 border-t border-[#141414] bg-[#252525] px-3">
        <button type="button" disabled={!isAudioAvailable || loading || busy} onClick={() => playing ? pausePlayback() : void startPlayback()} className="grid h-8 w-8 place-items-center rounded-[3px] border border-[#424242] bg-[#333333] hover:bg-[#3D3D3D] disabled:opacity-50" title={playing ? "일시정지" : "재생"}>
          {playing ? <Pause size={14} /> : <Play size={14} />}
        </button>
        <button type="button" disabled={!isAudioAvailable} onClick={stopPlayback} className="grid h-8 w-8 place-items-center rounded-[3px] border border-[#424242] bg-[#333333] hover:bg-[#3D3D3D] disabled:opacity-50" title="정지">
          <Square size={13} />
        </button>
        <button type="button" disabled={!isAudioAvailable} onClick={() => setLoop((value) => !value)} className={`grid h-8 w-8 place-items-center rounded-[3px] border ${loop ? "border-[#36A364] bg-[#303D36] text-[#5CD68D]" : "border-[#424242] bg-[#333333]"}`} title="루프">
          <Repeat2 size={14} />
        </button>
        <button type="button" disabled={!isAudioAvailable || loading} onClick={randomPitch} className="h-8 rounded-[3px] border border-[#424242] bg-[#333333] px-2 text-[10px] hover:bg-[#3D3D3D] disabled:opacity-50" title="0.90x ~ 1.10x 랜덤 피치">
          <Shuffle size={12} className="mr-1 inline" /> 랜덤 피치
        </button>
        <div className="flex items-center gap-1 border-l border-[#454545] pl-2">
          <button type="button" disabled={zoom <= 1} onClick={() => setZoom((value) => Math.max(1, value / 1.25))} className="grid h-7 w-7 place-items-center rounded-[3px] border border-[#424242] bg-[#333333] disabled:opacity-40" title="축소"><Minus size={12} /></button>
          <span className="w-9 text-center font-mono text-[9px] text-[#CFCFCF]">{zoom.toFixed(zoom % 1 ? 1 : 0)}x</span>
          <button type="button" disabled={zoom >= 16} onClick={() => setZoom((value) => Math.min(16, value * 1.25))} className="grid h-7 w-7 place-items-center rounded-[3px] border border-[#424242] bg-[#333333] disabled:opacity-40" title="확대"><Plus size={12} /></button>
        </div>
        {selection && (
          <div className="min-w-[150px] text-[9px] text-[#A9DDBC]">
            {selection.start.toFixed(2)}s ~ {selection.end.toFixed(2)}s ({selectionLength.toFixed(2)}s)
          </div>
        )}
        <div className="ml-auto min-w-[130px] text-right font-mono text-[10px] text-[#CFCFCF]">
          {formatTime(currentTime)} / {formatTime(duration)}
        </div>
      </div>

      <div className="sound-tools relative flex min-h-[74px] shrink-0 flex-wrap items-center gap-1 border-t border-[#141414] bg-[#222222] px-3 py-2">
        {busy && <span className="absolute right-3 top-2 text-[9px] text-[#A9DDBC]">처리 중...</span>}
        <div className="flex items-center gap-1">
          <button type="button" disabled={!isAudioAvailable || busy} onClick={() => applySyncEdit((buffer) => autoTrimSilence(buffer), true)} className="edit-tool" title="앞뒤 무음을 제거합니다."><Eraser size={12} />Auto-Trim</button>
          <button type="button" disabled={!selection || busy} onClick={() => applySyncEdit((buffer) => trimBuffer(buffer, selection!.start, selection!.end), true)} className="edit-tool" title="선택 구간만 남깁니다."><Scissors size={12} />Trim</button>
          <button type="button" disabled={!selection || busy} onClick={() => applySyncEdit((buffer) => deleteRegion(buffer, selection!.start, selection!.end), true)} className="edit-tool" title="선택 구간을 삭제합니다."><Trash2 size={12} />Delete</button>
          <button type="button" disabled={!selection || busy} onClick={() => applySyncEdit((buffer) => silenceRegion(buffer, selection!.start, selection!.end))} className="edit-tool" title="선택 구간을 무음 처리합니다."><Eraser size={12} />Silence</button>
        </div>
        <div className="h-6 w-px bg-[#454545]" />
        <button type="button" disabled={!isAudioAvailable || busy} onClick={() => applySyncEdit((buffer) => normalizeBuffer(buffer, -1))} className="edit-tool">Normalize -1dB</button>
        <button type="button" disabled={!isAudioAvailable || busy} onClick={() => applySyncEdit((buffer) => applyGain(buffer, -3))} className="edit-tool">-3dB</button>
        <button type="button" disabled={!isAudioAvailable || busy} onClick={() => applySyncEdit((buffer) => applyGain(buffer, 3))} className="edit-tool">+3dB</button>
        <button type="button" disabled={!isAudioAvailable || busy} onClick={() => {
          const buffer = bufferRef.current;
          if (!buffer) return;
          applySyncEdit((value) => selection
            ? applyFadeIn(value, selection.start, selection.end)
            : applyFadeIn(value, 0, Math.min(0.15, value.duration)));
        }} className="edit-tool">Fade In</button>
        <button type="button" disabled={!isAudioAvailable || busy} onClick={() => {
          const buffer = bufferRef.current;
          if (!buffer) return;
          applySyncEdit((value) => selection
            ? applyFadeOut(value, selection.start, selection.end)
            : applyFadeOut(value, Math.max(0, value.duration - 0.15), value.duration));
        }} className="edit-tool">Fade Out</button>
        <div className="h-6 w-px bg-[#454545]" />
        <button type="button" disabled={!isAudioAvailable || busy} onClick={() => applySyncEdit((buffer) => selection
          ? reverseBuffer(buffer, selection.start, selection.end)
          : reverseBuffer(buffer))} className="edit-tool">Reverse</button>
        <div className="relative">
          <button type="button" disabled={!isAudioAvailable || busy} onClick={() => setPitchOpen((value) => !value)} className="edit-tool"><SlidersHorizontal size={12} />Pitch/Speed</button>
          {pitchOpen && (
            <div className="absolute bottom-full left-0 z-30 mb-1 w-52 rounded-[4px] border border-[#555555] bg-[#303030] p-3 shadow-xl">
              <div className="mb-2 flex gap-1">
                {[0.75, 0.9, 1.1, 1.25, 1.5].map((rate) => (
                  <button key={rate} type="button" onClick={() => setPitchRate(rate)} className={`h-7 flex-1 rounded-[3px] border text-[9px] ${pitchRate === rate ? "border-[#36A364] bg-[#303D36] text-[#5CD68D]" : "border-[#454545] bg-[#252525]"}`}>{rate}x</button>
                ))}
              </div>
              <input type="range" min="0.5" max="2" step="0.01" value={pitchRate} onChange={(event) => setPitchRate(Number(event.target.value))} className="w-full" />
              <button type="button" disabled={busy} onClick={() => {
                const rate = pitchRate;
                setPitchOpen(false);
                void applyAsyncEdit((buffer) => changePitchSpeed(buffer, rate), true);
              }} className="primary-button mt-2 h-8 w-full !min-h-8">적용</button>
            </div>
          )}
        </div>
        <select
          aria-label="오디오 이펙트"
          disabled={!isAudioAvailable || busy}
          value=""
          onChange={(event) => {
            const effect = event.target.value;
            if (effect === "lowpass") void applyAsyncEdit((buffer) => applyLowPass(buffer, 1200));
            if (effect === "highpass") void applyAsyncEdit((buffer) => applyHighPass(buffer, 800));
            if (effect === "reverb") void applyAsyncEdit((buffer) => applySimpleReverb(buffer, 1.2, 0.3));
            if (effect === "bitcrusher") applySyncEdit((buffer) => applyBitcrusher(buffer, 6, 4));
            event.target.value = "";
          }}
          className="h-[28px] min-h-[28px] rounded-[3px] border border-[#424242] bg-[#333333] px-2 text-[10px] leading-none text-[#DCDCDC] disabled:opacity-50"
        >
          <option value="">이펙트...</option>
          <option value="lowpass">Low-Pass</option>
          <option value="highpass">High-Pass</option>
          <option value="reverb">Reverb</option>
          <option value="bitcrusher">8-bit Bitcrusher</option>
        </select>
        <div className="ml-auto flex items-center gap-1">
          {status && <span className="mr-1 text-[9px] text-[#A9DDBC]">{status}</span>}
          <button type="button" disabled={!undoStack.length || busy} onClick={undo} className="edit-tool" title="실행 취소 (Ctrl+Z)"><Undo2 size={12} />Undo{undoStack.length > 0 ? ` (${undoStack.length})` : ""}</button>
          <button type="button" disabled={!redoStack.length || busy} onClick={redo} className="edit-tool" title="다시 실행 (Ctrl+Y / Ctrl+Shift+Z)"><Redo2 size={12} />Redo{redoStack.length > 0 ? ` (${redoStack.length})` : ""}</button>
          <button type="button" disabled={!isAudioAvailable || busy} onClick={restoreOriginal} className="edit-tool"><RotateCcw size={12} />원본 복원</button>
          <button type="button" disabled={!isAudioAvailable || busy} onClick={() => void flushAudio()} className="edit-tool border-[#5A8068] text-[#C9E6D4]" title="Ctrl+S"><Save size={12} />저장</button>
          <button type="button" disabled={!isAudioAvailable || busy} onClick={() => setCopyOpen(true)} className="edit-tool"><Copy size={12} />사본으로 저장</button>
        </div>
      </div>

      {copyOpen && (
        <div className="fixed inset-0 z-[10070] flex items-center justify-center bg-black/65 p-4" onPointerDown={(event) => { if (event.target === event.currentTarget && !busy) setCopyOpen(false); }}>
          <form role="dialog" aria-modal="true" aria-label="사본으로 저장" onSubmit={(event) => void submitCopy(event)}
            className="w-[420px] max-w-full rounded-[6px] border border-[#555555] bg-[#292929] shadow-2xl">
            <header className="flex h-12 items-center border-b border-[#171717] px-4">
              <h3 className="text-[14px] font-bold text-[#EFEFEF]">사본으로 저장</h3>
              <button type="button" aria-label="닫기" onClick={() => setCopyOpen(false)} disabled={busy} className="ml-auto grid h-7 w-7 place-items-center text-[#AFAFAF]"><X size={16} /></button>
            </header>
            <div className="p-4">
              <label className="field-label">새 사운드 이름
                <input className="field mt-1.5 h-9" value={copyName} onChange={(event) => setCopyName(event.target.value)} autoFocus />
              </label>
            </div>
            <footer className="flex h-14 items-center justify-end gap-2 border-t border-[#171717] px-4">
              <button type="button" onClick={() => setCopyOpen(false)} disabled={busy} className="secondary-button !min-h-9 !px-4">취소</button>
              <button type="submit" disabled={busy || !/^[_a-zA-Z][_a-zA-Z0-9]*$/.test(copyName)} className="primary-button !min-h-9 !px-4">저장</button>
            </footer>
          </form>
        </div>
      )}
    </div>
  );
});

export default GmSoundWaveformPlayer;
