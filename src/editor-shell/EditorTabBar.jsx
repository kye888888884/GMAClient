import { useId, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, ChevronsRight, ListFilter, LoaderCircle, Search, X } from "lucide-react";
import { registry } from "./registry";
import { resourceIcons } from "./resourceIcons";

export function caption(tab) {
  const target = Object.hasOwn(tab, "currentTarget") ? tab.currentTarget : tab.subTarget;
  return tab.name + (target ? " / " + target : "");
}

function TabPicker({ tabs, active, select }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const id = useId();
  const list = useRef(null);
  const term = query.trim().toLowerCase();
  const results = tabs.filter(tab =>
    (registry[tab.type].label + " " + tab.type + " " + caption(tab)).toLowerCase().includes(term));
  const cursor = Math.min(index, results.length - 1);
  useLayoutEffect(() => {
    list.current.children[cursor]?.scrollIntoView({ block: "nearest" });
  }, [cursor, query]);

  function navigate(event) {
    if (event.nativeEvent.isComposing || !results.length) return;
    if (event.key === "Enter") select(results[cursor].key);
    else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      const step = event.key === "ArrowUp" ? -1 : 1;
      setIndex((cursor + step + results.length) % results.length);
    } else return;
    event.preventDefault();
  }

  return <div className="w-80 max-w-full">
    <label className="flex items-center gap-2 border-b border-[#444] px-3 py-2 text-[#aaa]">
      <Search size={15}/>
      <input autoFocus role="combobox" aria-label="열린 탭 검색" aria-expanded="true" aria-controls={id}
        aria-activedescendant={cursor >= 0 ? id + "-" + cursor : undefined}
        className="min-w-0 flex-1 bg-transparent text-[#eee]" placeholder="이름 또는 리소스 종류로 검색"
        value={query} onChange={event => { setQuery(event.target.value); setIndex(0); }} onKeyDown={navigate}/>
      <span>{results.length}</span>
    </label>
    <div ref={list} id={id} role="listbox" aria-label="열린 탭" className="max-h-[min(45vh,320px)] overflow-y-auto p-1">
      {results.map((tab, i) => {
        const Icon = resourceIcons[tab.type];
        return <button key={tab.key} id={id + "-" + i} type="button" role="option" tabIndex={-1}
          aria-selected={cursor === i} aria-current={tab === active || undefined}
          className="flex w-full items-center gap-2 rounded px-2 py-2 text-left hover:bg-[#424242] aria-selected:bg-[#304638]"
          onClick={() => select(tab.key)}>
          <Icon size={14} className="shrink-0 text-[#84d6ab]"/>
          <span className="min-w-0 flex-1 truncate" title={caption(tab)}>{caption(tab)}</span>
          {tab.dirty && <span className="text-[#e7c36a]">*</span>}
          <span className="text-[11px] text-[#bbb]">{registry[tab.type].label}</span>
          {tab === active && <Check size={13} className="text-[#84d6ab]"/>}
        </button>;
      })}
    </div>
    {!results.length && <p className="px-3 pb-4 text-[#aaa]">일치하는 탭이 없습니다.</p>}
  </div>;
}

function TabMenu({ tabs, index, api, run }) {
  const key = tabs[index].key;
  const actions = [
    [ArrowLeft, "왼쪽으로 이동", index > 0, () => api.moveTab(key, tabs[index - 1].key, false)],
    [ArrowRight, "오른쪽으로 이동", index < tabs.length - 1, () => api.moveTab(key, tabs[index + 1].key, true)],
    [X, "탭 닫기", true, () => api.closeTab(key)],
    [X, "다른 탭 닫기", tabs.length > 1, () => api.closeOtherTabs(key)],
    [ChevronsRight, "오른쪽 탭 닫기", index < tabs.length - 1, () => api.closeOtherTabs(key, true)]
  ];
  function navigate(event) {
    const items = [...event.currentTarget.querySelectorAll("button:enabled")];
    const i = items.indexOf(document.activeElement);
    const next = { ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: items.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    items[(next + items.length) % items.length].focus();
  }
  return <div role="menu" aria-label="탭 작업" className="w-48 max-w-full p-1" onKeyDown={navigate}>
    {actions.map(([Icon, label, enabled, action], i) => <button key={label} role="menuitem" type="button"
      disabled={!enabled} onClick={() => run(action)}
      className={"flex w-full items-center gap-2 rounded px-2 py-2 hover:bg-[#414141] focus:bg-[#354c3e] disabled:opacity-40" +
        (i === 2 ? " border-t border-[#484848]" : "")}>
      <Icon size={14}/>{label}
    </button>)}
  </div>;
}

// A native dialog keeps the menu above both hosts and blocks pane shortcuts.
// Close it before activating another pane or showing the unsaved-changes guard.
function TabPopup({ popup, tabs, active, api, dismiss }) {
  const ref = useRef(null);
  const index = tabs.findIndex(tab => tab.key === popup.key);
  useLayoutEffect(() => {
    const node = ref.current;
    node.showModal();
    const place = () => {
      const rect = popup.anchor.getBoundingClientRect();
      const x = popup.x ?? rect.right - node.offsetWidth;
      const y = popup.y ?? rect.bottom + 3;
      node.style.left = Math.max(6, Math.min(x, innerWidth - node.offsetWidth - 6)) + "px";
      node.style.top = Math.max(6, Math.min(y, innerHeight - node.offsetHeight - 6)) + "px";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(node);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      node.close();
    };
  }, [popup]);
  useLayoutEffect(() => {
    if (popup.key && index < 0) dismiss();
  }, [popup, index, dismiss]);
  function run(action) {
    ref.current.close();
    dismiss();
    action();
  }
  return <dialog ref={ref} aria-label={popup.key ? "탭 메뉴" : "열린 탭 검색"}
    className="fixed inset-auto m-0 max-h-[calc(100dvh-12px)] max-w-[calc(100vw-12px)] overflow-auto rounded border border-[#535353] bg-[#272727] p-0 text-xs text-[#eee] shadow-xl backdrop:bg-transparent"
    onCancel={event => { event.preventDefault(); dismiss(); }}
    onClick={event => { if (event.target === ref.current) dismiss(); }}>
    {popup.key ? index >= 0 && <TabMenu tabs={tabs} index={index} api={api} run={run}/> :
      <TabPicker tabs={tabs} active={active} select={key => run(() => api.activateTab(key))}/>}
  </dialog>;
}

export default function EditorTabBar({ tabs, active, api }) {
  const list = useRef(null);
  const drag = useRef(null);
  const [marker, setMarker] = useState(null);
  const [popup, setPopup] = useState(null);
  const order = tabs.map(tab => tab.key).join("\n");
  useLayoutEffect(() => {
    const selected = list.current.querySelector('[role="tab"][aria-selected="true"]');
    const focused = list.current.contains(document.activeElement) && document.activeElement.closest('[role="tab"]');
    (focused || selected)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active.key, order]);

  function showMenu(event, key) {
    event.preventDefault();
    const anchor = event.currentTarget;
    anchor.focus({ preventScroll: true });
    const rect = anchor.getBoundingClientRect();
    setPopup({ anchor, key, x: event.clientX || rect.left, y: event.clientY || rect.bottom });
  }
  function navigate(event, tab, index) {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      showMenu(event, tab.key);
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const delta = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (!delta && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    if (event.shiftKey && delta) {
      const neighbor = tabs[index + delta];
      if (neighbor) api.moveTab(tab.key, neighbor.key, delta > 0);
      return;
    }
    const next = delta ? (index + delta + tabs.length) % tabs.length : event.key === "Home" ? 0 : tabs.length - 1;
    list.current.querySelectorAll('[role="tab"]')[next].focus();
  }
  function dropPosition(event, key) {
    const rect = event.currentTarget.getBoundingClientRect();
    return { key, after: event.clientX >= rect.left + rect.width / 2 };
  }
  function endDrag() {
    drag.current = null;
    setMarker(null);
  }
  return <div data-shell-tools="" className="flex min-w-0 shrink-0 border-b border-[#404040] bg-[#181818]">
    <div ref={list} role="tablist" aria-label="열린 리소스" className="flex min-w-0 flex-1 overflow-x-auto"
      onDragEnd={endDrag} onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setMarker(null);
      }}>
      {tabs.map((tab, index) => {
        const Icon = resourceIcons[tab.type];
        const drop = marker?.key === tab.key;
        return <div key={tab.key} onDragOver={event => {
          if (!drag.current) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setMarker(dropPosition(event, tab.key));
        }} onDrop={event => {
          if (!drag.current) return;
          event.preventDefault();
          event.stopPropagation();
          api.moveTab(drag.current, tab.key, dropPosition(event, tab.key).after);
          endDrag();
        }}
          style={drop ? { boxShadow: "inset " + (marker.after ? -2 : 2) + "px 0 #5cd68d" } : undefined}
          className={"flex shrink-0 items-center border-t-2 pr-1 " + (active === tab ? "border-[#5cd68d] bg-[#303030]" : "border-transparent text-[#aaa]")}>
          <button type="button" role="tab" draggable aria-selected={active === tab} tabIndex={active === tab ? 0 : -1}
            aria-haspopup="menu" title={registry[tab.type].label + " · " + caption(tab)}
            onContextMenu={event => showMenu(event, tab.key)} onKeyDown={event => navigate(event, tab, index)}
            onDragStart={event => {
              drag.current = tab.key;
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("application/x-gma-editor-tab", "move");
            }}
            className="flex h-8 items-center gap-2 px-3 text-xs focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[#68cb91]"
            onClick={() => api.activateTab(tab.key)}>
            <Icon size={14}/><span className="max-w-52 truncate">{caption(tab)}</span>
            {tab.dirty && <span className="text-[#E7C36A]">*</span>}
            {tab.saving && <LoaderCircle className="animate-spin" size={12} aria-label="저장 중"/>}
            {tab.error && <span title={tab.error} className="text-[#ff9999]">오류</span>}
          </button>
          <button type="button" title={caption(tab) + " 닫기"} className="grid h-7 w-8 shrink-0 place-items-center rounded hover:bg-[#424242]"
            onClick={() => api.closeTab(tab.key)}><X size={13}/></button>
        </div>;
      })}
    </div>
    <button type="button" title="열린 탭 검색" aria-label="열린 탭 검색" aria-haspopup="dialog"
      className="grid w-9 shrink-0 place-items-center border-l border-[#404040] text-[#ccc] hover:bg-[#424242]"
      onClick={event => setPopup({ anchor: event.currentTarget })}><ListFilter size={16}/></button>
    {popup && <TabPopup popup={popup} tabs={tabs} active={active} api={api} dismiss={() => setPopup(null)}/>}
  </div>;
}
