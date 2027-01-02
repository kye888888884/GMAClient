import { projectSetting } from "../utils/workspace";
import CodeTextarea from "./CodeTextarea";
import { useAgentResource } from "../utils/agentChanges";
import { beforeChange, useAutoSaveResource } from "../utils/useAutoSaveResource";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Copy,
  File,
  Folder,
  FolderPlus,
  RefreshCw,
  Trash2,
  Upload,
  FolderOpen,
  Pencil,
  Loader2
} from "lucide-react";
import PanelResizeHandle from "./PanelResizeHandle";

const textExtensions = new Set([
  ".txt", ".json", ".csv", ".ini", ".xml", ".md", ".markdown",
  ".yaml", ".yml", ".cfg", ".conf", ".shader", ".gml", ".glsl",
  ".hlsl", ".js", ".jsx", ".ts", ".tsx", ".css", ".html", ".log"
]);
const imageExtensions = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"]);
const audioExtensions = new Set([".wav", ".ogg", ".mp3"]);
const forbiddenNameChars = /[\\/:*?"<>|]/;

function formatBytes(bytes) {
  const size = Number(bytes) || 0;
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  return `${(size / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function formatDate(mtimeMs) {
  if (!mtimeMs) return "-";
  return new Date(mtimeMs).toLocaleString();
}

function parentRelPath(relPath) {
  const normalized = String(relPath || "").replace(/\\/g, "/");
  const slash = normalized.lastIndexOf("/");
  return slash >= 0 ? normalized.slice(0, slash) : "";
}

function findNode(node, relPath) {
  if (!node || (node.relPath || "") !== relPath) {
    if (!node) return null;
  } else {
    return node;
  }
  for (const child of node.children || []) {
    const found = findNode(child, relPath);
    if (found) return found;
  }
  return null;
}

function isTextFile(node) {
  return textExtensions.has(String(node?.ext || "").toLowerCase());
}

function isImageFile(node) {
  return imageExtensions.has(String(node?.ext || "").toLowerCase());
}

function isAudioFile(node) {
  return audioExtensions.has(String(node?.ext || "").toLowerCase());
}

export default function IncludedFilesTab({ active }) {
  const [tree, setTree] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [selected, setSelected] = useState({ type: "folder", relPath: "" });
  const [expanded, setExpanded] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(projectSetting("gm-included-files-expanded")) || "{}");
      return new Set(Array.isArray(saved) ? saved : []);
    } catch {
      return new Set([""]);
    }
  });
  const [notice, setNotice] = useState("");
  const [dropTarget, setDropTarget] = useState(null);
  const [editing, setEditing] = useState(null);
  const [contextMenu, setContextMenu] = useState(null);
  const [panelWidth, setPanelWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm-included-files-width"));
      return Number.isFinite(saved) ? Math.min(480, Math.max(180, saved)) : 280;
    } catch {
      return 280;
    }
  });
  const [textContent, setTextContent] = useState("");
  const [textOriginal, setTextOriginal] = useState("");
  const [textLoading, setTextLoading] = useState(false);
  const [imageResolution, setImageResolution] = useState(null);
  const uploadInputRef = useRef(null);
  const noticeTimerRef = useRef(null);
  const requestRef = useRef(0);

  const showNotice = useCallback((message) => {
    window.clearTimeout(noticeTimerRef.current);
    setNotice(message);
    noticeTimerRef.current = window.setTimeout(() => setNotice(""), 3000);
  }, []);

  const reload = useCallback(async (preserveSelection = true) => {
    const request = ++requestRef.current;
    setLoading(true);
    setLoadError("");
    try {
      const response = await fetch("/local/included-files/tree", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Included Files 트리를 불러오지 못했습니다.");
      if (request !== requestRef.current) return;
      setTree(data.root || data.tree);
      if (preserveSelection) {
        setSelected(current => current.type === "folder" && current.relPath &&
          !findNode(data.root || data.tree, current.relPath) ? { type: "folder", relPath: "" } : current);
      }
    } catch (error) {
      if (request === requestRef.current) setLoadError(error.message);
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) reload();
  }, [active, reload]);

  const agentRevision = useAgentResource("datafiles", selected.type === "file" ? selected.relPath : "", reload,
    () => textContent !== textOriginal, showNotice);

  useEffect(() => () => {
    requestRef.current++;
    window.clearTimeout(noticeTimerRef.current);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(projectSetting("gm-included-files-expanded"), JSON.stringify([...expanded]));
    } catch {}
  }, [expanded]);

  useEffect(() => {
    setContextMenu(null);
  }, [selected]);

  const selectedNode = tree ? findNode(tree, selected.relPath) : null;
  const selectedFolder = selected.type === "folder"
    ? (selected.relPath ? selectedNode : tree)
    : null;
  const selectedFile = selected.type === "file" ? selectedNode : null;

  const savePanelWidth = (width) => {
    setPanelWidth(width);
    try { localStorage.setItem("gm-included-files-width", String(width)); } catch {}
  };

  const toggleExpanded = (relPath) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(relPath)) next.delete(relPath);
      else next.add(relPath);
      return next;
    });
  };

  const expandRelPath = (relPath) => {
    if (!relPath) return;
    const parts = relPath.split("/");
    setExpanded((current) => {
      const next = new Set(current);
      let path = "";
      for (const part of parts) {
        path = path ? `${path}/${part}` : part;
        next.add(path);
      }
      return next;
    });
  };

  const currentTargetDir = () => {
    if (selected.type === "folder") return selected.relPath;
    if (selected.type === "file") return parentRelPath(selected.relPath);
    return "";
  };

  const apiRequest = async (url, options) => {
    const response = await fetch(url, options);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "요청을 완료하지 못했습니다.");
    return data;
  };

  const createFolder = async (parentDir = currentTargetDir()) => {
    if (!await beforeChange()) return;
    const name = window.prompt("새 폴더 이름");
    if (!name) return;
    if (forbiddenNameChars.test(name) || name.trim() !== name || name === "." || name === "..") {
      showNotice('폴더 이름에 \\ / : * ? " < > | 또는 앞뒤 공백을 사용할 수 없습니다.');
      return;
    }
    try {
      const data = await apiRequest("/local/included-files/folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parentDir, name: name.trim() })
      });
      await reload(false);
      expandRelPath(data.folder.relPath);
      setSelected({ type: "folder", relPath: data.folder.relPath });
      showNotice(`"${name.trim()}" 폴더를 만들었습니다.`);
    } catch (error) {
      showNotice(error.message);
    }
  };

  const uploadFiles = async (files, targetDir = currentTargetDir(), overwrite = false) => {
    if (!await beforeChange()) return;
    if (!files || files.length === 0) return;
    const form = new FormData();
    form.set("targetDir", targetDir);
    form.set("overwrite", String(overwrite));
    for (const file of files) form.append("files", file);
    try {
      setLoading(true);
      const data = await apiRequest("/local/included-files/upload", { method: "POST", body: form });
      await reload(false);
      expandRelPath(targetDir);
      showNotice(data.uploaded?.length ? `${data.uploaded.length}개 파일을 업로드했습니다.` : "업로드할 파일이 없습니다.");
    } catch (error) {
      showNotice(error.message);
    } finally {
      setLoading(false);
    }
  };

  const openUpload = () => {
    if (uploadInputRef.current) {
      uploadInputRef.current.value = "";
      uploadInputRef.current.click();
    }
  };

  const deleteItem = async (node) => {
    if (!await beforeChange()) return;
    if (!node?.relPath) return;
    if (!window.confirm(`"${node.relPath}"을(를) 삭제할까요?`)) return;
    try {
      await apiRequest(`/local/included-files?relPath=${encodeURIComponent(node.relPath)}`, { method: "DELETE" });
      await reload(false);
      if (selected.relPath === node.relPath || selected.relPath.startsWith(node.relPath + "/")) {
        setSelected({ type: "folder", relPath: "" });
      }
      showNotice(`"${node.relPath}"을(를) 삭제했습니다.`);
    } catch (error) {
      showNotice(error.message);
    }
  };

  const commitRename = async (node, draft) => {
    if (!await beforeChange()) return;
    const value = draft.trim();
    setEditing(null);
    if (!value) {
      showNotice("이름을 입력하세요.");
      return;
    }
    if (value === "." || value === ".." || forbiddenNameChars.test(value)) {
      showNotice('이름에 \\ / : * ? " < > | 또는 앞뒤 공백을 사용할 수 없습니다.');
      return;
    }
    if (value === node.name) return;
    try {
      await apiRequest("/local/included-files/rename", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ relPath: node.relPath, newName: value })
      });
      await reload(false);
      if (selected.relPath === node.relPath || selected.relPath.startsWith(node.relPath + "/")) {
        const parent = parentRelPath(node.relPath);
        setSelected({ ...selected, relPath: (parent ? `${parent}/${value}` : value) + selected.relPath.slice(node.relPath.length) });
      }
      showNotice(`"${node.name}" 이름을 "${value}"(으)로 변경했습니다.`);
    } catch (error) {
      showNotice(error.message);
      await reload(false);
    }
  };

  const moveItem = async (srcPath, destDir) => {
    if (!await beforeChange()) return;
    if (!srcPath) return;
    try {
      const moved = await apiRequest("/local/included-files/move", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ srcPath, destDir })
      });
      await reload(false);
      if (selected.relPath === srcPath || selected.relPath.startsWith(srcPath + "/")) {
        setSelected({ ...selected, relPath: moved.relPath + selected.relPath.slice(srcPath.length) });
      }
      showNotice(`"${srcPath}"을(를) "${destDir || "datafiles"}"(으)로 이동했습니다.`);
    } catch (error) {
      showNotice(error.message);
    }
  };

  const handleInternalDrop = (event, destDir) => {
    event.preventDefault();
    event.stopPropagation();
    setDropTarget(null);
    const srcPath = event.dataTransfer.getData("application/x-gm-included-file");
    if (srcPath) void moveItem(srcPath, destDir);
  };

  const handleExternalDrop = (event, destDir) => {
    event.preventDefault();
    event.stopPropagation();
    setDropTarget(null);
    const files = [...(event.dataTransfer?.files || [])];
    if (files.length) void uploadFiles(files, destDir);
  };

  const handleDrop = (event, destDir) => {
    const internal = event.dataTransfer.getData("application/x-gm-included-file");
    if (internal) handleInternalDrop(event, destDir);
    else handleExternalDrop(event, destDir);
  };

  const handleDragOver = (event, destDir) => {
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = event.dataTransfer.types.includes("application/x-gm-included-file") ? "move" : "copy";
    setDropTarget(destDir);
  };

  const startInternalDrag = (event, node) => {
    event.stopPropagation();
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-gm-included-file", node.relPath);
  };

  const openContextMenu = (event, node) => {
    event.preventEvent?.();
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({ x: event.clientX, y: event.clientY, node });
  };

  useEffect(() => {
    setTextContent("");
    setTextOriginal("");
    if (!selectedFile || !isTextFile(selectedFile)) {
      setTextLoading(false);
      return;
    }
    let cancelled = false;
    setTextLoading(true);
    fetch(`/local/included-files/content?path=${encodeURIComponent(selectedFile.relPath)}`, { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "텍스트 파일을 불러오지 못했습니다.");
        if (!cancelled) {
          setTextContent(data.content);
          setTextOriginal(data.content);
        }
      })
      .catch((error) => {
        if (!cancelled) showNotice(error.message);
      })
      .finally(() => {
        if (!cancelled) setTextLoading(false);
      });
    return () => { cancelled = true; };
  }, [selectedFile?.relPath, showNotice, agentRevision]);

  const { flush: saveText, status: saveStatus } = useAutoSaveResource({
    active, resourceKey: selectedFile && isTextFile(selectedFile) ? selectedFile.relPath : "",
    revision: textContent, isDirty: !textLoading && textContent !== textOriginal, onError: showNotice,
    save: async () => {
      await apiRequest("/local/included-files/content", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: selectedFile.relPath, content: textContent })
      });
      setTextOriginal(textContent);
    }
  });
  async function selectItem(item) {
    if (await beforeChange()) setSelected(item);
  }

  const copyGmlPath = async () => {
    if (!selectedFile) return;
    const gml = `working_directory + "/${selectedFile.relPath.replace(/\\/g, "/")}"`;
    try {
      await navigator.clipboard.writeText(gml);
      showNotice("GML 경로를 복사했습니다.");
    } catch {
      showNotice("클립보드 복사에 실패했습니다.");
    }
  };

  const renderTreeNode = (node, depth = 0) => {
    const isFolder = node.type === "folder";
    const expandedOpen = isFolder && (expanded.has(node.relPath) || node.relPath === "");
    const isSelected = selected.relPath === node.relPath && selected.type === node.type;
    const isDrop = dropTarget === node.relPath;
    const editingThis = editing?.relPath === node.relPath;
    const targetDir = isFolder ? node.relPath : parentRelPath(node.relPath);

    return (
      <div key={node.relPath || "root"}>
        <div
          draggable={!editingThis}
          onDragStart={(event) => startInternalDrag(event, node)}
          onDragOver={(event) => handleDragOver(event, targetDir)}
          onDrop={(event) => handleDrop(event, targetDir)}
          onContextMenu={(event) => openContextMenu(event, node)}
          className={`group flex h-8 items-center rounded-[3px] border px-1 text-[12px] ${
            isDrop ? "border-[#36A364] bg-[#244A33]" :
            isSelected ? "border-[#4A4A4A] bg-[#353535] text-[#EFEFEF]" :
            "border-transparent text-[#CFCFCF] hover:bg-[#303030]"
          }`}
          style={{ paddingLeft: 4 + depth * 14 }}
          onClick={() => void selectItem({ type: isFolder ? "folder" : "file", relPath: node.relPath })}
        >
          {isFolder ? (
            <button
              type="button"
              className="mr-1 grid h-6 w-5 place-items-center text-[#AFAFAF]"
              onClick={(event) => {
                event.stopPropagation();
                toggleExpanded(node.relPath);
              }}
            >
              {expandedOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </button>
          ) : <span className="mr-1 w-5" />}
          {isFolder
            ? (expandedOpen ? <FolderOpen size={14} className="mr-1.5 shrink-0 text-[#C79A4B]" /> : <Folder size={14} className="mr-1.5 shrink-0 text-[#C79A4B]" />)
            : <File size={14} className="mr-1.5 shrink-0 text-[#83A7D8]" />}
          {editingThis ? (
            <input
              autoFocus
              value={editing.draft}
              onClick={(event) => event.stopPropagation()}
              onChange={(event) => setEditing({ relPath: node.relPath, draft: event.target.value })}
              onBlur={() => commitRename(node, editing.draft)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  event.currentTarget.blur();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  setEditing(null);
                }
              }}
              className="h-6 min-w-0 flex-1 rounded-[2px] border border-[#36A364] bg-[#202020] px-1 text-[12px] outline-none"
            />
          ) : (
            <span className="min-w-0 flex-1 truncate">{node.name}</span>
          )}
          <button
            type="button"
            title="작업"
            onClick={(event) => openContextMenu(event, node)}
            className="ml-1 grid h-6 w-6 shrink-0 place-items-center rounded-[3px] text-[#AFAFAF] opacity-0 hover:bg-[#444444] group-hover:opacity-100"
          >
            ...
          </button>
        </div>
        {isFolder && expandedOpen && (node.children || []).map((child) => renderTreeNode(child, depth + 1))}
      </div>
    );
  };

  const rightDropDir = selected.type === "folder"
    ? selected.relPath
    : selected.type === "file"
      ? parentRelPath(selected.relPath)
      : "";

  const rightIsDrop = dropTarget === rightDropDir;

  return (
    <div className="h-full min-h-0">
      <div
        className="flex h-full min-h-0 overflow-hidden rounded-[4px] border border-[#333333] bg-[#1B1B1B]"
        onDragOver={(event) => handleDragOver(event, "")}
        onDrop={(event) => handleDrop(event, "")}
      >
        <aside
          className="relative flex shrink-0 flex-col border-r border-[#333333] bg-[#202020]"
          style={{ width: panelWidth }}
        >
          <div className="flex h-12 items-center gap-1 border-b border-[#333333] px-2">
            <button type="button" onClick={() => createFolder(currentTargetDir())} className="secondary-button !h-8 !min-h-8 !px-2" title="새 폴더">
              <FolderPlus size={14} /> <span className="hidden 2xl:inline">+ Folder</span>
            </button>
            <button type="button" onClick={openUpload} className="secondary-button !h-8 !min-h-8 !px-2" title="파일 추가">
              <Upload size={14} /> <span className="hidden 2xl:inline">+ Upload</span>
            </button>
            <button type="button" onClick={() => reload(false)} className="secondary-button ml-auto !h-8 !min-h-8 !w-8 !px-0" title="새로고침">
              <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
            </button>
            <input
              ref={uploadInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(event) => {
                const files = [...(event.target.files || [])];
                if (files.length) void uploadFiles(files, currentTargetDir());
              }}
            />
          </div>
          <div
            className={`min-h-0 flex-1 overflow-y-auto p-1 ${dropTarget === "" ? "bg-[#244A33]/30" : ""}`}
            onDragOver={(event) => handleDragOver(event, "")}
            onDrop={(event) => handleDrop(event, "")}
          >
            {loading && !tree ? (
              <div className="flex h-24 items-center justify-center text-xs text-[#777777]"><Loader2 size={16} className="mr-2 animate-spin" />불러오는 중...</div>
            ) : loadError ? (
              <div className="p-3 text-xs text-[#FF8F8F]">{loadError}</div>
            ) : tree ? (
              renderTreeNode({ ...tree, name: "datafiles" }, 0)
            ) : null}
          </div>
          {notice && (
            <div className="absolute bottom-2 left-2 right-2 z-20 rounded-[3px] border border-[#4A4A4A] bg-[#292929] px-2 py-2 text-[11px] text-[#DCDCDC] shadow-lg">
              {notice}
            </div>
          )}
        </aside>
        <PanelResizeHandle
          width={panelWidth}
          defaultWidth={280}
          minWidth={180}
          maxWidth={480}
          direction="left"
          label="Included Files 탐색기 너비 조절"
          onWidthChange={savePanelWidth}
        />

        <main
          className={`min-w-0 flex-1 overflow-y-auto ${rightIsDrop ? "bg-[#244A33]/20" : "bg-[#1B1B1B]"}`}
          onDragOver={(event) => handleDragOver(event, rightDropDir)}
          onDrop={(event) => handleDrop(event, rightDropDir)}
        >
          {selected.type === "folder" ? (
            selectedFolder ? (
              <div className="flex min-h-full flex-col">
                <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[#333333] px-4">
                  <FolderOpen size={16} className="text-[#C79A4B]" />
                  <div className="min-w-0 flex-1 truncate text-[13px] text-[#EFEFEF]">
                    datafiles{selectedFolder.relPath ? `/${selectedFolder.relPath}` : ""}
                  </div>
                  <button type="button" onClick={() => openUpload()} className="primary-button !h-8 !min-h-8 !px-3">
                    <Upload size={14} /> 여기에 파일 추가
                  </button>
                </header>
                <div
                  className={`m-3 flex min-h-24 items-center justify-center rounded-[4px] border border-dashed px-4 text-center text-[12px] ${
                    rightIsDrop ? "border-[#36A364] bg-[#244A33] text-[#77D79C]" : "border-[#4A4A4A] text-[#8E8E8E]"
                  }`}
                  onDragOver={(event) => handleDragOver(event, rightDropDir)}
                  onDrop={(event) => handleDrop(event, rightDropDir)}
                >
                  {rightIsDrop ? `Drop into "datafiles${rightDropDir ? `/${rightDropDir}` : ""}"` : `파일을 놓으면 datafiles${rightDropDir ? `/${rightDropDir}` : ""}에 업로드됩니다`}
                </div>
                <div className="px-3 pb-4">
                  {(selectedFolder.children || []).length ? (
                    <div className="overflow-hidden rounded-[3px] border border-[#333333]">
                      {(selectedFolder.children || []).map((node) => (
                        <div
                          key={node.relPath}
                          draggable
                          onDragStart={(event) => startInternalDrag(event, node)}
                          onDragOver={(event) => handleDragOver(event, node.type === "folder" ? node.relPath : parentRelPath(node.relPath))}
                          onDrop={(event) => handleDrop(event, node.type === "folder" ? node.relPath : parentRelPath(node.relPath))}
                          onContextMenu={(event) => openContextMenu(event, node)}
                          className="flex h-10 cursor-pointer items-center border-b border-[#333333] px-3 last:border-b-0 hover:bg-[#303030]"
                          onDoubleClick={() => void selectItem({ type: node.type, relPath: node.relPath })}
                          onClick={() => void selectItem({ type: node.type, relPath: node.relPath })}
                        >
                          {node.type === "folder"
                            ? <Folder size={15} className="mr-2 text-[#C79A4B]" />
                            : <File size={15} className="mr-2 text-[#83A7D8]" />}
                          <span className="min-w-0 flex-1 truncate text-[12px] text-[#DCDCDC]">{node.name}</span>
                          <span className="mr-4 text-[11px] text-[#777777]">{node.type === "folder" ? `${(node.children || []).length} items` : formatBytes(node.size)}</span>
                          <span className="w-40 text-right text-[11px] text-[#777777]">{formatDate(node.mtimeMs)}</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="py-10 text-center text-xs text-[#777777]">이 폴더가 비어 있습니다.</div>
                  )}
                </div>
              </div>
            ) : null
          ) : selectedFile ? (
            <div className="flex min-h-full flex-col">
              <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[#333333] px-4">
                <File size={16} className="text-[#83A7D8]" />
                <div className="min-w-0 flex-1 truncate text-[13px] text-[#EFEFEF]">datafiles/{selectedFile.relPath}</div>
                <span className="text-[11px] text-[#777777]">{formatBytes(selectedFile.size)}</span>
                {isTextFile(selectedFile) && (
                  <span className={`text-[11px] ${
                    saveStatus === "error" ? "text-[#FF8F8F]" :
                    saveStatus === "saved" ? "text-[#77D79C]" : "text-[#777777]"
                  }`}>
                    {saveStatus === "saving" ? "저장 중..." : saveStatus === "dirty" ? "자동 저장 대기" : saveStatus === "error" ? "저장 실패" : saveStatus === "saved" ? "저장됨" : ""}
                  </span>
                )}
                {isTextFile(selectedFile) && (
                  <button type="button" onClick={() => void saveText()} className="secondary-button !h-8 !min-h-8 !px-2">Save</button>
                )}
                <button type="button" onClick={() => void copyGmlPath()} className="secondary-button !h-8 !min-h-8 !px-2" title="GML 경로 복사">
                  <Copy size={14} />
                </button>
              </header>
              {isTextFile(selectedFile) ? (
                textLoading ? (
                  <div className="flex flex-1 items-center justify-center text-xs text-[#777777]"><Loader2 size={16} className="mr-2 animate-spin" />불러오는 중...</div>
                ) : (
                  <CodeTextarea
                    value={textContent}
                    onChange={(event) => setTextContent(event.target.value)}
                    onKeyDown={(event) => {
                      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
                        event.preventDefault();
                        void saveText();
                      }
                    }}
                    spellCheck={false}
                    className="min-h-0 flex-1 resize-none border-0 bg-[#181818] p-4 font-mono text-[12px] leading-6 text-[#DCDCDC] outline-none"
                  />
                )
              ) : isImageFile(selectedFile) ? (
                <div className="flex flex-1 flex-col items-center justify-center p-5">
                  <div
                    className="flex max-h-[calc(100%-48px)] max-w-full items-center justify-center overflow-hidden rounded-[4px] border border-[#444444]"
                    style={{
                      backgroundColor: "#fff",
                      backgroundImage: "linear-gradient(45deg,#ccc 25%,transparent 25%),linear-gradient(-45deg,#ccc 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#ccc 75%),linear-gradient(-45deg,transparent 75%,#ccc 75%)",
                      backgroundPosition: "0 0,0 8px,8px -8px,-8px 0",
                      backgroundSize: "16px 16px"
                    }}
                  >
                    <img
                      src={`/local/included-files/raw?path=${encodeURIComponent(selectedFile.relPath)}`}
                      alt={selectedFile.name}
                      onLoad={(event) => setImageResolution({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
                      className="max-h-[70vh] max-w-full object-contain"
                    />
                  </div>
                  <div className="mt-3 text-[11px] text-[#777777]">
                    {imageResolution ? `${imageResolution.width} × ${imageResolution.height} px · ` : ""}{formatBytes(selectedFile.size)} · {formatDate(selectedFile.mtimeMs)}
                  </div>
                </div>
              ) : isAudioFile(selectedFile) ? (
                <div className="flex flex-1 flex-col items-center justify-center p-8">
                  <audio controls src={`/local/included-files/raw?path=${encodeURIComponent(selectedFile.relPath)}`} className="w-full max-w-xl" />
                  <div className="mt-3 text-[11px] text-[#777777]">{formatBytes(selectedFile.size)} · {formatDate(selectedFile.mtimeMs)}</div>
                </div>
              ) : (
                <div className="flex flex-1 items-center justify-center p-8">
                  <div className="w-full max-w-md rounded-[4px] border border-[#333333] bg-[#202020] p-5">
                    <div className="mb-3 flex items-center gap-2 text-[13px] text-[#DCDCDC]"><File size={16} />파일 정보</div>
                    <dl className="grid grid-cols-[80px_1fr] gap-y-2 text-[12px]">
                      <dt className="text-[#777777]">경로</dt><dd className="break-all text-[#CFCFCF]">{selectedFile.relPath}</dd>
                      <dt className="text-[#777777]">크기</dt><dd className="text-[#CFCFCF]">{formatBytes(selectedFile.size)}</dd>
                      <dt className="text-[#777777]">확장자</dt><dd className="text-[#CFCFCF]">{selectedFile.ext || "(없음)"}</dd>
                      <dt className="text-[#777777]">수정 시각</dt><dd className="text-[#CFCFCF]">{formatDate(selectedFile.mtimeMs)}</dd>
                    </dl>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="flex h-full items-center justify-center text-xs text-[#777777]">datafiles의 항목을 선택하세요.</div>
          )}
        </main>
      </div>

      {contextMenu && (
        <>
          <button
            type="button"
            aria-label="닫기"
            className="fixed inset-0 z-[10030] cursor-default"
            onClick={() => setContextMenu(null)}
          />
          <div
            className="fixed z-[10031] w-44 rounded-[4px] border border-[#555555] bg-[#292929] py-1 shadow-xl"
            style={{ left: contextMenu.x, top: contextMenu.y }}
          >
            {contextMenu.node.type === "folder" && (
              <>
                <button type="button" className="flex h-8 w-full items-center gap-2 px-3 text-left text-[12px] text-[#DCDCDC] hover:bg-[#3A3A3A]" onClick={() => { setContextMenu(null); void createFolder(contextMenu.node.relPath); }}>
                  <FolderPlus size={14} />새 하위 폴더
                </button>
                <button type="button" className="flex h-8 w-full items-center gap-2 px-3 text-left text-[12px] text-[#DCDCDC] hover:bg-[#3A3A3A]" onClick={() => {
                  void selectItem({ type: "folder", relPath: contextMenu.node.relPath });
                  setContextMenu(null);
                  window.setTimeout(openUpload, 0);
                }}>
                  <Upload size={14} />여기에 파일 추가
                </button>
              </>
            )}
            <button type="button" className="flex h-8 w-full items-center gap-2 px-3 text-left text-[12px] text-[#DCDCDC] hover:bg-[#3A3A3A]" onClick={() => {
              setEditing({ relPath: contextMenu.node.relPath, draft: contextMenu.node.name });
              setContextMenu(null);
            }}>
              <Pencil size={14} />이름 변경
            </button>
            <button type="button" className="flex h-8 w-full items-center gap-2 px-3 text-left text-[12px] text-[#FF9A9A] hover:bg-[#3A3A3A]" onClick={() => {
              const node = contextMenu.node;
              setContextMenu(null);
              void deleteItem(node);
            }}>
              <Trash2 size={14} />삭제
            </button>
          </div>
        </>
      )}
    </div>
  );
}
