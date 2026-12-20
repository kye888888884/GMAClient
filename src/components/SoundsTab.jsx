import { useAgentResource } from "../utils/agentChanges";
import { resourceItems } from "../utils/resourceItems";
import { useAutoSaveResource } from "../utils/useAutoSaveResource";
import { useCallback, useEffect, useRef, useState } from "react";
import { AudioLines, RefreshCw, Square, Upload, WandSparkles } from "lucide-react";
import ResourceExplorerTree, { ResourceExplorerDialog, resourceNameError } from "./ResourceExplorerTree";
import GmSoundWaveformPlayer from "./GmSoundWaveformPlayer";
import GmSoundAiPanel from "./GmSoundAiPanel";
import PanelResizeHandle from "./PanelResizeHandle";
import { createExplorerFolder, deleteExplorerFolder, explorerRequest, moveExplorerResource, readFolderContents } from "./resourceExplorerApi";
import { loadProjectSymbols } from "../utils/gmlProjectSymbolsStore";
import { encodeAudioBufferToWav } from "../utils/gmSoundAudioEditor";

const readSoundFolderContents = (path) => readFolderContents("sound", path);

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

const renderItemMeta = (item) => (
  <span className="mr-2 shrink-0 text-[9px] text-[#8E8E8E]">{formatDuration(item.duration)}</span>
);

export default function SoundsTab({ active }) {
  const [items, setItems] = useState([]);
  const [folders, setFolders] = useState([]);
  const [folderCounts, setFolderCounts] = useState({});
  const [selectedName, setSelectedName] = useState("");
  const [detail, setDetail] = useState(null);
  const [audioBuffer, setAudioBuffer] = useState(null);
  const [audioBufferLoading, setAudioBufferLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [create, setCreate] = useState(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState("");
  const [previewName, setPreviewName] = useState("");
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
  const explorerRef = useRef(null);
  const wavePlayerRef = useRef(null);
  const previewRef = useRef(null);
  const noticeTimer = useRef(null);
  const savedAudio = useRef(null);
  const requestRef = useRef(0);
  const detailRequestRef = useRef(0);
  const audioBufferRequestRef = useRef(0);
  const fileInputRef = useRef(null);
  const [explorerWidth, setExplorerWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_sound_explorer_width"));
      return Number.isFinite(saved) ? Math.min(480, Math.max(180, saved)) : 260;
    } catch {
      return 260;
    }
  });

  const showNotice = useCallback((message) => {
    window.clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 3000);
  }, []);

  const stopPreview = useCallback(() => {
    if (previewRef.current) {
      previewRef.current.volume = 0;
      previewRef.current.pause();
      previewRef.current.src = "";
      previewRef.current.load();
      previewRef.current = null;
    }
    setPreviewName("");
  }, []);

  useEffect(() => { if (!active) stopPreview(); }, [active, stopPreview]);

  const togglePreview = useCallback((item) => {
    if (previewName === item.name && previewRef.current) {
      stopPreview();
      return;
    }
    stopPreview();
    wavePlayerRef.current?.stopPlayback();
    if (!item.hasAudioFile) {
      showNotice("업로드된 오디오 파일이 없습니다.");
      return;
    }
    const audio = new Audio(`/local/sounds/${encodeURIComponent(item.name)}/audio?preview=${Date.now()}`);
    const itemVolume = Number(item.volume ?? 1);
    audio.volume = Math.max(0, Math.min(1, Number.isFinite(itemVolume) ? itemVolume : 1));
    audio.onended = () => {
      previewRef.current = null;
      setPreviewName("");
    };
    previewRef.current = audio;
    setPreviewName(item.name);
    audio.play().catch((error) => showNotice(error.message || "미리듣기를 재생하지 못했습니다."));
  }, [previewName, showNotice, stopPreview]);

  const reload = useCallback(async () => {
    const request = ++requestRef.current;
    setLoading(true);
    setLoadError("");
    try {
      const data = await explorerRequest("/local/sounds");
      if (request !== requestRef.current) return;
      setItems(resourceItems(data.items));
      setFolders(data.folders || data.Folders || []);
      setFolderCounts(data.folderCounts || {});
      setSelectedName((current) => (data.items || []).some((item) => item.name === current) ? current : "");
    } catch (error) {
      if (request === requestRef.current) setLoadError(error.message);
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) void reload();
  }, [active, reload]);

  const agentRevision = useAgentResource("sounds", selectedName, reload,
    () => pendingProps, showNotice);

  useEffect(() => () => {
    requestRef.current++;
    detailRequestRef.current++;
    audioBufferRequestRef.current++;
    window.clearTimeout(noticeTimer.current);
    stopPreview();
  }, [stopPreview]);

  useEffect(() => {
    if (!selectedName) {
      detailRequestRef.current++;
      setDetailLoading(false);
      setDetail(null);
      return;
    }
    setDetail(null);
    const request = ++detailRequestRef.current;
    setDetailLoading(true);
    fetch(`/local/sounds/${encodeURIComponent(selectedName)}?v=${Date.now()}`, { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "사운드 상세 정보를 불러오지 못했습니다.");
        if (request === detailRequestRef.current) setDetail(data);
      })
      .catch((error) => {
        if (request === detailRequestRef.current) {
          setDetail(null);
          showNotice(error.message);
        }
      })
      .finally(() => {
        if (request === detailRequestRef.current) setDetailLoading(false);
      });
  }, [selectedName, agentRevision]);

  useEffect(() => {
    const request = ++audioBufferRequestRef.current;
    if (savedAudio.current?.name === selectedName && detail?.name === selectedName &&
        savedAudio.current.file === detail.audioFile?.fileName && savedAudio.current.size === detail.audioFile?.sizeBytes) {
      setAudioBufferLoading(false);
      return;
    }
    savedAudio.current = null;
    setAudioBuffer(null);
    if (!selectedName || !detail?.audioFile?.exists) {
      setAudioBufferLoading(false);
      return;
    }

    let context = null;
    let cancelled = false;
    setAudioBufferLoading(true);
    void (async () => {
      try {
        const response = await fetch(`/local/sounds/${encodeURIComponent(selectedName)}/audio?v=${Date.now()}`, { cache: "no-store" });
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          throw new Error(data.error || "오디오 파일을 불러오지 못했습니다.");
        }
        context = new AudioContext();
        const decoded = await context.decodeAudioData((await response.arrayBuffer()).slice(0));
        if (!decoded.length || decoded.numberOfChannels < 1) {
          throw new Error("디코딩된 오디오 버퍼가 비어 있습니다.");
        }
        if (!cancelled && request === audioBufferRequestRef.current) {
          setAudioBuffer(decoded);
        }
      } catch (error) {
        if (!cancelled && request === audioBufferRequestRef.current) {
          setAudioBuffer(null);
          showNotice(error instanceof Error ? error.message : "오디오 디코딩에 실패했습니다.");
        }
      } finally {
        if (context) {
          await context.close().catch(() => {});
        }
        if (!cancelled && request === audioBufferRequestRef.current) {
          setAudioBufferLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    selectedName,
    detail?.audioFile?.exists,
    detail?.audioFile?.fileName,
    detail?.audioFile?.sizeBytes,
    showNotice
  ]);

  const saveProperties = (patch) => {
    if (!selectedName || Object.keys(patch).every(key => detail?.[key] === patch[key])) return;
    setDetail(current => current ? { ...current, ...patch } : current);
    setPendingProps(current => ({ ...current, ...patch }));
  };
  useAutoSaveResource({
    active, resourceKey: selectedName, revision: pendingProps, isDirty: Boolean(pendingProps),
    onError: showNotice,
    save: async () => {
      const patch = pendingProps;
      await explorerRequest(`/local/sounds/${encodeURIComponent(selectedName)}/properties`, patch);
      setPendingProps(current => current === patch ? null : current);
      setItems((current) => current.map((item) => item.name === selectedName
        ? {
            ...item,
            volume: Object.hasOwn(patch, "volume") ? Number(patch.volume) : item.volume,
            preload: Object.hasOwn(patch, "preload") ? Boolean(patch.preload) : item.preload,
            compression: Object.hasOwn(patch, "compression") ? Number(patch.compression) : item.compression,
            type: Object.hasOwn(patch, "type") ? Number(patch.type) : item.type,
            sampleRate: Object.hasOwn(patch, "sampleRate") ? Number(patch.sampleRate) : item.sampleRate,
            bitRate: Object.hasOwn(patch, "bitRate") ? Number(patch.bitRate) : item.bitRate,
            audioGroupName: Object.hasOwn(patch, "audioGroupName") ? String(patch.audioGroupName) : item.audioGroupName
          }
        : item));
    }
  });

  const selectedItem = items.find((item) => item.name === selectedName);
  const audioFile = detail?.audioFile;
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
    const response = await fetch(`/local/sounds/${encodeURIComponent(targetName)}/upload`, {
      method: "POST",
      headers,
      body: arrayBuffer,
      cache: "no-store"
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "오디오 파일을 업로드하지 못했습니다.");
    return data;
  }, [showNotice]);

  const saveBufferToDisk = useCallback(async (targetName, buffer) => {
    if (!buffer || !buffer.length || buffer.numberOfChannels < 1) {
      throw new Error("저장할 오디오 버퍼가 비어 있습니다.");
    }
    const wavBytes = encodeAudioBufferToWav(buffer);
    const response = await fetch(`/local/sounds/${encodeURIComponent(targetName)}/upload`, {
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
    setItems((current) => current.map((item) => item.name === targetName ? {
      ...item,
      hasAudioFile: true,
      soundFile: String(data.soundFile),
      duration: Number(data.duration ?? buffer.duration),
      sampleRate: Number(data.sampleRate ?? buffer.sampleRate)
    } : item));
    setAudioBuffer(buffer);
    return data;
  }, []);

  const uploadFile = useCallback(async (file, metadata) => {
    if (!selectedName) return;
    setUploading(true);
    try {
      const data = await uploadFileToName(selectedName, file, metadata);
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
      setItems((current) => current.map((item) => item.name === selectedName ? {
        ...item,
        hasAudioFile: true,
        soundFile: String(data.soundFile),
        duration: Number(data.duration),
        sampleRate: Number(data.sampleRate)
      } : item));
      setAudioBuffer(null);
      setAudioBufferLoading(Boolean(!metadata));
      stopPreview();
      showNotice("오디오 파일을 교체했습니다.");
    } catch (error) {
      showNotice(error.message);
      throw error;
    } finally {
      setUploading(false);
    }
  }, [selectedName, stopPreview, showNotice, uploadFileToName]);

  const saveCopy = useCallback(async (newName, buffer) => {
    try {
      await explorerRequest("/local/sounds/create", {
        name: newName,
        folderPath: detail?.folderPath || selectedItem?.folderPath || selectedItem?.folder || ""
      });
      await saveBufferToDisk(newName, buffer);
      setSelectedName(newName);
      void loadProjectSymbols(true);
      showNotice(`"${newName}" 사본을 생성했습니다.`);
    } catch (error) {
      showNotice(error.message);
      throw error;
    }
  }, [detail, selectedItem, saveBufferToDisk, showNotice]);

  const createSound = async (event) => {
    event.preventDefault();
    if (creating || !create?.name) return;
    setCreating(true);
    try {
      const data = await explorerRequest("/local/sounds/create", { name: create.name, folderPath: create.folderPath });
      setCreate(null);
      await reload();
      setSelectedName(data.sound.name);
      explorerRef.current?.expandFolderPath(data.sound.folderPath);
      void loadProjectSymbols(true);
      showNotice(`"${data.sound.name}" 사운드를 생성했습니다.`);
    } catch (error) {
      showNotice(error.message);
    } finally {
      setCreating(false);
    }
  };

  const duplicateSound = async (item, newName) => {
    const data = await explorerRequest("/local/sounds/duplicate", { sourceName: item.name, newName });
    await reload();
    setSelectedName(data.sound.name);
    void loadProjectSymbols(true);
    showNotice(`"${data.sound.name}" 사운드를 복제했습니다.`);
  };

  const renameSound = async (item, newName) => {
    if (item.name === newName) return;
    const data = await explorerRequest("/local/sounds/rename", { sourceName: item.name, newName });
    await reload();
    setSelectedName(data.sound.name);
    void loadProjectSymbols(true);
    showNotice(`"${item.name}"을(를) "${data.sound.name}"(으)로 이름 변경했습니다.`);
  };

  const deleteSound = async (item) => {
    await explorerRequest("/local/sounds/delete", { name: item.name });
    stopPreview();
    await reload();
    void loadProjectSymbols(true);
    showNotice(`"${item.name}" 사운드를 삭제했습니다.`);
  };

  const createFolder = async (name, parentPath) => {
    const folder = await createExplorerFolder(name, parentPath);
    await reload();
    showNotice(`"${folder.name}" 폴더를 생성했습니다.`);
    return folder;
  };

  const deleteFolder = async (path, deleteContents) => {
    await deleteExplorerFolder("sound", path, deleteContents);
    stopPreview();
    await reload();
    showNotice(`"${path}" 폴더를 삭제했습니다.`);
  };

  const move = async (item, target) => {
    const result = await moveExplorerResource(item, target);
    if (result.moved) {
      await reload();
      void loadProjectSymbols(true);
    }
    return result;
  };

  const changeExplorerWidth = (width) => {
    setExplorerWidth(width);
    try { localStorage.setItem("gm_sound_explorer_width", String(width)); } catch {}
  };

  const changeAiPanelWidth = (width) => {
    setAiPanelWidth(width);
    try { localStorage.setItem("gm_sound_ai_panel_width", String(width)); } catch {}
  };

  const createNameError = create ? resourceNameError(create.name, items, "사운드") : "";

  const renderItemIcon = useCallback((item) => (
    <button
      type="button"
      title={previewName === item.name ? "미리듣기 정지" : "미리듣기"}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => { event.stopPropagation(); togglePreview(item); }}
      className={`grid h-6 w-6 shrink-0 place-items-center rounded-[3px] border ${previewName === item.name ? "border-[#36A364] bg-[#303D36] text-[#5CD68D]" : "border-transparent text-[#AFAFAF] hover:border-[#454545] hover:bg-[#333333] hover:text-[#DCDCDC]"}`}
    >
      {previewName === item.name ? <Square size={10} fill="currentColor" /> : <span className="text-[10px]">▶</span>}
    </button>
  ), [previewName, togglePreview]);

  return (
    <div className="h-full w-full min-h-0">
      <ResourceExplorerTree
        ref={explorerRef}
        storageKey="gm-sound-expanded-folders"
        resourceType="sound"
        resourceLabel="사운드"
        createActionLabel="새 사운드"
        items={items}
        folders={folders}
        folderCounts={folderCounts}
        selectedName={selectedName}
        selectedItem={selectedItem}
        renderItemIcon={renderItemIcon}
        renderItemMeta={renderItemMeta}
        onSelect={(item) => {
          setSelectedName(item.name);
        }}
        onOpenCreateModal={(folderPath, options) => setCreate({ folderPath, options, name: "" })}
        onDuplicate={duplicateSound}
        onRename={renameSound}
        onDelete={deleteSound}
        onCreateFolder={createFolder}
        onDeleteFolder={deleteFolder}
        onLoadFolderContents={readSoundFolderContents}
        onMove={move}
        onNotice={showNotice}
        emptyMessage={loadError || "아직 사운드가 없습니다. '+ 새 사운드'로 만들어 주세요."}
        loading={loading}
        toolbar={<button type="button" onClick={reload} className="secondary-button ml-auto !min-h-8 !px-2" title="새로고침"><RefreshCw size={14} /> 새로고침</button>}
        splitPanelWidth={explorerWidth}
        splitPanelDefaultWidth={260}
        splitPanelMinWidth={180}
        splitPanelMaxWidth={480}
        splitPanelReserveWidth={aiPanelOpen ? aiPanelWidth + 6 : 0}
        onSplitPanelWidthChange={changeExplorerWidth}
        onSplitPanelResizeEnd={() => window.dispatchEvent(new CustomEvent("gm-code-editor-resize"))}
      >
        {selectedName ? (
          <div
            className={`ml-2 flex h-full w-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[4px] border border-[#424242] bg-[#282828] ${dragOver ? "ring-1 ring-inset ring-[#5CD68D]" : ""}`}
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
                <span className="shrink-0 rounded-[2px] border border-[#454545] bg-[#303030] px-2 py-1 text-[9px] text-[#CFCFCF]">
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

            <div className="relative flex h-full w-full min-h-[240px] min-w-0 flex-1 flex-row overflow-hidden">
              <div className="flex h-full min-h-0 min-w-0 flex-[1_1_0%] overflow-hidden">
                <GmSoundWaveformPlayer
                  ref={wavePlayerRef}
                  key={selectedName}
                  name={selectedName}
                  audioBuffer={audioBuffer}
                  volume={Number(detail?.volume ?? selectedItem?.volume ?? 1)}
                  hasAudioFile={Boolean(detail?.audioFile?.exists)}
                  onUploadFile={uploadFile}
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
                <GmSoundAiPanel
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
                />
              )}
            </div>

            {detail && (
              <aside className="h-[220px] shrink-0 overflow-y-auto border-t border-[#141414] bg-[#252525] p-3">
                <div className="mb-2 flex items-center gap-2">
                  <AudioLines size={14} className="text-[#5CD68D]" />
                  <span className="text-[11px] font-bold text-[#DCDCDC]">GameMaker 속성</span>
                </div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-3 xl:grid-cols-4">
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
        ) : (
          <div className="ml-2 grid min-w-0 flex-1 place-items-center rounded-[4px] border border-[#424242] bg-[#282828] text-xs text-[#9E9E9E]">
            왼쪽에서 사운드를 선택하세요.
          </div>
        )}
      </ResourceExplorerTree>

      {create && (
        <ResourceExplorerDialog title="새 사운드" action="생성" busy={creating} disabled={!create.name || Boolean(createNameError)}
          onClose={() => setCreate(null)} onSubmit={createSound}>
          <div className="space-y-4">
            <label className="block">
              <span className="field-label mb-1.5">사운드 이름</span>
              <input className="field h-9" data-explorer-focus placeholder="snd_" value={create.name}
                onChange={(event) => setCreate({ ...create, name: event.target.value })} />
              {createNameError && <div className="mt-1 text-[10px] text-[#FF9C9C]">{createNameError}</div>}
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
