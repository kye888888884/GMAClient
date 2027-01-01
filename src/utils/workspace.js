import { bindResourceHistory, recordResourceChanges } from "../editor-shell/resourceHistory";

const request = window.fetch.bind(window);
const clientId = crypto.getRandomValues(new Uint32Array(4)).join("-");
let projectKey = "";

// Bind this editor document to one server generation. In-flight saves from
// other windows or an old document must never land in the new project.
export function bindWorkspace({ workspaceId, activeProject }) {
  projectKey = activeProject?.yypPath ?? "";
  bindResourceHistory(projectKey ? projectSetting("gm.resourceHistory.v1") : "");
  window.fetch = (input, options) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (url.origin !== location.origin || !/^\/(?:api\/)?local\//.test(url.pathname)) return request(input, options);
    const headers = new Headers(options?.headers ?? input?.headers);
    headers.set("X-GMA-Workspace", workspaceId);
    headers.set("X-GMA-Client", clientId);
    return request(input, { ...options, headers });
  };
}

export const projectSetting = name => name + ":" + projectKey;

// Never rebind an existing document to a different root. Old fetches and
// keepalive saves must keep their generation even while the tab reloads.
export function watchWorkspace(initial, { flush, dirty, files, studioSaved, stale }) {
  let stream, holding = false, closed = false, connected = false;
  const hold = value => {
    if (holding === value) return;
    holding = value;
    document.body.inert = value;
    // Modal dialogs are in the browser top layer and escape ancestor inertness.
    for (const dialog of document.querySelectorAll("dialog[open]")) dialog.inert = value;
  };
  function connect() {
    if (closed) return;
    stream = new EventSource("/local/workspace/events" + (files ? "?studio=1" : ""));
    stream.onmessage = async event => {
      if (closed || event.target !== stream) return;
      const data = JSON.parse(event.data);
      if (data.workspaceId !== initial.workspaceId) {
        close();
        if (dirty() || drafts.size) stale?.();
        else location.reload();
        return;
      }
      if (data.kind === "prepare" || data.kind === "hold") {
        document.activeElement?.blur();
        hold(true);
        if (data.kind === "hold") return;
        let ok = false;
        try {
          // Let the final input's blur handler publish its state before saving.
          await Promise.resolve();
          ok = await flush();
        } catch (error) { console.error(error); }
        await workspaceRequest("ready", { id:data.id, key:data.key, ok }).catch(() => {});
      } else if (data.kind === "settled") hold(false);
      else if (data.kind === "status") {
        hold(data.pending);
        if (connected) files?.({ kind:"reconnect" });
        connected = true;
      } else if (data.kind === "resources") {
        recordResourceChanges(data.id, data.changes);
        const changes = data.changes.filter(item => data.sender !== clientId || item.removed || item.renamedTo);
        if (!changes.length) return;
        window.dispatchEvent(new CustomEvent("gma:resource-changes", { detail:changes }));
        const paths = changes.flatMap(({ dir, name, renamedTo }) =>
          [name, renamedTo].filter(Boolean).map(id => dir + "/" + id + "/" + id + ".yy"));
        studioSaved?.({ agentChange: { id:data.id, paths } });
      } else if (data.kind === "studioSaved") studioSaved?.(data);
      else if (data.kind === "files" || data.kind === "studioSettings") files?.(data);
    };
    stream.onerror = () => hold(false);
  }
  function hide() { stream?.close(); hold(false); }
  function show(event) { if (event.persisted) connect(); }
  function close() {
    closed = true;
    hide();
    window.removeEventListener("pagehide", hide);
    window.removeEventListener("pageshow", show);
  }
  window.addEventListener("pagehide", hide);
  window.addEventListener("pageshow", show);
  connect();
  return close;
}

export async function workspaceRequest(action, body, method = body ? "POST" : "GET") {
  const response = await fetch("/local/workspace/" + action, {
    method, cache: "no-store",
    ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "프로젝트 요청을 처리하지 못했습니다.");
  return result;
}

const drafts = new Map();
const metaUrl = (kind, name) => "/local/metadata/" + kind + "/" + encodeURIComponent(name);

export async function readMetadata(kind, name) {
  const url = metaUrl(kind, name);
  if (drafts.has(url)) return drafts.get(url).value;
  try {
    const response = await fetch(url, { cache: "no-store" });
    return response.ok ? (await response.json()).value : null;
  } catch { return null; }
}

async function save(url, entry) {
  clearTimeout(entry.timer);
  if (entry.pending) return entry.pending;
  entry.pending = (async () => {
    do {
      const value = entry.value;
      const response = await fetch(url, {
        method: "PUT", keepalive: true, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value })
      });
      if (!response.ok) throw new Error("프로젝트 보기 설정을 저장하지 못했습니다.");
      if (entry.value === value) break;
    } while (true);
    clearTimeout(entry.timer);
    drafts.delete(url);
  })().finally(() => { entry.pending = null; });
  return entry.pending;
}

export function writeMetadata(kind, name, value) {
  if (!name) return;
  const url = metaUrl(kind, name);
  const entry = drafts.get(url) ?? {};
  drafts.set(url, entry);
  entry.value = value;
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => save(url, entry).catch(console.error), 700);
}

export const flushMetadata = () => Promise.all([...drafts].map(([url, entry]) => save(url, entry)));
window.addEventListener("pagehide", () => void flushMetadata().catch(console.error));
