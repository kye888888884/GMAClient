const request = window.fetch.bind(window);
let projectKey = "";

// Bind this editor document to one server generation. In-flight saves from
// other windows or an old document must never land in the new project.
export function bindWorkspace({ workspaceId, activeProject }) {
  projectKey = activeProject?.yypPath ?? "";
  window.fetch = (input, options) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (url.origin !== location.origin || !/^\/(?:api\/)?local\//.test(url.pathname)) return request(input, options);
    const headers = new Headers(options?.headers ?? input?.headers);
    headers.set("X-GMA-Workspace", workspaceId);
    return request(input, { ...options, headers });
  };
}

export const projectSetting = name => name + ":" + projectKey;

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
