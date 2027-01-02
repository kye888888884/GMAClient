import { resourceItems } from "../utils/resourceItems";
import { useCallback, useEffect, useRef, useState } from "react";
import { Clock3, RefreshCw } from "lucide-react";
import ResourceExplorerTree, { ResourceExplorerDialog, resourceNameError } from "./ResourceExplorerTree";
import { createExplorerFolder, deleteExplorerFolder, explorerRequest, moveExplorerResource, readFolderContents } from "./resourceExplorerApi";
import { loadProjectSymbols } from "../utils/gmlProjectSymbolsStore";
import { useEmbeddedPane } from "../editor-shell/usePane";
import { registry } from "../editor-shell/registry";
import { lazyPanel } from "./lazyPanel";

const TimelineEditorPane = lazyPanel(registry.timeline.loadPane, registry.timeline.label);
const readTimelineFolderContents = (path) => readFolderContents("timeline", path);

const renderItemIcon = () => <Clock3 size={16} aria-hidden="true" className="shrink-0 text-[#C4B58E]" />;
const renderItemMeta = (item) => <span className="rounded-[2px] border border-[#555] px-1 text-[9px] text-[#AAA]">{item.momentCount ?? 0}</span>;

export default function TimelinesTab({ active }) {
  const [items, setItems] = useState([]);
  const [folders, setFolders] = useState([]);
  const [selectedName, setSelectedName] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [create, setCreate] = useState(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState("");
  const [explorerWidth, setExplorerWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_timeline_explorer_width"));
      return Number.isFinite(saved) ? Math.min(480, Math.max(180, saved)) : 260;
    } catch {
      return 260;
    }
  });
  const explorerRef = useRef(null);
  const requestRef = useRef(null);
  const noticeTimer = useRef(null);
  const handle = useRef(null);
  const register = useCallback(value => { handle.current = value; }, []);
  const flushTimeline = () => handle.current?.save() ?? true;
  const { pane, dirty } = useEmbeddedPane(active, "timeline", selectedName, setSelectedName);
  const showNotice = useCallback((message) => {
    window.clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 3000);
  }, []);

  const reload = useCallback(async () => {
    requestRef.current?.abort();
    const request = new AbortController();
    requestRef.current = request;
    setLoading(true);
    setLoadError("");
    try {
      const data = await explorerRequest("/local/timelines", undefined, request.signal);
      if (request === requestRef.current) {
        setItems(resourceItems(data.items));
        setFolders(data.folders || data.virtualFolders || []);
        if (!dirty.current) setSelectedName((current) => data.items?.some((item) => item.name === current) ? current : "");
      }
    } catch (error) {
      if (request === requestRef.current) setLoadError(error.message);
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, [dirty]);

  useEffect(() => {
    if (active) {
      reload();
    }
  }, [active, reload]);

  useEffect(() => () => {
    requestRef.current?.abort();
    requestRef.current = null;
    window.clearTimeout(noticeTimer.current);
  }, []);

  const switchTimeline = async (name) => {
    if (name === selectedName) return true;
    if (!await flushTimeline()) return false;
    setSelectedName(name);
    return true;
  };

  const changeExplorerWidth = (width) => {
    setExplorerWidth(width);
    try { localStorage.setItem("gm_timeline_explorer_width", String(width)); } catch {}
  };

  const nameError = create ? resourceNameError(create.name, items, "타임라인") : "";

  const createTimeline = async (event) => {
    event.preventDefault();
    if (creating || !create?.name || nameError) return;
    if (!await flushTimeline()) return;
    setCreating(true);
    try {
      const data = await explorerRequest("/local/timelines", { name: create.name, folderPath: create.folderPath });
      setCreate(null);
      await reload();
      setSelectedName(data.timeline.name);
      explorerRef.current?.expandFolderPath(create.folderPath);
      void loadProjectSymbols(true);
      showNotice(`"${data.timeline.name}" 타임라인을 생성했습니다.`);
    } catch (error) {
      showNotice(error.message);
    } finally {
      setCreating(false);
    }
  };

  const duplicateTimeline = async (item, newName) => {
    if (!await flushTimeline()) return;
    const data = await explorerRequest("/local/timelines/duplicate", { sourceName: item.name, newName });
    await reload();
    setSelectedName(data.timeline.name);
    void loadProjectSymbols(true);
    showNotice(`"${data.timeline.name}" 타임라인을 복제했습니다.`);
  };

  const renameTimeline = async (item, newName) => {
    if (!await flushTimeline()) return false;
    const data = await explorerRequest("/local/timelines/rename", { sourceName: item.name, newName });
    await reload();
    setSelectedName(data.timeline.name);
    void loadProjectSymbols(true);
    showNotice(`"${item.name}"을(를) "${data.timeline.name}"으로 이름 변경했습니다.`);
  };

  const deleteTimeline = async (item) => {
    if (selectedName === item.name && !await flushTimeline()) return false;
    const response = await fetch(`/local/timelines/${encodeURIComponent(item.name)}`, { method: "DELETE" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "타임라인을 삭제하지 못했습니다.");
    await reload();
    if (selectedName === item.name) setSelectedName("");
    void loadProjectSymbols(true);
    showNotice(`"${item.name}" 타임라인을 삭제했습니다.`);
  };

  const createFolder = async (name, parentPath) => {
    const folder = await createExplorerFolder(name, parentPath);
    await reload();
    showNotice(`"${folder.name}" 폴더를 생성했습니다.`);
    return folder;
  };

  const deleteFolder = async (path, deleteContents) => {
    await deleteExplorerFolder("timeline", path, deleteContents);
    await reload();
    showNotice(`"${path}" 폴더를 삭제했습니다.`);
  };

  const move = async (item, target) => {
    const result = await moveExplorerResource(item, target);
    if (result.moved) await reload();
    return result;
  };

  return (
    <div className="h-full min-h-0">
      <ResourceExplorerTree
        ref={explorerRef}
        storageKey="gm_timeline_explorer"
        resourceType="timeline"
        resourceLabel="타임라인"
        createActionLabel="새 타임라인"
        items={items}
        folders={folders}
        selectedName={selectedName}
        renderItemIcon={renderItemIcon}
        renderItemMeta={renderItemMeta}
        onSelect={(item) => { void switchTimeline(item.name); }}
        onOpenCreateModal={(folderPath, options) => setCreate({ folderPath, options, name: "" })}
        onDuplicate={duplicateTimeline}
        onRename={renameTimeline}
        onDelete={deleteTimeline}
        onCreateFolder={createFolder}
        onDeleteFolder={deleteFolder}
        onLoadFolderContents={readTimelineFolderContents}
        onMove={move}
        onNotice={showNotice}
        emptyMessage={loadError || "아직 타임라인이 없습니다. '+ 새 타임라인'으로 만들거나 '모든 폴더 보기'를 켜보세요."}
        loading={loading}
        toolbar={<button type="button" onClick={reload} className="secondary-button ml-auto !min-h-8 !px-2" title="새로고침"><RefreshCw size={14} /> 새로고침</button>}
        listFooter={loading && <p role="status" className="p-3 text-center text-xs text-[#9E9E9E]">타임라인 불러오는 중...</p>}
        splitPanelWidth={explorerWidth}
        splitPanelDefaultWidth={260}
        splitPanelMinWidth={180}
        splitPanelMaxWidth={480}
        splitPanelLabel="타임라인 탐색기 너비 조절"
        onSplitPanelWidthChange={changeExplorerWidth}
        onSplitPanelResizeEnd={() => window.dispatchEvent(new CustomEvent("gm-code-editor-resize"))}
      >
        <TimelineEditorPane {...pane} key={selectedName} resourceName={selectedName} items={items} reload={reload} onRegisterHandle={register}/>
      </ResourceExplorerTree>

      {create && (
        <ResourceExplorerDialog
          title="새 타임라인"
          action="생성"
          busy={creating}
          disabled={!create.name || Boolean(nameError)}
          onClose={() => setCreate(null)}
          onSubmit={createTimeline}
        >
          <div className="space-y-4">
            <label className="block">
              <span className="field-label mb-1.5">타임라인 이름</span>
              <input className="field h-9" data-explorer-focus placeholder="timeline_" value={create.name}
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
