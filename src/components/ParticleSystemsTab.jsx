import { useAgentResource } from "../utils/agentChanges";
import { resourceItems } from "../utils/resourceItems";
import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, Sparkles } from "lucide-react";
import EmbeddedResourcePane from "../editor-shell/EmbeddedResourcePane";
import { useEmbeddedPane } from "../editor-shell/usePane";
import ResourceExplorerTree, { ResourceExplorerDialog, resourceNameError } from "./ResourceExplorerTree";
import FolderTreePicker from "./FolderTreePicker";
import {
  createExplorerFolder,
  deleteExplorerFolder,
  explorerRequest,
  moveExplorerResource,
  readFolderContents
} from "./resourceExplorerApi";
const readParticleFolderContents = (folderPath) => readFolderContents("particle", folderPath);
const renderItemIcon = () => <Sparkles size={16} aria-hidden="true" className="shrink-0 text-[#84C9A1]" />;
const renderItemMeta = (item) => <span className="rounded-[2px] border border-[#555] px-1 text-[9px] text-[#AAA]">{item.emitterCount ?? 0}</span>;

export default function ParticleSystemsTab({ active }) {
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
      const saved = Number(localStorage.getItem("gm_particle_explorer_width"));
      return Number.isFinite(saved) ? Math.min(480, Math.max(180, saved)) : 220;
    } catch {
      return 220;
    }
  });
  const explorerRef = useRef(null);
  const noticeTimer = useRef(null);
  const requestRef = useRef(0);
  const { pane, dirty } = useEmbeddedPane(active, "particle", selectedName, setSelectedName);
  const showNotice = useCallback((message) => {
    window.clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 3000);
  }, []);

  const reload = useCallback(async () => {
    const request = ++requestRef.current;
    setLoading(true);
    setLoadError("");
    try {
      const data = await explorerRequest("/local/particles");
      if (request === requestRef.current) {
        setItems(resourceItems(data.items));
        setFolders(data.folders || data.virtualFolders || []);
        setSelectedName((current) => dirty.current || data.items?.some((item) => item.name === current) ? current : "");
      }
    } catch (error) {
      if (request === requestRef.current) setLoadError(error.message);
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => { if (active) void reload(); }, [active, reload]);
  useAgentResource("particles", "", reload, () => false, showNotice);
  useEffect(() => () => {
    requestRef.current++;
    window.clearTimeout(noticeTimer.current);
  }, []);

  const nameError = create ? resourceNameError(create.name, items, "파티클 시스템") : "";
  const createParticle = async (event) => {
    event.preventDefault();
    if (creating || !create?.name || nameError) return;
    setCreating(true);
    try {
      const data = await explorerRequest("/local/particles", { name: create.name, folderPath: create.folderPath });
      setCreate(null);
      await reload();
      setSelectedName(data.particle.name);
      explorerRef.current?.expandFolderPath(create.folderPath);
      showNotice(`"${data.particle.name}" 파티클 시스템을 생성했습니다.`);
    } catch (error) {
      showNotice(error.message);
    } finally {
      setCreating(false);
    }
  };

  const duplicateParticle = async (item, newName) => {
    const data = await explorerRequest("/local/particles/duplicate", { sourceName: item.name, newName });
    await reload();
    setSelectedName(data.particle.name);
    showNotice(`"${data.particle.name}" 파티클 시스템을 복제했습니다.`);
  };

  const renameParticle = async (item, newName) => {
    const data = await explorerRequest("/local/particles/rename", { sourceName: item.name, newName });
    await reload();
    setSelectedName(data.particle.name);
    showNotice(`"${item.name}"을(를) "${data.particle.name}"으로 이름 변경했습니다.`);
  };

  const deleteParticle = async (item) => {
    const response = await fetch(`/local/particles/${encodeURIComponent(item.name)}`, { method: "DELETE" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "파티클 시스템을 삭제하지 못했습니다.");
    await reload();
    if (selectedName === item.name) setSelectedName("");
    showNotice(`"${item.name}" 파티클 시스템을 삭제했습니다.`);
  };

  const createFolder = async (name, parentPath) => {
    const folder = await createExplorerFolder(name, parentPath);
    await reload();
    showNotice(`"${folder.name}" 폴더를 생성했습니다.`);
    return folder;
  };

  const deleteFolder = async (path, deleteContents) => {
    await deleteExplorerFolder("particle", path, deleteContents);
    await reload();
    showNotice(`"${path}" 폴더를 삭제했습니다.`);
  };

  const move = async (item, target) => {
    const result = await moveExplorerResource(item, target);
    if (result.moved) await reload();
    return result;
  };

  const changeExplorerWidth = (width) => {
    setExplorerWidth(width);
    try { localStorage.setItem("gm_particle_explorer_width", String(width)); } catch {}
  };
  return (
    <div className="h-full min-h-0">
      <ResourceExplorerTree
        ref={explorerRef}
        storageKey="gm_particle_explorer"
        resourceType="particle"
        resourceLabel="파티클 시스템"
        createActionLabel="새 파티클 시스템"
        items={items}
        folders={folders}
        selectedName={selectedName}
        renderItemIcon={renderItemIcon}
        renderItemMeta={renderItemMeta}
        onSelect={(item) => setSelectedName(item.name)}
        onOpenCreateModal={(folderPath, options) => setCreate({ folderPath, options, name: "" })}
        onDuplicate={duplicateParticle}
        onRename={renameParticle}
        onDelete={deleteParticle}
        onCreateFolder={createFolder}
        onDeleteFolder={deleteFolder}
        onLoadFolderContents={readParticleFolderContents}
        onMove={move}
        onNotice={showNotice}
        emptyMessage={loadError || "아직 파티클 시스템이 없습니다. '+ 새 파티클 시스템'으로 만들거나 '모든 폴더 보기'를 켜보세요."}
        loading={loading}
        toolbar={
          <div className="ml-auto flex items-center gap-1.5">
            <button type="button" onClick={() => void reload()} className="secondary-button !h-8 !min-h-8 !px-2" title="새로고침"><RefreshCw size={14} /> 새로고침</button>
          </div>
        }
        listFooter={loading && <p role="status" className="p-3 text-center text-xs text-[#9E9E9E]">파티클 시스템 불러오는 중...</p>}
        splitPanelWidth={explorerWidth}
        splitPanelDefaultWidth={220}
        splitPanelMinWidth={180}
        splitPanelMaxWidth={480}
        splitPanelLabel="파티클 탐색기 너비 조절"
        onSplitPanelWidthChange={changeExplorerWidth}
      >
        <EmbeddedResourcePane type="particle" pane={pane} name={selectedName} reload={reload}
          selected={items.find(item => item.name === selectedName)} showNotice={showNotice}/>
      </ResourceExplorerTree>

      {create && (
        <ResourceExplorerDialog
          title="새 파티클 시스템"
          action="생성"
          busy={creating}
          disabled={!create.name || Boolean(nameError)}
          onClose={() => setCreate(null)}
          onSubmit={createParticle}
        >
          <div className="space-y-4">
            <label className="block">
              <span className="field-label mb-1.5">파티클 시스템 이름</span>
              <input className="field h-9" data-explorer-focus placeholder="ParticleSystem1" value={create.name}
                onChange={(event) => setCreate({ ...create, name: event.target.value })} />
              {nameError && <div className="mt-1 text-[10px] text-[#FF9C9C]">{nameError}</div>}
            </label>
            <div className="block">
              <span className="field-label mb-1.5">폴더</span>
              <FolderTreePicker
                folders={create.options}
                value={create.folderPath}
                onChange={(folderPath) => setCreate({ ...create, folderPath })}
                placeholder="폴더 검색..."
              />
            </div>
          </div>
        </ResourceExplorerDialog>
      )}

      {notice && <div role="status" className="fixed bottom-4 right-4 z-[10060] rounded-[3px] border border-[#36A364] bg-[#252525] px-3 py-2 text-[11px] text-[#DCDCDC] shadow-lg">{notice}</div>}
    </div>
  );
}
