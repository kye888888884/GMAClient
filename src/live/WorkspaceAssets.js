const endpoint = "/api/local/live/";
const backoff = [250, 600, 1500, 3000, 8000];

export function patchCode(code, changes) {
  const project = { ...code.project };
  const groups = new Map();
  for (const { kind, name, field, text } of changes) {
    if (!["objects", "scripts", "shaders", "timelines"].includes(kind)) throw new Error("변경 종류를 확인하세요.");
    if (!groups.has(kind)) {
      project[kind] = [...project[kind]];
      groups.set(kind, new Map(project[kind].map((item, i) => [item.name, i])));
    }
    const index = groups.get(kind).get(name);
    if (index == null) throw new Error("리소스 구성이 변경되었습니다.");
    const old = project[kind][index];
    const group = kind === "objects" ? "events" : kind === "timelines" ? "moments" : null;
    project[kind][index] = group
      ? { ...old, [group]: { ...old[group], [field]: text } }
      : { ...old, [field]: text };
  }
  return { ...code, project };
}

class FrameCache {
  values = new Map();
  bytes = 0;
  get(key) {
    const value = this.values.get(key);
    if (value) {
      this.values.delete(key);
      this.values.set(key, value);
    }
    return value;
  }
  set(key, value) {
    if (this.values.has(key) || value.byteLength > 32 * 1024 ** 2) return;
    this.values.set(key, value);
    this.bytes += value.byteLength;
    while (this.bytes > 32 * 1024 ** 2 || this.values.size > 4096) {
      const [old, data] = this.values.entries().next().value;
      this.values.delete(old);
      this.bytes -= data.byteLength;
    }
  }
}

// One provider belongs to one immutable workspace generation. No project paths
// are sent by the UI. Numeric media IDs are valid only at the requested revision.
export class WorkspaceAssets {
  constructor(workspaceId, handlers) {
    this.workspaceId = workspaceId;
    this.handlers = handlers;
    this.cache = new FrameCache();
    this.images = new Map();
    this.changes = new Map();
    this.pendingImages = new Map();
    this.selected = "";
    this.failures = 0;
    this.wanted = -1;
    this.sequence = 0;
    this.closed = false;
    this.onVisibility = () => {
      if (document.hidden) {
        this.disconnect();
        this.handlers.connection("hidden");
      } else this.connect();
    };
  }
  async fetch(op, params, signal, method = "GET") {
    const url = endpoint + op + "?" + new URLSearchParams(params);
    const res = await fetch(url, { method, cache: "no-store", signal, headers: { "X-GMA-Workspace": this.workspaceId } });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw Object.assign(new Error(res.status === 404 && op === "snapshot"
        ? "라이브 API가 없습니다. 로컬 브리지를 업데이트한 뒤 다시 시작하세요."
        : data.error || "리소스 읽기 실패 (" + res.status + ")"), { status: res.status });
    }
    return res;
  }
  start() {
    document.addEventListener("visibilitychange", this.onVisibility);
    this.onVisibility();
  }
  disconnect() {
    clearTimeout(this.retry);
    this.events?.close();
    this.events = null;
  }
  connect() {
    this.disconnect();
    if (this.closed || document.hidden) return;
    const stream = new EventSource(endpoint + "events?workspace=" + encodeURIComponent(this.workspaceId));
    this.events = stream;
    const unavailable = () => {
      if (this.events !== stream) return;
      this.disconnect();
      this.handlers.connection("offline");
      this.retry = setTimeout(() => this.connect(), backoff[Math.min(this.failures++, backoff.length - 1)]);
    };
    this.retry = setTimeout(unavailable, 10000);
    stream.onerror = unavailable;
    stream.onmessage = event => {
      if (this.events !== stream) return;
      let data;
      try { data = JSON.parse(event.data); } catch { unavailable(); return; }
      if (data.workspaceId !== this.workspaceId || data.kind === "closed") {
        this.close();
        this.handlers.connection("stale");
        return;
      }
      if (!Number.isSafeInteger(data.revision)) return unavailable();
      clearTimeout(this.retry);
      this.retry = setTimeout(unavailable, 40000);
      this.failures = 0;
      if (data.kind === "interrupted" || data.interrupted) this.handlers.connection("retrying");
      else if (data.kind === "hello" || data.kind === "ready") this.handlers.connection("online");
      this.wanted = Math.max(this.wanted, data.revision);
      if (data.revision <= (this.current?.revision ?? -1)) return;
      if (data.paths) this.changes.set(data.revision, data.paths);
      // Let the in-flight request finish. An older result is discarded below.
      // Cancelling HTTP alone cannot interrupt a synchronous worker index scan.
      if (this.request && this.recover == null) return;
      if (data.kind === "heartbeat" && this.failedRevision === data.revision) return;
      this.refresh(false);
    };
    // A previous bridge version may not expose SSE yet. Surface the HTTP
    // diagnostic even if EventSource only reports a generic network error.
    if (!this.current && !this.request) this.refresh(true);
  }
  choose(room) {
    this.selected = room;
    this.refresh(true);
  }
  async rescan() {
    if (this.closed) return;
    this.rescanning?.abort();
    const { signal } = this.rescanning = new AbortController();
    try {
      const response = await this.fetch("rescan", {}, AbortSignal.any([signal, AbortSignal.timeout(10000)]), "POST");
      const { revision } = await response.json();
      // If SSE is offline or slower than HTTP, fetch the new revision here.
      if (signal.aborted || this.closed || this.wanted >= revision) return;
      this.wanted = revision;
      this.refresh(true);
    } catch (error) {
      if (!signal.aborted && !this.closed) this.handlers.error(error.message);
    }
  }
  refresh(full = true) {
    if (this.closed) return;
    if (full) this.forceSnapshot = true;
    clearTimeout(this.recover);
    this.recover = null;
    this.request?.abort();
    const request = this.request = new AbortController();
    const sequence = ++this.sequence;
    const signal = request.signal;
    this.handlers.pending();
    const attempt = async n => {
      if (signal.aborted || this.closed) return;
      this.recover = null;
      const wanted = this.wanted;
      try {
        const params = { room: this.selected };
        if (!full && this.current && !this.forceSnapshot) params.since = this.current.revision;
        const response = await this.fetch("snapshot", params, AbortSignal.any([signal, AbortSignal.timeout(35000)]));
        const data = await response.json();
        if (this.sequence !== sequence || signal.aborted) return;
        if (!Number.isSafeInteger(data.revision)) throw new Error("프로젝트 버전을 확인하세요.");
        if (data.revision < this.wanted) throw Object.assign(new Error("새 리소스 버전을 기다리고 있습니다."), {status:409});
        if (data.type === "images" || data.type === "code") {
          const code = data.patch ? patchCode(this.current.code, data.patch) : this.current.code;
          for (const { path, stamp } of data.changed ?? []) {
            const item = this.images.get(path);
            if (!item) throw new Error("이미지 목록이 변경되었습니다.");
            this.images.set(path, { id:item.id, key:path + ":" + stamp });
            this.pendingImages.set(path,data.revision);
          }
          this.current = { ...this.current, code, revision: data.revision, stats: data.stats };
        } else {
          if (data.type !== "snapshot") throw new Error("라이브 스냅샷을 확인하세요.");
          this.adopt(data);
          if (this.selected && this.selected !== data.code.project.room) this.selected = "";
          this.forceSnapshot = false;
        }
        this.request = null;
        this.failedRevision = null;
        this.handlers.update(this.current, data.patch, data.changed?.map(s=>s.path));
      } catch (error) {
        if (signal.aborted || this.closed) return;
        if (this.wanted > wanted) return attempt(0);
        if (error.status !== 409) this.forceSnapshot = true;
        if (n < 3 && ![400,403,404].includes(error.status)) {
          this.recover = setTimeout(() => attempt(n + 1), [90, 220, 550][n]);
          return;
        }
        this.request = null;
        this.failedRevision = this.wanted;
        this.handlers.error(error.message);
      }
    };
    void attempt(0);
  }
  // The Studio snapshot also carries editable placements and room metadata.
  // Both hosts page textures, models, sounds and subsequent rooms identically.
  adopt(data) {
    if (this.current?.pack.assets !== data.assets) {
      const images = new Map(data.images.map(({ path, stamp }, id) => [path, { id, key: path + ":" + stamp }]));
      if (this.current) for (const [path,item] of images) {
        if (this.images.get(path)?.key !== item.key) this.pendingImages.set(path,data.revision);
      }
      this.images = images;
    }
    const assets = data.assets.rooms.length ? data.assets : { ...data.assets,
      rooms: data.order.map((name,i) => ({ name, deferred: true,
        width: data.roomSizes?.[i]?.[0] || data.config.width, height: data.roomSizes?.[i]?.[1] || data.config.height,
        colour: 0xff000000, instances: [], layers: [], tiles: [], tileDepths: [] })) };
    const pack = { files: {}, assets, stream: { first: data.first, tilesets: data.tilesets } };
    this.current = { code: data.code, revision: data.revision, stats: data.stats, config: data.config,
      warnings: data.warnings, order: data.order, pack };
  }
  async readBase(signal) {
    signal.throwIfAborted();
    const {pack} = this.current;
    const saves = await this.saves?.read();
    signal.throwIfAborted();
    if (!this.selected || this.selected === pack.stream.first.room.name) return {pack,saves};
    const first = await this.readRoom(this.selected,signal);
    return { pack:{...pack,stream:{...pack.stream,first}},saves };
  }
  writeSaves(entries) {
    this.saves?.write(entries);
  }
  // Compare against the last frame acknowledged by the worker. Several
  // saves (or a failed decode followed by a repair) can share one refresh.
  liveEdit(previous, info) {
    if (!previous) return;
    const edit = {};
    if (previous.pack !== info.pack) {
      const paths = [...this.changes.values()].flat();
      if (paths.some(path => /^(sounds|datafiles|options|fonts)\//i.test(path))) return;
      // IDs stored in globals, arrays and instance fields must stay valid.
      const shape = ({ rooms, sprites, ...rest }) => JSON.stringify({
        ...rest, rooms: rooms.map(r=>r.name), sprites: sprites.map(s=>s.name)
      });
      const { assets, stream } = info.pack;
      if (shape(previous.pack.assets) !== shape(assets)) return;
      edit.rooms = stream;
      if (JSON.stringify(assets.sprites) !== JSON.stringify(previous.pack.assets.sprites)) edit.sprites = assets.sprites;
    }
    if (this.pendingImages.size) edit.images = [...this.pendingImages.keys()].filter(path=>this.images.has(path));
    return edit;
  }
  presented(info) {
    for (const revision of this.changes.keys()) if (revision <= info.revision) this.changes.delete(revision);
    for (const [path,revision] of this.pendingImages) if (revision <= info.revision) this.pendingImages.delete(path);
  }
  async readRoom(name, signal) {
    const { revision } = this.current;
    return (await this.fetch("room", { revision, name }, signal)).json();
  }
  async readModel(name, signal) {
    const { revision } = this.current;
    return (await this.fetch("model", { revision, name }, signal)).arrayBuffer();
  }
  async readSound(name, signal) {
    const { revision } = this.current;
    return (await this.fetch("sound", { revision, name }, signal)).arrayBuffer();
  }
  async readImages(paths, signal) {
    const { revision } = this.current;
    const files = Object.create(null);
    const needed = [];
    for (const path of paths) {
      const entry = this.images.get(path);
      if (!entry) throw new Error("등록되지 않은 이미지입니다. " + path);
      const cached = this.cache.get(entry.key);
      if (cached) files[path] = cached;
      else needed.push({ ...entry, path });
    }
    const batch = async list => {
      if (!list.length) return;
      const ids = list.map(item => item.id).join(",");
      let buffer;
      try {
        buffer = await (await this.fetch("images", { ids, revision }, signal)).arrayBuffer();
      } catch (error) {
        if (error.status !== 413 || list.length === 1) throw error;
        const mid = list.length >> 1;
        await batch(list.slice(0,mid));
        await batch(list.slice(mid));
        return;
      }
      signal.throwIfAborted();
      const view = new DataView(buffer);
      let offset = 0;
      for (const { path, key } of list) {
        const length = view.getUint32(offset, true);
        offset += 4;
        if (length > buffer.byteLength - offset) throw new Error("이미지가 잘렸습니다. " + path);
        // Keep independent backing stores so evicting one large batch actually
        // releases its bytes and sending a frame never clones its siblings.
        const bytes = new Uint8Array(buffer.slice(offset, offset + length));
        files[path] = bytes;
        this.cache.set(key, bytes);
        offset += length;
      }
      if (offset !== buffer.byteLength) throw new Error("이미지 묶음의 길이가 일치하지 않습니다.");
    };
    await batch(needed);
    return files;
  }
  close() {
    this.closed = true;
    this.disconnect();
    document.removeEventListener("visibilitychange", this.onVisibility);
    clearTimeout(this.recover);
    this.request?.abort();
    this.rescanning?.abort();
    this.cache = new FrameCache();
    this.images.clear();
    this.current = null;
  }
}
