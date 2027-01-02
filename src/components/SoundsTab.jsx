import { useAgentResource } from "../utils/agentChanges";
import { resourceItems } from "../utils/resourceItems";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { RefreshCw, Square } from "lucide-react";
import EmbeddedResourcePane from "../editor-shell/EmbeddedResourcePane";
import { useEmbeddedPane } from "../editor-shell/usePane";
import ResourceExplorerTree, { ResourceExplorerDialog, resourceNameError } from "./ResourceExplorerTree";
import { createExplorerFolder, deleteExplorerFolder, explorerRequest, moveExplorerResource, readFolderContents } from "./resourceExplorerApi";
import { loadProjectSymbols } from "../utils/gmlProjectSymbolsStore";
const readSoundFolderContents = (path) => readFolderContents("sound", path);

function formatDuration(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return "00:00";
  const minutes = Math.floor(seconds / 60);
  const remaining = seconds - minutes * 60;
  return `${String(minutes).padStart(2, "0")}:${remaining.toFixed(2).padStart(5, "0")}`;
}

const renderItemMeta = (item) => (
  <span className="mr-2 shrink-0 text-[9px] text-[#8E8E8E]">{formatDuration(item.duration)}</span>
);

export default function SoundsTab({ active }) {
  const [items, setItems] = useState([]);
  const [folders, setFolders] = useState([]);
  const [folderCounts, setFolderCounts] = useState({});
  const [selectedName, setSelectedName] = useState("");
  const { pane, dirty, reserve } = useEmbeddedPane(active, "sound", selectedName, setSelectedName);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [create, setCreate] = useState(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState("");
  const [previewName, setPreviewName] = useState("");
  const explorerRef = useRef(null);
  const wavePlayerRef = useRef(null);
  const previewRef = useRef(null);
  const noticeTimer = useRef(null);
  const requestRef = useRef(0);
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

  useLayoutEffect(() => {
    if (!active) return;
    window.addEventListener("gma:stop-sound-previews", stopPreview);
    return () => {
      window.removeEventListener("gma:stop-sound-previews", stopPreview);
      stopPreview();
    };
  }, [active, stopPreview]);

  const togglePreview = useCallback((item) => {
    if (previewName === item.name && previewRef.current) {
      stopPreview();
      return;
    }
    window.dispatchEvent(new Event("gma:stop-sound-previews"));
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


  const reload = useCallback(async (options = {}) => {
    const request = ++requestRef.current;
    if (!options.silent) setLoading(true);
    setLoadError("");
    try {
      const data = await explorerRequest("/local/sounds");
      if (request !== requestRef.current) return;
      setItems(resourceItems(data.items));
      setFolders(data.folders || data.Folders || []);
      setFolderCounts(data.folderCounts || {});
      setSelectedName((current) => dirty.current || (data.items || []).some((item) => item.name === current) ? current : "");
    } catch (error) {
      if (request === requestRef.current) setLoadError(error.message);
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, []);

  useAgentResource("sounds", "", reload, () => false, showNotice);
  useEffect(() => {
    if (active) void reload();
  }, [active, reload]);

  useEffect(() => () => {
    requestRef.current++;
    window.clearTimeout(noticeTimer.current);
    stopPreview();
  }, [stopPreview]);

  const selectedItem = items.find((item) => item.name === selectedName);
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
        splitPanelReserveWidth={reserve}
        onSplitPanelWidthChange={changeExplorerWidth}
        onSplitPanelResizeEnd={() => window.dispatchEvent(new CustomEvent("gm-code-editor-resize"))}
      >
        <EmbeddedResourcePane type="sound" pane={pane} name={selectedName}
          reload={reload} showNotice={showNotice} player={wavePlayerRef} stopPreview={stopPreview}
          selectedItem={selectedItem} onSelect={setSelectedName}/>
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
