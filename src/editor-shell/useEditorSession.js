import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { fitEditorWindow } from "../components/spriteEditorWindowGeometry";
import { projectSetting } from "../utils/workspace";
import { initialBounds, viewport } from "./geometry";
import { gmaTabs, parseGmaLink, registry } from "./registry";
import { tabKey } from "./types";

function storageKey() {
  const host = location.pathname.startsWith("/avoidance") ? "studio" : "gma";
  const key = projectSetting("gm.resourceEditor.session.v1." + host);
  return key.endsWith(":") ? null : key;
}

// Only store navigation and geometry. Drafts, undo buffers, handles and
// playback belong to the live document and never go into Web Storage.
function serialize({ tabs, activeKey, bounds, maximized, minimized }) {
  return JSON.stringify({
    tabs: tabs.map(({ type, name, subTarget, currentTarget }) => ({
      type, name, subTarget, currentTarget
    })),
    activeKey, bounds, maximized, minimized
  });
}

function restore(saved, resources, deepLink) {
  const available = new Map();
  const tabs = new Map();
  const target = value => typeof value === "string" && value.length <= 256 ? value : undefined;
  for (const ref of saved.tabs) {
    const type = ref?.type;
    if (typeof type !== "string" || !Object.hasOwn(registry,type) || !registry[type].loadPane) continue;
    const { name } = ref;
    if (typeof name !== "string" || !name) continue;
    if (!available.has(type)) {
      const items = resources[gmaTabs[type]] ?? [];
      available.set(type, new Set(items.map(item => item.name)));
    }
    if (!available.get(type).has(name)) continue;
    const subTarget = target(ref.subTarget);
    const key = tabKey({ type, name, subTarget });
    if (tabs.has(key)) continue;
    const currentTarget = target(ref.currentTarget);
    tabs.set(key, { type, name, key, subTarget, ...(currentTarget && { currentTarget }),
      targetRequest:{}, dirty:false });
  }
  const active = tabs.get(saved.activeKey) ?? tabs.values().next().value;
  if (!active) return null;
  const descriptor = registry[active.type];
  const rect = saved.bounds;
  const bounds = rect && [rect.x,rect.y,rect.width,rect.height].every(Number.isFinite)
    ? fitEditorWindow(rect, viewport(), descriptor.minSize) : initialBounds(descriptor);
  return { tabs:[...tabs.values()], activeKey:active.key, bounds, focus:0,
    minimized:deepLink || saved.minimized === true, maximized:saved.maximized === true };
}

export function useEditorSession(state, update) {
  // sessionStorage isolates windows, and projectSetting survives a bridge
  // restart without allowing one project's tabs into another project.
  const [key] = useState(storageKey);
  const [deepLink] = useState(() => !!parseGmaLink(new URL(location.href)));
  const committed = useRef(null);

  useEffect(() => {
    if (!key || committed.current !== null) return;
    let saved;
    try {
      saved = JSON.parse(sessionStorage.getItem(key));
      if (!Array.isArray(saved?.tabs) || !saved.tabs.length) return;
    } catch { return; }
    const controller = new AbortController();
    async function resume() {
      try {
        const response = await fetch("/api/local/project", { cache:"no-store", signal:controller.signal });
        if (!response.ok) return;
        const resources = (await response.json()).projectMap?.resources;
        if (!resources || controller.signal.aborted || committed.current !== null) return;
        const next = restore(saved, resources, deepLink);
        if (next) update(prev => prev.tabs.length ? prev : next);
        else sessionStorage.removeItem(key);
      } catch { /* Retain the last session on a transient bridge failure. */ }
    }
    void resume();
    return () => controller.abort();
  }, [key, deepLink, update]);

  useLayoutEffect(() => {
    if (!key || (!state.tabs.length && !committed.current)) return;
    const value = state.tabs.length ? serialize(state) : "";
    if (value === committed.current) return;
    committed.current = value;
    try {
      if (value) sessionStorage.setItem(key, value);
      else sessionStorage.removeItem(key);
    } catch { /* Storage may be disabled or full. */ }
  }, [key, state]);
}
