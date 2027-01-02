import { useAgentResource } from "../utils/agentChanges";
import { resourceItems } from "../utils/resourceItems";
import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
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
const FUNCTION_LABELS = ["Linear", "Smooth", "Bezier"];
const readAnimCurveFolderContents = (folderPath) =>
  readFolderContents("animcurve", folderPath);
function nameError(name, items) {
  if (!name) return "커브 이름을 입력하세요.";
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) return "영문, 숫자, 언더스코어만 사용할 수 있으며 첫 글자는 문자 또는 언더스코어여야 합니다.";
  if (items.some((item) => item.name.toLocaleLowerCase() === name.toLocaleLowerCase())) return "이미 존재하는 커브 이름입니다.";
  return "";
}

const renderItemIcon = () => <ActivityIcon />;
const renderItemMeta = (item) => (
  <span className="mr-2 shrink-0 text-[9px] text-[#8E8E8E]">
    채널 {Number(item.channelsCount ?? 0)}개 · {FUNCTION_LABELS[Number(item.function) ?? 0] || "Linear"}
  </span>
);

export default function AnimCurvesTab({ active }) {
  const [items, setItems] = useState([]);
  const [folders, setFolders] = useState([]);
  const [selectedName, setSelectedName] = useState("");
  const { pane, dirty } = useEmbeddedPane(active, "animcurve", selectedName);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createFolderPath, setCreateFolderPath] = useState("");
  const [creating, setCreating] = useState(false);
  const [explorerWidth, setExplorerWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_animcurves_explorer_width"));
      return Number.isFinite(saved) ? Math.min(480, Math.max(180, saved)) : 260;
    } catch {
      return 260;
    }
  });

  const explorerRef = useRef(null);
  const noticeTimerRef = useRef(null);
  const showNotice = useCallback((message) => {
    window.clearTimeout(noticeTimerRef.current);
    setNotice(message);
    noticeTimerRef.current = window.setTimeout(() => setNotice(""), 3000);
  }, []);

  useEffect(() => () => window.clearTimeout(noticeTimerRef.current), []);

  const listVersion = useRef(0);
  const reload = useCallback(async (options = {}) => {
    const version = ++listVersion.current;
    if (!options.silent) setLoading(true);
    setLoadError("");
    try {
      const data = await explorerRequest("/local/animcurves");
      if (version !== listVersion.current) return;
      const nextItems = resourceItems(data.items);
      setItems(nextItems);
      setFolders(Array.isArray(data.folders) ? data.folders : []);
      setSelectedName((current) => dirty.current || nextItems.some((item) => item.name === current) ? current : "");
    } catch (error) {
      if (version !== listVersion.current) return;
      setLoadError(error instanceof Error ? error.message : "애니메이션 커브 목록을 불러오지 못했습니다.");
    } finally {
      if (version === listVersion.current) setLoading(false);
    }
  }, []);

  useAgentResource("animcurves", "", reload, () => false, showNotice);
  useEffect(() => {
    if (active) void reload();
  }, [active, reload]);

  const createCurve = async (event) => {
    event.preventDefault();
    const error = nameError(createName, items);
    if (creating || error) return;
    setCreating(true);
    try {
      const data = await explorerRequest("/local/animcurves", {
        name: createName,
        folderPath: createFolderPath
      });
      setCreateOpen(false);
      setCreateName("");
      setCreateFolderPath("");
      await reload({ silent: true });
      setSelectedName(data.path.name);
      explorerRef.current?.expandFolderPath(data.path.folderPath || "");
      showNotice(`"${data.path.name}" 애니메이션 커브를 생성했습니다.`);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "커브를 생성하지 못했습니다.");
    } finally {
      setCreating(false);
    }
  };

  const deleteCurve = async (item) => {
    try {
      const response = await fetch(`/local/animcurves/${encodeURIComponent(item.name)}`, {
        method: "DELETE",
        cache: "no-store"
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "커브를 삭제하지 못했습니다.");
        if (selectedName === item.name) setSelectedName("");
      await reload({ silent: true });
      showNotice(`"${item.name}" 커브를 삭제했습니다.`);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "커브를 삭제하지 못했습니다.");
    }
  };

  const createFolder = async (name, parentPath) => {
    const folder = await createExplorerFolder(name, parentPath);
    await reload({ silent: true });
    showNotice(`"${folder.name}" 폴더를 생성했습니다.`);
    return folder;
  };

  const deleteFolder = async (folderPath, deleteContents) => {
    await deleteExplorerFolder("animcurve", folderPath, deleteContents);
    await reload({ silent: true });
    showNotice(deleteContents ? "폴더와 포함된 커브를 삭제했습니다." : "폴더를 삭제하고 커브를 상위 폴더로 이동했습니다.");
  };

  const move = async (item, targetFolderPath) => {
    const result = await moveExplorerResource(item, targetFolderPath);
    await reload({ silent: true });
    return result;
  };

  const createError = nameError(createName, items);
  return (
    <div className="h-full min-h-0">
      <ResourceExplorerTree
        ref={explorerRef}
        storageKey="gm-animcurve-expanded-folders"
        resourceType="animcurve"
        resourceLabel="애니메이션 커브"
        createActionLabel="새 커브"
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
        onDelete={deleteCurve}
        onCreateFolder={createFolder}
        onDeleteFolder={deleteFolder}
        onLoadFolderContents={readAnimCurveFolderContents}
        onMove={move}
        onNotice={showNotice}
        emptyMessage={loadError || "아직 애니메이션 커브가 없습니다. '+ 새 커브'로 만들어 주세요."}
        loading={loading}
        toolbar={
          <button type="button" onClick={() => reload()} className="secondary-button ml-auto !min-h-8 !px-2" title="새로고침">
            <RefreshCw size={14} /> 새로고침
          </button>
        }
        splitPanelWidth={explorerWidth}
        splitPanelDefaultWidth={260}
        splitPanelMinWidth={180}
        splitPanelMaxWidth={480}
        splitPanelReserveWidth={0}
        splitPanelLabel="애니메이션 커브 탐색기 너비 조절"
        onSplitPanelWidthChange={(width) => {
          setExplorerWidth(width);
          try { localStorage.setItem("gm_animcurves_explorer_width", String(width)); } catch {}
        }}
      >
        <EmbeddedResourcePane type="animcurve" pane={pane} name={selectedName}
          reload={reload} showNotice={showNotice}/>
      </ResourceExplorerTree>

      {createOpen && (
        <div className="fixed inset-0 z-[100] grid place-items-center bg-black/60 p-4">
          <form onSubmit={createCurve} className="w-[360px] rounded-[4px] border border-[#454545] bg-[#282828] p-4 shadow-2xl">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-bold text-[#DCDCDC]">새 애니메이션 커브</h2>
              <button type="button" onClick={() => setCreateOpen(false)} className="text-[#AFAFAF] hover:text-white">×</button>
            </div>
            <label className="field-label mb-1" htmlFor="animcurve-create-name">커브 이름</label>
            <input
              id="animcurve-create-name"
              className="field h-9"
              value={createName}
              onChange={(event) => setCreateName(event.target.value)}
              autoFocus
            />
            {createError && <div className="mt-2 text-[10px] text-[#D99]">{createError}</div>}
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setCreateOpen(false)} className="secondary-button !h-9 !min-h-9">취소</button>
              <button type="submit" disabled={Boolean(createError) || creating} className="primary-button !h-9 !min-h-9">
                {creating ? "생성 중..." : "생성"}
              </button>
            </div>
          </form>
        </div>
      )}

      {notice && (
        <div className="fixed bottom-4 right-4 z-[110] max-w-[420px] rounded-[3px] border border-[#4C4C4C] bg-[#303030] px-3 py-2 text-xs text-[#DCDCDC] shadow-lg">
          {notice}
        </div>
      )}
    </div>
  );
}

function ActivityIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" className="shrink-0 text-[#BFC6DF]">
      <path d="M1 12 C4 12 4 4 8 4 C11 4 11 12 15 12" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}
