import type { ResourceRef } from "../editor-shell/types";
import { GmaOpenContext } from "../editor-shell/GmaOpenContext";
import ResourceShortcuts, { FavoriteAction, useExplorerEditors } from "./ResourceShortcuts";
import { gmaTabs, registry } from "../editor-shell/registry";
import { projectSetting } from "../utils/workspace";
import { beforeChange } from "../utils/useAutoSaveResource";
import { useTabEffect } from "../utils/tabActivity";
import { useStableHandlers } from "../utils/useStableHandlers";
import { memo, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { DragEvent, FormEvent, MouseEvent, PointerEvent as ReactPointerEvent, ReactNode, Ref } from "react";
import { AlertTriangle, ArrowUpDown, ChevronLeft, ChevronRight, Copy, Folder, FolderOpen, Loader2, PanelsTopLeft, Plus, Trash2, X } from "lucide-react";
import PanelResizeHandle from "./PanelResizeHandle";
import { loadExplorerOrder, saveExplorerOrder } from "./resourceExplorerApi";

type SortMode = "alpha" | "custom";
type OrderMaps = { folders: Record<string, number>; resources: Record<string, number> };
type DropPosition = "before" | "inside" | "after";
type DropIndicator = { kind: "item"; targetName: string; folderPath: string; position: "before" | "after" }
  | { kind: "folder"; targetPath: string; position: DropPosition }
  | null;

const RESOURCE_ORDER_DIR: Record<string, string> = gmaTabs;

function resourceYyPath(resourceType: string, name: string) {
  const dir = RESOURCE_ORDER_DIR[resourceType];
  return dir ? `${dir}/${name}/${name}.yy`.toLowerCase() : "";
}

type ResourceItem = { name: string; folderPath?: string; folder?: string };
type ProjectFolder = string | { folderPath: string };
type FolderNode<T> = { name: string; fullPath: string; children: FolderNode<T>[]; items: T[]; totalItemCount: number };
type DragItem = { itemType: string; sourcePath: string; name: string; folderPath?: string; batchItems?: DragItem[] };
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
  folderCounts?: Record<string, number> | null, showAllFolders = false,
  sortMode: SortMode = "alpha", orderMaps?: OrderMaps | null, resourceType = ""
) {
  const compareItems = (a: T, b: T) => {
    if (sortMode === "custom" && orderMaps) {
      const oa = orderMaps.resources[resourceYyPath(resourceType, a.name)];
      const ob = orderMaps.resources[resourceYyPath(resourceType, b.name)];
      const hasA = Number.isFinite(oa);
      const hasB = Number.isFinite(ob);
      if (hasA && hasB && oa !== ob) return oa - ob;
      if (hasA !== hasB) return hasA ? -1 : 1;
    }
    return naturalCompare(a.name, b.name);
  };
  const compareFolders = (a: FolderNode<T>, b: FolderNode<T>) => {
    if (sortMode === "custom" && orderMaps) {
      const oa = orderMaps.folders[a.fullPath];
      const ob = orderMaps.folders[b.fullPath];
      const hasA = Number.isFinite(oa);
      const hasB = Number.isFinite(ob);
      if (hasA && hasB && oa !== ob) return oa - ob;
      if (hasA !== hasB) return hasA ? -1 : 1;
    }
    return naturalCompare(a.name, b.name);
  };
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
    node.items.sort(compareItems);
    node.children.sort(compareFolders);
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

const actionClass = "secondary-button inline-flex !h-8 !min-h-8 shrink-0 items-center gap-1 !px-2 !py-0 !text-[10px] !font-medium disabled:opacity-50";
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
  primarySelected: boolean;
  dropLine: "before" | "after" | null;
  actions: {
    startDrag: (event: DragEvent, item: DragItem) => void;
    dragOverItem: (event: DragEvent, item: T, path: string) => void;
    dropOnItem: (event: DragEvent, item: T, path: string) => void;
    openContext: (event: MouseEvent, path: string, item: T) => void;
    select: (event: MouseEvent, item: T, path: string) => void;
    open: (item: T) => void;
  };
};

function ItemRow<T extends ResourceItem>({ item, depth, selected, primarySelected, dropLine, resourceType, renderItemIcon, renderItemMeta, actions }: ItemRowProps<T>) {
  const { startDrag, dragOverItem, dropOnItem, openContext } = actions;
  const path = itemFolder(item);
  const borderHint = dropLine === "before"
    ? "border-t-2 border-t-[#5CD68D]"
    : dropLine === "after"
      ? "border-b-2 border-b-[#5CD68D]"
      : "";
  return (
    <button type="button" draggable data-drop-folder={path}
      onDragStart={(event) => startDrag(event, { itemType: resourceType, sourcePath: item.name, name: item.name, folderPath: path })}
      onDragOver={(event) => dragOverItem(event, item, path)}
      onDrop={(event) => dropOnItem(event, item, path)}
      onClick={(event) => { event.stopPropagation(); actions.select(event, item, path); }}
      onDoubleClick={() => actions.open(item)}
      onContextMenu={(event) => openContext(event, path, item)}
      aria-selected={selected}
      className={`group flex h-8 w-full items-center gap-2 border-l-2 text-left ${borderHint} ${
        primarySelected ? "border-l-[#36A364] bg-[#303D36]"
          : selected ? "border-l-[#5CD68D]/70 bg-[#2A3A31]"
            : "border-l-transparent hover:bg-[#2D2D2D]"
      }`}
      style={indent(depth)} title={`${item.name} · ${path || "(루트)"}`}>
      {renderItemIcon(item)}
      <span className="min-w-0 flex-1 truncate text-[11px] text-[#DCDCDC]" title={item.name}>{item.name}</span>
      {renderItemMeta?.(item)}
    </button>
  );
}

const MemoItemRow = memo(ItemRow) as typeof ItemRow;

const FolderRow = memo(function FolderRow({ node, depth, expanded, focused, target, dropLine, actions }: {
  node: FolderNode<unknown>;
  depth: number;
  expanded: boolean;
  focused: boolean;
  target: boolean;
  dropLine: "before" | "after" | null;
  actions: Pick<ItemRowProps<ResourceItem>["actions"], "startDrag"> & {
    dragOverFolder: (event: DragEvent, path: string) => void;
    dropOnFolder: (event: DragEvent, path: string) => void;
    toggle: (path: string, expanded: boolean) => void;
    openContext: (event: MouseEvent, path: string) => void;
  };
}) {
  const path = node.fullPath;
  const { startDrag, dragOverFolder, dropOnFolder, openContext } = actions;
  const Icon = expanded ? FolderOpen : Folder;
  const borderHint = dropLine === "before"
    ? "border-t-2 border-t-[#5CD68D]"
    : dropLine === "after"
      ? "border-b-2 border-b-[#5CD68D]"
      : "";
  return (
      <button type="button" draggable aria-expanded={expanded} data-drop-folder={path}
        onDragStart={(event) => startDrag(event, { itemType: "folder", sourcePath: path, name: node.name })}
        onDragOver={(event) => dragOverFolder(event, path)}
        onDrop={(event) => dropOnFolder(event, path)}
        onClick={(event) => {
          event.stopPropagation();
          actions.toggle(path, expanded);
        }}
        onContextMenu={(event) => openContext(event, path)}
        style={indent(depth)}
        className={`flex h-7 w-full items-center gap-1.5 text-left text-[11px] text-[#DCDCDC] hover:bg-[#2D2D2D] ${borderHint} ${focused ? "border-l-2 border-l-[#36A364] bg-[#303D36]" : ""} ${target ? "ring-1 ring-inset ring-[#5CD68D]" : ""}`}>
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
  const treeScrollRef = useRef<HTMLDivElement | null>(null);
  const autoScrollRafRef = useRef<number>(0);
  const dragClientYRef = useRef<number | null>(null);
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
  const [sortMode, setSortMode] = useState<SortMode>(() => {
    try { return localStorage.getItem(storageKey + "-sort-mode") === "custom" ? "custom" : "alpha"; } catch { return "alpha"; }
  });
  const [orderMaps, setOrderMaps] = useState<OrderMaps | null>(null);
  const [selectedNames, setSelectedNames] = useState<string[]>(() => selectedName ? [selectedName] : []);
  const anchorNameRef = useRef<string | null>(selectedName ?? null);
  const [dropIndicator, setDropIndicator] = useState<DropIndicator>(null);
  const canCustomSort = Boolean(RESOURCE_ORDER_DIR[resourceType]);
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
    () => buildResourceFolderTree(items, folders, createdEmptyFolders, folderCounts, showAllFolders, sortMode, orderMaps, resourceType),
    [items, folders, createdEmptyFolders, folderCounts, showAllFolders, sortMode, orderMaps, resourceType]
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

  const open = useContext(GmaOpenContext);
  const handled = useRef<ResourceRef | null>(null);
  const filtered = useRef<ResourceRef | null>(null);
  useTabEffect(() => {
    const target = open?.request;
    if (!target || target.type !== resourceType || loading) return;
    if (target.name === selectedName) {
      open.complete(target);
      return;
    }
    if (handled.current === target) return;
    const item = items.find(candidate => candidate.name === target.name);
    if (!item) {
      // The sprite explorer uses server-side pagination.
      if (onFilterChange && filtered.current !== target) {
        filtered.current = target;
        setQuery(target.name);
      }
      return;
    }
    handled.current = target;
    if (!onFilterChange) setQuery("");
    expandFolderPath(itemFolder(item));
    setSelectedNames([item.name]);
    anchorNameRef.current = item.name;
    onSelect(item);
  }, [open, resourceType, loading, items, selectedName, onSelect, onFilterChange]);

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
      localStorage.setItem(storageKey + "-sort-mode", sortMode);
    } catch {}
  }, [storageKey, expandedFolders, showAllFolders, sortMode]);
  useEffect(() => {
    if (!selectedName) {
      setSelectedNames((current) => current.length ? [] : current);
      return;
    }
    setSelectedNames((current) => current.includes(selectedName) ? current : [selectedName]);
    if (!anchorNameRef.current) anchorNameRef.current = selectedName;
  }, [selectedName]);
  useEffect(() => {
    const valid = new Set(items.map((item) => item.name));
    setSelectedNames((current) => {
      const next = current.filter((name) => valid.has(name));
      return next.length === current.length ? current : next;
    });
  }, [items]);
  useEffect(() => {
    if (sortMode !== "custom" || !canCustomSort) return;
    const controller = new AbortController();
    loadExplorerOrder(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted && data?.ok) {
          setOrderMaps({
            folders: data.folders || {},
            resources: data.resources || {}
          });
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          onNotice(error instanceof Error ? error.message : "정렬 순서를 불러오지 못했습니다.");
        }
      });
    return () => controller.abort();
  }, [sortMode, canCustomSort, items, folders]);
  useEffect(() => () => {
    if (autoScrollRafRef.current) cancelAnimationFrame(autoScrollRafRef.current);
    autoScrollRafRef.current = 0;
  }, []);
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
      y: Math.max(8, Math.min(event.clientY, window.innerHeight - (item ? 268 : 160))),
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

  const flatVisibleItems = useMemo(() => {
    const out: T[] = [];
    const walk = (node: FolderNode<T>) => {
      const expanded = !node.fullPath || Boolean(search || isExpanded(node.fullPath));
      if (!expanded) return;
      for (const child of node.children) walk(child);
      for (const item of node.items) out.push(item);
    };
    walk(displayRoot);
    return out;
  }, [displayRoot, search, expandedFolders]);

  const activeScrollEl = () => treeScrollRef.current ?? leftPanelRef.current;

  function stopAutoScroll() {
    dragClientYRef.current = null;
    if (autoScrollRafRef.current) {
      cancelAnimationFrame(autoScrollRafRef.current);
      autoScrollRafRef.current = 0;
    }
  }

  function updateAutoScroll(clientY: number) {
    dragClientYRef.current = clientY;
    if (autoScrollRafRef.current) return;
    const step = () => {
      const el = activeScrollEl();
      const y = dragClientYRef.current;
      if (!el || y === null || !dragRef.current) {
        autoScrollRafRef.current = 0;
        return;
      }
      const rect = el.getBoundingClientRect();
      const threshold = 42;
      let delta = 0;
      if (y < rect.top + threshold && y >= rect.top - 24) {
        const ratio = Math.min(1, Math.max(0, (rect.top + threshold - y) / threshold));
        delta = -Math.max(2, Math.round(ratio * 14));
      } else if (y > rect.bottom - threshold && y <= rect.bottom + 24) {
        const ratio = Math.min(1, Math.max(0, (y - (rect.bottom - threshold)) / threshold));
        delta = Math.max(2, Math.round(ratio * 14));
      }
      if (delta !== 0) {
        el.scrollTop += delta;
      }
      autoScrollRafRef.current = requestAnimationFrame(step);
    };
    autoScrollRafRef.current = requestAnimationFrame(step);
  }

  function findFolderNode(node: FolderNode<T>, path: string): FolderNode<T> | null {
    if (node.fullPath === path) return node;
    for (const child of node.children) {
      const found = findFolderNode(child, path);
      if (found) return found;
    }
    return null;
  }

  function canDrop(item: DragItem | null, target: string): item is DragItem {
    if (!item?.sourcePath) return false;
    if (item.itemType === "folder") return !inBranch(target, item.sourcePath) && parentFolder(item.sourcePath) !== target;
    if (item.batchItems?.length) return item.itemType === resourceType && item.batchItems.some((entry) => entry.folderPath !== target);
    return item.itemType === resourceType && item.folderPath !== target;
  }

  function startDrag(event: DragEvent, item: DragItem) {
    event.stopPropagation();
    let payload: DragItem = item;
    if (item.itemType !== "folder" && selectedNames.length > 1 && selectedNames.includes(item.name)) {
      const batchItems = selectedNames
        .map((selName) => items.find((entry) => entry.name === selName))
        .filter((entry): entry is T => Boolean(entry))
        .map((entry) => ({
          itemType: resourceType,
          sourcePath: entry.name,
          name: entry.name,
          folderPath: itemFolder(entry)
        }));
      if (batchItems.length > 1) payload = { ...item, batchItems };
    }
    dragRef.current = payload;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-gm-explorer-item", JSON.stringify(payload));
  }

  function resetDrag() {
    stopAutoScroll();
    dragRef.current = null;
    setDropTargetFolder(null);
    setDropIndicator(null);
  }

  function dragOver(event: DragEvent, target: string) {
    event.preventDefault();
    event.stopPropagation();
    updateAutoScroll(event.clientY);
    const valid = canDrop(dragRef.current, target);
    event.dataTransfer.dropEffect = valid ? "move" : "none";
    setDropIndicator(null);
    setDropTargetFolder(valid ? target : null);
  }

  function dragOverItem(event: DragEvent, targetItem: T, targetFolder: string) {
    event.preventDefault();
    event.stopPropagation();
    updateAutoScroll(event.clientY);
    const drag = dragRef.current;
    if (!drag || drag.itemType === "folder" || drag.itemType !== resourceType) {
      dragOver(event, targetFolder);
      return;
    }
    if (sortMode === "custom" && canCustomSort && !search) {
      const rect = event.currentTarget.getBoundingClientRect();
      const position: "before" | "after" = event.clientY < rect.top + rect.height / 2 ? "before" : "after";
      event.dataTransfer.dropEffect = "move";
      setDropTargetFolder(null);
      setDropIndicator({ kind: "item", targetName: targetItem.name, folderPath: targetFolder, position });
      return;
    }
    dragOver(event, targetFolder);
  }

  function dragOverFolder(event: DragEvent, targetPath: string) {
    event.preventDefault();
    event.stopPropagation();
    updateAutoScroll(event.clientY);
    const drag = dragRef.current;
    if (!drag) {
      event.dataTransfer.dropEffect = "none";
      return;
    }
    if (sortMode === "custom" && canCustomSort && !search && drag.itemType === "folder" && drag.sourcePath !== targetPath && !inBranch(targetPath, drag.sourcePath)) {
      const rect = event.currentTarget.getBoundingClientRect();
      const relY = (event.clientY - rect.top) / Math.max(1, rect.height);
      if (relY < 0.25 || relY > 0.75) {
        event.dataTransfer.dropEffect = "move";
        setDropTargetFolder(null);
        setDropIndicator({ kind: "folder", targetPath, position: relY < 0.25 ? "before" : "after" });
        return;
      }
    }
    dragOver(event, targetPath);
  }

  async function persistItemOrder(folderPath: string, movingNames: string[], targetName: string, position: "before" | "after") {
    const node = findFolderNode(root, folderPath);
    const existingNames = node ? node.items.map((item) => item.name) : [];
    const movingSet = new Set(movingNames);
    const remaining = existingNames.filter((n) => !movingSet.has(n));
    const orderedMoving = movingNames;
    const targetIdx = remaining.indexOf(targetName);
    let nextNames: string[];
    if (targetIdx < 0) {
      nextNames = [...remaining, ...orderedMoving];
    } else {
      const insertAt = position === "before" ? targetIdx : targetIdx + 1;
      nextNames = [...remaining.slice(0, insertAt), ...orderedMoving, ...remaining.slice(insertAt)];
    }
    const previous = orderMaps;
    const nextResources = { ...(orderMaps?.resources || {}) };
    const resourceOrders = nextNames.map((entryName, order) => {
      nextResources[resourceYyPath(resourceType, entryName)] = order;
      return { name: entryName, order };
    });
    setOrderMaps({ folders: orderMaps?.folders || {}, resources: nextResources });
    try {
      await saveExplorerOrder({ resourceType, resourceOrders });
    } catch (error) {
      setOrderMaps(previous);
      throw error;
    }
  }

  async function persistFolderOrder(movingPath: string, targetPath: string, position: "before" | "after") {
    const targetParent = parentFolder(targetPath);
    const parentNode = findFolderNode(root, targetParent);
    if (!parentNode) return;
    const siblings = parentNode.children.map((c) => c.fullPath).filter((p) => p !== movingPath);
    const targetIdx = siblings.indexOf(targetPath);
    if (targetIdx < 0) return;
    const insertAt = position === "before" ? targetIdx : targetIdx + 1;
    const nextPaths = [...siblings.slice(0, insertAt), movingPath, ...siblings.slice(insertAt)];
    const previous = orderMaps;
    const nextFolders = { ...(orderMaps?.folders || {}) };
    const folderOrders = nextPaths.map((folderPath, order) => {
      nextFolders[folderPath] = order;
      return { folderPath, order };
    });
    setOrderMaps({ folders: nextFolders, resources: orderMaps?.resources || {} });
    try {
      await saveExplorerOrder({ folderOrders });
    } catch (error) {
      setOrderMaps(previous);
      throw error;
    }
  }

  async function drop(event: DragEvent, target: string) {
    event.preventDefault();
    event.stopPropagation();
    const item = dragRef.current;
    resetDrag();
    if (!canDrop(item, target)) return;
    try {
      if (!await beforeChange()) return;
      if (item.itemType !== "folder" && item.batchItems && item.batchItems.length > 1) {
        const candidates = item.batchItems.filter((entry) => entry.folderPath !== target);
        if (!candidates.length) return;
        let movedCount = 0;
        for (const entry of candidates) {
          const result = await onMove(entry, target);
          if (result.moved) movedCount += 1;
        }
        if (movedCount > 0) {
          const nextPaths = { ...effectiveExpansion() };
          for (const path of folderBranches([target])) nextPaths[path] = true;
          setExpandedFolders(nextPaths);
          setFocusedFolderPath(target || null);
          onNotice(target ? `${movedCount}개 리소스를 "${target}"로 이동했습니다.` : `${movedCount}개 리소스를 루트로 이동했습니다.`);
        }
        return;
      }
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

  async function dropOnItem(event: DragEvent, targetItem: T, targetFolder: string) {
    event.preventDefault();
    event.stopPropagation();
    const drag = dragRef.current;
    const indicator = dropIndicator;
    resetDrag();
    if (!drag || drag.itemType === "folder" || drag.itemType !== resourceType) {
      if (drag && canDrop(drag, targetFolder)) {
        dragRef.current = drag;
        await drop(event, targetFolder);
      }
      return;
    }
    if (indicator?.kind === "item" && sortMode === "custom" && canCustomSort && !search) {
      const movingItems = drag.batchItems?.length ? drag.batchItems : [drag];
      const movingNames = movingItems.map((m) => m.name);
      if (movingNames.length === 1 && movingNames[0] === targetItem.name) return;
      try {
        if (!await beforeChange()) return;
        const needMove = movingItems.filter((m) => m.folderPath !== targetFolder);
        for (const m of needMove) {
          await onMove(m, targetFolder);
        }
        await persistItemOrder(targetFolder, movingNames, targetItem.name, indicator.position);
        const nextPaths = { ...effectiveExpansion() };
        for (const path of folderBranches([targetFolder])) nextPaths[path] = true;
        setExpandedFolders(nextPaths);
        setFocusedFolderPath(targetFolder || null);
        onNotice(movingNames.length > 1 ? `${movingNames.length}개 리소스 순서를 변경했습니다.` : `"${movingNames[0]}" 순서를 변경했습니다.`);
      } catch (error) {
        onNotice(error instanceof Error ? error.message : String(error));
      }
      return;
    }
    if (canDrop(drag, targetFolder)) {
      dragRef.current = drag;
      await drop(event, targetFolder);
    }
  }

  async function dropOnFolder(event: DragEvent, targetPath: string) {
    event.preventDefault();
    event.stopPropagation();
    const drag = dragRef.current;
    const indicator = dropIndicator;
    resetDrag();
    if (!drag) return;
    if (indicator?.kind === "folder" && drag.itemType === "folder" && sortMode === "custom" && canCustomSort && !search) {
      const targetParent = parentFolder(targetPath);
      const sourceParent = parentFolder(drag.sourcePath);
      try {
        if (!await beforeChange()) return;
        let movingPath = drag.sourcePath;
        if (sourceParent !== targetParent) {
          const moved = await onMove(drag, targetParent);
          if (!moved.moved) return;
          if (moved.targetBase) movingPath = moved.targetBase;
        }
        await persistFolderOrder(movingPath, targetPath, indicator.position === "before" ? "before" : "after");
        onNotice(`"${drag.name}" 폴더 순서를 변경했습니다.`);
      } catch (error) {
        onNotice(error instanceof Error ? error.message : String(error));
      }
      return;
    }
    if (canDrop(drag, targetPath)) {
      dragRef.current = drag;
      await drop(event, targetPath);
    }
  }

  const actions = useStableHandlers({
    startDrag, dragOverItem, dropOnItem, dragOverFolder, dropOnFolder, openContext,
    select: async (event: MouseEvent, item: T, path: string) => {
      const isCtrl = event.ctrlKey || event.metaKey;
      const isShift = event.shiftKey;
      if (isShift) {
        const orderedNames = flatVisibleItems.map((entry) => entry.name);
        const anchor = anchorNameRef.current && orderedNames.includes(anchorNameRef.current)
          ? anchorNameRef.current
          : (selectedName && orderedNames.includes(selectedName) ? selectedName : item.name);
        const a = orderedNames.indexOf(anchor);
        const b = orderedNames.indexOf(item.name);
        if (a >= 0 && b >= 0) {
          const [start, end] = a <= b ? [a, b] : [b, a];
          setSelectedNames(orderedNames.slice(start, end + 1));
          setFocusedFolderPath(path || null);
          return;
        }
      }
      if (isCtrl) {
        setSelectedNames((current) => {
          const base = current.length ? current : (selectedName ? [selectedName] : []);
          const next = base.includes(item.name) ? base.filter((n) => n !== item.name) : [...base, item.name];
          return next;
        });
        anchorNameRef.current = item.name;
        setFocusedFolderPath(path || null);
        return;
      }
      if (!await beforeChange()) return;
      anchorNameRef.current = item.name;
      setSelectedNames([item.name]);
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
    const isMultiSelected = selectedNames.includes(item.name);
    const dropLine = dropIndicator?.kind === "item" && dropIndicator.targetName === item.name ? dropIndicator.position : null;
    return <MemoItemRow key={item.name} item={item} depth={depth}
      selected={isMultiSelected || selectedName === item.name}
      primarySelected={selectedName === item.name}
      dropLine={dropLine}
      resourceType={resourceType} actions={actions} renderItemIcon={renderItemIcon} renderItemMeta={renderItemMeta}/>;
  }

  function renderFolder(node: FolderNode<T>, depth: number): ReactNode {
    const path = node.fullPath;
    const expanded = Boolean(search || isExpanded(path));
    const dropLine = dropIndicator?.kind === "folder" && dropIndicator.targetPath === path && (dropIndicator.position === "before" || dropIndicator.position === "after")
      ? dropIndicator.position
      : null;
    return (
      <div key={path}>
        <FolderRow node={node} depth={depth} expanded={expanded} focused={focusedFolderPath === path}
          target={dropTargetFolder === path} dropLine={dropLine} actions={actions}/>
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
  </>, [displayRoot, search, expandedFolders, focusedFolderPath, dropTargetFolder, dropIndicator, selectedName, selectedNames,
    resourceType, renderItemIcon, renderItemMeta, actions]);
  const paths = useMemo(() => [...(displayRoot === root ? visibleFolders : listFolders(displayRoot)).keys()],
    [root, displayRoot, visibleFolders]);
  const anyExpanded = useMemo(() => paths.some(isExpanded), [paths, expandedFolders]);
  const openCreate = async (path: string) => { if (await beforeChange()) onOpenCreateModal(path, folderOptions); };
  const menuAction = (action: () => void) => () => { setContextMenu(null); action(); };
  const menuItem = contextMenu?.item;
  const editors = useExplorerEditors();
  const target = menuItem && Object.hasOwn(registry, resourceType)
    ? { type: resourceType as ResourceRef["type"], name: menuItem.name } : null;
  const menuPath = contextMenu?.path;
  const hasRows = Boolean(displayRoot.fullPath || displayRoot.children.length || displayRoot.items.length);
  const title = modal?.kind === "duplicate" ? resourceLabel + " 복제"
    : modal?.kind === "rename" ? resourceLabel + " 이름 변경"
    : modal?.kind === "delete" ? resourceLabel + " 삭제 확인"
    : modal?.kind === "deleteFolder" ? "폴더 삭제 확인" : "새 폴더";
  const danger = modal?.kind === "delete" || modal?.kind === "deleteFolder";
  const normalizedVerticalRatio = Math.min(0.95, Math.max(0.05, Number(verticalSplitRatio ?? 0.5)));

  return (
    <div className="flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden">
      <div className="gm-resource-toolbar">
        <input className="field h-8 min-w-[128px] max-w-[260px] flex-1 !px-2 !py-0 !text-[10px]" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={resourceLabel + " 이름 또는 폴더 검색"} aria-label={resourceLabel + " 검색"} />
        <button type="button" onClick={() => openCreate(focusedFolderPath || "")} className={actionClass} title={"+ " + createActionLabel}><Plus size={12} /> {createActionLabel}</button>
        <button type="button" onClick={() => openFolderCreate(focusedFolderPath || "")} className={actionClass}><Plus size={12} /> 폴더</button>
        <button type="button" disabled={!current || !onDuplicate} onClick={() => { if (current && onDuplicate) openDuplicate(current); }} className={actionClass}><Copy size={12} /> 복제</button>
        <button type="button" disabled={!current && !focusedFolderPath} className="inline-flex h-8 shrink-0 items-center gap-1 rounded-[3px] border border-[#7A3C3C] bg-[#4A2929] px-2 text-[10px] font-medium text-[#FF9C9C] hover:bg-[#603030] disabled:opacity-50"
          onClick={() => {
            if (current && (!focusedFolderPath || itemFolder(current) === focusedFolderPath)) setModal({ kind: "delete", item: current });
            else if (focusedFolderPath) openFolderDelete(focusedFolderPath);
          }}><Trash2 size={12} /> 삭제</button>
        {!search && <button type="button" className={controlClass} onClick={() => setExpandedFolders({
          ...effectiveExpansion(), ...Object.fromEntries(paths.map((path) => [path, !anyExpanded]))
        })}>{anyExpanded ? "모두 접기" : "모두 펼치기"}</button>}
        <button type="button" aria-pressed={showAllFolders} onClick={() => setShowAllFolders(!showAllFolders)}
          className={controlClass + (showAllFolders ? " !border-[#36A364] !bg-[#303D36] !text-[#DCDCDC]" : "")}>
          {showAllFolders ? "빈 폴더 숨김" : "모든 폴더 보기"}
        </button>
        {canCustomSort && (
          <button type="button"
            aria-pressed={sortMode === "custom"}
            title={sortMode === "custom" ? "임의 순서 지정 중 (.resource_order 동기화 · 드래그로 순서 변경)" : "가나다순 정렬 중 (클릭 시 임의 순서 지정으로 전환)"}
            onClick={() => setSortMode((current) => current === "custom" ? "alpha" : "custom")}
            className={controlClass + (sortMode === "custom" ? " !border-[#36A364] !bg-[#303D36] !text-[#DCDCDC]" : "")}>
            <ArrowUpDown size={11} className="mr-1 inline" />{sortMode === "custom" ? "순서: 임의" : "순서: 가나다"}
          </button>
        )}
        {selectedNames.length > 1 && (
          <span className="shrink-0 rounded-[3px] border border-[#36A364] bg-[#263B30] px-1.5 py-1 text-[10px] text-[#98DDB3]">
            {selectedNames.length}개 선택
          </span>
        )}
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
          onClick={() => {
            setFocusedFolderPath(null);
            if (selectedNames.length > 1) setSelectedNames(selectedName ? [selectedName] : []);
          }}
          onContextMenu={(event) => openContext(event)}
          onDragOver={(event) => dragOver(event, "")}
          onDragLeave={(event) => {
            if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
            const bounds = event.currentTarget.getBoundingClientRect();
            if (!event.relatedTarget && event.clientX >= bounds.left && event.clientX < bounds.right
              && event.clientY >= bounds.top && event.clientY < bounds.bottom) return;
            stopAutoScroll();
            setDropTargetFolder(null);
            setDropIndicator(null);
          }}
          onDrop={(event) => drop(event, "")}
          onDragEnd={resetDrag}>
          {canCustomSort && <ResourceShortcuts/>}
          {verticalSplitRatio != null && onVerticalSplitRatioChange ? (
            <>
              <div
                ref={treeScrollRef}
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
          {target && editors && registry[target.type].presentation === "floating" &&
            <button type="button" className={menuClass} onClick={menuAction(async () => {
              if (await beforeChange()) editors.openResource(target);
            })}><PanelsTopLeft size={14}/> 플로팅 창으로 열기</button>}
          {target && <FavoriteAction target={target} className={menuClass} close={() => setContextMenu(null)}/>}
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
