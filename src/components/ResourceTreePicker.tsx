import { useTabEffect } from "../utils/tabActivity";
import { FloatingEditorRoot } from "../utils/useAutoSaveResource";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Box, ChevronDown, ChevronRight, Folder, Layers, Search, X } from "lucide-react";
import ModelPreviewThumb from "./models3d/ModelPreviewThumb";

type PickerItem = {
  name: string;
  folder?: string;
  folderPath?: string;
  hasPreview?: boolean;
  mtime?: number;
  spriteName?: string | null;
  model?: unknown;
};

type FolderNode<T extends PickerItem> = {
  name: string;
  fullPath: string;
  children: FolderNode<T>[];
  items: T[];
};

type ResourceTreePickerProps<T extends PickerItem> = {
  kind: "sprite" | "object" | "model3d" | "room";
  items: T[];
  folders?: Array<string | { folderPath: string }>;
  selectedName?: string | null;
  defaultLabel?: string;
  ariaLabel?: string;
  disabled?: boolean;
  loading?: boolean;
  onOpenChange?: (open: boolean) => void;
  placeholder?: string;
  excludedNames?: string[];
  upAxis?: string;
  onChange: (name: string | null) => void;
};

const normalizeFolder = (path?: string) =>
  (path ?? "").trim().replace(/\\/g, "/").replace(/^folders\/|\.yy$/gi, "").replace(/^\/+|\/+$/g, "");
const parentFolder = (path: string) => path.split("/").slice(0, -1).join("/");
const naturalCompare = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

function buildFolderTree<T extends PickerItem>(
  items: T[],
  folders: Array<string | { folderPath: string }> | undefined,
  keepItemOrder: boolean
) {
  const root: FolderNode<T> = { name: "(루트)", fullPath: "", children: [], items: [] };
  const nodes = new Map<string, FolderNode<T>>([["", root]]);

  const ensureFolder = (path: string): FolderNode<T> => {
    const normalized = normalizeFolder(path);
    if (!normalized) return root;
    const existing = nodes.get(normalized);
    if (existing) return existing;
    const slash = normalized.lastIndexOf("/");
    const parentPath = slash >= 0 ? normalized.slice(0, slash) : "";
    const parent = ensureFolder(parentPath);
    const node: FolderNode<T> = {
      name: normalized.slice(slash + 1),
      fullPath: normalized,
      children: [],
      items: []
    };
    parent.children.push(node);
    nodes.set(normalized, node);
    return node;
  };

  for (const folder of folders ?? []) {
    ensureFolder(typeof folder === "string" ? folder : folder.folderPath);
  }
  for (const item of items) {
    ensureFolder(normalizeFolder(item.folderPath ?? item.folder)).items.push(item);
  }

  const sortNode = (node: FolderNode<T>) => {
    if (!keepItemOrder) node.items.sort((a, b) => naturalCompare(a.name, b.name));
    node.children.sort((a, b) => naturalCompare(a.name, b.name));
    node.children.forEach(sortNode);
  };
  sortNode(root);
  const pruneEmptyFolders = (node: FolderNode<T>): FolderNode<T> => {
    const children = node.children
      .map(pruneEmptyFolders)
      .filter((child) => child.items.length > 0 || child.children.length > 0);
    return { ...node, children };
  };
  const pruned = pruneEmptyFolders(root);
  pruned.items = root.items;
  return pruned;
}

function filterTree<T extends PickerItem>(node: FolderNode<T>, query: string): FolderNode<T> {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (!normalizedQuery) return node;
  const items = node.items.filter((item) =>
    item.name.toLocaleLowerCase().includes(normalizedQuery) ||
    normalizeFolder(item.folderPath ?? item.folder).toLocaleLowerCase().includes(normalizedQuery)
  );
  const children = node.children
    .map((child) => filterTree(child, normalizedQuery))
    .filter((child) => child.items.length > 0 || child.children.length > 0);
  const folderMatches = node.fullPath.toLocaleLowerCase().includes(normalizedQuery);
  if (folderMatches) return { ...node, items: node.items, children: node.children };
  return { ...node, items, children };
}

function ObjectPickerThumbnail<T extends PickerItem>({ item }: { item: T }) {
  const [failedSpriteName, setFailedSpriteName] = useState<string | null>(null);
  const spriteName = item.spriteName || "";
  if (!spriteName || failedSpriteName === spriteName) {
    return <Box size={16} strokeWidth={1.7} className="shrink-0 text-[#BFC6DF]" aria-hidden="true" />;
  }
  return (
    <span className="grid h-[18px] w-[18px] shrink-0 place-items-center overflow-hidden rounded-[2px] border border-[#454545] bg-[#171717]">
      <img
        src={`/local/sprites/${encodeURIComponent(spriteName)}/frame/0`}
        alt=""
        loading="lazy"
        decoding="async"
        className="block h-full w-full"
        style={{ imageRendering: "pixelated", objectFit: "contain" }}
        onError={() => setFailedSpriteName(spriteName)}
      />
    </span>
  );
}

export default function ResourceTreePicker<T extends PickerItem>({
  kind,
  items,
  folders,
  selectedName,
  defaultLabel,
  ariaLabel,
  disabled,
  loading,
  onOpenChange,
  placeholder,
  excludedNames = [],
  upAxis = "+Z",
  onChange
}: ResourceTreePickerProps<T>) {
  const portal = useContext(FloatingEditorRoot);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [position, setPosition] = useState({
    top: undefined as number | undefined,
    bottom: undefined as number | undefined,
    left: 12,
    width: 280,
    maxHeight: 360
  });

  const selectedItem = items.find((item) => item.name === selectedName);
  const excluded = useMemo(() => new Set(excludedNames), [excludedNames]);

  const updatePosition = () => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openUpward = spaceBelow < 240 && spaceAbove > spaceBelow;
    const width = Math.min(Math.max(rect.width, 280), window.innerWidth - 24);
    const left = Math.min(Math.max(12, rect.left), window.innerWidth - width - 12);
    const maxHeight = openUpward
      ? Math.min(360, Math.max(160, spaceAbove))
      : Math.min(360, Math.max(160, spaceBelow));
    setPosition(openUpward
      ? { top: undefined, bottom: window.innerHeight - rect.top + 6, left, width, maxHeight }
      : { top: rect.bottom + 6, bottom: undefined, left, width, maxHeight });
  };

  useTabEffect(() => {
    if (!open) return;
    updatePosition();
    window.requestAnimationFrame(() => searchRef.current?.focus());
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    document.addEventListener("mousedown", handlePointerDown);
    if (!portal) document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  useEffect(() => {
    onOpenChange?.(open);
    if (!open) setSearch("");
  }, [open, onOpenChange]);

  const selectedFolder = normalizeFolder(selectedItem?.folderPath ?? selectedItem?.folder);
  useEffect(() => {
    if (!open || kind !== "room" || !selectedFolder) return;
    setExpanded(current => {
      const next = new Set(current);
      for (let path = selectedFolder; path; path = parentFolder(path)) next.add(path);
      return next;
    });
  }, [open, kind, selectedFolder]);

  const tree = useMemo(() => buildFolderTree(items, folders, kind === "room"), [items, folders, kind]);
  const visibleTree = useMemo(() => filterTree(tree, search), [tree, search]);

  const toggleFolder = (path: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const choose = (name: string | null) => {
    onChange(name);
    setOpen(false);
  };

  const renderFolder = (node: FolderNode<T>, depth = 0) => {
    const isSearch = Boolean(search.trim());
    const isExpanded = isSearch || expanded.has(node.fullPath);
    return (
      <div key={node.fullPath || "(root)"}>
        {node.fullPath && (
          <button
            type="button"
            aria-expanded={isExpanded}
            onClick={() => toggleFolder(node.fullPath)}
            className="flex h-8 w-full items-center gap-1 px-2 text-left text-[11px] text-[#DCDCDC] hover:bg-[#353535]"
            style={{ paddingLeft: 8 + depth * 14 }}
          >
            {isExpanded ? <ChevronDown size={12} className="shrink-0" /> : <ChevronRight size={12} className="shrink-0" />}
            <Folder size={13} className="shrink-0 text-[#B5B5B5]" />
            <span className="truncate">{node.name}</span>
          </button>
        )}
        {(!node.fullPath || isExpanded) && (
          <>
            {node.children.map((child) => renderFolder(child, node.fullPath ? depth + 1 : depth))}
            {node.items.map((item) => {
              const isSelected = item.name === selectedName;
              const isExcluded = excluded.has(item.name);
              return (
                <button
                  key={item.name}
                  type="button"
                  aria-current={isSelected ? "true" : undefined}
                  disabled={isExcluded}
                  onClick={() => choose(item.name)}
                  className={`flex h-8 w-full items-center gap-2 rounded-[2px] px-2 text-left text-[11px] ${
                    isSelected
                      ? "bg-[#31483A] text-[#E7F2EB]"
                      : "text-[#DCDCDC] hover:bg-[#353535]"
                  } ${isExcluded ? "cursor-not-allowed opacity-40" : ""}`}
                  style={{ paddingLeft: 24 + depth * 14 }}
                  title={normalizeFolder(item.folderPath ?? item.folder) ? `${normalizeFolder(item.folderPath ?? item.folder)} / ${item.name}` : item.name}
                >
                  {kind === "sprite" && (
                    <span className="grid h-6 w-6 shrink-0 place-items-center overflow-hidden rounded-[2px] border border-[#454545] bg-[#171717]">
                      {item.hasPreview !== false ? (
                        <img
                          src={`/local/sprites/${encodeURIComponent(item.name)}/frame/0?v=${item.mtime || 0}`}
                          alt=""
                          loading="lazy"
                          decoding="async"
                          className="block h-full w-full"
                          style={{ imageRendering: "pixelated", objectFit: "contain" }}
                        />
                      ) : (
                        <span className="text-[8px] text-[#777]">-</span>
                      )}
                    </span>
                  )}
                  {kind === "object" && (
                    <ObjectPickerThumbnail item={item} />
                  )}
                  {kind === "room" && <Layers size={15} className="shrink-0 text-[#91D5B0]" />}
                  {kind === "model3d" && (
                    <ModelPreviewThumb name={item.name} model={item.model} upAxis={upAxis} size={24} />
                  )}
                  <span className="min-w-0 truncate">{item.name}</span>
                  {isSelected && <ChevronRight size={12} className="ml-auto shrink-0 text-[#75D69C]" />}
                </button>
              );
            })}
          </>
        )}
      </div>
    );
  };

  const triggerName = selectedItem?.name || (!selectedName ? defaultLabel : selectedName);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel}
        disabled={disabled}
        title={kind === "room" ? [selectedFolder, selectedName].filter(Boolean).join(" / ") : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="flex w-full items-center justify-between gap-2 rounded-[3px] border border-[#424242] bg-[#282828] px-[10px] py-[6px] text-left text-[11px] text-[#DCDCDC] hover:bg-[#303030]"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          minHeight: 34,
          padding: "6px 10px",
          lineHeight: "20px",
          boxSizing: "border-box"
        }}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2">
          {kind === "sprite" && selectedItem && (
            <span className="grid h-5 w-5 shrink-0 place-items-center overflow-hidden rounded-[2px] border border-[#454545] bg-[#171717]">
              {selectedItem.hasPreview !== false ? (
                <img
                  src={`/local/sprites/${encodeURIComponent(selectedItem.name)}/frame/0?v=${selectedItem.mtime || 0}`}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  className="block h-full w-full"
                  style={{ imageRendering: "pixelated", objectFit: "contain" }}
                />
              ) : (
                <span className="text-[8px] text-[#777]">-</span>
              )}
            </span>
          )}
          {kind === "object" && selectedItem && (
            <ObjectPickerThumbnail item={selectedItem} />
          )}
          {kind === "room" && <Layers size={15} className="shrink-0 text-[#91D5B0]" />}
          {kind === "model3d" && selectedItem && (
            <ModelPreviewThumb name={selectedItem.name} model={selectedItem.model} upAxis={upAxis} size={20} />
          )}
          <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{triggerName}</span>
        </span>
        <ChevronDown size={13} className="shrink-0 text-[#9E9E9E]" />
      </button>

      {open && createPortal(
        <div onKeyDown={event => { if (portal && event.key === "Escape") { event.stopPropagation(); setOpen(false); triggerRef.current?.focus(); } }}
          ref={panelRef}
          role="listbox"
          aria-label={ariaLabel}
          style={{
            position: "fixed",
            top: position.top,
            bottom: position.bottom,
            left: position.left,
            width: position.width,
            maxHeight: position.maxHeight,
            overflow: "hidden",
            zIndex: 10070,
            boxSizing: "border-box"
          }}
          className="rounded-[4px] border border-[#454545] bg-[#262626] p-2 shadow-2xl"
        >
          <div className="relative mb-2 flex h-9 items-center rounded-[3px] border border-[#424242] bg-[#333333] px-2">
            <Search size={13} className="mr-2 shrink-0 text-[#9E9E9E]" />
            <input
              ref={searchRef}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={placeholder || "이름 또는 폴더 경로 검색"}
              className="h-8 min-w-0 flex-1 bg-transparent pr-7 text-[11px] leading-[20px] text-[#DCDCDC] outline-none"
              style={{ boxSizing: "border-box" }}
            />
            {search && (
              <button
                type="button"
                onClick={() => {
                  setSearch("");
                  searchRef.current?.focus();
                }}
                className="absolute right-2 grid h-6 w-6 place-items-center rounded-[2px] text-[#9E9E9E] hover:bg-[#3D3D3D] hover:text-[#DCDCDC]"
                aria-label="검색어 지우기"
              >
                <X size={13} />
              </button>
            )}
          </div>

          <div
            className="overflow-y-auto overscroll-contain py-1"
            style={{ maxHeight: Math.max(80, position.maxHeight - 52) }}
          >
            {defaultLabel && <button
              type="button"
              onClick={() => choose(null)}
              className={`flex h-8 w-full items-center rounded-[2px] px-2 text-left text-[11px] ${
                !selectedName ? "bg-[#31483A] text-[#E7F2EB]" : "text-[#DCDCDC] hover:bg-[#353535]"
              }`}
            >
              {defaultLabel}
            </button>}
            {loading ? <div className="p-2 text-center text-[11px] text-[#AAA]">불러오는 중…</div> : renderFolder(visibleTree)}
            {!loading && !defaultLabel && !visibleTree.children.length && !visibleTree.items.length && (
              <div className="p-2 text-center text-[11px] text-[#AAA]">검색 결과가 없습니다.</div>
            )}
          </div>
        </div>,
        portal?.current ?? document.body
      )}
    </>
  );
}
