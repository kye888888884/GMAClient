import { createContext, lazy, Suspense, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AutoSavePaused } from "../utils/useAutoSaveResource";
import { useStableHandlers } from "../utils/useStableHandlers";
import { fitEditorWindow } from "../components/spriteEditorWindowGeometry";
import { initialBounds, rememberBounds, viewport } from "./geometry";
import { registry, gmaTabs } from "./registry";
import { tabKey } from "./types";
import { useEditorSession } from "./useEditorSession";

const FloatingResourceShell = lazy(() => import("./FloatingResourceShell"));
const ResourceEditorContext = createContext(null);
export const EmbeddedHost = createContext({ workspaceId: null, shellFocused: false });
export const useResourceEditor = () => useContext(ResourceEditorContext);
export const SpriteSession = createContext(null);

const pending = tab => tab.dirty || tab.saving;
const empty = { tabs: [], activeKey: null, minimized: false, maximized: false, bounds: null, focus: 0 };

// Re-key only clean tabs. A draft still belongs to its original resource and
// must never be redirected to a new file by a rename notification.
function reconcile(state, changes) {
  let activeKey = state.activeKey;
  const tabs = [];
  let changed = false;
  for (const tab of state.tabs) {
    const item = changes.find(c => c.dir === gmaTabs[tab.type] && c.name === tab.name);
    if (!item || (!item.removed && !item.renamedTo && !pending(tab))) {
      tabs.push(tab);
      continue;
    }
    changed = true;
    if (pending(tab)) {
      const reason = item.renamedTo ? "새 이름은 " + item.renamedTo + "입니다."
        : item.removed ? "삭제된 리소스입니다." : "다른 편집기에서 변경했습니다.";
      tabs.push({ ...tab, conflict:reason + " 편집 중인 초안을 유지합니다." });
    } else if (item.renamedTo) {
      const next = { ...tab, name:item.renamedTo, targetRequest:{}, error:null, conflict:null };
      next.key = tabKey(next);
      if (activeKey === tab.key) activeKey = next.key;
      if (!state.tabs.some(other => other.key === next.key)) tabs.push(next);
    }
  }
  if (!changed) return state;
  if (!tabs.length) return empty;
  if (!tabs.some(tab => tab.key === activeKey)) {
    const index = state.tabs.findIndex(tab => tab.key === activeKey);
    activeKey = tabs[Math.min(index,tabs.length - 1)].key;
  }
  return { ...state, tabs, activeKey };
}

function activate(state, tab) {
  const descriptor = registry[tab.type];
  const bounds = state.bounds
    ? fitEditorWindow(state.bounds, viewport(), descriptor.minSize)
    : initialBounds(descriptor);
  return { ...state, activeKey: tab.key, minimized: false, bounds, focus: state.focus + 1 };
}

// A document is bound to one bridge generation. Both hosts flush this provider
// during the workspace handshake and reload the document after a switch.
export function ResourceEditorProvider({ children, workspaceId, ShellStyles }) {
  const [state, update] = useState(empty);
  useEditorSession(state, update);
  const [closing, setClosing] = useState(null);
  const [focused, setFocused] = useState(false);
  const [spriteOptions, setSpriteOptions] = useState(null);
  // Pixel clipboard is shared by sprite tabs, but never by two projects.
  const clipboardRef = useRef(null);
  const spriteSession = useMemo(() => ({ ...spriteOptions, clipboardRef }), [spriteOptions]);
  const hasSprites = state.tabs.some(tab => tab.type === "sprite");
  useEffect(() => { if (!hasSprites) clipboardRef.current = null; }, [hasSprites]);
  const shellFocused = !!state.activeKey && !state.minimized && focused;
  const host = useMemo(() => ({ workspaceId, shellFocused }), [workspaceId, shellFocused]);
  const handles = useRef(new Map());
  const navigation = useRef(0);
  const active = state.tabs.find(tab => tab.key === state.activeKey);

  useEffect(() => {
    function sync({ detail }) {
      update(prev => reconcile(prev, detail));
    }
    window.addEventListener("gma:resource-changes", sync);
    return () => window.removeEventListener("gma:resource-changes", sync);
  }, []);

  function patch(key, changes) {
    if (changes.dirty === false) changes = { ...changes, conflict:null };
    update(prev => ({ ...prev, tabs: prev.tabs.map(tab => tab.key === key ? { ...tab, ...changes } : tab) }));
  }

  async function save(key, mode) {
    try {
      return await handles.current.get(key)?.save(mode) === true;
    } catch (error) {
      patch(key, { error: error.message || "저장 실패" });
      return false;
    }
  }

  async function flushTabs(tabs = state.tabs, mode) {
    for (const tab of tabs) {
      if (pending(tab) && !await save(tab.key, mode)) return false;
    }
    return true;
  }

  async function leaveActive(action) {
    if (closing) return false;
    const id = ++navigation.current;
    if (active && pending(active) && !await save(active.key)) return false;
    if (navigation.current !== id) return false;
    action();
    return true;
  }

  function openGma(ref) {
    const subTarget = Object.hasOwn(ref, "currentTarget") ? ref.currentTarget : ref.subTarget;
    const url = registry[ref.type].buildGmaUrl({ ...ref, subTarget });
    if (location.pathname !== "/") {
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    window.dispatchEvent(new CustomEvent("gma-open-resource", {
      detail: { tab: gmaTabs[ref.type], name: ref.name, subTarget, fromShell: true }
    }));
  }

  function openResource(ref, options = {}) {
    if (!ref?.name || !Object.hasOwn(registry, ref.type)) return;
    if (registry[ref.type].presentation === "gma-only" || options.gma) return openGma(ref);
    const key = tabKey(ref);
    const retarget = (ref.type === "object" || ref.type === "timeline") && ref.subTarget != null;
    const open = () => update(prev => {
      const existing = prev.tabs.find(tab => tab.key === key);
      if (existing) {
        if (!retarget) return activate(prev, existing);
        const next = { ...existing, subTarget: String(ref.subTarget), currentTarget: String(ref.subTarget), targetRequest: {} };
        return activate({ ...prev, tabs: prev.tabs.map(tab => tab === existing ? next : tab) }, next);
      }
      const tab = { type: ref.type, name: ref.name, subTarget: retarget ? String(ref.subTarget) : ref.subTarget, targetRequest: {}, key, dirty: false };
      return activate({ ...prev, tabs: [...prev.tabs, tab] }, tab);
    });
    if (key !== state.activeKey || retarget) return leaveActive(open);
    open();
  }

  function remove(keys) {
    update(prev => {
      const tabs = prev.tabs.filter(tab => !keys.includes(tab.key));
      if (!tabs.length) return empty;
      if (!keys.includes(prev.activeKey)) return { ...prev, tabs };
      const index = prev.tabs.findIndex(tab => tab.key === prev.activeKey);
      return activate({ ...prev, tabs }, tabs[Math.min(index, tabs.length - 1)]);
    });
  }

  function requestClose(tabs) {
    if (closing || !tabs.length) return;
    navigation.current++;
    const keys = tabs.map(tab => tab.key);
    if (tabs.some(pending)) setClosing(keys);
    else remove(keys);
  }

  const api = useStableHandlers({
    openResource, openGma, save, patch, setSpriteOptions,
    flushTabs: () => closing ? Promise.resolve(false) : flushTabs(),
    hasUnsavedTabs: () => state.tabs.some(pending),
    register(key, handle) {
      if (handle) handles.current.set(key, handle);
      else handles.current.delete(key);
    },
    closeTab: key => requestClose(state.tabs.filter(tab => tab.key === key)),
    closeOtherTabs(key, rightOnly = false) {
      const index = state.tabs.findIndex(tab => tab.key === key);
      if (index < 0) return;
      requestClose(rightOnly ? state.tabs.slice(index + 1) : state.tabs.filter(tab => tab.key !== key));
    },
    closeAllTabs: () => requestClose(state.tabs),
    moveTab(key, anchor, after) {
      if (closing || key === anchor) return;
      // Use identities, not stale positions from before a rename or removal.
      update(prev => {
        const tab = prev.tabs.find(item => item.key === key);
        const tabs = prev.tabs.filter(item => item.key !== key);
        const to = tabs.findIndex(item => item.key === anchor);
        if (!tab || to < 0) return prev;
        tabs.splice(to + Number(after), 0, tab);
        return { ...prev, tabs };
      });
    },
    async confirmClose(choice) {
      const tabs = state.tabs.filter(tab => closing.includes(tab.key));
      if (choice === "discard" || (choice === "save" && await flushTabs(tabs, "manual"))) remove(closing);
      setClosing(null);
    },
    activateTab(key) {
      if (!state.tabs.some(item => item.key === key)) return;
      return leaveActive(() => update(prev => {
        const tab = prev.tabs.find(item => item.key === key);
        return tab ? activate(prev, tab) : prev;
      }));
    },
    minimize: () => leaveActive(() => update(prev => ({ ...prev, minimized: true }))),
    restore: () => update(prev => ({ ...prev, minimized: false, focus: prev.focus + 1 })),
    toggleMaximize: () => update(prev => ({ ...prev, maximized: !prev.maximized, minimized: false })),
    setBounds(bounds) {
      if (!active) return;
      const fitted = fitEditorWindow(bounds, viewport(), registry[active.type].minSize);
      update(prev => ({ ...prev, bounds: fitted }));
    }
  });

  useEffect(() => {
    if (!state.bounds) return;
    const timer = setTimeout(() => rememberBounds(state.bounds), 150);
    return () => clearTimeout(timer);
  }, [state.bounds]);

  useEffect(() => {
    function warn(event) {
      if (!api.hasUnsavedTabs()) return;
      // Browsers only allow their native leave/stay prompt here.
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [api]);

  return <ResourceEditorContext.Provider value={api}>
    <EmbeddedHost.Provider value={host}>{children}</EmbeddedHost.Provider>
    {active && <Suspense fallback={null}>
      {ShellStyles && <ShellStyles/>}
      <AutoSavePaused.Provider value={!!closing}>
        <SpriteSession.Provider value={spriteSession}>
          <FloatingResourceShell {...state} active={active} api={api} closing={closing}
            workspaceId={workspaceId} onFocusChange={setFocused}/>
        </SpriteSession.Provider>
      </AutoSavePaused.Provider>
    </Suspense>}
  </ResourceEditorContext.Provider>;
}
