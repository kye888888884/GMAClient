import fs from "node:fs";
import path from "node:path";
import { parseGmJson } from "../gmYySchema.js";

export function problem(message, status = 422) {
  throw Object.assign(new Error(message), { status });
}

const MiB = 1024 ** 2;
// A public model token only selects an entry already in IncludedFiles.
export const isIncludedModel = key => typeof key==="string" &&
  /^[\p{L}\d_-]{1,64}\/[\p{L}\d_-][\p{L}\d_ -]{0,79}\.(?:smf|obj)$/iu.test(key);
const decoder = new TextDecoder("utf-8", { fatal: true });
export const canonical = key => process.platform === "win32" ? key.toLowerCase() : key;
const stamp = stat => stat ? [stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join("/") : "-";

// This reader runs in the project index worker. The browser can only request
// registered IDs. Never resolve a caller-provided filesystem path.
export class ProjectFiles {
  entries = new Map();
  weight = 0;
  opened = 0;
  readBytes = 0;
  constructor(root, trackEarly = false) {
    this.root = fs.realpathSync.native(root);
    if (trackEarly) this.early = new Map();
  }
  // Only needed when preview opens before the initial watcher crawl ends.
  // Re-stat the files we actually used rather than restarting a live game
  // unconditionally, or missing a save in an unwatched subdirectory.
  verifyEarly() {
    const changed = [];
    const early = this.early;
    this.early = undefined;
    if (!early) return changed;
    for (const { file, target, signature } of early.values()) {
      const latest = fs.lstatSync(target, { throwIfNoEntry:false });
      if (stamp(latest)!==signature) changed.push(file);
      if (changed.length > 128) return null;
    }
    return changed;
  }
  drop(key) {
    const item = this.entries.get(key);
    if (item) this.weight -= item.bytes;
    this.entries.delete(key);
  }
  invalidate(paths) {
    if (!paths) { this.entries.clear(); this.early?.clear(); this.weight = 0; return; }
    for (const file of paths) {
      this.early?.delete(canonical(file));
      this.drop(canonical(file));
    }
  }
  read(file, { optional = false, header = 0, limit = 16 * MiB, info } = {}) {
    let target = this.root;
    let stat;
    const parts = file.split("/");
    for (const part of parts) {
      if (!part || part === "." || part === ".." || /[\\:\0]/.test(part) || /[ .]$/.test(part)) problem("잘못된 프로젝트 파일 경로입니다.");
      target = path.join(target, part);
      stat = fs.lstatSync(target, { throwIfNoEntry: false });
      if (!stat) {
        this.early?.set(canonical(file), { file, target, signature:"-" });
        if (optional) return;
        problem("파일이 아직 준비되지 않았습니다. " + file);
      }
      if (stat.isSymbolicLink()) problem("링크된 프로젝트 파일을 읽을 수 없습니다. " + file, 403);
    }
    if (!stat.isFile()) problem("일반 파일만 읽을 수 있습니다. " + file);
    this.early?.set(canonical(file), { file, target, signature:stamp(stat) });
    if (!header && stat.size > limit) problem("파일 크기를 확인하세요. " + file);
    if (info) info.bytes = stat.size;
    const fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const before = fs.fstatSync(fd);
      if (!before.isFile() || before.dev !== stat.dev || before.ino !== stat.ino || before.size !== stat.size) {
        problem("저장 중인 파일입니다. " + file, 409);
      }
      const data = Buffer.allocUnsafeSlow(header ? Math.min(header, before.size) : before.size);
      let n = 0;
      while (n < data.length) {
        const got = fs.readSync(fd, data, n, data.length - n, n);
        if (!got) problem("파일 읽기가 중단됐습니다. " + file, 409);
        n += got;
      }
      const after = fs.fstatSync(fd);
      if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) problem("변경 중인 파일입니다. " + file, 409);
      this.opened++;
      this.readBytes += data.length;
      return data;
    } finally { fs.closeSync(fd); }
  }
  cached(file, load) {
    const key = canonical(file);
    const current = this.entries.get(key);
    if (current) {
      this.entries.delete(key);
      this.entries.set(key, current);
      return current.value;
    }
    const start = this.readBytes;
    const value = load();
    const bytes = 128 + (this.readBytes - start) * 3;
    if (bytes <= 32 * MiB) {
      this.entries.set(key, { bytes, value });
      this.weight += bytes;
      while (this.weight > 48 * MiB || this.entries.size > 16384) this.drop(this.entries.keys().next().value);
    }
    return value;
  }
  text(file, optional = false) {
    return this.cached(file, () => {
      const data = this.read(file, { optional, limit: 4 * MiB });
      if (!data) return;
      try { return decoder.decode(data); }
      catch { problem("UTF-8 텍스트를 확인하세요. " + file); }
    });
  }
  yy(file, optional = false) {
    return this.cached(file, () => {
      const data = this.read(file, { optional, limit: 32 * MiB });
      if (!data) return;
      try { return parseGmJson(decoder.decode(data)); }
      catch { problem("GameMaker 문서를 읽지 못했습니다. " + file); }
    });
  }
  fontImage(file) {
    return this.cached(file, () => {
      const h = this.read(file, { optional: true, header: 24 });
      if (!h) return;
      if (h.length !== 24 || h.readUInt32BE(0) !== 0x89504e47) problem("폰트 이미지를 확인하세요. " + file);
      return { path: file, w: h.readUInt32BE(16), h: h.readUInt32BE(20) };
    });
  }
  duration(file) {
    return this.cached(file, () => {
      const info = {};
      const h = this.read(file, { optional: true, header: 4096, info });
      if (!h || h.length < 12) return 0;
      if (h.toString("ascii", 8, 12) !== "WAVE") {
        // Extensionless MPEG-1 Layer III is common in older projects. Read a
        // Xing frame count when present and estimate CBR duration otherwise.
        const start = h.toString("ascii", 0, 3) === "ID3"
          ? 10 + h.subarray(6,10).reduce((n,v) => n*128 + (v&127),0) : 0;
        if (start+4>h.length || h[start]!==255 || (h[start+1]&254)!==250) return 0;
        const rate = [44100,48000,32000][(h[start+2]>>2)&3];
        const kbps = [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320][h[start+2]>>4];
        const tag = start + 4 + (h[start+3]>>6===3 ? 17 : 32);
        if (rate && tag+12<=h.length && ["Xing","Info"].includes(h.toString("ascii",tag,tag+4)) && (h[tag+7]&1)) {
          return h.readUInt32BE(tag+8)*1152/rate;
        }
        return kbps ? (info.bytes-start)*8/(1000*kbps) : 0;
      }
      let rate = 0;
      for (let i = 12; i + 8 <= h.length;) {
        const kind = h.toString("ascii", i, i + 4);
        const n = h.readUInt32LE(i + 4);
        if (kind === "fmt " && i + 20 <= h.length) rate = h.readUInt32LE(i + 16);
        if (kind === "data" && rate) return n / rate;
        i += 8 + n + (n & 1);
      }
      return 0;
    });
  }
}
