import { resourceItems } from "../utils/resourceItems";
import { useAgentResource } from "../utils/agentChanges";
import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, Route, X } from "lucide-react";
import EmbeddedResourcePane from "../editor-shell/EmbeddedResourcePane";
import { useEmbeddedPane } from "../editor-shell/usePane";
import ResourceExplorerTree from "./ResourceExplorerTree";
import {
  createExplorerFolder,
  deleteExplorerFolder,
  explorerRequest,
  moveExplorerResource,
  readFolderContents
} from "./resourceExplorerApi";

const readPathFolderContents = (path) => readFolderContents("path", path);
function nameError(name, items) {
  if (!name) return "패스 이름을 입력하세요.";
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) return "영문, 숫자, 언더스코어만 사용할 수 있으며 첫 글자는 문자 또는 언더스코어여야 합니다.";
  if (items.some((item) => item.name.toLocaleLowerCase() === name.toLocaleLowerCase())) return "이미 존재하는 패스 이름입니다.";
  return "";
}

const renderItemIcon = () => <Route size={14} aria-hidden="true" className="shrink-0 text-[#BFC6DF]" />;
const renderItemMeta = (item) => (
  <span className="mr-2 shrink-0 text-[9px] text-[#8E8E8E]">
    포인트 {Number(item.pointsCount ?? 0)}개 · {Number(item.kind) === 1 ? "곡선" : "직선"}
  </span>
);

export default function PathsTab({ active }) {
  const [items, setItems] = useState([]);
  const [folders, setFolders] = useState([]);
  const [selectedName, setSelectedName] = useState("");
  const { pane, dirty } = useEmbeddedPane(active, "path", selectedName);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createFolderPath, setCreateFolderPath] = useState("");
  const [creating, setCreating] = useState(false);
  const [explorerWidth, setExplorerWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_path_explorer_width"));
      return Number.isFinite(saved) ? Math.min(480, Math.max(180, saved)) : 260;
    } catch {
      return 260;
    }
  });
  const explorerRef = useRef(null);

  const noticeTimer = useRef(null);
  const showNotice = useCallback((message) => {
    window.clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 3000);
  }, []);

  useEffect(() => () => window.clearTimeout(noticeTimer.current), []);

  const listVersion = useRef(0);
  const reload = useCallback(async (options = {}) => {
    const version = ++listVersion.current;
    if (!options.silent) setLoading(true);
    setLoadError("");
    try {
      const data = await explorerRequest("/local/paths");
      if (version !== listVersion.current) return;
      const nextItems = resourceItems(data.items);
      setItems(nextItems);
      setFolders(Array.isArray(data.folders) ? data.folders : []);
      setSelectedName((current) => dirty.current || nextItems.some((item) => item.name === current) ? current : "");
    } catch (error) {
      if (version !== listVersion.current) return;
      setLoadError(error instanceof Error ? error.message : "패스 목록을 불러오지 못했습니다.");
    } finally {
      if (version === listVersion.current) setLoading(false);
    }
  }, []);

  useAgentResource("paths", "", reload, () => false, showNotice);
  useEffect(() => {
    if (active) void reload();
  }, [active, reload]);

  const createPath = async (event) => {
    event.preventDefault();
    const error = nameError(createName, items);
    if (creating || error) return;
    setCreating(true);
    try {
      const data = await explorerRequest("/local/paths", {
        name: createName,
        folderPath: createFolderPath
      });
      setCreateOpen(false);
      setCreateName("");
      setCreateFolderPath("");
      await reload({ silent: true });
      setSelectedName(data.path.name);
      explorerRef.current?.expandFolderPath(data.path.folderPath || "");
      showNotice(`"${data.path.name}" 패스를 생성했습니다.`);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "패스를 생성하지 못했습니다.");
    } finally {
      setCreating(false);
    }
  };

  const deletePath = async (item) => {
    try {
      const response = await fetch(`/local/paths/${encodeURIComponent(item.name)}`, {
        method: "DELETE",
        cache: "no-store"
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "패스를 삭제하지 못했습니다.");
      if (selectedName === item.name) setSelectedName("");
      await reload({ silent: true });
      showNotice(`"${item.name}" 패스를 삭제했습니다.`);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "패스를 삭제하지 못했습니다.");
    }
  };

  const createFolder = async (name, parentPath) => {
    const folder = await createExplorerFolder(name, parentPath);
    await reload({ silent: true });
    showNotice(`"${folder.name}" 폴더를 생성했습니다.`);
    return folder;
  };

  const deleteFolder = async (path, deleteContents) => {
    await deleteExplorerFolder("path", path, deleteContents);
    await reload({ silent: true });
    showNotice(`"${path}" 폴더를 삭제했습니다.`);
  };

  const move = async (item, target) => {
    const result = await moveExplorerResource(item, target);
    if (result.moved) await reload({ silent: true });
    return result;
  };

  const changeExplorerWidth = (width) => {
    setExplorerWidth(width);
    try { localStorage.setItem("gm_path_explorer_width", String(width)); } catch {}
  };

  const createError = nameError(createName, items);

  return (
    <div className="h-full min-h-0">
      <ResourceExplorerTree
        ref={explorerRef}
        storageKey="gm-path-expanded-folders"
        resourceType="path"
        resourceLabel="패스"
        createActionLabel="새 패스"
        items={items}
        folders={folders}
        selectedName={selectedName}
        renderItemIcon={renderItemIcon}
        renderItemMeta={renderItemMeta}
        onSelect={(item) => setSelectedName(item.name)}
        onOpenCreateModal={(folderPath) => {
          setCreateName("");
          setCreateFolderPath(folderPath);
          setCreateOpen(true);
        }}
        onDelete={deletePath}
        onCreateFolder={createFolder}
        onDeleteFolder={deleteFolder}
        onLoadFolderContents={readPathFolderContents}
        onMove={move}
        onNotice={showNotice}
        emptyMessage={loadError || "아직 패스가 없습니다. '+ 새 패스'로 만들어 주세요."}
        loading={loading}
        toolbar={<button type="button" onClick={() => reload()} className="secondary-button ml-auto !min-h-8 !px-2" title="새로고침"><RefreshCw size={14} /> 새로고침</button>}
        splitPanelWidth={explorerWidth}
        splitPanelDefaultWidth={260}
        splitPanelMinWidth={180}
        splitPanelMaxWidth={480}
        splitPanelReserveWidth={0}
        splitPanelLabel="패스 탐색기 너비 조절"
        onSplitPanelWidthChange={changeExplorerWidth}
      >
        <EmbeddedResourcePane type="path" pane={pane} name={selectedName}
          reload={reload} showNotice={showNotice}/>
      </ResourceExplorerTree>

      {createOpen && (
        <div className="fixed inset-0 z-[10050] grid place-items-center bg-black/50 p-4" onPointerDown={() => setCreateOpen(false)}>
          <form onSubmit={createPath}
            onPointerDown={(event) => event.stopPropagation()}
            className="w-[360px] rounded-[4px] border border-[#4B4B4B] bg-[#292929] shadow-2xl">
            <div className="flex h-11 items-center border-b border-[#141414] px-3">
              <span className="text-[12px] font-bold text-[#E9E9E9]">새 패스</span>
              <button type="button" onClick={() => setCreateOpen(false)}
                className="ml-auto grid h-7 w-7 place-items-center rounded-[3px] text-[#999999] hover:bg-[#404040]">
                <X size={14} />
              </button>
            </div>
            <div className="p-4">
              <div className="mb-3 rounded-[3px] border border-[#454545] bg-[#232323] px-3 py-2 text-[10px] text-[#AFAFAF]">
                생성 위치 <strong className="text-[#DCDCDC]">{createFolderPath || "(루트)"}</strong>
              </div>
              <label className="block">
                <span className="field-label mb-1.5">패스 이름</span>
                <input className="field h-9" data-explorer-focus placeholder="path_"
                  value={createName} onChange={(event) => setCreateName(event.target.value)} />
                {createError && <div className="mt-1 text-[10px] text-[#FF9C9C]">{createError}</div>}
              </label>
            </div>
            <div className="flex justify-end gap-2 border-t border-[#141414] px-3 py-3">
              <button type="button" className="secondary-button h-8 px-3" onClick={() => setCreateOpen(false)}>취소</button>
              <button type="submit" className="primary-button h-8 px-3" disabled={creating || Boolean(createError)}>
                {creating ? "생성 중..." : "생성"}
              </button>
            </div>
          </form>
        </div>
      )}

      {notice && (
        <div role="status" className="fixed bottom-4 right-4 z-[10060] rounded-[3px] border border-[#36A364] bg-[#252525] px-3 py-2 text-[11px] text-[#DCDCDC] shadow-lg">
          {notice}
        </div>
      )}
    </div>
  );
}
