import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronRight, Folder, Search, X } from "lucide-react";

type FolderNode = {
  name: string;
  fullPath: string;
  children: FolderNode[];
};

type FolderTreePickerProps = {
  folders: string[];
  value: string;
  onChange: (folderPath: string) => void;
  placeholder?: string;
};

const normalizeFolder = (path?: string) =>
  (path ?? "").trim().replace(/\\/g, "/").replace(/^folders\/|\.yy$/gi, "").replace(/^\/+|\/+$/g, "");

const naturalCompare = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

function buildFolderTree(folders: string[]): FolderNode {
  const root: FolderNode = { name: "(루트)", fullPath: "", children: [] };
  const nodes = new Map<string, FolderNode>([["", root]]);

  const ensureFolder = (raw: string): FolderNode => {
    const normalized = normalizeFolder(raw);
    if (!normalized) return root;
    const existing = nodes.get(normalized);
    if (existing) return existing;
    const slash = normalized.lastIndexOf("/");
    const parent = ensureFolder(slash >= 0 ? normalized.slice(0, slash) : "");
    const node: FolderNode = {
      name: normalized.slice(slash + 1),
      fullPath: normalized,
      children: []
    };
    parent.children.push(node);
    nodes.set(normalized, node);
    return node;
  };

  for (const folder of folders) ensureFolder(folder);

  const sortNode = (node: FolderNode) => {
    node.children.sort((a, b) => naturalCompare(a.name, b.name));
    node.children.forEach(sortNode);
  };
  sortNode(root);
  return root;
}

function filterTree(node: FolderNode, query: string): FolderNode | null {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return node;
  const selfMatches = node.fullPath.toLocaleLowerCase().includes(q) || (node.fullPath === "" && "(루트)".includes(q));
  const children = node.children
    .map((child) => filterTree(child, q))
    .filter((child): child is FolderNode => child !== null);
  if (selfMatches) return node;
  if (children.length > 0) return { ...node, children };
  return null;
}

export default function FolderTreePicker({ folders, value, onChange, placeholder = "폴더 검색" }: FolderTreePickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({ "": true });
  const [rect, setRect] = useState({ top: 0, left: 0, width: 280 });
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const tree = useMemo(() => buildFolderTree(folders), [folders]);
  const filtered = useMemo(() => filterTree(tree, query), [tree, query]);

  useEffect(() => {
    if (!open) return;
    const updatePosition = () => {
      const el = triggerRef.current;
      if (!el) return;
      const box = el.getBoundingClientRect();
      const width = Math.max(240, box.width);
      const maxTop = window.innerHeight - 300;
      setRect({
        top: Math.max(8, Math.min(maxTop, box.bottom + 4)),
        left: Math.max(8, Math.min(window.innerWidth - width - 8, box.left)),
        width
      });
    };
    updatePosition();
    const timer = window.setTimeout(() => searchRef.current?.focus(), 0);
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const toggleExpand = (path: string) => {
    setExpanded((current) => ({ ...current, [path]: !current[path] }));
  };

  const renderNode = (node: FolderNode, depth: number) => {
    const isRoot = node.fullPath === "";
    const hasChildren = node.children.length > 0;
    const isExpanded = isRoot || query.trim() !== "" || expanded[node.fullPath] !== false;
    const isSelected = normalizeFolder(value) === node.fullPath;
    return (
      <div key={node.fullPath || "__root__"}>
        <div
          className={`flex items-center gap-1 rounded-[2px] px-1.5 py-1 text-[11px] cursor-pointer ${
            isSelected ? "bg-[#2C4F3B] text-white" : "text-[#DCDCDC] hover:bg-[#343434]"
          }`}
          style={{ paddingLeft: `${6 + depth * 14}px` }}
          onClick={() => {
            onChange(node.fullPath);
            setOpen(false);
          }}
        >
          {hasChildren && !isRoot ? (
            <button
              type="button"
              className="grid h-4 w-4 shrink-0 place-items-center rounded text-[#9E9E9E] hover:bg-[#424242] hover:text-white"
              onClick={(event) => {
                event.stopPropagation();
                toggleExpand(node.fullPath);
              }}
              aria-label={isExpanded ? "폴더 접기" : "폴더 펼치기"}
            >
              {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>
          ) : (
            <span className="inline-block w-4 shrink-0" />
          )}
          <Folder size={13} className="shrink-0 text-[#C8B26E]" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">{node.name}</span>
        </div>
        {hasChildren && isExpanded && node.children.map((child) => renderNode(child, depth + 1))}
      </div>
    );
  };

  const displayLabel = normalizeFolder(value) || "(루트)";

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((current) => !current)}
        className="field flex h-9 w-full items-center justify-between gap-2 text-left text-xs"
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="flex min-w-0 items-center gap-2">
          <Folder size={14} className="shrink-0 text-[#C8B26E]" aria-hidden="true" />
          <span className="truncate">{displayLabel}</span>
        </span>
        <ChevronDown size={14} className="shrink-0 text-[#9E9E9E]" aria-hidden="true" />
      </button>
      {open && createPortal(
        <div
          ref={popoverRef}
          style={{ top: rect.top, left: rect.left, width: rect.width }}
          className="fixed z-[10120] rounded-[4px] border border-[#4D4D4D] bg-[#242424] p-2 shadow-xl"
        >
          <div className="relative mb-2 flex items-center rounded-[3px] border border-[#424242] bg-[#303030] px-2">
            <Search size={13} className="mr-1.5 shrink-0 text-[#9E9E9E]" aria-hidden="true" />
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={placeholder}
              className="h-7 min-w-0 flex-1 bg-transparent pr-6 text-xs text-[#DCDCDC] outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  searchRef.current?.focus();
                }}
                className="absolute right-1.5 grid h-5 w-5 place-items-center rounded text-[#9E9E9E] hover:bg-[#3D3D3D] hover:text-white"
                aria-label="검색어 지우기"
              >
                <X size={12} />
              </button>
            )}
          </div>
          <div className="max-h-[240px] overflow-auto">
            {filtered ? renderNode(filtered, 0) : (
              <p className="py-4 text-center text-[11px] text-[#8E8E8E]">일치하는 폴더가 없습니다.</p>
            )}
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
