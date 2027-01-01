import { memo, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ExternalLink, Layers, Maximize2, Minimize2, Minus, X } from "lucide-react";
import EditorTabBar, { caption } from "./EditorTabBar";
import { lazyPanel } from "../components/lazyPanel";
import { WINDOW_RESIZE_HANDLES } from "../components/floatingCode/floatingCodeStore";
import { resizeEditorWindow } from "../components/spriteEditorWindowGeometry";
import { FloatingEditorRoot } from "../utils/useAutoSaveResource";
import { TabActivity } from "../utils/tabActivity";
import { useStableHandlers } from "../utils/useStableHandlers";
import { registry } from "./registry";
import { viewport } from "./geometry";
import { useEditorShortcuts } from "./useEditorShortcuts";

const panes = Object.fromEntries(Object.values(registry).filter(item => item.loadPane)
  .map(item => [item.type, lazyPanel(item.loadPane, item.label)]));
const control = "grid h-7 w-8 shrink-0 place-items-center rounded-[3px] hover:bg-[#424242]";

// A CodeMirror view behind the shell also observes the document selection.
// Clear a closing pane's range before detachment, so that observer cannot
// retain the whole closed DOM tree. Leave selections in other editors alone.
function useReleaseSelection(ref, mounted = true) {
  useLayoutEffect(() => {
    if (!mounted) return;
    const node = ref.current;
    return () => {
      const selection = window.getSelection();
      if (selection && (node?.contains(selection.anchorNode) || node?.contains(selection.focusNode))) {
        selection.removeAllRanges();
      }
    };
  }, [ref, mounted]);
}

const PaneHost = memo(function PaneHost({ tab, api, isActive, isFocused, workspaceId }) {
  const Pane = panes[tab.type];
  // A restored tab costs only its label until first use. Keep visited panes
  // mounted so switching or minimizing never discards Undo or a draft.
  const [visited, setVisited] = useState(isActive);
  if (isActive && !visited) setVisited(true);
  const portal = useRef(null);
  useReleaseSelection(portal, visited);
  const callbacks = useStableHandlers({
    onSubTargetChange: currentTarget => api.patch(tab.key, { currentTarget }),
    onDirtyChange: dirty => api.patch(tab.key, { dirty }),
    onStatusChange: status => api.patch(tab.key, status),
    onRegisterHandle: handle => api.register(tab.key, handle)
  });
  if (!isActive && !visited) return null;
  return <div ref={portal} className={isActive ? "flex min-h-0 min-w-0 flex-1" : "hidden"} role="tabpanel" hidden={!isActive}>
    <FloatingEditorRoot.Provider value={portal}>
      <TabActivity.Provider value={isActive}>
        <Suspense fallback={<p className="m-auto text-xs">편집기를 불러오는 중…</p>}>
          {Pane ? <Pane resourceName={tab.name} subTarget={tab.currentTarget ?? tab.subTarget} targetRequest={tab.targetRequest} hostMode="floating"
            isActive={isActive} isFocused={isFocused} workspaceId={workspaceId}
            onRequestOpenResource={api.openResource} {...callbacks}/> :
            <div className="m-auto grid justify-items-center gap-4 text-sm">
              <p>{registry[tab.type].label} 편집기는 아직 모듈 이관 중입니다.</p>
              <button className="primary-button" onClick={() => api.openGma(tab)}>GMA에서 열기</button>
            </div>}
        </Suspense>
      </TabActivity.Provider>
    </FloatingEditorRoot.Provider>
  </div>;
});

function CloseDialog({ tabs, api }) {
  const ref = useRef(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  function choose(choice) {
    if (busy) return;
    setBusy(true);
    void api.confirmClose(choice);
  }
  return <dialog ref={ref} aria-label="변경사항 저장" className="m-auto max-w-md rounded border border-[#555] bg-[#282828] p-5 text-sm text-[#eee] shadow-2xl backdrop:bg-black/60"
    onCancel={event => { event.preventDefault(); choose("cancel"); }}>
    <h2 className="font-semibold">변경사항을 저장하고 닫을까요?</h2>
    <p className="my-4 max-h-40 overflow-auto break-all text-xs text-[#E7C36A]">{tabs.map(caption).join(", ")}</p>
    <fieldset disabled={busy} className="flex gap-2">
      <button className="primary-button" onClick={() => choose("save")}>저장 후 닫기</button>
      <button className="secondary-button" disabled={tabs.some(tab => tab.saving)} onClick={() => choose("discard")}>저장 안 함</button>
      <button autoFocus className="secondary-button" onClick={() => choose("cancel")}>취소</button>
    </fieldset>
  </dialog>;
}

export default function FloatingResourceShell({ api, tabs, active, minimized, maximized, bounds,
  focus, closing, workspaceId, onFocusChange }) {
  const drag = useRef(null);
  const { root, isShellFocused, toolsFocused, ...keyboard } = useEditorShortcuts(focus, minimized, () => {
    if (!closing) void api.save(active.key, "manual");
  });
  useReleaseSelection(root);
  useEffect(() => { onFocusChange(isShellFocused); }, [onFocusChange, isShellFocused]);
  useEffect(() => {
    const resize = () => api.setBounds(bounds);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [api, bounds]);
  function start(event, edge) {
    if (maximized || event.button !== 0 || event.target.closest("button")) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { edge, bounds, id: event.pointerId, x: event.clientX, y: event.clientY };
  }
  function move(event) {
    const from = drag.current;
    if (from?.id !== event.pointerId) return;
    const dx = event.clientX - from.x, dy = event.clientY - from.y;
    api.setBounds(from.edge
      ? resizeEditorWindow(from.bounds, from.edge, dx, dy, viewport(), registry[active.type].minSize)
      : { ...from.bounds, x: from.bounds.x + dx, y: from.bounds.y + dy });
  }

  return <div className="resource-shell">
    {minimized && <button onClick={api.restore} title="리소스 편집기 복원"
      className="fixed bottom-14 right-3 z-[71] flex max-w-[80vw] items-center gap-2 rounded border border-[#555] bg-[#282828] px-3 py-2 text-xs text-[#eee] shadow-xl hover:border-[#5cd68d]">
      <Layers size={14}/><span className="truncate">{caption(active)}</span> ({tabs.length})
      {tabs.some(tab => tab.dirty) && <span className="text-[#E7C36A]">*</span>}<Maximize2 size={13}/>
    </button>}
    <div ref={root} role="region" aria-label="리소스 편집기" tabIndex={-1} {...keyboard} hidden={minimized}
      onPointerDownCapture={event => {
        if (!event.currentTarget.contains(document.activeElement) && !event.target.closest("input,select,textarea,button,[contenteditable]"))
          event.currentTarget.focus({ preventScroll: true });
      }}
      onPointerMove={move} onLostPointerCapture={() => { drag.current = null; }}
      className={`fixed flex flex-col overflow-hidden rounded border bg-[#202020] text-[#ddd] shadow-2xl outline-none ${isShellFocused ? "z-[9300] border-[#55936e]" : "z-[64] border-[#505050]"}`}
      style={minimized ? { display: "none" } : maximized ? { inset: 0 } :
        { left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height }}>
      <header data-shell-tools="" className="flex h-9 shrink-0 touch-none select-none items-center gap-1 bg-[#292929] px-2 text-xs"
        onPointerDown={event => start(event, "")}
        onDoubleClick={event => { if (!event.target.closest("button")) api.toggleMaximize(); }}>
        <Layers size={15} className="mr-1 text-[#68cb91]"/>리소스 편집기
        <button className="ml-auto flex h-7 items-center gap-1 rounded px-2 hover:bg-[#424242]" onClick={() => api.openGma(active)}>
          <ExternalLink size={13}/> GMA에서 열기
        </button>
        <button className={control} title="최소화" onClick={api.minimize}><Minus size={15}/></button>
        <button className={control} title={maximized ? "복원" : "최대화"} onClick={api.toggleMaximize}>
          {maximized ? <Minimize2 size={14}/> : <Maximize2 size={14}/>}
        </button>
        <button className={control + " hover:!bg-[#963b3b]"} title="전체 닫기" onClick={api.closeAllTabs}><X size={16}/></button>
      </header>
      {!minimized && <EditorTabBar tabs={tabs} active={active} api={api}/>}
      {active.conflict && <p role="alert" className="shrink-0 bg-[#493a20] px-3 py-1 text-xs text-[#ffdf97]">{active.conflict}</p>}
      {active.error && <p role="alert" className="shrink-0 bg-[#49282b] px-3 py-1 text-xs text-[#ffb1b1]">{active.error}</p>}
      {tabs.map(tab => <PaneHost key={tab.key} tab={tab} api={api} workspaceId={workspaceId}
        isActive={!minimized && active === tab} isFocused={isShellFocused && !toolsFocused && !minimized && !closing && active === tab}/>)}
      {!maximized && WINDOW_RESIZE_HANDLES.map(([edge, classes]) =>
        <div key={edge} className={"absolute z-50 touch-none " + classes} onPointerDown={event => start(event, edge)}/>)}
      {closing && <CloseDialog api={api} tabs={tabs.filter(tab => closing.includes(tab.key) && (tab.dirty || tab.saving))}/>}
    </div>
  </div>;
}
