import { projectSetting } from "../utils/workspace";
import { beforeChange } from "../utils/useAutoSaveResource";
import { useTabEffect } from "../utils/tabActivity";
import { useStableHandlers } from "../utils/useStableHandlers";
import { memo, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { DragEvent, FormEvent, MouseEvent, PointerEvent as ReactPointerEvent, ReactNode, Ref } from "react";
import { AlertTriangle, ChevronLeft, ChevronRight, Copy, Folder, FolderOpen, Loader2, Plus, Trash2, X } from "lucide-react";
import PanelResizeHandle from "./PanelResizeHandle";

type ResourceItem = { name: string; folderPath?: string; folder?: string };
type ProjectFolder = string | { folderPath: string };
type FolderNode<T> = { name: string; fullPath: string; children: FolderNode<T>[]; items: T[]; totalItemCount: number };
type DragItem = { itemType: string; sourcePath: string; name: string; folderPath?: string };
type FolderContents = { subFolderCount: number; resourceCount: number; otherResourceCount: number };
type Modal<T> =
  | { kind: "duplicate"; item: T }
  | { kind: "rename"; item: T }
  | { kind: "delete"; item: T }
  | { kind: "createFolder"; path: string }
  | { kind: "deleteFolder"; path: string };

export type ResourceExplorerHandle = { expandFolderPath: (path: string) => void };

type Props<T extends ResourceItem> = {
  storageKey: string;
  resourceType: string;
  resourceLabel: string;
  createActionLabel?: string;
  items: T[];
  folders: ProjectFolder[];
  folderCounts?: Record<string, number> | null;
  selectedName?: string;
  selectedItem?: T;
  renderItemIcon: (item: T) => ReactNode;
  renderItemMeta?: (item: T) => ReactNode;
  renderDeleteDetails?: (item: T) => ReactNode;
  renderDeleteIcon?: (item: T) => ReactNode;
  onSelect: (item: T) => void;
  onOpenItem?: (item: T) => void;
  onOpenCreateModal: (path: string, folderOptions: string[]) => void;
  onDuplicate?: (item: T, name: string) => Promise<unknown>;
  onRename?: (item: T, name: string) => Promise<unknown>;
  onDelete: (item: T) => Promise<unknown>;
  onCreateFolder: (name: string, parentPath: string) => Promise<{ folderPath: string }>;
  onDeleteFolder: (path: string, deleteContents: boolean) => Promise<unknown>;
  onLoadFolderContents: (path: string) => Promise<FolderContents>;
  onMove: (item: DragItem, targetPath: string) => Promise<{ moved: boolean; targetBase?: string }>;
  onFilterChange?: (query: string, folder: string) => void;
  onNotice: (message: string) => void;
  emptyMessage?: string;
  loading?: boolean;
  toolbar?: ReactNode;
  listFooter?: ReactNode;
  children?: ReactNode;
  splitPanelWidth?: number;
  splitPanelDefaultWidth?: number;
  splitPanelMinWidth?: number;
  splitPanelMaxWidth?: number;
  splitPanelReserveWidth?: number;
  splitPanelLabel?: string;
  splitPanelCollapsed?: boolean;
  onSplitPanelCollapsedChange?: (collapsed: boolean) => void;
  verticalSplitRatio?: number;
  onVerticalSplitRatioChange?: (ratio: number) => void;
  onSplitPanelWidthChange?: (width: number) => void;
  onSplitPanelResizeEnd?: () => void;
  ref?: Ref<ResourceExplorerHandle>;
};

const naturalCompare = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
const normalizeFolder = (path?: string) => (typeof path === "string" ? path : "").trim().replace(/\\/g, "/").split("/").filter(Boolean).join("/");
const itemFolder = (item: ResourceItem) => normalizeFolder(item.folderPath ?? item.folder);
const inBranch = (path: string, parent: string) => path === parent || path.startsWith(parent + "/");
const parentFolder = (path: string) => path.split("/").slice(0, -1).join("/");
const contains = (value: string, query: string) => value.toLocaleLowerCase().includes(query);
const indent = (depth: number) => ({ paddingLeft: 8 + depth * 14 });

function folderBranches(paths: Iterable<string>) {
  const branches = new Set<string>();
  for (let path of paths) {
    while (path && !branches.has(path)) {
      branches.add(path);
      path = parentFolder(path);
    }
  }
  return branches;
}

export function buildResourceFolderTree<T extends ResourceItem>(
  items: T[], folders: ProjectFolder[], createdEmptyFolders: Set<string>,
  folderCounts?: Record<string, number> | null, showAllFolders = false
) {
  const nodeFor = (name: string, fullPath: string): FolderNode<T> => ({
    name, fullPath, children: [], items: [], totalItemCount: 0
  });
  const root = nodeFor("(루트)", "");
  const nodes = new Map([["", root]]);
  const ensureFolder = (path: string): FolderNode<T> => {
    const existing = nodes.get(path);
    if (existing) return existing;
    const slash = path.lastIndexOf("/");
    const parent = ensureFolder(parentFolder(path));
    const node = nodeFor(path.slice(slash + 1), path);
    parent.children.push(node);
    nodes.set(path, node);
    return node;
  };
  for (const folder of Array.isArray(folders) ? folders : []) ensureFolder(normalizeFolder(typeof folder === "string" ? folder : folder?.folderPath));
  for (const item of items) ensureFolder(itemFolder(item)).items.push(item);
  for (const [path, count] of Object.entries(folderCounts ?? {})) {
    if (count > 0) ensureFolder(normalizeFolder(path));
  }
  const retained = folderBranches(createdEmptyFolders);
  const prepare = (node: FolderNode<T>) => {
    node.items.sort((a, b) => naturalCompare(a.name, b.name));
    node.children.sort((a, b) => naturalCompare(a.name, b.name));
    node.children.forEach(prepare);
    // A paginated listing can supply totals for folders whose items have yet to load.
    const directCountFromTotals = folderCounts
      ? Object.entries(folderCounts).reduce((count, [path, value]) =>
          normalizeFolder(path) === node.fullPath ? count + (Number(value) || 0) : count, 0)
      : null;
    const directCount = directCountFromTotals === null ? node.items.length
      : directCountFromTotals > 0 ? directCountFromTotals : node.items.length;
    node.totalItemCount = directCount
      + node.children.reduce((count, child) => count + child.totalItemCount, 0);
    node.children = node.children.filter((child) => showAllFolders || child.totalItemCount > 0 || retained.has(child.fullPath));
  };
  prepare(root);
  return { root, folderOptions: [...nodes.keys()].sort(naturalCompare) };
}

function filterTree<T extends ResourceItem>(node: FolderNode<T>, query: string): FolderNode<T> {
  if (node.fullPath && contains(node.fullPath, query)) return node;
  const items = node.items.filter((item) => contains(item.name, query));
  const children = node.children.map((child) => filterTree(child, query))
    .filter((child) => child.totalItemCount > 0 || contains(child.fullPath, query) || child.children.length > 0);
  return { ...node, items, children, totalItemCount: items.length + children.reduce((count, child) => count + child.totalItemCount, 0) };
}

function listFolders<T>(root: FolderNode<T>) {
  const nodes = new Map<string, FolderNode<T>>();
  const walk = (node: FolderNode<T>) => {
    if (node.fullPath) nodes.set(node.fullPath, node);
    node.children.forEach(walk);
  };
  walk(root);
  return nodes;
}

function getSavedExpansion(storageKey: string): Record<string, boolean> | null {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : null;
  } catch {
    return null;
  }
}

const actionClass = "secondary-button !h-8 !min-h-8 shrink-0 !px-2 !py-1 disabled:opacity-50";
const controlClass = "h-8 shrink-0 rounded-[3px] border border-[#424242] bg-[#282828] px-2 text-[10px] text-[#9E9E9E] hover:bg-[#333333]";
const dangerClass = "rounded-[3px] border border-[#9A4A4A] bg-[#A63E3E] font-bold text-white hover:bg-[#C14E4E] disabled:opacity-60";
const menuClass = "flex h-8 w-full items-center gap-2 px-3 text-left text-[12px] text-[#DCDCDC] hover:bg-[#3A3A3A]";

export function ResourceExplorerDialog({ title, action, children, danger = false, busy, disabled, onClose, onSubmit }: {
  title: string;
  action: string;
  children: ReactNode;
  danger?: boolean;
  busy: boolean;
  disabled?: boolean;
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const dialogRef = useRef<HTMLFormElement>(null);
  useTabEffect(() => {
    const dialog = dialogRef.current;
    const focusTarget = dialog?.querySelector<HTMLElement>("[data-explorer-focus]");
    focusTarget?.focus();
    if (focusTarget instanceof HTMLInputElement) focusTarget.select();
  }, []);
  useTabEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (!event.isComposing && !event.defaultPrevented && event.key === "Escape" && !busy && dialogRef.current?.getClientRects().length) onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [busy, onClose]);
  return (
    <div className={`fixed inset-0 flex items-center justify-center p-4 ${danger ? "z-[10050] bg-black/70" : "z-[10040] bg-black/65"}`}
      onPointerDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <form ref={dialogRef} role="dialog" aria-modal="true" aria-label={title} onSubmit={onSubmit}
        className={`w-[440px] max-w-full rounded-[6px] border bg-[#292929] shadow-2xl ${danger ? "border-[#6B3B3B]" : "border-[#555555]"}`}>
        <header className="flex h-12 items-center gap-2 border-b border-[#171717] px-4">
          {danger && <AlertTriangle size={20} className="text-[#FF8F8F]" />}
          <h3 className="text-[14px] font-bold text-[#EFEFEF]">{title}</h3>
          <button type="button" aria-label="닫기" onClick={onClose} disabled={busy} className="ml-auto grid h-7 w-7 place-items-center rounded-[3px] text-[#AFAFAF] hover:bg-[#3A3A3A]"><X size={16} /></button>
        </header>
        <div className="p-4">{children}</div>
        <footer className="flex h-14 items-center justify-end gap-2 border-t border-[#171717] px-4">
          <button type="button" data-explorer-focus={danger ? "" : undefined} onClick={onClose} disabled={busy} className="secondary-button !min-h-9 !px-4">취소</button>
          <button type="submit" disabled={busy || disabled} className={danger ? dangerClass + " h-9 px-4 text-[12px]" : "primary-button !min-h-9 !px-4"}>
            {busy && <Loader2 size={14} className="mr-1 inline animate-spin" />} {action}
          </button>
        </footer>
      </form>
    </div>
  );
}

export function resourceNameError(name: string, items: ResourceItem[], resourceLabel: string) {
  if (!name) return "";
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) return "영문자 또는 _로 시작하고 영문자, 숫자, _만 사용할 수 있습니다.";
  if (items.some((item) => item.name.toLowerCase() === name.toLowerCase())) return `이미 존재하는 ${resourceLabel} 이름입니다.`;
  return "";
}

type ItemRowProps<T extends ResourceItem> = Pick<Props<T>, "resourceType" | "renderItemIcon" | "renderItemMeta"> & {
  item: T;
  depth: number;
  selected: boolean;
  actions: {
    startDrag: (event: DragEvent, item: DragItem) => void;
    dragOver: (event: DragEvent, path: string) => void;
    drop: (event: DragEvent, path: string) => void;
    openContext: (event: MouseEvent, path: string, item: T) => void;
    select: (item: T, path: string) => void;
    open: (item: T) => void;
  };
};

function ItemRow<T extends ResourceItem>({ item, depth, selected, resourceType, renderItemIcon, renderItemMeta, actions }: ItemRowProps<T>) {
  const { startDrag, dragOver, drop, openContext } = actions;
  const path = itemFolder(item);
  return (
    <button type="button" draggable
      onDragStart={(event) => startDrag(event, { itemType: resourceType, sourcePath: item.name, name: item.name, folderPath: path })}
      onDragOver={(event) => dragOver(event, path)}
      onDrop={(event) => drop(event, path)}
      onClick={(event) => { event.stopPropagation(); actions.select(item, path); }}
      onDoubleClick={() => actions.open(item)}
      onContextMenu={(event) => openContext(event, path, item)}
      className={`group flex h-8 w-full items-center gap-2 border-l-2 text-left ${selected ? "border-[#36A364] bg-[#303D36]" : "border-transparent hover:bg-[#2D2D2D]"}`}
      style={indent(depth)} title={`${item.name} · ${path || "(루트)"}`}>
      {renderItemIcon(item)}
      <span className="min-w-0 flex-1 truncate text-[11px] text-[#DCDCDC]" title={item.name}>{item.name}</span>
      {renderItemMeta?.(item)}
    </button>
  );
}

const MemoItemRow = memo(ItemRow) as typeof ItemRow;

const FolderRow = memo(function FolderRow({ node, depth, expanded, focused, target, actions }: {
  node: FolderNode<unknown>;
  depth: number;
  expanded: boolean;
  focused: boolean;
  target: boolean;
  actions: Pick<ItemRowProps<ResourceItem>["actions"], "startDrag" | "dragOver" | "drop"> & {
    toggle: (path: string, expanded: boolean) => void;
    openContext: (event: MouseEvent, path: string) => void;
  };
}) {
  const path = node.fullPath;
  const { startDrag, dragOver, drop, openContext } = actions;
  const Icon = expanded ? FolderOpen : Folder;
  return (
      <button type="button" draggable aria-expanded={expanded}
        onDragStart={(event) => startDrag(event, { itemType: "folder", sourcePath: path, name: node.name })}
        onDragOver={(event) => dragOver(event, path)}
        onDrop={(event) => drop(event, path)}
        onClick={(event) => {
          event.stopPropagation();
          actions.toggle(path, expanded);
        }}
        onContextMenu={(event) => openContext(event, path)}
        style={indent(depth)}
        className={`flex h-7 w-full items-center gap-1.5 text-left text-[11px] text-[#DCDCDC] hover:bg-[#2D2D2D] ${focused ? "border-l-2 border-[#36A364] bg-[#303D36]" : ""} ${target ? "ring-1 ring-inset ring-[#5CD68D]" : ""}`}>
        <span className="w-3 shrink-0 text-[10px] text-[#AFAFAF]">{expanded ? "▾" : "▸"}</span>
        <Icon size={14} className="shrink-0 text-[#C5A96A]" />
        <span className="min-w-0 truncate font-semibold" title={path}>{node.name}</span>
        <span className="ml-auto mr-2 rounded-[2px] border border-[#454545] bg-[#303030] px-1 py-[1px] text-[9px] leading-none text-[#9E9E9E]">{node.totalItemCount}</span>
      </button>
  );
});

export default function ResourceExplorerTree<T extends ResourceItem>({
  storageKey: baseKey, resourceType, resourceLabel, createActionLabel = resourceLabel, items, folders,
  folderCounts, selectedName, selectedItem,
  renderItemIcon, renderItemMeta, renderDeleteDetails, renderDeleteIcon, onSelect, onOpenItem, onOpenCreateModal,
  onDuplicate, onRename, onDelete, onCreateFolder, onDeleteFolder, onLoadFolderContents, onMove, onFilterChange,
  onNotice, emptyMessage, loading, toolbar, listFooter, children,
  splitPanelWidth, splitPanelDefaultWidth = 260, splitPanelMinWidth = 180, splitPanelMaxWidth = 480,
  splitPanelReserveWidth = 0, splitPanelLabel = resourceLabel + " 탐색기 너비 조절",
  splitPanelCollapsed = false, onSplitPanelCollapsedChange,
  verticalSplitRatio, onVerticalSplitRatioChange,
  onSplitPanelWidthChange, onSplitPanelResizeEnd, ref
}: Props<T>) {
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const leftPanelRef = useRef<HTMLElement | null>(null);
  const verticalResizeRef = useRef<{ startY: number; startRatio: number; containerHeight: number } | null>(null);
  const verticalWindowMoveRef = useRef<((event: PointerEvent) => void) | null>(null);
  const verticalWindowUpRef = useRef<((event: PointerEvent) => void) | null>(null);
  const verticalWindowBlurRef = useRef<(() => void) | null>(null);
  const verticalPreviousBodyStyle = useRef<{ userSelect: string; cursor: string } | null>(null);
  const [verticalDragging, setVerticalDragging] = useState(false);
  const storageKey = projectSetting(baseKey);
  const [expandedFolders, setExpandedFolders] = useState(() => getSavedExpansion(storageKey));
  const [showAllFolders, setShowAllFolders] = useState(() => {
    try { return localStorage.getItem(storageKey + "-show-all") === "true"; } catch { return false; }
  });
  const [createdEmptyFolders, setCreatedEmptyFolders] = useState(new Set<string>());
  const [focusedFolderPath, setFocusedFolderPath] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [dropTargetFolder, setDropTargetFolder] = useState<string | null>(null);
  const dragRef = useRef<DragItem | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; item?: T; path?: string } | null>(null);
  const [modal, setModal] = useState<Modal<T> | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [deleteContents, setDeleteContents] = useState(false);
  const [folderContents, setFolderContents] = useState<FolderContents | null>(null);
  const [contentsError, setContentsError] = useState("");
  const current = items.find((item) => item.name === selectedName) ?? selectedItem;

  const finishVerticalResize = () => {
    verticalResizeRef.current = null;
    setVerticalDragging(false);
    if (verticalWindowMoveRef.current) {
      window.removeEventListener("pointermove", verticalWindowMoveRef.current);
      verticalWindowMoveRef.current = null;
    }
    if (verticalWindowUpRef.current) {
      window.removeEventListener("pointerup", verticalWindowUpRef.current);
      window.removeEventListener("pointercancel", verticalWindowUpRef.current);
      verticalWindowUpRef.current = null;
    }
    if (verticalWindowBlurRef.current) {
      window.removeEventListener("blur", verticalWindowBlurRef.current);
      verticalWindowBlurRef.current = null;
    }
    if (verticalPreviousBodyStyle.current) {
      document.body.style.userSelect = verticalPreviousBodyStyle.current.userSelect;
      document.body.style.cursor = verticalPreviousBodyStyle.current.cursor;
      verticalPreviousBodyStyle.current = null;
    }
  };

  const updateVerticalRatio = (clientY: number) => {
    const resize = verticalResizeRef.current;
    if (!resize) return;
    const availableHeight = Math.max(240, resize.containerHeight - 6);
    const topHeight = resize.startRatio * availableHeight + (clientY - resize.startY);
    const minTop = Math.min(120, availableHeight * 0.5);
    const maxTop = Math.max(availableHeight - 120, availableHeight * 0.5);
    const clampedTop = Math.min(maxTop, Math.max(minTop, topHeight));
    onVerticalSplitRatioChange?.(Math.min(0.95, Math.max(0.05, clampedTop / availableHeight)));
  };

  const handleVerticalPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || verticalSplitRatio == null) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const containerHeight = leftPanelRef.current?.clientHeight ?? 600;
    verticalResizeRef.current = {
      startY: event.clientY,
      startRatio: verticalSplitRatio,
      containerHeight
    };
    verticalPreviousBodyStyle.current = {
      userSelect: document.body.style.userSelect,
      cursor: document.body.style.cursor
    };
    document.body.style.userSelect = "none";
    document.body.style.cursor = "row-resize";
    setVerticalDragging(true);
    const handleWindowMove = (nativeEvent: PointerEvent) => updateVerticalRatio(nativeEvent.clientY);
    const handleWindowUp = () => finishVerticalResize();
    const handleWindowBlur = () => finishVerticalResize();
    verticalWindowMoveRef.current = handleWindowMove;
    verticalWindowUpRef.current = handleWindowUp;
    verticalWindowBlurRef.current = handleWindowBlur;
    window.addEventListener("pointermove", handleWindowMove);
    window.addEventListener("pointerup", handleWindowUp);
    window.addEventListener("pointercancel", handleWindowUp);
    window.addEventListener("blur", handleWindowBlur);
  };

  useTabEffect(() => () => {
    verticalResizeRef.current = null;
    if (verticalWindowMoveRef.current) {
      window.removeEventListener("pointermove", verticalWindowMoveRef.current);
      verticalWindowMoveRef.current = null;
    }
    if (verticalWindowUpRef.current) {
      window.removeEventListener("pointerup", verticalWindowUpRef.current);
      window.removeEventListener("pointercancel", verticalWindowUpRef.current);
      verticalWindowUpRef.current = null;
    }
    if (verticalWindowBlurRef.current) {
      window.removeEventListener("blur", verticalWindowBlurRef.current);
      verticalWindowBlurRef.current = null;
    }
    if (verticalPreviousBodyStyle.current) {
      document.body.style.userSelect = verticalPreviousBodyStyle.current.userSelect;
      document.body.style.cursor = verticalPreviousBodyStyle.current.cursor;
      verticalPreviousBodyStyle.current = null;
    }
  }, []);

  const { root, folderOptions } = useMemo(
    () => buildResourceFolderTree(items, folders, createdEmptyFolders, folderCounts, showAllFolders),
    [items, folders, createdEmptyFolders, folderCounts, showAllFolders]
  );
  const visibleFolders = useMemo(() => listFolders(root), [root]);
  const search = debouncedQuery.trim().toLocaleLowerCase();
  const filteredRoot = useMemo(() => search ? filterTree(root, search) : root, [root, search]);
  const displayRoot = filteredRoot;
  const isExpanded = (path: string) => expandedFolders === null || (Object.hasOwn(expandedFolders, path) && expandedFolders[path] === true);
  const effectiveExpansion = (state = expandedFolders) => state ?? Object.fromEntries([...visibleFolders.keys()].map((path) => [path, true]));
  const expandFolderPath = (path: string) => {
    if (!path) return;
    setExpandedFolders((state) => ({
      ...effectiveExpansion(state),
      ...Object.fromEntries([...folderBranches([path])].map((branch) => [branch, true]))
    }));
  };
  useImperativeHandle(ref, () => ({ expandFolderPath }));

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query), 200);
    return () => window.clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    onFilterChange?.(debouncedQuery, "");
  }, [debouncedQuery, onFilterChange]);
  useEffect(() => {
    if (focusedFolderPath && !visibleFolders.has(focusedFolderPath) && !loading) setFocusedFolderPath(null);
  }, [focusedFolderPath, visibleFolders, loading]);
  useEffect(() => {
    if (loading) return;
    const populated = folderBranches(folderCounts
      ? Object.keys(folderCounts).filter((path) => folderCounts[path] > 0)
      : items.map(itemFolder));
    setCreatedEmptyFolders((state) => {
      const next = new Set([...state].filter((path) => !populated.has(path)));
      return state.size === next.size ? state : next;
    });
  }, [items, folderCounts, loading]);
  useEffect(() => {
    try {
      if (expandedFolders) localStorage.setItem(storageKey, JSON.stringify(expandedFolders));
      localStorage.setItem(storageKey + "-show-all", String(showAllFolders));
    } catch {}
  }, [storageKey, expandedFolders, showAllFolders]);
  useTabEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    window.addEventListener("pointerdown", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("keydown", escape);
    };
  }, [contextMenu]);
  const hoverFolder = dropTargetFolder && !search && !isExpanded(dropTargetFolder) ? dropTargetFolder : null;
  useTabEffect(() => {
    if (!hoverFolder) return;
    const timer = window.setTimeout(() => setExpandedFolders((state) => ({ ...state, [hoverFolder]: true })), 600);
    return () => window.clearTimeout(timer);
  }, [hoverFolder]);

  function openContext(event: MouseEvent, path?: string, item?: T) {
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({
      x: Math.max(8, Math.min(event.clientX, window.innerWidth - 228)),
      y: Math.max(8, Math.min(event.clientY, window.innerHeight - 120)),
      item, path
    });
  }

  function openDuplicate(item: T) {
    const names = new Set(items.map((entry) => entry.name.toLowerCase()));
    let index = 1;
    let next = item.name + "_copy";
    while (names.has(next.toLowerCase())) next = item.name + "_copy" + ++index;
    setName(next);
    setModal({ kind: "duplicate", item });
  }

  function openRename(item: T) {
    setName(item.name);
    setModal({ kind: "rename", item });
  }

  function openFolderDelete(path: string) {
    setFolderContents(null);
    setContentsError("");
    setDeleteContents(false);
    const next = { kind: "deleteFolder", path } as const;
    setModal(next);
  }

  const deletingPath = modal?.kind === "deleteFolder" ? modal.path : null;
  useEffect(() => {
    if (!deletingPath) return;
    let cancelled = false;
    onLoadFolderContents(deletingPath).then((result) => {
      if (!cancelled) setFolderContents(result);
    }).catch((error) => {
      if (!cancelled) setContentsError(error.message);
    });
    return () => { cancelled = true; };
  }, [deletingPath, onLoadFolderContents]);

  function openFolderCreate(path: string) {
    setName("");
    setModal({ kind: "createFolder", path });
  }

  const duplicateError = modal?.kind === "duplicate" ? resourceNameError(name, items, resourceLabel) : "";
  const renameError = modal?.kind === "rename"
    ? (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)
      ? "영문자 또는 _로 시작하고 영문자, 숫자, _만 사용할 수 있습니다."
      : name !== modal.item.name && items.some((item) => item.name.toLowerCase() === name.toLowerCase())
        ? `이미 존재하는 ${resourceLabel} 이름입니다.`
        : "")
    : "";
  const invalid = modal?.kind === "duplicate" ? !name || Boolean(duplicateError)
    : modal?.kind === "rename" ? !name || Boolean(renameError)
    : modal?.kind === "createFolder" ? !name.trim()
    : modal?.kind === "deleteFolder" ? !folderContents : false;

  async function submitModal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!modal || busy || invalid) return;
    setBusy(true);
    try {
      if (!await beforeChange()) return;
      switch (modal.kind) {
        case "duplicate":
          if (onDuplicate) await onDuplicate(modal.item, name);
          expandFolderPath(itemFolder(modal.item));
          break;
        case "rename":
          if (onRename) await onRename(modal.item, name);
          expandFolderPath(itemFolder(modal.item));
          break;
        case "delete":
          await onDelete(modal.item);
          break;
        case "createFolder": {
          const { folderPath } = await onCreateFolder(name, modal.path);
          setCreatedEmptyFolders((state) => new Set(state).add(folderPath));
          expandFolderPath(folderPath);
          if (search && !contains(folderPath, search)) setQuery("");
          setFocusedFolderPath(folderPath);
          break;
        }
        case "deleteFolder":
          await onDeleteFolder(modal.path, deleteContents);
          setCreatedEmptyFolders((state) => new Set([...state].filter((path) => !inBranch(path, modal.path))));
          setFocusedFolderPath(parentFolder(modal.path) || null);
          break;
      }
      setModal(null);
    } catch (error) {
      onNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  function canDrop(item: DragItem | null, target: string): item is DragItem {
    if (!item?.sourcePath) return false;
    if (item.itemType === "folder") return !inBranch(target, item.sourcePath) && parentFolder(item.sourcePath) !== target;
    return item.itemType === resourceType && item.folderPath !== target;
  }

  function startDrag(event: DragEvent, item: DragItem) {
    event.stopPropagation();
    dragRef.current = item;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-gm-explorer-item", JSON.stringify(item));
  }

  function dragOver(event: DragEvent, target: string) {
    event.preventDefault();
    event.stopPropagation();
    const valid = canDrop(dragRef.current, target);
    event.dataTransfer.dropEffect = valid ? "move" : "none";
    setDropTargetFolder(valid ? target : null);
  }

  function resetDrag() {
    dragRef.current = null;
    setDropTargetFolder(null);
  }

  async function drop(event: DragEvent, target: string) {
    event.preventDefault();
    event.stopPropagation();
    const item = dragRef.current;
    resetDrag();
    if (!canDrop(item, target)) return;
    try {
      if (!await beforeChange()) return;
      const result = await onMove(item, target);
      if (!result.moved) return;
      const nextPaths = { ...effectiveExpansion() };
      if (item.itemType === "folder" && result.targetBase) {
        const remap = (path: string) => inBranch(path, item.sourcePath) ? result.targetBase + path.slice(item.sourcePath.length) : path;
        setCreatedEmptyFolders((state) => new Set([...state].map(remap)));
        for (const [path, expanded] of Object.entries(nextPaths)) {
          if (!inBranch(path, item.sourcePath)) continue;
          delete nextPaths[path];
          nextPaths[remap(path)] = expanded;
        }
      }
      for (const path of folderBranches([target])) nextPaths[path] = true;
      setExpandedFolders(nextPaths);
      setFocusedFolderPath(target || null);
      onNotice(target ? `"${item.name}"을(를) "${target}"로 이동했습니다.` : `"${item.name}"을(를) 루트로 이동했습니다.`);
    } catch (error) {
      onNotice(error instanceof Error ? error.message : String(error));
    }
  }

  const actions = useStableHandlers({
    startDrag, dragOver, drop, openContext,
    select: async (item: T, path: string) => {
      if (!await beforeChange()) return;
      onSelect(item);
      setFocusedFolderPath(path || null);
    },
    open: async (item: T) => { if (onOpenItem && await beforeChange()) onOpenItem(item); },
    toggle: (path: string, expanded: boolean) => {
      setFocusedFolderPath(path);
      if (!search) setExpandedFolders({ ...effectiveExpansion(), [path]: !expanded });
    }
  });

  function renderItem(item: T, depth: number) {
    return <MemoItemRow key={item.name} item={item} depth={depth} selected={selectedName === item.name}
      resourceType={resourceType} actions={actions} renderItemIcon={renderItemIcon} renderItemMeta={renderItemMeta}/>;
  }

  function renderFolder(node: FolderNode<T>, depth: number): ReactNode {
    const path = node.fullPath;
    const expanded = Boolean(search || isExpanded(path));
    return (
      <div key={path}>
        <FolderRow node={node} depth={depth} expanded={expanded} focused={focusedFolderPath === path}
          target={dropTargetFolder === path} actions={actions}/>
        {expanded && (
          <div className="relative">
            <div aria-hidden="true" className="pointer-events-none absolute bottom-0 top-0 border-l border-white/10" style={{ left: depth * 14 + 15 }} />
            {node.children.map((child) => renderFolder(child, depth + 1))}
            {node.items.map((item) => renderItem(item, depth + 1))}
          </div>
        )}
      </div>
    );
  }

  const treeRows = useMemo(() => displayRoot.fullPath ? renderFolder(displayRoot, 0) : <>
    {displayRoot.children.map(child => renderFolder(child, 0))}
    {displayRoot.items.map(item => renderItem(item, 0))}
  </>, [displayRoot, search, expandedFolders, focusedFolderPath, dropTargetFolder, selectedName,
    resourceType, renderItemIcon, renderItemMeta, actions]);
  const paths = useMemo(() => [...(displayRoot === root ? visibleFolders : listFolders(displayRoot)).keys()],
    [root, displayRoot, visibleFolders]);
  const anyExpanded = useMemo(() => paths.some(isExpanded), [paths, expandedFolders]);
  const openCreate = async (path: string) => { if (await beforeChange()) onOpenCreateModal(path, folderOptions); };
  const menuAction = (action: () => void) => () => { setContextMenu(null); action(); };
  const menuItem = contextMenu?.item;
  const menuPath = contextMenu?.path;
  const hasRows = displayRoot && (displayRoot.fullPath || displayRoot.children.length || displayRoot.items.length);
  const title = modal?.kind === "duplicate" ? resourceLabel + " 복제"
    : modal?.kind === "rename" ? resourceLabel + " 이름 변경"
    : modal?.kind === "delete" ? resourceLabel + " 삭제 확인"
    : modal?.kind === "deleteFolder" ? "폴더 삭제 확인" : "새 폴더";
  const danger = modal?.kind === "delete" || modal?.kind === "deleteFolder";
  const normalizedVerticalRatio = Math.min(0.95, Math.max(0.05, Number(verticalSplitRatio ?? 0.5)));

  return (
    <div className="flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden">
      <div className="gm-resource-toolbar">
        <input className="field h-8 min-w-[128px] max-w-[260px] flex-1" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={resourceLabel + " 이름 또는 폴더 검색"} aria-label={resourceLabel + " 검색"} />
        <button type="button" onClick={() => openCreate(focusedFolderPath || "")} className={actionClass} title={"+ " + createActionLabel}><Plus size={14} /> {createActionLabel}</button>
        <button type="button" onClick={() => openFolderCreate(focusedFolderPath || "")} className={actionClass}><Plus size={14} /> 폴더</button>
        <button type="button" disabled={!current || !onDuplicate} onClick={() => { if (current && onDuplicate) openDuplicate(current); }} className={actionClass}><Copy size={14} /> 복제</button>
        <button type="button" disabled={!current && !focusedFolderPath} className="h-8 shrink-0 rounded-[3px] border border-[#7A3C3C] bg-[#4A2929] px-2 text-[11px] font-bold text-[#FF9C9C] hover:bg-[#603030] disabled:opacity-50"
          onClick={() => {
            if (current && (!focusedFolderPath || itemFolder(current) === focusedFolderPath)) setModal({ kind: "delete", item: current });
            else if (focusedFolderPath) openFolderDelete(focusedFolderPath);
          }}><Trash2 size={14} className="mr-1 inline" /> 삭제</button>
        {!search && <button type="button" className={controlClass} onClick={() => setExpandedFolders({
          ...effectiveExpansion(), ...Object.fromEntries(paths.map((path) => [path, !anyExpanded]))
        })}>{anyExpanded ? "모두 접기" : "모두 펼치기"}</button>}
        <button type="button" aria-pressed={showAllFolders} onClick={() => setShowAllFolders(!showAllFolders)}
          className={controlClass + (showAllFolders ? " !border-[#36A364] !bg-[#303D36] !text-[#DCDCDC]" : "")}>
          {showAllFolders ? "빈 폴더 숨김" : "모든 폴더 보기"}
        </button>
        {splitPanelWidth != null && onSplitPanelCollapsedChange && (
          <button
            type="button"
            title={splitPanelCollapsed ? "룸/레이어 패널 펼치기" : "룸/레이어 패널 접기"}
            onClick={() => onSplitPanelCollapsedChange(!splitPanelCollapsed)}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-[3px] border border-[#454545] bg-[#303030] text-[#BEBEBE] hover:bg-[#3A3A3A]"
          >
            {splitPanelCollapsed ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
          </button>
        )}
        {toolbar}
      </div>

      <div ref={splitContainerRef} className="flex h-full w-full min-h-0 min-w-0 flex-1 overflow-hidden">
        {splitPanelCollapsed ? (
          <aside className="flex w-9 shrink-0 flex-col items-center border-r border-[#141414] bg-[#292929] py-2">
            <button
              type="button"
              title="룸/레이어 패널 펼치기"
              onClick={() => onSplitPanelCollapsedChange?.(false)}
              className="grid h-7 w-7 place-items-center rounded text-[#AFAFAF] hover:bg-[#3A3A3A]"
            >
              <ChevronRight size={14} />
            </button>
          </aside>
        ) : (
        <section aria-label={resourceLabel + " 탐색기"}
          ref={leftPanelRef}
          className={`min-w-0 ${verticalSplitRatio != null && onVerticalSplitRatioChange ? "flex flex-col overflow-hidden" : "overflow-y-auto pr-2"} ${splitPanelWidth == null ? "flex-1" : "shrink-0"} ${dropTargetFolder === "" ? "ring-1 ring-inset ring-[#5CD68D] bg-[#26352D]" : ""}`}
          style={splitPanelWidth == null ? undefined : { width: splitPanelWidth, flex: `0 0 ${splitPanelWidth}px`, flexBasis: splitPanelWidth, minWidth: splitPanelMinWidth }}
          onClick={() => setFocusedFolderPath(null)}
          onContextMenu={(event) => openContext(event)}
          onDragOver={(event) => dragOver(event, "")}
          onDragLeave={(event) => {
            if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
            const bounds = event.currentTarget.getBoundingClientRect();
            if (!event.relatedTarget && event.clientX >= bounds.left && event.clientX < bounds.right
              && event.clientY >= bounds.top && event.clientY < bounds.bottom) return;
            setDropTargetFolder(null);
          }}
          onDrop={(event) => drop(event, "")}
          onDragEnd={resetDrag}>
          {verticalSplitRatio != null && onVerticalSplitRatioChange ? (
            <>
              <div
                className="min-h-[120px] overflow-y-auto pr-2"
                style={{ flex: `${normalizedVerticalRatio} 1 0` }}
              >
                {!loading && (!hasRows || (emptyMessage && !items.length && !search)) && (
                  <div className="grid min-h-24 place-items-center px-4 text-center text-xs text-[#9E9E9E]">
                    {search ? "검색 결과가 없습니다." : emptyMessage || resourceLabel + " 목록이 비어 있습니다."}
                  </div>
                )}
                {hasRows && (
                  <div className="min-h-[120px] min-w-0 py-1">
                    {treeRows}
                  </div>
                )}
              </div>
              <div
                role="separator"
                aria-label="룸 목록과 레이어 목록 높이 조절"
                aria-orientation="horizontal"
                tabIndex={0}
                className={`group relative z-10 h-[6px] shrink-0 cursor-row-resize touch-none ${verticalDragging ? "bg-[#36A364]/35" : "bg-transparent"}`}
                onPointerDown={handleVerticalPointerDown}
                onPointerUp={(event) => {
                  event.currentTarget.releasePointerCapture?.(event.pointerId);
                  finishVerticalResize();
                }}
                onPointerCancel={finishVerticalResize}
                onLostPointerCapture={finishVerticalResize}
                onDoubleClick={() => onVerticalSplitRatioChange?.(0.5)}
              >
                <div className={`absolute inset-x-0 top-1/2 h-px -translate-y-1/2 transition-colors ${verticalDragging ? "bg-[#36A364]" : "bg-[#454545] group-hover:bg-[#36A364]"}`} />
              </div>
              <div
                className="min-h-[120px] overflow-y-auto"
                style={{ flex: `${1 - normalizedVerticalRatio} 1 0` }}
              >
                {listFooter}
              </div>
            </>
          ) : (
            <>
              {!loading && (!hasRows || (emptyMessage && !items.length && !search)) && (
                <div className="grid min-h-24 place-items-center px-4 text-center text-xs text-[#9E9E9E]">
                  {search ? "검색 결과가 없습니다." : emptyMessage || resourceLabel + " 목록이 비어 있습니다."}
                </div>
              )}
              {hasRows && (
                <div className="min-h-[240px] min-w-0 py-1">
                  {treeRows}
                </div>
              )}
              {listFooter}
            </>
          )}
        </section>
        )}
        {!splitPanelCollapsed && splitPanelWidth != null && onSplitPanelWidthChange && (
          <PanelResizeHandle
            width={splitPanelWidth}
            defaultWidth={splitPanelDefaultWidth}
            minWidth={splitPanelMinWidth}
            maxWidth={() => {
              const containerWidth = splitContainerRef.current?.clientWidth ?? 0;
              const available = containerWidth - 400 - splitPanelReserveWidth - 12;
              return Math.min(splitPanelMaxWidth, Math.max(splitPanelMinWidth, available));
            }}
            direction="left"
            label={splitPanelLabel}
            onWidthChange={onSplitPanelWidthChange}
            onResizeEnd={onSplitPanelResizeEnd}
          />
        )}
        {children}
      </div>

      {contextMenu && (
        <div className="fixed z-[10020] w-[220px] overflow-hidden rounded-[4px] border border-[#4A4A4A] bg-[#292929] py-1 shadow-2xl"
          style={{ left: contextMenu.x, top: contextMenu.y }} onPointerDown={(event) => event.stopPropagation()}>
          {menuItem && onDuplicate && <button type="button" className={menuClass} onClick={menuAction(() => openDuplicate(menuItem))}><Copy size={14} /> 복제</button>}
          {menuItem && onRename && <button type="button" className={menuClass} onClick={menuAction(() => openRename(menuItem))}> 이름 변경</button>}
          <button type="button" className={menuClass} onClick={menuAction(() => openCreate(contextMenu.path ?? ""))}><Plus size={14} /> {contextMenu.path !== undefined ? "이 폴더에" : "루트에"} 새 {resourceLabel}</button>
          {!contextMenu.item && <button type="button" className={menuClass} onClick={menuAction(() => openFolderCreate(contextMenu.path ?? ""))}><Plus size={14} /> {contextMenu.path ? "하위 폴더 만들기" : "루트에 새 폴더"}</button>}
          {(contextMenu.item || contextMenu.path) && <>
            <div className="my-1 border-t border-[#454545]" />
            <button type="button" className={menuClass + " font-bold !text-[#FF8F8F] hover:!bg-[#553232]"}
              onClick={menuAction(() => {
                if (menuItem) setModal({ kind: "delete", item: menuItem });
                else if (menuPath) openFolderDelete(menuPath);
              })}>
              <Trash2 size={14} /> {contextMenu.item ? "삭제" : "폴더 삭제"}
            </button>
          </>}
        </div>
      )}

      {modal && (
        <ResourceExplorerDialog key={modal.kind} title={title} action={danger ? "삭제" : modal.kind === "duplicate" ? "복제" : modal.kind === "rename" ? "이름 변경" : "생성"}
          busy={busy} disabled={invalid} danger={danger} onClose={() => setModal(null)} onSubmit={submitModal}>
          {modal.kind === "duplicate" || modal.kind === "rename" || modal.kind === "createFolder" ? <>
            <div className="mb-3 text-[11px] text-[#AFAFAF]">
              {modal.kind === "duplicate" || modal.kind === "rename" ? <>원본 <strong className="text-[#DCDCDC]">{modal.item.name}</strong></> : <>생성 위치 <strong className="text-[#DCDCDC]">{modal.path || "(루트)"}</strong></>}
            </div>
            <label className="block">
              <span className="field-label mb-1.5">{modal.kind === "duplicate" ? "새 " + resourceLabel + " 이름" : modal.kind === "rename" ? "새 이름" : "폴더 이름"}</span>
              <input data-explorer-focus className="field h-9" value={name} onChange={(event) => setName(event.target.value)} placeholder={modal.kind === "createFolder" ? "Characters" : undefined} />
              {duplicateError && <div className="mt-1 text-[10px] text-[#FF9C9C]">{duplicateError}</div>}
              {renameError && <div className="mt-1 text-[10px] text-[#FF9C9C]">{renameError}</div>}
            </label>
          </> : modal.kind === "deleteFolder" ? <>
            <div className="rounded-[4px] border border-[#454545] bg-[#222222] p-3 text-[13px] font-bold text-[#EFEFEF]">{modal.path}</div>
            {folderContents ? <>
              <div className="mt-3 text-[11px] text-[#CFCFCF]">하위 폴더 {folderContents.subFolderCount}개, {resourceLabel} {folderContents.resourceCount}개, 기타 리소스 {folderContents.otherResourceCount}개</div>
              {folderContents.resourceCount > 0 && <label className="mt-4 flex items-center gap-2 text-[11px] text-[#DCDCDC]">
                <input type="checkbox" checked={deleteContents} onChange={(event) => setDeleteContents(event.target.checked)} /> 하위 {resourceLabel}도 함께 삭제
              </label>}
              {(folderContents.otherResourceCount > 0 || (folderContents.resourceCount > 0 && !deleteContents)) && (
                <p className="mt-3 rounded-[3px] border border-[#8A5A36] bg-[#4A3426] px-3 py-2 text-[11px] leading-5 text-[#FFD0A0]">
                  {folderContents.otherResourceCount + (deleteContents ? 0 : folderContents.resourceCount)}개 리소스는 상위 폴더로 이동합니다. 최상위 폴더를 삭제하면 루트로 이동합니다.
                </p>
              )}
            </> : <div role="status" className="mt-3 flex items-center gap-2 text-[11px] text-[#AFAFAF]">
              {!contentsError && <Loader2 size={12} className="animate-spin" />} {contentsError || "폴더 내용 확인 중..."}
            </div>}
          </> : <>
            <div className="flex items-center gap-3 rounded-[4px] border border-[#454545] bg-[#222222] p-3">
              {(renderDeleteIcon ?? renderItemIcon)(modal.item)}
              <div className="min-w-0">
                <div className="truncate text-[13px] font-bold text-[#EFEFEF]">{modal.item.name}</div>
                <div className="mt-1 truncate text-[10px] text-[#AFAFAF]">{itemFolder(modal.item) || "(루트)"}</div>
              </div>
            </div>
            <p className="mt-4 text-[11px] leading-5 text-[#CFCFCF]">
              이 {resourceLabel}는 프로젝트(.yyp)와 디스크에서 제거됩니다. 삭제 전에 .gm_cache/backup/에 자동 백업됩니다.
            </p>
            {renderDeleteDetails?.(modal.item)}
          </>}
        </ResourceExplorerDialog>
      )}
    </div>
  );
}
