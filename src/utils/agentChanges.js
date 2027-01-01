import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { notifyModelBuilt } from "../components/models3d/buildEvents.js";

const eventName = "gma:agent-change";
const received = new Set();

// Project SSE replays its latest state on reconnect and includes it in later notifications.
export function publishAgentChange({ agentChange, projectMap, recentlyModified }) {
  if (!agentChange?.id || received.has(agentChange.id) || !Array.isArray(agentChange.paths)) return;
  received.add(agentChange.id);
  if (received.size>128) received.delete(received.values().next().value);
  const paths = agentChange.paths;
  for (const path of paths) {
    const match = /^datafiles\/gma_3d\/([^/]+)\.gmvb$/i.exec(path);
    if (match) notifyModelBuilt(match[1]);
  }
  window.dispatchEvent(new CustomEvent(eventName, { detail: { paths, projectMap, recentlyModified } }));
}

export function useAgentChanges(onChange) {
  const listener = useRef(onChange);
  useLayoutEffect(() => { listener.current = onChange; });
  useEffect(() => {
    const handle = event => listener.current(event.detail);
    window.addEventListener(eventName, handle);
    return () => window.removeEventListener(eventName, handle);
  }, []);
}

// List updates and re-reading the selected document have different scopes.
// An open dirty document must survive even when the underlying resource was deleted.
export function useAgentResource(dir, selected, reload, pending, notice, clearSelection) {
  const [revision, bump] = useState(0);
  useAgentChanges(({ paths, projectMap }) => {
    const files = paths.filter(path => path.startsWith(dir + "/"));
    if (dir === "rooms") {
      for (const path of paths) {
        const match = /^\.gm_cache\/room_3d\/(.+)\.json$/.exec(path);
        if (match) files.push("rooms/" + match[1] + "/");
      }
    }
    if (!files.length) return;
    const changed = selected && files.some(path => dir === "datafiles"
      ? path === "datafiles/" + selected : path.startsWith(dir + "/" + selected + "/"));
    if (changed && pending()) {
      notice?.("다른 편집기에서 이 파일을 변경했습니다. 편집 중인 초안을 유지합니다.");
      return;
    }
    void reload();
    if (!changed) return;
    const resources = projectMap?.resources?.[dir];
    if (resources && !resources.some(item => item.name === selected)) {
      // List-backed editors drop missing selections as part of reload.
      clearSelection?.();
      return;
    }
    bump(value => value + 1);
  });
  return revision;
}
