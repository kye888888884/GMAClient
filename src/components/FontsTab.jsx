import { useAgentResource } from "../utils/agentChanges";
import { resourceItems } from "../utils/resourceItems";
import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, Type } from "lucide-react";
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

const readFontFolderContents = (path) => readFolderContents("font", path);
function nameError(name, items) {
  if (!name) return "폰트 이름을 입력하세요.";
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) return "영문, 숫자, 언더스코어만 사용할 수 있으며 첫 글자는 문자 또는 언더스코어여야 합니다.";
  if (items.some((item) => item.name.toLocaleLowerCase() === name.toLocaleLowerCase())) return "이미 존재하는 폰트 이름입니다.";
  return "";
}

const renderItemIcon = () => <Type size={14} aria-hidden="true" className="shrink-0 text-[#BFC6DF]" />;
const renderItemMeta = (item) => (
  <span className="mr-2 shrink-0 text-[9px] text-[#8E8E8E]">
    {item.fontName || "Arial"} · {Number(item.size ?? 16)} pt
  </span>
);

export default function FontsTab({ active }) {
  const [items, setItems] = useState([]);
  const [folders, setFolders] = useState([]);
  const [selectedName, setSelectedName] = useState("");
  const { pane, dirty } = useEmbeddedPane(active, "font", selectedName);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createFolderPath, setCreateFolderPath] = useState("");
  const [creating, setCreating] = useState(false);
  const noticeTimer = useRef(null);
  const explorerRef = useRef(null);
  const [explorerWidth, setExplorerWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_font_explorer_width"));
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

  useEffect(() => () => window.clearTimeout(noticeTimer.current), []);

  const listVersion = useRef(0);
  const reload = useCallback(async (options = {}) => {
    const version = ++listVersion.current;
    const silent = options?.silent === true;
    if (!silent) setLoading(true);
    setLoadError("");
    try {
      const response = await fetch("/local/fonts", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "폰트 목록을 불러오지 못했습니다.");
      if (version !== listVersion.current) return;
      const nextItems = resourceItems(data.items);
      setItems(nextItems);
      setFolders(Array.isArray(data.folders) ? data.folders : []);
      setSelectedName((current) => dirty.current || nextItems.some((item) => item.name === current) ? current : "");
    } catch (error) {
      if (version !== listVersion.current) return;
      setLoadError(error instanceof Error ? error.message : "폰트 목록을 불러오지 못했습니다.");
    } finally {
      if (version === listVersion.current) setLoading(false);
    }
  }, []);

  useAgentResource("fonts", "", reload, () => false, showNotice);
  useEffect(() => {
    if (active) void reload();
  }, [active, reload]);

  const createFont = async (event) => {
    event.preventDefault();
    const error = nameError(createName, items);
    if (creating || error) return;
    setCreating(true);
    try {
      const data = await explorerRequest("/local/fonts", {
        name: createName,
        folderPath: createFolderPath
      });
      setCreateOpen(false);
      setCreateName("");
      setCreateFolderPath("");
      await reload({ silent: true });
      setSelectedName(data.font.name);
      explorerRef.current?.expandFolderPath(data.font.folderPath || "");
      showNotice(`"${data.font.name}" 폰트를 생성했습니다.`);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "폰트를 생성하지 못했습니다.");
    } finally {
      setCreating(false);
    }
  };

  const deleteFont = async (item) => {
    try {
      const response = await fetch(`/local/fonts/${encodeURIComponent(item.name)}`, {
        method: "DELETE",
        cache: "no-store"
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "폰트를 삭제하지 못했습니다.");
      if (selectedName === item.name) setSelectedName("");
      await reload({ silent: true });
      showNotice(`"${item.name}" 폰트를 삭제했습니다.`);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "폰트를 삭제하지 못했습니다.");
    }
  };

  const createFolder = async (name, parentPath) => {
    const folder = await createExplorerFolder(name, parentPath);
    await reload({ silent: true });
    showNotice(`"${folder.name}" 폴더를 생성했습니다.`);
    return folder;
  };

  const deleteFolder = async (path, deleteContents) => {
    await deleteExplorerFolder("font", path, deleteContents);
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
    try { localStorage.setItem("gm_font_explorer_width", String(width)); } catch {}
  };

  const createError = nameError(createName, items);
  return (
    <div className="h-full min-h-0">
      <ResourceExplorerTree
        ref={explorerRef}
        storageKey="gm-font-expanded-folders"
        resourceType="font"
        resourceLabel="폰트"
        createActionLabel="새 폰트"
        items={items}
        folders={folders}
        selectedName={selectedName}
        renderItemIcon={renderItemIcon}
        renderItemMeta={renderItemMeta}
        onSelect={(item) => {
          if (item.name !== selectedName) setSelectedName(item.name);
        }}
        onOpenCreateModal={(folderPath) => {
          setCreateName("");
          setCreateFolderPath(folderPath);
          setCreateOpen(true);
        }}
        onDelete={deleteFont}
        onCreateFolder={createFolder}
        onDeleteFolder={deleteFolder}
        onLoadFolderContents={readFontFolderContents}
        onMove={move}
        onNotice={showNotice}
        emptyMessage={loadError || "아직 폰트가 없습니다. '+ 새 폰트'로 만들어 주세요."}
        loading={loading}
        toolbar={<button type="button" onClick={() => reload()} className="secondary-button ml-auto !min-h-8 !px-2" title="새로고침"><RefreshCw size={14} /> 새로고침</button>}
        splitPanelWidth={explorerWidth}
        splitPanelDefaultWidth={260}
        splitPanelMinWidth={180}
        splitPanelMaxWidth={480}
        splitPanelReserveWidth={0}
        splitPanelLabel="폰트 탐색기 너비 조절"
        onSplitPanelWidthChange={changeExplorerWidth}
      >
        <EmbeddedResourcePane type="font" pane={pane} name={selectedName}
          reload={reload} showNotice={showNotice}/>
      </ResourceExplorerTree>


      {createOpen && (
        <div className="fixed inset-0 z-[10050] grid place-items-center bg-black/60" role="presentation">
          <form
            onSubmit={createFont}
            className="w-[360px] rounded-[4px] border border-[#505050] bg-[#2B2B2B] shadow-2xl"
          >
            <div className="flex h-12 items-center border-b border-[#171717] px-4">
              <span className="text-[12px] font-bold text-[#E5E5E5]">새 폰트</span>
            </div>
            <div className="p-4">
              <div className="mb-3 rounded-[3px] border border-[#454545] bg-[#232323] px-3 py-2 text-[10px] text-[#AFAFAF]">
                생성 위치 <strong className="text-[#DCDCDC]">{createFolderPath || "(루트)"}</strong>
              </div>
              <label className="field-label">
                폰트 리소스 이름
                <input
                  autoFocus
                  className="field mt-1.5 h-9"
                  value={createName}
                  onChange={(event) => setCreateName(event.target.value)}
                  placeholder="예: fDefault"
                />
                {createError && <span className="mt-1 block text-[9px] text-[#FF9C9C]">{createError}</span>}
              </label>
            </div>
            <div className="flex h-12 items-center justify-end gap-2 border-t border-[#171717] px-4">
              <button type="button" onClick={() => setCreateOpen(false)} className="secondary-button h-8 min-h-8 px-3">취소</button>
              <button type="submit" disabled={Boolean(createError) || creating} className="secondary-button h-8 min-h-8 px-3 disabled:opacity-50">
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
