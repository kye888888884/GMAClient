import { resourceItems } from "../utils/resourceItems";
import { useCallback, useEffect, useRef, useState } from "react";
import { FileCode2, RefreshCw } from "lucide-react";
import ResourceExplorerTree, { ResourceExplorerDialog, resourceNameError } from "./ResourceExplorerTree";
import { createExplorerFolder, deleteExplorerFolder, explorerRequest, moveExplorerResource, readFolderContents } from "./resourceExplorerApi";
import { loadProjectSymbols } from "../utils/gmlProjectSymbolsStore";
import { useEmbeddedPane } from "../editor-shell/usePane";
import { lazyPanel } from "./lazyPanel";
import { registry } from "../editor-shell/registry";

const readScriptFolderContents = (path) => readFolderContents("script", path);
const ScriptEditorPane = lazyPanel(registry.script.loadPane, registry.script.label);

function GmlBadge() {
  return <span className="mr-2 shrink-0 rounded-[2px] border border-[#4B505E] bg-[#303440] px-1.5 py-0.5 text-[9px] text-[#C3C9DC]">GML</span>;
}

const renderItemIcon = () => <FileCode2 size={16} aria-hidden="true" className="shrink-0 text-[#BFC6DF]" />;
const renderItemMeta = () => <GmlBadge />;

export default function ScriptsTab({ active }) {
  const [items, setItems] = useState([]);
  const [folders, setFolders] = useState([]);
  const [selectedName, setSelectedName] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const { pane, reserve, dirty } = useEmbeddedPane(active);
  const [create, setCreate] = useState(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState("");
  const explorerRef = useRef(null);
  const requestRef = useRef(null);
  const noticeTimer = useRef(null);
  const [explorerWidth, setExplorerWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_script_explorer_width"));
      return Number.isFinite(saved) ? Math.min(480, Math.max(180, saved)) : 260;
    } catch {
      return 260;
    }
  });
  const showNotice = (message) => {
    window.clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 3000);
  };

  const reload = useCallback(async () => {
    requestRef.current?.abort();
    const request = new AbortController();
    requestRef.current = request;
    setLoading(true);
    setLoadError("");
    try {
      const data = await explorerRequest("/local/scripts", undefined, request.signal);
      if (request === requestRef.current) {
        setItems(resourceItems(data.items));
        setFolders(data.folders);
        if (!dirty.current) setSelectedName((current) => data.items.some((item) => item.name === current) ? current : "");
      }
    } catch (error) {
      if (request === requestRef.current) setLoadError(error.message);
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, [dirty]);

  useEffect(() => {
    if (active) reload();
  }, [active, reload]);

  useEffect(() => () => {
    requestRef.current?.abort();
    requestRef.current = null;
    window.clearTimeout(noticeTimer.current);
  }, []);

  const switchScript = (name) => {
    if (name === selectedName) return true;
    setSelectedName(name);
    return true;
  };

  const nameError = create ? resourceNameError(create.name, items, "스크립트") : "";

  const createScriptHandler = async (event) => {
    event.preventDefault();
    if (creating || !create.name || nameError) return;
    setCreating(true);
    try {
      const { script } = await explorerRequest("/local/scripts/create", { name: create.name, folderPath: create.folderPath });
      setCreate(null);
      await reload();
      if (switchScript(script.name)) {
        explorerRef.current?.expandFolderPath(script.folderPath);
      }
      void loadProjectSymbols(true);
      showNotice(`"${script.name}" 스크립트를 생성했습니다.`);
    } catch (error) {
      showNotice(error.message);
    } finally {
      setCreating(false);
    }
  };

  const duplicateScript = async (item, newName) => {
    const { script } = await explorerRequest("/local/scripts/duplicate", { sourceName: item.name, newName });
    await reload();
    switchScript(script.name);
    void loadProjectSymbols(true);
    showNotice(`"${script.name}" 스크립트를 복제했습니다.`);
  };

  const deleteScript = async (item) => {
    await explorerRequest("/local/scripts/delete", { name: item.name });
    await reload();
    void loadProjectSymbols(true);
    showNotice(`"${item.name}" 스크립트를 삭제했습니다.`);
  };

  const createFolder = async (name, parentPath) => {
    const folder = await createExplorerFolder(name, parentPath);
    await reload();
    showNotice(`"${folder.name}" 폴더를 생성했습니다.`);
    return folder;
  };

  const deleteFolder = async (path, deleteContents) => {
    await deleteExplorerFolder("script", path, deleteContents);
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
    try { localStorage.setItem("gm_script_explorer_width", String(width)); } catch {}
  };

  return (
    <div className="h-full min-h-0">
      <ResourceExplorerTree
        ref={explorerRef}
        storageKey="gm_script_explorer"
        resourceType="script"
        resourceLabel="스크립트"
        createActionLabel="새 스크립트"
        items={items}
        folders={folders}
        selectedName={selectedName}
        renderItemIcon={renderItemIcon}
        renderItemMeta={renderItemMeta}
        onSelect={(item) => switchScript(item.name)}
        onOpenCreateModal={(folderPath, options) => setCreate({ folderPath, options, name: "" })}
        onDuplicate={duplicateScript}
        onDelete={deleteScript}
        onCreateFolder={createFolder}
        onDeleteFolder={deleteFolder}
        onLoadFolderContents={readScriptFolderContents}
        onMove={move}
        onNotice={showNotice}
        emptyMessage={loadError || "아직 스크립트가 없습니다. '+ 새 스크립트'로 만들거나 '모든 폴더 보기'를 켜보세요."}
        loading={loading}
        toolbar={<button type="button" onClick={reload} className="secondary-button ml-auto !min-h-8 !px-2" title="새로고침"><RefreshCw size={14} /> 새로고침</button>}
        listFooter={loading && <p role="status" className="p-3 text-center text-xs text-[#9E9E9E]">스크립트 불러오는 중...</p>}
        splitPanelWidth={explorerWidth}
        splitPanelDefaultWidth={260}
        splitPanelMinWidth={180}
        splitPanelMaxWidth={480}
        splitPanelReserveWidth={reserve}
        splitPanelLabel="스크립트 탐색기 너비 조절"
        onSplitPanelWidthChange={changeExplorerWidth}
        onSplitPanelResizeEnd={() => window.dispatchEvent(new CustomEvent("gm-code-editor-resize"))}
      >
        <ScriptEditorPane {...pane} resourceName={selectedName} items={items} reload={reload}/>
      </ResourceExplorerTree>

      {create && (
        <ResourceExplorerDialog title="새 스크립트" action="생성" busy={creating} disabled={!create.name || Boolean(nameError)}
          onClose={() => setCreate(null)} onSubmit={createScriptHandler}>
          <div className="space-y-4">
            <label className="block">
              <span className="field-label mb-1.5">스크립트 이름</span>
              <input className="field h-9" data-explorer-focus placeholder="scr_" value={create.name}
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
