import { resourceItems } from "../utils/resourceItems";
import { useCallback, useEffect, useRef, useState } from "react";
import { Box, RefreshCw } from "lucide-react";
import ResourceExplorerTree, { ResourceExplorerDialog, resourceNameError } from "./ResourceExplorerTree";
import { createExplorerFolder, deleteExplorerFolder, explorerRequest, moveExplorerResource, readFolderContents } from "./resourceExplorerApi";
import { loadProjectSymbols } from "../utils/gmlProjectSymbolsStore";
import { useEmbeddedPane } from "../editor-shell/usePane";
import { registry } from "../editor-shell/registry";
import { lazyPanel } from "./lazyPanel";

const ObjectEditorPane = lazyPanel(registry.object.loadPane, registry.object.label);
const readObjectFolderContents = (path) => readFolderContents("object", path);

function ObjectExplorerThumbnail({ item }) {
  const [failedSpriteName, setFailedSpriteName] = useState(null);
  const spriteName = item.spriteName || "";
  if (!spriteName || failedSpriteName === spriteName) {
    return <Box size={16} strokeWidth={1.7} aria-hidden="true" className="shrink-0 text-[#BFC6DF]" />;
  }
  return (
    <span className="grid h-[18px] w-[18px] shrink-0 place-items-center overflow-hidden rounded-[2px] border border-[#454545] bg-[#171717]">
      <img
        src={`/local/sprites/${encodeURIComponent(spriteName)}/frame/0`}
        alt=""
        loading="lazy"
        decoding="async"
        className="block h-full w-full"
        style={{ width: 18, height: 18, objectFit: "contain", imageRendering: "pixelated" }}
        onError={() => setFailedSpriteName(spriteName)}
      />
    </span>
  );
}

const renderItemIcon = (item) => <ObjectExplorerThumbnail item={item} />;
const renderItemMeta = (item) => (
  <span className="mr-2 flex shrink-0 items-center gap-1">
    {item.is3dProp && (
      <span className="rounded-[2px] border border-[#3E6A55] bg-[#213A2F] px-1 text-[8px] font-bold text-[#95E4B8]">3D</span>
    )}
    <span className="rounded-[2px] border border-[#4B505E] bg-[#303440] px-1.5 text-[9px] text-[#C3C9DC]">{item.eventCount ?? 0}</span>
  </span>
);

export default function ObjectsTab({ active, openRequest }) {
  const [items, setItems] = useState([]);
  const [folders, setFolders] = useState([]);
  const [selectedName, setSelectedName] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [create, setCreate] = useState(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState("");
  const explorerRef = useRef(null);
  const noticeTimer = useRef(null);
  const requestRef = useRef(null);
  const [explorerWidth, setExplorerWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_object_explorer_width"));
      return Number.isFinite(saved) ? Math.min(480, Math.max(180, saved)) : 260;
    } catch {
      return 260;
    }
  });
  const { pane, dirty } = useEmbeddedPane(active, "object", selectedName, setSelectedName);
  const selected = items.find(item => item.name === selectedName);
  const handle = useRef(null);
  const register = useCallback(value => { handle.current = value; }, []);
  const flushObject = async () => !handle.current || await handle.current.save();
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
      const data = await explorerRequest("/local/objects", undefined, request.signal);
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

  useEffect(() => { if (active) void reload(); }, [active, reload]);
  useEffect(() => () => {
    requestRef.current?.abort();
    requestRef.current = null;
    window.clearTimeout(noticeTimer.current);
  }, []);

  const switchObject = async name => {
    if (name === selectedName) return true;
    if (!await flushObject()) return false;
    setSelectedName(name);
    return true;
  };

  const handledOpenNonceRef = useRef(null);
  useEffect(() => {
    if (!openRequest?.name || !openRequest?.nonce) return;
    if (handledOpenNonceRef.current === openRequest.nonce) return;
    if (!items.some((item) => item.name === openRequest.name)) return;
    handledOpenNonceRef.current = openRequest.nonce;
    void switchObject(openRequest.name).then((ok) => {
      if (ok) {
        const target = items.find((item) => item.name === openRequest.name);
        if (target?.folderPath) explorerRef.current?.expandFolderPath(target.folderPath);
      }
    });
  }, [openRequest, items]);

  const nameError = create ? resourceNameError(create.name, items, "오브젝트") : "";

  const createObject = async (event) => {
    event.preventDefault();
    if (creating || !create.name || nameError) return;
    setCreating(true);
    try {
      if (!await flushObject()) return;
      const data = await explorerRequest("/local/objects/create", { name: create.name, folderPath: create.folderPath });
      setCreate(null);
      await reload();
      setSelectedName(data.object.name);
      explorerRef.current?.expandFolderPath(data.object.folderPath);
      void loadProjectSymbols(true);
      showNotice(`"${data.object.name}" 오브젝트를 생성했습니다.`);
    } catch (error) {
      showNotice(error.message);
    } finally {
      setCreating(false);
    }
  };

  const duplicateObject = async (item, newName) => {
    if (!await flushObject()) return false;
    const data = await explorerRequest("/local/objects/duplicate", { sourceName: item.name, newName });
    await reload();
    setSelectedName(data.object.name);
    void loadProjectSymbols(true);
    showNotice(`"${data.object.name}" 오브젝트를 복제했습니다.`);
  };

  const deleteObject = async (item) => {
    if (selectedName === item.name && !await flushObject()) return false;
    await explorerRequest("/local/objects/delete", { name: item.name });
    await reload();
    if (selectedName === item.name) setSelectedName("");
    void loadProjectSymbols(true);
    showNotice(`"${item.name}" 오브젝트를 삭제했습니다.`);
  };

  const createFolder = async (name, parentPath) => {
    const folder = await createExplorerFolder(name, parentPath);
    await reload();
    showNotice(`"${folder.name}" 폴더를 생성했습니다.`);
    return folder;
  };

  const deleteFolder = async (path, deleteContents) => {
    await deleteExplorerFolder("object", path, deleteContents);
    await reload();
    if (selectedName && selected?.folderPath && (selected.folderPath === path || selected.folderPath.startsWith(`${path}/`))) setSelectedName("");
    void loadProjectSymbols(true);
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
    try { localStorage.setItem("gm_object_explorer_width", String(width)); } catch {}
  };

  return (
    <div className="h-full min-h-0">
      <ResourceExplorerTree
        ref={explorerRef}
        storageKey="gm_object_explorer"
        resourceType="object"
        resourceLabel="오브젝트"
        createActionLabel="새 오브젝트"
        items={items}
        folders={folders}
        selectedName={selectedName}
        renderItemIcon={renderItemIcon}
        renderItemMeta={renderItemMeta}
        onSelect={(item) => { void switchObject(item.name); }}
        onOpenCreateModal={(folderPath, options) => setCreate({ folderPath, options, name: "" })}
        onDuplicate={duplicateObject}
        onDelete={deleteObject}
        onCreateFolder={createFolder}
        onDeleteFolder={deleteFolder}
        onLoadFolderContents={readObjectFolderContents}
        onMove={move}
        onNotice={showNotice}
        emptyMessage={loadError || "아직 오브젝트가 없습니다. '+ 새 오브젝트'로 만들어 주세요."}
        loading={loading}
        toolbar={<button type="button" onClick={reload} className="secondary-button ml-auto !min-h-8 !px-2" title="새로고침"><RefreshCw size={14} /> 새로고침</button>}
        listFooter={loading && <p role="status" className="p-3 text-center text-xs text-[#9E9E9E]">오브젝트 불러오는 중...</p>}
        splitPanelWidth={explorerWidth}
        splitPanelDefaultWidth={260}
        splitPanelMinWidth={180}
        splitPanelMaxWidth={480}
        splitPanelLabel="오브젝트 탐색기 너비 조절"
        onSplitPanelWidthChange={changeExplorerWidth}
        onSplitPanelResizeEnd={() => window.dispatchEvent(new CustomEvent("gm-code-editor-resize"))}
      >
        <ObjectEditorPane {...pane} key={selectedName} resourceName={selectedName} items={items}
          setItems={setItems} folders={folders} reload={reload} onRegisterHandle={register}/>
      </ResourceExplorerTree>

      {create && (
        <ResourceExplorerDialog title="새 오브젝트" action="생성" busy={creating} disabled={!create.name || Boolean(nameError)}
          onClose={() => setCreate(null)} onSubmit={createObject}>
          <div className="space-y-4">
            <label className="block">
              <span className="field-label mb-1.5">오브젝트 이름</span>
              <input className="field h-9" data-explorer-focus placeholder="obj_" value={create.name}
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
