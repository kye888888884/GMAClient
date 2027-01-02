import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Clock3, CodeXml, ExternalLink, FolderSearch, PanelsTopLeft, Search, Star, X } from "lucide-react";
import { resourceIcons } from "./resourceIcons";
import { registry } from "./registry";
import { useResourceHistory } from "./resourceHistory";
import { indexResources, searchResources } from "./resourceSearch";
import "./resourceQuickOpen.css";

const rowHeight = 40;
const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘P" : "Ctrl+P";

function Picker({ getEntries, onOpen, onOpenObject, dismiss }) {
  const dialog = useRef(null);
  const list = useRef(null);
  const id = useId();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [scroll, setScroll] = useState(0);
  const { favorites, recent } = useResourceHistory();
  const index = useMemo(() => {
    const entries = getEntries();
    return entries && indexResources(entries, favorites, recent);
  }, [getEntries, favorites, recent]);
  const results = useMemo(() => index ? searchResources(index, query) : [], [index, query]);
  const selected = Math.min(cursor, results.length - 1);
  // At most ten visible rows, with spare rows on either side for scrolling.
  const first = Math.max(0, Math.floor(scroll / rowHeight) - 5);
  const visible = results.slice(first, first + 20);

  useLayoutEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => node.close();
  }, []);
  useLayoutEffect(() => {
    const box = list.current;
    const top = Math.max(selected, 0) * rowHeight;
    if (top < box.scrollTop) box.scrollTop = top;
    else if (top + rowHeight > box.scrollTop + box.clientHeight) box.scrollTop = top + rowHeight - box.clientHeight;
    setScroll(box.scrollTop);
  }, [selected, query, results.length]);

  function choose(item) {
    // Studio opens GMA-only resources in a new window during the user gesture.
    dialog.current.close();
    dismiss();
    if (onOpenObject && item.ref.type === "object") onOpenObject(item.ref.name);
    else void onOpen(item.ref);
  }
  function navigate(event) {
    if (event.nativeEvent.isComposing || !results.length) return;
    const count = results.length;
    const page = Math.max(1, Math.floor(list.current.clientHeight / rowHeight));
    switch (event.key) {
      case "ArrowDown": setCursor((selected + 1) % count); break;
      case "ArrowUp": setCursor((selected + count - 1) % count); break;
      case "PageDown": setCursor(Math.min(selected + page, count - 1)); break;
      case "PageUp": setCursor(Math.max(selected - page, 0)); break;
      case "Enter": if (!event.repeat) choose(results[selected]); break;
      default: return;
    }
    event.preventDefault();
  }

  return createPortal(<dialog ref={dialog} className="resource-quick-open" aria-label="리소스 빠른 열기"
    onCancel={event => { event.preventDefault(); dismiss(); }}
    onClick={event => { if (event.target === dialog.current) dismiss(); }}
    onKeyDown={event => {
      event.stopPropagation();
      if ((event.ctrlKey || event.metaKey) && event.code === "KeyS") event.preventDefault();
    }}>
    <div className="quick-field">
      <Search size={17}/>
      <input autoFocus role="combobox" aria-label="프로젝트 리소스 찾기" aria-controls={id} aria-expanded="true"
        aria-activedescendant={selected >= first && selected < first + visible.length ? id + "-" + selected : undefined}
        placeholder="이름, 종류 또는 경로로 검색" autoComplete="off" spellCheck={false}
        value={query} onChange={event => { setQuery(event.target.value); setCursor(0); }} onKeyDown={navigate}/>
      <small aria-live="polite">{results.length.toLocaleString()}개</small>
      <button type="button" title="닫기 (Esc)" aria-label="빠른 열기 닫기" onClick={dismiss}><X size={16}/></button>
    </div>
    <div role="listbox" aria-label="프로젝트 리소스" id={id} ref={list} className="quick-list"
      onScroll={event => setScroll(event.currentTarget.scrollTop)}>
      <div style={{ height: results.length * rowHeight, paddingTop: first * rowHeight }}>
        {visible.map((item, offset) => {
          const position = first + offset;
          const Icon = resourceIcons[item.ref.type];
          const floating = registry[item.ref.type].presentation === "floating";
          const inline = onOpenObject && item.ref.type === "object";
          const Target = inline ? CodeXml : floating ? PanelsTopLeft : ExternalLink;
          const action = inline ? "Studio 코드 편집기에서 열기" : floating ? "플로팅 창으로 열기" : "GMA에서 열기";
          return <button type="button" role="option" key={item.id} id={id + "-" + position} tabIndex={-1}
            aria-selected={position === selected} aria-posinset={position + 1} aria-setsize={results.length}
            title={item.path + " · " + action} style={{ height: rowHeight }}
            onMouseDown={event => event.preventDefault()} onClick={() => choose(item)}>
            <Icon size={16} className="quick-icon"/>
            <span className="quick-name">{item.ref.name}</span>
            {item.favorite ? <Star size={13} fill="currentColor" className="quick-star" aria-label="즐겨찾기"/> :
              item.recent != null && <Clock3 size={13} aria-label="최근 수정"/>}
            <small>{item.title}</small>
            <Target size={14} aria-label={action}/>
          </button>;
        })}
      </div>
    </div>
    {!results.length && <p role="status">{!index ? "프로젝트 목록을 기다리는 중…" :
      query.trim() ? "일치하는 리소스가 없습니다." : "프로젝트에 리소스가 없습니다."}</p>}
    <div className="quick-help"><span>↑ ↓ 선택</span><span>Enter 열기</span><span>Esc 닫기</span></div>
  </dialog>, document.body);
}

export default function ResourceQuickOpen({ getEntries, onOpen, onOpenObject, disabled = false, className }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (disabled) {
      setShown(false);
      return;
    }
    function keydown(event) {
      if (event.defaultPrevented || event.isComposing || event.shiftKey || event.altKey ||
        !(event.ctrlKey || event.metaKey) || event.code !== "KeyP" || document.hidden || document.body.inert) return;
      if (document.querySelector('dialog[open]:not(.resource-quick-open), [aria-modal="true"], [data-sprite-inspector-modal], [data-game-input="true"]')) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) setShown(true);
    }
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  }, [disabled]);

  return <>
    <button type="button" aria-haspopup="dialog" disabled={disabled} className={className}
      aria-label="리소스 빠른 열기" title={"리소스 빠른 열기 (" + shortcut + ")"} onClick={() => setShown(true)}>
      <FolderSearch size={15}/>
    </button>
    {shown && !disabled && <Picker getEntries={getEntries} onOpen={onOpen} onOpenObject={onOpenObject} dismiss={() => setShown(false)}/>}
  </>;
}
