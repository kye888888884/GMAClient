import { useAutoSaveResource } from "../utils/useAutoSaveResource";
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AuthProvider } from "../auth/AuthContext";
import { AudioLines, Upload, WandSparkles } from "lucide-react";
import GmSoundWaveformPlayer from "../components/GmSoundWaveformPlayer";
import GmSoundAiPanel from "../components/GmSoundAiPanel";
import PanelResizeHandle from "../components/PanelResizeHandle";
import { explorerRequest } from "../components/resourceExplorerApi";
import { usePaneSave } from "./usePane";
import { usePaneFile, usePaneNotice } from "./usePaneDocument";
import { loadProjectSymbols } from "../utils/gmlProjectSymbolsStore";
import { encodeAudioBufferToWav } from "../utils/gmSoundAudioEditor";

// Only the GMA entry mounts AuthProvider at the root. Initialize it on
// demand in Studio so opening a waveform never initiates a login check.
const SoundAuth = location.pathname.startsWith("/avoidance/") ? AuthProvider : Fragment;

function formatDuration(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return "00:00";
  const minutes = Math.floor(seconds / 60);
  const remaining = seconds - minutes * 60;
  return `${String(minutes).padStart(2, "0")}:${remaining.toFixed(2).padStart(5, "0")}`;
}

function formatBytes(value) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function SoundEditorPane(props) {
  const { resourceName: selectedName, isActive: active, hostMode } = props;
  const { notice, showNotice } = usePaneNotice(props);
  const { selectedItem, onReserveWidth } = props;
  const localPlayer = useRef(null);
  const wavePlayerRef = props.player ?? localPlayer;
  const [waveDirty, setWaveDirty] = useState(false);
  const [waveStatus, setWaveStatus] = useState("idle");
  const [audioVersion, setAudioVersion] = useState(0);
  const [detail, setDetail] = useState(null);
  const [audioBuffer, setAudioBuffer] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [pendingProps, setPendingProps] = useState(null);
  const [aiPanelOpen, setAiPanelOpen] = useState(false);
  const [aiPanelWidth, setAiPanelWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_sound_ai_panel_width"));
      return Number.isFinite(saved) ? Math.min(560, Math.max(260, saved)) : 380;
    } catch {
      return 380;
    }
  });
  const savedAudio = useRef(null);
  const fileInputRef = useRef(null);

  const dirty = Boolean(pendingProps) || waveDirty;
  const { publish, reload, write, loading: detailLoading, error } = usePaneFile({ ...props, showNotice }, "sounds", dirty, data => {
    savedAudio.current = null;
    setDetail(data);
    setAudioVersion(version => version + 1);
  });
  useLayoutEffect(() => {
    onReserveWidth?.(aiPanelOpen ? aiPanelWidth + 6 : 0);
    return () => onReserveWidth?.(0);
  }, [onReserveWidth, aiPanelOpen, aiPanelWidth]);

  useEffect(() => {
    if (savedAudio.current && savedAudio.current.file === detail?.audioFile?.fileName &&
        savedAudio.current.size === detail.audioFile.sizeBytes) return;
    setAudioBuffer(null);
    if (!detail?.audioFile?.exists) return;
    const controller = new AbortController();
    const { signal } = controller;
    let context;
    async function decode() {
      try {
        const response = await fetch(`/local/sounds/${encodeURIComponent(selectedName)}/audio`, { cache: "no-store", signal });
        if (!response.ok) throw new Error("오디오 파일을 불러오지 못했습니다.");
        const bytes = await response.arrayBuffer();
        if (signal.aborted) return;
        context = new AudioContext();
        const decoded = await context.decodeAudioData(bytes);
        if (!decoded.length || !decoded.numberOfChannels) throw new Error("오디오 버퍼가 비었습니다.");
        if (!signal.aborted) setAudioBuffer(decoded);
      } catch (e) {
        if (!signal.aborted) showNotice(e.message);
      } finally {
        if (context && context.state !== "closed") void context.close();
      }
    }
    void decode();
    return () => {
      controller.abort();
      if (context && context.state !== "closed") void context.close();
    };
  }, [selectedName, detail?.audioFile?.exists, detail?.audioFile?.fileName, detail?.audioFile?.sizeBytes, audioVersion, showNotice]);

  const saveProperties = (patch) => {
    if (!selectedName || Object.keys(patch).every(key => detail?.[key] === patch[key])) return;
    setDetail(current => current ? { ...current, ...patch } : current);
    setPendingProps(current => ({ ...current, ...patch }));
  };
  const { flush: flushSoundProperties, status: propsStatus } = useAutoSaveResource({
    active, resourceKey: selectedName, revision: pendingProps, isDirty: Boolean(pendingProps),
    onError: showNotice,
    save: async () => {
      const targetName = selectedName;
      const patch = pendingProps;
      if (!targetName || !patch) return true;
      const response = await write(`/local/sounds/${encodeURIComponent(targetName)}/properties`, {
        method:"POST", headers:{ "Content-Type":"application/json" }, body:JSON.stringify(patch)
      });
      if (!response.ok) throw new Error((await response.json()).error || "사운드 속성 저장 실패");
      setPendingProps(current => current === patch ? null : current);
      publish();
    }
  });

  const saveAll = useCallback(async () => {
    if (!await flushSoundProperties()) return false;
    return await wavePlayerRef.current?.save() ?? !waveDirty;
  }, [flushSoundProperties, wavePlayerRef, waveDirty]);
  const status = [propsStatus, waveStatus].includes("saving") || uploading ? "saving" :
    [propsStatus, waveStatus].includes("error") ? "error" : dirty ? "dirty" : "saved";
  usePaneSave(props, dirty, status, saveAll, reload);

  const stopPreview = useCallback(() => {
    window.dispatchEvent(new Event("gma:stop-sound-previews"));
  }, []);

  const audioGroups = Array.isArray(detail?.audioGroups) ? detail.audioGroups : [];

  const uploadFileToName = useCallback(async (targetName, file, metadata = {}) => {
    const ext = file.name.toLocaleLowerCase().match(/\.(wav|ogg|mp3|wma|m4a|aac|flac)$/)?.[0];
    if (!ext) {
      showNotice("지원되는 오디오 형식: WAV, OGG, MP3, WMA, M4A, AAC, FLAC");
      throw new Error("지원되는 오디오 형식이 아닙니다.");
    }
    const arrayBuffer = await file.arrayBuffer();
    const headers = {
      "Content-Type": "application/octet-stream",
      "X-File-Name": file.name
    };
    if (Number.isFinite(metadata.duration)) headers["X-Duration"] = String(metadata.duration);
    if (Number.isFinite(metadata.sampleRate)) headers["X-Sample-Rate"] = String(metadata.sampleRate);
    if (Number.isFinite(metadata.bitDepth)) headers["X-Bit-Depth"] = String(metadata.bitDepth);
    const response = await write(`/local/sounds/${encodeURIComponent(targetName)}/upload`, {
      method: "POST",
      headers,
      body: arrayBuffer,
      cache: "no-store"
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "오디오 파일을 업로드하지 못했습니다.");
    return data;
  }, [showNotice, write]);

  const saveBufferToDisk = useCallback(async (targetName, buffer) => {
    if (!buffer || !buffer.length || buffer.numberOfChannels < 1) {
      throw new Error("저장할 오디오 버퍼가 비어 있습니다.");
    }
    const wavBytes = encodeAudioBufferToWav(buffer);
    const upload = targetName === selectedName ? write : fetch;
    const response = await upload(`/local/sounds/${encodeURIComponent(targetName)}/upload`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-File-Name": `${targetName}.wav`
      },
      body: wavBytes,
      cache: "no-store"
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "오디오를 저장하지 못했습니다.");

    if (targetName !== selectedName) return data;
    savedAudio.current = { name: targetName, file: String(data.soundFile), size: Number(data.sizeBytes) };
    setDetail((current) => current?.name === targetName ? {
      ...current,
      duration: Number(data.duration ?? buffer.duration),
      sampleRate: Number(data.sampleRate ?? buffer.sampleRate),
      soundFile: String(data.soundFile),
      audioFile: {
        ...(current.audioFile || {}),
        exists: true,
        fileName: String(data.soundFile),
        ext: ".wav",
        sizeBytes: Number(data.sizeBytes),
        mimeType: "audio/wav"
      }
    } : current);
    publish();
    setAudioBuffer(buffer);
    return data;
  }, [publish, selectedName, write]);

  const uploadFile = useCallback(async (file, metadata) => {
    if (!selectedName) return;
    if (!await saveAll()) return;
    stopPreview();
    setUploading(true);
    try {
      const data = await uploadFileToName(selectedName, file, metadata);
      savedAudio.current = null;
      setAudioVersion(version => version + 1);
      publish();
      setDetail((current) => current ? {
        ...current,
        duration: Number(data.duration),
        sampleRate: Number(data.sampleRate),
        soundFile: String(data.soundFile),
        audioFile: {
          ...(current.audioFile || {}),
          exists: true,
          fileName: String(data.soundFile),
          ext: String(data.soundFile).toLocaleLowerCase().endsWith(".wav") ? ".wav" : String(data.soundFile).slice(String(data.soundFile).lastIndexOf(".")),
          sizeBytes: Number(data.sizeBytes),
          mimeType: "application/octet-stream"
        }
      } : current);
      setAudioBuffer(null);
      showNotice("오디오 파일을 교체했습니다.");
    } catch (error) {
      showNotice(error.message);
      throw error;
    } finally {
      setUploading(false);
    }
  }, [selectedName, stopPreview, showNotice, uploadFileToName, publish, saveAll]);

  const saveCopy = useCallback(async (newName, buffer) => {
    try {
      if (!await flushSoundProperties()) throw new Error("사운드 속성 저장 실패");
      setPendingProps(null);
      await explorerRequest("/local/sounds/create", {
        name: newName,
        folderPath: detail?.folderPath || selectedItem?.folderPath || selectedItem?.folder || ""
      });
      await saveBufferToDisk(newName, buffer);
      await props.reload?.({ silent: true });
      if (props.onSelect) props.onSelect(newName);
      else await props.onRequestOpenResource({ type: "sound", name: newName });
      void loadProjectSymbols(true);
      showNotice(`"${newName}" 사본을 생성했습니다.`);
    } catch (error) {
      showNotice(error.message);
      throw error;
    }
  }, [props, detail, selectedItem, saveBufferToDisk, showNotice, flushSoundProperties]);

  const changeAiPanelWidth = (width) => {
    setAiPanelWidth(width);
    try { localStorage.setItem("gm_sound_ai_panel_width", String(width)); } catch {}
  };

  if (error) return <div role="alert" className="m-auto text-xs text-red-300">{error}</div>;
  return (
    <section tabIndex={-1} data-host={hostMode} className="resource-pane sound-pane flex min-h-0 min-w-0 flex-1 flex-col">
      {notice && <div className="pane-notice" role="status">{notice}</div>}
          <div
            className={`sound-content flex h-full w-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[4px] border border-[#424242] bg-[#282828] ${dragOver ? "ring-1 ring-inset ring-[#5CD68D]" : ""}`}
            onDragEnter={(event) => { event.preventDefault(); setDragOver(true); }}
            onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; setDragOver(true); }}
            onDragLeave={(event) => {
              if (event.currentTarget.contains(event.relatedTarget)) return;
              setDragOver(false);
            }}
            onDrop={(event) => {
              event.preventDefault();
              setDragOver(false);
              const file = event.dataTransfer.files?.[0];
              if (file) void uploadFile(file).catch(() => {});
            }}
          >
            <header className="flex h-14 shrink-0 items-center gap-3 border-b border-[#141414] px-3">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-bold text-[#EFEFEF]" title={selectedName}>{detail?.name || selectedName}</div>
                <div className="mt-1 truncate text-[9px] text-[#9E9E9E]">
                  {detailLoading ? "속성 불러오는 중..." : detail ? `${detail.folderPath || "(루트)"} · ${detail.audioFile?.exists ? `${detail.audioFile.fileName} · ${formatDuration(detail.duration)} · ${detail.sampleRate} Hz · ${formatBytes(detail.audioFile.sizeBytes)}` : "오디오 파일 없음"}` : ""}
                </div>
              </div>
              {detail?.audioFile?.exists && (
                <span className="max-w-[25%] truncate rounded-[2px] border border-[#454545] bg-[#303030] px-2 py-1 text-[9px] text-[#CFCFCF]">
                  {detail.audioFile.fileName}
                </span>
              )}
              <input ref={fileInputRef} type="file" accept=".wav,.ogg,.mp3,.wma,.m4a,.aac,.flac" className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void uploadFile(file).catch(() => {});
                }} />
              <button type="button" disabled={uploading || detailLoading} onClick={() => fileInputRef.current?.click()} className="secondary-button !min-h-8 shrink-0 !px-3">
                <Upload size={13} /> {uploading ? "교체 중..." : "파일 교체"}
              </button>
              <button type="button"
                onClick={() => setAiPanelOpen((open) => !open)}
                aria-pressed={aiPanelOpen}
                className={`h-8 shrink-0 rounded-[3px] border px-2.5 text-[10px] ${aiPanelOpen ? "border-[#36A364] bg-[#244D39] text-[#A6E3B9]" : "border-[#454545] bg-[#303030] text-[#CFCFCF] hover:border-[#56B67B] hover:text-[#A6E3B9]"}`}>
                <WandSparkles size={12} className="mr-1 inline" /> AI 효과음 생성
              </button>
            </header>

            <div className="relative flex h-full w-full sound-workbench min-h-0 min-w-0 flex-1 flex-row overflow-hidden">
              <div className="flex h-full min-h-0 min-w-0 flex-[1_1_0%] overflow-hidden">
                <GmSoundWaveformPlayer
                  ref={wavePlayerRef}
                  hostMode={hostMode}
                  isFocused={props.isFocused}
                  isActive={active}
                  onDirtyChange={setWaveDirty}
                  onStatusChange={setWaveStatus}
                  key={selectedName}
                  name={selectedName}
                  audioBuffer={audioBuffer}
                  volume={Number(detail?.volume ?? selectedItem?.volume ?? 1)}
                  hasAudioFile={Boolean(detail?.audioFile?.exists)}
                  onSaveBuffer={saveBufferToDisk}
                  onSaveCopy={saveCopy}
                  onOpenAi={() => setAiPanelOpen(true)}
                  onPlaybackStart={stopPreview}
                />
              </div>
              {aiPanelOpen && (
                <PanelResizeHandle
                  width={aiPanelWidth}
                  defaultWidth={380}
                  minWidth={260}
                  maxWidth={560}
                  direction="right"
                  label="사운드 AI 효과음 패널 너비 조절"
                  onWidthChange={changeAiPanelWidth}
                  onResizeEnd={() => window.dispatchEvent(new CustomEvent("gm-code-editor-resize"))}
                />
              )}
              {aiPanelOpen && (
                <SoundAuth><GmSoundAiPanel
                  open={aiPanelOpen}
                  onClose={() => setAiPanelOpen(false)}
                  soundName={selectedName}
                  width={aiPanelWidth}
                  onLoadBuffer={async (buffer, loop) => {
                    if (!wavePlayerRef.current) throw new Error("파형 에디터가 준비되지 않았습니다.");
                    await wavePlayerRef.current.loadAndSaveAudioBuffer(buffer, loop);
                  }}
                  onPlaybackStart={() => {
                    stopPreview();
                    wavePlayerRef.current?.stopPlayback();
                  }}
                  showNotice={showNotice}
                /></SoundAuth>
              )}
            </div>

            {detail && (
              <aside className="h-[220px] shrink-0 overflow-y-auto border-t border-[#141414] bg-[#252525] p-3">
                <div className="mb-2 flex items-center gap-2">
                  <AudioLines size={14} className="text-[#5CD68D]" />
                  <span className="text-[11px] font-bold text-[#DCDCDC]">GameMaker 속성</span>
                </div>
                <div className="sound-properties grid grid-cols-2 gap-x-4 gap-y-3">
                  <label className="field-label">Volume
                    <div className="mt-1 flex items-center gap-2">
                      <input type="range" min="0" max="1" step="0.01" value={Number(detail.volume ?? 1)}
                        onChange={(event) => saveProperties({ volume: Number(event.target.value) })}
                        className="min-w-0 flex-1" />
                      <span className="w-10 text-right font-mono text-[10px] text-[#CFCFCF]">{Number(detail.volume ?? 1).toFixed(2)}</span>
                    </div>
                  </label>
                  <label className="field-label flex items-center gap-2 self-end pb-2">
                    <input type="checkbox" checked={detail.preload === true} onChange={(event) => void saveProperties({ preload: event.target.checked })} />
                    Preload
                  </label>
                  <label className="field-label">Compression
                    <select className="field mt-1 h-8 !py-1 text-[10px]" value={Number(detail.compression ?? 0)}
                      onChange={(event) => void saveProperties({ compression: Number(event.target.value) })}>
                      <option value="0">Uncompressed (0)</option>
                      <option value="1">Compressed (1)</option>
                      <option value="2">Uncompressed on load (2)</option>
                      <option value="3">Compressed Streamed (3)</option>
                    </select>
                  </label>
                  <label className="field-label">Type
                    <select className="field mt-1 h-8 !py-1 text-[10px]" value={Number(detail.type ?? 0)}
                      onChange={(event) => void saveProperties({ type: Number(event.target.value) })}>
                      <option value="0">Mono (0)</option>
                      <option value="1">Stereo (1)</option>
                      <option value="2">3D (2)</option>
                    </select>
                  </label>
                  <label className="field-label">Sample Rate
                    <select className="field mt-1 h-8 !py-1 text-[10px]" value={Number(detail.sampleRate ?? 44100)}
                      onChange={(event) => void saveProperties({ sampleRate: Number(event.target.value) })}>
                      {[5512, 11025, 22050, 32000, 44100, 48000].map((rate) => <option key={rate} value={rate}>{rate}</option>)}
                    </select>
                  </label>
                  <label className="field-label">Bit Depth
                    <select className="field mt-1 h-8 !py-1 text-[10px]" value={Number(detail.bitDepth ?? 1)}
                      onChange={(event) => void saveProperties({ bitDepth: Number(event.target.value) })}>
                      <option value="0">8-bit</option>
                      <option value="1">16-bit</option>
                    </select>
                  </label>
                  <label className="field-label">Bit Rate
                    <input type="range" min="8" max="512" step="1" className="mt-3 w-full"
                      value={Math.min(512, Math.max(8, Number(detail.bitRate ?? 128)))}
                      onChange={(event) => saveProperties({ bitRate: Number(event.target.value) })} />
                    <div className="-mt-1 text-right font-mono text-[9px] text-[#9E9E9E]">{detail.bitRate ?? 128} kbps</div>
                  </label>
                  <label className="field-label">Audio Group
                    <select className="field mt-1 h-8 !py-1 text-[10px]" value={detail.audioGroupName || "audiogroup_default"}
                      onChange={(event) => void saveProperties({ audioGroupName: event.target.value })}>
                      {(audioGroups.length ? audioGroups : [{ name: "audiogroup_default" }]).map((group) => (
                        <option key={group.name} value={group.name}>{group.name}</option>
                      ))}
                    </select>
                  </label>
                </div>
              </aside>
            )}
          </div>
    </section>
  );
}
