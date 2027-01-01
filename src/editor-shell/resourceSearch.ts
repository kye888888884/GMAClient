import type { ResourceRef, ResourceType } from "./types";
import { gmaTabs, registry } from "./registry.ts";

type Entry = ResourceRef & { folder?: string; path?: string };
type Resources = Record<string, { name: string; path?: string }[]>;
const types = Object.keys(gmaTabs) as ResourceType[];
const names = new Intl.Collator("ko", { numeric: true, sensitivity: "base" });
const key = (ref: ResourceRef) => ref.type + "/" + ref.name;
const normalize = (text: string) => text.normalize("NFC").toLowerCase();

export function projectEntries(resources: Resources) {
  return types.flatMap(type => (resources[gmaTabs[type]] ?? []).map(({ name, path }) => ({ type, name, path })));
}

// Build only while the picker is open. Keep project metadata and source text
// out of the results and pass plain resource references to the host.
export function indexResources(entries: Entry[], favorites: ResourceRef[], recent: ResourceRef[]) {
  const stars = new Set(favorites.map(key));
  const edits = new Map(recent.map((item, i) => [key(item), i]));
  const unique = new Map<string, Entry>();
  for (const item of entries) {
    if (item.name && Object.hasOwn(registry, item.type)) unique.set(key(item), item);
  }
  return [...unique.values()].map(({ type, name, folder, path: storedPath }) => {
    const ref = { type, name };
    const id = key(ref);
    const dir = gmaTabs[type];
    const path = storedPath?.replaceAll("\\", "/") || dir + "/" + name + "/" + name + ".yy";
    const title = registry[type].label;
    return { id, ref, path, title, favorite: stars.has(id), recent: edits.get(id),
      name: normalize(name), text: normalize([name, title, type, dir, path, folder].join(" ")) };
  }).sort((a, b) => Number(b.favorite) - Number(a.favorite) ||
    (a.recent ?? recent.length) - (b.recent ?? recent.length) || names.compare(a.name, b.name));
}

export function searchResources(index: ReturnType<typeof indexResources>, query: string) {
  const term = normalize(query.trim().replaceAll("\\", "/"));
  if (!term) return index;
  const words = term.split(/\s+/);
  const buckets: (typeof index)[] = [[], [], [], []];
  for (const item of index) {
    if (!words.every(word => item.text.includes(word))) continue;
    const rank = item.name === term ? 0 : item.name.startsWith(term) ? 1 : item.name.includes(term) ? 2 : 3;
    buckets[rank].push(item);
  }
  return buckets.flat();
}
