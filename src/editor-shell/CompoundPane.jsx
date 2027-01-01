import { useEffect, useRef, useState } from "react";
import { PanelLeftClose, PanelLeftOpen, PictureInPicture2 } from "lucide-react";
import { useStableHandlers } from "../utils/useStableHandlers";
import "./compoundPane.css";

// Only mirror successful writes. A sibling with a draft keeps its own baseline
// and the bridge checks it again on save.
const changes = new EventTarget();
export function usePaneUpdates(type, name, onUpdate) {
  const source = useRef(null);
  const handlers = useStableHandlers({
    receive({ detail }) {
      if (source !== detail.source) onUpdate(detail.name, detail.change);
    },
    publish(change) {
      changes.dispatchEvent(new CustomEvent(type, { detail: { name, source, change } }));
    }
  });
  useEffect(() => {
    changes.addEventListener(type, handlers.receive);
    return () => changes.removeEventListener(type, handlers.receive);
  }, [type, handlers]);
  return handlers.publish;
}

// A fresh request can select the same target again after manual navigation.
export function usePaneTarget(pane, ready, current, select) {
  const handled = useRef(null);
  const request = pane.targetRequest ?? pane.subTarget;
  useEffect(() => {
    if (!ready || !pane.isActive || pane.subTarget == null || handled.current === request) return;
    handled.current = request;
    select(String(pane.subTarget));
  }, [ready, pane.isActive, pane.subTarget, request, select]);
  useEffect(() => {
    if (ready) pane.onSubTargetChange?.(current ?? undefined);
  }, [ready, current, pane.onSubTargetChange]);
}

export function OpenPaneButton({ pane, type, subTarget, flush }) {
  if (pane.hostMode !== "embedded" || !pane.resourceName) return null;
  return <button type="button" className="secondary-button !min-h-7 !px-2 text-[10px]"
    onClick={async () => {
      if (await flush()) pane.onRequestOpenResource?.({ type, name: pane.resourceName, subTarget });
    }}>
    <PictureInPicture2 size={13}/> 플로팅 창으로 열기
  </button>;
}

export function CompoundPane({ pane, children, layoutRef, onSave }) {
  const [collapsed, setCollapsed] = useState(false);
  const floating = pane.hostMode === "floating";
  return <div ref={layoutRef} className="compound-pane flex min-h-0 min-w-0 flex-1 overflow-hidden"
    data-collapsed={collapsed}
    onKeyDownCapture={event => {
      if (!floating && pane.isActive && pane.isFocused && (event.ctrlKey || event.metaKey) &&
        event.code === "KeyS" && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) void onSave();
      }
    }}>
    {floating && <button type="button" className="flex w-7 shrink-0 justify-center bg-[#292929] pt-4 text-[#bbb] hover:text-[#75d79c]"
      title={collapsed ? "인스펙터 펼치기" : "인스펙터 접기"} onClick={() => setCollapsed(!collapsed)}>
      {collapsed ? <PanelLeftOpen size={15}/> : <PanelLeftClose size={15}/>}
    </button>}
    {children}
  </div>;
}
