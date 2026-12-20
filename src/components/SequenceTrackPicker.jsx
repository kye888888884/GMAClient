import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronRight, Folder, FolderPlus, Image, Music, Plus, Search, X } from "lucide-react";
import { explorerRequest } from "./resourceExplorerApi";

async function loadSprites(cancelled) {
  const items = [];
  do {
    const page = await explorerRequest("/local/sprites?limit=120&offset=" + items.length);
    items.push(...page.items);
    if (!page.hasMore || !page.items.length) break;
  } while (!cancelled());
  return items;
}

function resourceTree(kind, label, items, search) {
  const root = { key: kind, label, folders: new Map(), files: [], count: 0 };
  for (const item of items) {
    const folder = item.folderPath || item.folder || "";
    if (search && !(folder + "/" + item.name).toLowerCase().includes(search)) continue;
    let node = root;
    node.count++;
    for (const part of folder.split("/").filter(Boolean)) {
      if (node === root && part.toLowerCase() === label.toLowerCase()) continue;
      if (!node.folders.has(part)) node.folders.set(part, {
        key: node.key + "/" + part, label: part, folders: new Map(), files: [], count: 0
      });
      node = node.folders.get(part);
      node.count++;
    }
    node.files.push({ key: kind + ":" + item.name, kind, item });
  }
  return root;
}

function TrackMenu({ anchor, onClose, onAdd }) {
  const panel = useRef(null);
  const input = useRef(null);
  const [query, setQuery] = useState("");
  const [folded, setFolded] = useState(new Set());
  const [selected, setSelected] = useState(new Map());
  const [resources, setResources] = useState({});
  const search = query.trim().toLowerCase();

  useEffect(() => {
    let cancelled = false;
    const load = async (kind, request) => {
      let result;
      try { result = { items: await request }; }
      catch (error) { result = { error: error.message }; }
      if (!cancelled) setResources(previous => ({ ...previous, [kind]: result }));
    };
    load("audio", explorerRequest("/local/sounds").then(data => data.items));
    load("sprite", loadSprites(() => cancelled));
    return () => { cancelled = true; };
  }, []);

  useLayoutEffect(() => {
    const element = panel.current;
    const place = () => {
      const rect = anchor.current.getBoundingClientRect();
      const above = rect.top > window.innerHeight - rect.bottom;
      element.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - element.offsetWidth - 8)) + "px";
      element.style.maxHeight = (above ? rect.top : window.innerHeight - rect.bottom) - 14 + "px";
      element.style.top = above ? "auto" : rect.bottom + 6 + "px";
      element.style.bottom = above ? window.innerHeight - rect.top + 6 + "px" : "auto";
    };
    const outside = e => {
      if (!element.contains(e.target) && !anchor.current.contains(e.target)) onClose();
    };
    place();
    input.current.focus();
    window.addEventListener("resize", place);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      window.removeEventListener("resize", place);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [anchor, onClose]);

  const roots = useMemo(() => [
    resourceTree("sprite", "Sprites", resources.sprite?.items || [], search),
    resourceTree("audio", "Sounds", resources.audio?.items || [], search)
  ], [resources, search]);

  const add = files => {
    onAdd(files);
    onClose();
    anchor.current?.focus();
  };
  const toggle = file => {
    const next = new Map(selected);
    if (next.has(file.key)) next.delete(file.key);
    else next.set(file.key, file);
    setSelected(next);
  };
  const renderFolder = (node, depth = 0) => {
    const collapsed = folded.has(node.key);
    const Icon = depth ? Folder : node.key === "sprite" ? Image : Music;
    const data = resources[node.key];
    const indent = Math.min(6, depth) * 14;
    return <div key={node.key}>
      <button type="button" aria-expanded={!collapsed} style={{ paddingLeft: indent }}
        className="flex h-7 w-full items-center gap-1.5 rounded pr-2 text-[#ddd] hover:bg-[#343434]"
        onClick={() => {
          const next = new Set(folded);
          if (collapsed) next.delete(node.key); else next.add(node.key);
          setFolded(next);
        }}>
        {collapsed ? <ChevronRight size={13}/> : <ChevronDown size={13}/>}
        <Icon size={14} className={depth ? "text-[#dabd81]" : "text-[#86c9a4]"}/>
        <span className="truncate">{node.label}</span>
        <span className="ml-auto text-[10px] text-[#999]">{node.count}</span>
      </button>
      {!collapsed && <>
        {!depth && !node.count && <div className="py-1 pl-5 text-[#aaa]">
          {data?.error || (!data ? "불러오는 중…" : search ? "검색 결과 없음" : "리소스 없음")}
        </div>}
        {Array.from(node.folders.values(), child => renderFolder(child, depth + 1))}
        {node.files.map(file => {
          const { kind, item } = file;
          return <div key={file.key} style={{paddingLeft: indent + 19}}
            className={"flex h-7 items-center gap-2 rounded pr-2 hover:bg-[#393939] " + (selected.has(file.key) ? "bg-[#31483a]" : "")}>
            <input type="checkbox" aria-label={item.name + " 선택"} checked={selected.has(file.key)}
              className="shrink-0 accent-[#5cd68d]" onChange={() => toggle(file)}/>
            <button type="button" className="flex h-full min-w-0 flex-1 items-center gap-2 text-left"
              title={item.name} onClick={() => selected.size ? toggle(file) : add([file])}>
              {kind === "audio" ? <Music size={14} className="shrink-0 text-[#bdadea]"/>
                : item.hasPreview ? <img alt="" loading="lazy" decoding="async" className="h-5 w-5 shrink-0 object-contain [image-rendering:pixelated]"
                  src={"/local/sprites/" + encodeURIComponent(item.name) + "/frame/0"}/>
                : <Image size={14} className="shrink-0 text-[#86c9a4]"/>}
              <span className="truncate">{item.name}</span>
            </button>
          </div>;
        })}
      </>}
    </div>;
  };
  return createPortal(
    <div role="dialog" aria-label="트랙 추가" ref={panel}
      className="fixed z-[100] flex w-[360px] max-w-[calc(100vw-16px)] flex-col rounded border border-[#454545] bg-[#262626] p-3 text-xs text-[#dcdcdc] shadow-xl"
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === "Escape") { onClose(); anchor.current?.focus(); }
      }}
      onBlur={e => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && e.relatedTarget !== anchor.current) onClose();
      }}>
      <div className="mb-2 flex shrink-0 items-center gap-2 rounded border border-[#424242] bg-[#333] px-2">
        <Search size={13} className="text-[#aaa]"/>
        <input ref={input} className="h-8 min-w-0 flex-1 bg-transparent" placeholder="스프라이트, 사운드 또는 폴더 검색"
          value={query} onChange={e => { setQuery(e.target.value); setFolded(new Set()); }}/>
        {query && <button type="button" title="검색어 지우기" onClick={() => { setQuery(""); input.current.focus(); }}><X size={14}/></button>}
      </div>
      <div className="min-h-0 max-h-[360px] overflow-auto">
        {!search && <button type="button" className="flex h-7 w-full items-center gap-2 rounded px-1 hover:bg-[#393939]"
          onClick={() => add([{kind:"group"}])}><FolderPlus size={15} className="text-[#dabd81]"/>Group Track</button>}
        {roots.map(root => renderFolder(root))}
      </div>
      {selected.size > 0 && <button type="button" className="mt-2 h-8 shrink-0 rounded bg-[#355a46] text-[#c4f7d8] hover:bg-[#436c55]"
        onClick={() => add([...selected.values()])}>선택한 트랙 {selected.size}개 추가</button>}
    </div>, document.body);
}

export default memo(function SequenceTrackPicker({ onAdd }) {
  const anchor = useRef(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return <>
    <button type="button" aria-label="Add Track" ref={anchor} aria-haspopup="dialog" aria-expanded={open}
      className="flex h-7 items-center gap-1 rounded border border-[#454545] bg-[#333] px-2 hover:bg-[#404040]"
      onClick={() => setOpen(!open)}><Plus size={12}/>Add Track<ChevronDown size={12}/></button>
    {open && <TrackMenu anchor={anchor} onClose={close} onAdd={onAdd}/>}
  </>;
});
