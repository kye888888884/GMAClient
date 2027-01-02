import { resourceItems } from "../utils/resourceItems";
import { useCallback, useEffect, useRef, useState } from "react";
import { Braces, RefreshCw } from "lucide-react";
import ResourceExplorerTree, { ResourceExplorerDialog, resourceNameError } from "./ResourceExplorerTree";
import { lazyPanel } from "./lazyPanel";
import { useEmbeddedPane } from "../editor-shell/usePane";
import { registry } from "../editor-shell/registry";
import { createExplorerFolder, deleteExplorerFolder, explorerRequest, moveExplorerResource, readFolderContents } from "./resourceExplorerApi";
import { loadProjectSymbols } from "../utils/gmlProjectSymbolsStore";

const ShaderEditorPane = lazyPanel(registry.shader.loadPane, registry.shader.label);
const readShaderFolderContents = (path) => readFolderContents("shader", path);
const typeLabel = (type) => type === 1 ? "GLSL ES" : "타입 " + type;

function ShaderBadge({ shaderType }) {
  return <span className="mr-2 shrink-0 rounded-[2px] border border-[#4B505E] bg-[#303440] px-1.5 py-0.5 text-[9px] text-[#C3C9DC]">{typeLabel(shaderType)}</span>;
}

const renderItemIcon = () => <Braces size={16} aria-hidden="true" className="shrink-0 text-[#BFC6DF]" />;
const renderItemMeta = (item) => <ShaderBadge shaderType={item.shaderType} />;

export default function ShadersTab({ active }) {
  const [items, setItems] = useState([]);
  const [folders, setFolders] = useState([]);
  const [selectedName, setSelectedName] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [create, setCreate] = useState(null);
  const [creating, setCreating] = useState(false);
  const { pane, reserve, dirty } = useEmbeddedPane(active);
  const [notice, setNotice] = useState("");
  const explorerRef = useRef(null);
  const requestRef = useRef(0);
  const noticeTimer = useRef(null);
  const [explorerWidth, setExplorerWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_shader_explorer_width"));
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
    const request = ++requestRef.current;
    setLoading(true);
    setLoadError("");
    try {
      const { items, folders } = await explorerRequest("/local/shaders");
      if (request === requestRef.current) {
        setItems(resourceItems(items));
        setFolders(folders);
        if (!dirty.current) setSelectedName((current) => items.some((item) => item.name === current) ? current : "");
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
    requestRef.current++;
    window.clearTimeout(noticeTimer.current);
  }, []);

  const nameError = create ? resourceNameError(create.name, items, "쉐이더") : "";

  const createShader = async (event) => {
    event.preventDefault();
    if (creating || !create.name || nameError) return;
    setCreating(true);
    try {
      const { shader } = await explorerRequest("/local/shaders/create", { name: create.name, folderPath: create.folderPath });
      setCreate(null);
      await reload();
      setSelectedName(shader.name);
      explorerRef.current?.expandFolderPath(shader.folderPath);
      void loadProjectSymbols(true);
      showNotice('"' + shader.name + '" 쉐이더를 생성했습니다.');
    } catch (error) {
      showNotice(error.message);
    } finally {
      setCreating(false);
    }
  };

  const duplicateShader = async (item, newName) => {
    const { shader } = await explorerRequest("/local/shaders/duplicate", { sourceName: item.name, newName });
    await reload();
    setSelectedName(shader.name);
    void loadProjectSymbols(true);
    showNotice('"' + shader.name + '" 쉐이더를 복제했습니다.');
  };

  const deleteShader = async (item) => {
    await explorerRequest("/local/shaders/delete", { name: item.name });
    await reload();
    void loadProjectSymbols(true);
    showNotice('"' + item.name + '" 쉐이더를 삭제했습니다.');
  };

  const createFolder = async (name, parentPath) => {
    const folder = await createExplorerFolder(name, parentPath);
    await reload();
    showNotice('"' + folder.name + '" 폴더를 생성했습니다.');
    return folder;
  };

  const deleteFolder = async (path, deleteContents) => {
    await deleteExplorerFolder("shader", path, deleteContents);
    await reload();
    showNotice('"' + path + '" 폴더를 삭제했습니다.');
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
    try { localStorage.setItem("gm_shader_explorer_width", String(width)); } catch {}
  };

  return (
    <div className="h-full min-h-0">
      <ResourceExplorerTree
        ref={explorerRef}
        storageKey="gm-shader-expanded-folders"
        resourceType="shader"
        resourceLabel="쉐이더"
        createActionLabel="새 쉐이더"
        items={items}
        folders={folders}
        selectedName={selectedName}
        renderItemIcon={renderItemIcon}
        renderItemMeta={renderItemMeta}
        onSelect={(item) => setSelectedName(item.name)}
        onOpenCreateModal={(folderPath, options) => setCreate({ folderPath, options, name: "" })}
        onDuplicate={duplicateShader}
        onDelete={deleteShader}
        onCreateFolder={createFolder}
        onDeleteFolder={deleteFolder}
        onLoadFolderContents={readShaderFolderContents}
        onMove={move}
        onNotice={showNotice}
        emptyMessage={loadError || "아직 쉐이더가 없습니다. '+ 새 쉐이더'로 만들어 주세요."}
        loading={loading}
        toolbar={<button type="button" onClick={reload} className="secondary-button ml-auto !min-h-8 !px-2" title="새로고침"><RefreshCw size={14} /> 새로고침</button>}
        listFooter={loading && <p role="status" className="p-3 text-center text-xs text-[#9E9E9E]">쉐이더 불러오는 중...</p>}
        splitPanelWidth={explorerWidth}
        splitPanelDefaultWidth={260}
        splitPanelMinWidth={180}
        splitPanelMaxWidth={480}
        splitPanelReserveWidth={reserve}
        onSplitPanelWidthChange={changeExplorerWidth}
        onSplitPanelResizeEnd={() => window.dispatchEvent(new CustomEvent("gm-code-editor-resize"))}
      >
        <ShaderEditorPane {...pane} resourceName={selectedName} items={items} reload={reload}/>
      </ResourceExplorerTree>

      {create && (
        <ResourceExplorerDialog title="새 쉐이더" action="생성" busy={creating} disabled={!create.name || Boolean(nameError)}
          onClose={() => setCreate(null)} onSubmit={createShader}>
          <div className="space-y-4">
            <label className="block">
              <span className="field-label mb-1.5">쉐이더 이름</span>
              <input className="field h-9" data-explorer-focus placeholder="shd_" value={create.name}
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
