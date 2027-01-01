import { useSyncExternalStore } from "react";
import { gmaTabs } from "./registry";
import type { ResourceRef, ResourceType } from "./types";

type History = { favorites: ResourceRef[]; recent: ResourceRef[]; lastEvent?: string };
type Change = { dir: string; name: string; removed?: boolean; renamedTo?: string };
const byDirectory = new Map(Object.entries(gmaTabs).map(([type, dir]) => [dir, type as ResourceType]));
const limit = 20;
const empty: History = { favorites: [], recent: [] };
const listeners = new Set<() => void>();
let snapshot = empty;
let key = "";
let memoryOnly = false;

const same = (a: ResourceRef, b: ResourceRef) => a.type === b.type && a.name === b.name;
function validRefs(items: unknown): ResourceRef[] {
  if (!Array.isArray(items)) return [];
  return items.filter(item => item && Object.hasOwn(gmaTabs, item.type) &&
    typeof item.name === "string" && item.name).map(({ type, name }) => ({ type, name }));
}

function read(): History {
  if (memoryOnly || !key) return snapshot;
  try {
    const data = JSON.parse(localStorage.getItem(key) || "null");
    if (!data) return empty;
    return { favorites: validRefs(data.favorites), recent: validRefs(data.recent).slice(0, limit),
      lastEvent: typeof data.lastEvent === "string" ? data.lastEvent : undefined };
  } catch { return snapshot; }
}

function update(next: History, save = true) {
  if (save && key && !memoryOnly) {
    try { localStorage.setItem(key, JSON.stringify(next)); }
    catch { memoryOnly = true; }
  }
  snapshot = next;
  listeners.forEach(listener => listener());
}

export function bindResourceHistory(storageKey: string) {
  key = storageKey;
  snapshot = empty;
  memoryOnly = false;
  update(read(), false);
}

function onStorage(event: StorageEvent) {
  if (event.key === key || event.key === null) update(read(), false);
}

function subscribe(listener: () => void) {
  if (!listeners.size) {
    window.addEventListener("storage", onStorage);
    snapshot = read();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.removeEventListener("storage", onStorage);
  };
}

export const useResourceHistory = () => useSyncExternalStore(subscribe, () => snapshot);

export function toggleFavorite(ref: ResourceRef) {
  const history = read();
  const rest = history.favorites.filter(item => !same(item, ref));
  if (rest.length === history.favorites.length) rest.unshift({ type: ref.type, name: ref.name });
  update({ ...history, favorites: rest });
}

export function clearRecent() {
  update({ ...read(), recent: [] });
}

// All connected documents see the same bridge event, including the writer.
// Only persist resource identifiers. An open, a draft or a failed save is not an edit.
export function recordResourceChanges(id: string, changes: Change[]) {
  if (!key) return;
  const history = read();
  if (id && history.lastEvent === id) return;
  let { favorites, recent } = history;
  for (const { dir, name, removed, renamedTo } of changes) {
    const type = byDirectory.get(dir);
    if (!type || !name) continue;
    const old = { type, name };
    const ref = { type, name: renamedTo || name };
    if (renamedTo || removed) {
      if (renamedTo && favorites.some(item => same(item, old))) {
        favorites = favorites.filter(item => !same(item, ref)).map(item => same(item, old) ? ref : item);
      } else favorites = favorites.filter(item => !same(item, old));
    }
    recent = recent.filter(item => !same(item, old) && !same(item, ref));
    if (!removed || renamedTo) recent.unshift(ref);
    if (recent.length > limit) recent.pop();
  }
  update({ favorites, recent, lastEvent: id });
}
