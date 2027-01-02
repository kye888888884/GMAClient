import zlib from "node:zlib";
import path from "node:path";

const MAX_ARCHIVE_ENTRIES = 8000;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;
const MAX_SINGLE_ENTRY_BYTES = 128 * 1024 * 1024;

const PRECOMPRESSED_EXTS = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".ogg", ".mp3", ".m4a",
  ".aac", ".flac", ".zip", ".gz", ".tgz", ".yymps", ".woff", ".woff2"
]);

let crcTable = null;
function computeCrc32(buffer) {
  if (typeof zlib.crc32 === "function") {
    return zlib.crc32(buffer) >>> 0;
  }
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      crcTable[i] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc = crcTable[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function safeArchivePath(rawName) {
  if (typeof rawName !== "string") return null;
  let normalized = rawName.replaceAll("\\", "/").replace(/^\.\/+/, "");
  if (!normalized || normalized.includes("\0")) return null;
  if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) return null;
  const trailingSlash = normalized.endsWith("/");
  const segments = normalized.split("/").filter(Boolean);
  if (!segments.length) return trailingSlash ? "" : null;
  for (const seg of segments) {
    if (seg === "." || seg === ".." || /[\x00-\x1f]/.test(seg)) return null;
  }
  const joined = segments.join("/");
  return trailingSlash ? joined + "/" : joined;
}

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);
  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

/**
 * Create a standard PKZIP archive buffer (UTF-8 aware, DEFLATE/STORE).
 * @param {Array<{ path: string, data: Buffer | string, mtime?: Date }>} entries
 * @returns {Buffer}
 */
export function createZip(entries) {
  if (!Array.isArray(entries)) throw new Error("ZIP 항목 목록이 올바르지 않습니다.");
  const seen = new Set();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const cleanPath = safeArchivePath(entry?.path);
    if (!cleanPath || cleanPath.endsWith("/")) {
      throw new Error(`유효하지 않은 ZIP 경로입니다: ${entry?.path}`);
    }
    const lower = cleanPath.toLowerCase();
    if (seen.has(lower)) {
      throw new Error(`중복된 ZIP 항목입니다: ${cleanPath}`);
    }
    seen.add(lower);

    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data ?? ""), "utf8");
    const nameBuf = Buffer.from(cleanPath, "utf8");
    const crc = computeCrc32(raw);
    const ext = path.posix.extname(cleanPath).toLowerCase();
    const shouldCompress = raw.length >= 64 && !PRECOMPRESSED_EXTS.has(ext);
    let method = 0;
    let payload = raw;
    if (shouldCompress) {
      const deflated = zlib.deflateRawSync(raw, { level: 6 });
      if (deflated.length < raw.length) {
        method = 8;
        payload = deflated;
      }
    }

    const { dosTime, dosDate } = dosDateTime(entry.mtime instanceof Date ? entry.mtime : new Date());
    const flags = 0x0800; // UTF-8 filename encoding

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed: 2.0
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x0314, 4); // version made by: Unix 2.0
    centralHeader.writeUInt16LE(20, 6);     // version needed: 2.0
    centralHeader.writeUInt16LE(flags, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);     // extra length
    centralHeader.writeUInt16LE(0, 32);     // comment length
    centralHeader.writeUInt16LE(0, 34);     // disk number start
    centralHeader.writeUInt16LE(0, 36);     // internal attrs
    centralHeader.writeUInt32LE(0x81a40000, 38); // regular file 0644
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralSize = centralParts.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(seen.size, 8);
  eocd.writeUInt16LE(seen.size, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function findEocdOffset(buffer) {
  const minOffset = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buffer.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buffer.length) return i;
    }
  }
  return -1;
}

/**
 * Safely parse a PKZIP (.yymps / .zip) buffer into a Map<normalizedPath, Buffer>.
 */
export function readZip(buffer, options = {}) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const maxEntries = options.maxEntries ?? MAX_ARCHIVE_ENTRIES;
  const maxTotalBytes = options.maxTotalBytes ?? MAX_TOTAL_UNCOMPRESSED_BYTES;
  const maxSingleBytes = options.maxSingleBytes ?? MAX_SINGLE_ENTRY_BYTES;

  if (buf.length < 22) throw new Error("ZIP 아카이브가 손상되었거나 너무 작습니다.");
  const eocdOffset = findEocdOffset(buf);
  if (eocdOffset < 0) throw new Error("유효한 ZIP(.yymps) 형식이 아닙니다.");

  const diskNumber = buf.readUInt16LE(eocdOffset + 4);
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (diskNumber !== 0) throw new Error("분할 압축 ZIP은 지원하지 않습니다.");
  if (totalEntries > maxEntries) throw new Error(`ZIP 항목 수가 한도(${maxEntries})를 초과했습니다.`);
  if (cdOffset + cdSize > buf.length) throw new Error("ZIP 중앙 디렉터리 오프셋이 범위를 벗어났습니다.");

  const files = new Map();
  let totalUncompressed = 0;
  let pos = cdOffset;

  for (let idx = 0; idx < totalEntries; idx++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error("ZIP 중앙 디렉터리 헤더가 손상되었습니다.");
    }
    const versionMadeBy = buf.readUInt16LE(pos + 4);
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const expectedCrc = buf.readUInt32LE(pos + 16);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const externalAttrs = buf.readUInt32LE(pos + 38);
    const localOffset = buf.readUInt32LE(pos + 42);

    if (pos + 46 + nameLen + extraLen + commentLen > buf.length) {
      throw new Error("ZIP 항목 메타데이터가 손상되었습니다.");
    }

    const rawName = buf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
    pos += 46 + nameLen + extraLen + commentLen;

    if (flags & 0x0001) {
      throw new Error(`암호화된 ZIP 항목은 지원하지 않습니다: ${rawName}`);
    }

    // Reject Unix symlinks (mode 0120000)
    const creatorOs = versionMadeBy >> 8;
    const unixMode = (externalAttrs >>> 16) & 0xf000;
    if (creatorOs === 3 && unixMode === 0xa000) {
      throw new Error(`보안상 심볼릭 링크 항목은 허용되지 않습니다: ${rawName}`);
    }

    const cleanPath = safeArchivePath(rawName);
    if (cleanPath === null) {
      throw new Error(`허용되지 않는 아카이브 경로입니다: ${rawName}`);
    }
    if (!cleanPath || cleanPath.endsWith("/")) continue;

    if (uncompSize > maxSingleBytes) {
      throw new Error(`항목 크기가 한도를 초과했습니다: ${cleanPath}`);
    }
    totalUncompressed += uncompSize;
    if (totalUncompressed > maxTotalBytes) {
      throw new Error("압축 해제 총 크기가 보안 한도를 초과했습니다.");
    }

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`ZIP 로컬 파일 헤더가 손상되었습니다: ${cleanPath}`);
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buf.length) {
      throw new Error(`ZIP 압축 데이터가 범위를 벗어났습니다: ${cleanPath}`);
    }

    const compressed = buf.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) {
      data = Buffer.from(compressed);
    } else if (method === 8) {
      data = zlib.inflateRawSync(compressed, { maxOutputLength: maxSingleBytes });
    } else {
      throw new Error(`지원하지 않는 ZIP 압축 방식(${method})입니다: ${cleanPath}`);
    }

    if (data.length !== uncompSize) {
      throw new Error(`ZIP 항목 크기가 일치하지 않습니다: ${cleanPath}`);
    }
    const actualCrc = computeCrc32(data);
    if (actualCrc !== expectedCrc) {
      throw new Error(`ZIP CRC-32 체크섬 불일치: ${cleanPath}`);
    }
    files.set(cleanPath, data);
  }

  return files;
}

function parseOctal(buf, start, length) {
  const slice = buf.subarray(start, start + length);
  // Handle GNU base-256 binary encoding (high bit set on first byte)
  if (slice.length > 0 && (slice[0] & 0x80) !== 0) {
    let val = 0;
    for (let i = 1; i < slice.length; i++) {
      val = val * 256 + slice[i];
    }
    return val;
  }
  const str = slice.toString("ascii").replace(/\0.*$/, "").trim();
  if (!str) return 0;
  const parsed = Number.parseInt(str, 8);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseNullString(buf, start, length) {
  const slice = buf.subarray(start, start + length);
  const zero = slice.indexOf(0);
  return (zero >= 0 ? slice.subarray(0, zero) : slice).toString("utf8");
}

function parsePaxRecords(buf) {
  const result = {};
  let offset = 0;
  while (offset < buf.length) {
    const space = buf.indexOf(0x20, offset);
    if (space < 0) break;
    const len = Number.parseInt(buf.subarray(offset, space).toString("ascii"), 10);
    if (!Number.isFinite(len) || len <= 0 || offset + len > buf.length) break;
    const line = buf.subarray(space + 1, offset + len - 1).toString("utf8");
    const eq = line.indexOf("=");
    if (eq > 0) {
      result[line.slice(0, eq)] = line.slice(eq + 1);
    }
    offset += len;
  }
  return result;
}

export function isGzipBuffer(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b;
}

export function isZipBuffer(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b;
}

/**
 * Safely parse a .tgz / .tar.gz / .tar buffer into a Map<normalizedPath, Buffer>.
 * Rejects symlinks, hardlinks, and path traversal.
 */
export function readTarGz(buffer, options = {}) {
  const input = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const maxEntries = options.maxEntries ?? MAX_ARCHIVE_ENTRIES;
  const maxTotalBytes = options.maxTotalBytes ?? MAX_TOTAL_UNCOMPRESSED_BYTES;
  const maxSingleBytes = options.maxSingleBytes ?? MAX_SINGLE_ENTRY_BYTES;
  const stripPackagePrefix = options.stripPackagePrefix === true;

  const tar = isGzipBuffer(input)
    ? zlib.gunzipSync(input, { maxOutputLength: maxTotalBytes })
    : input;

  const files = new Map();
  let offset = 0;
  let totalBytes = 0;
  let entryCount = 0;
  let paxGlobal = {};
  let paxNext = null;
  let gnuLongName = null;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    offset += 512;

    // Two consecutive 512-byte zero blocks mark EOF
    let allZero = true;
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) { allZero = false; break; }
    }
    if (allZero) break;

    const typeByte = header[156];
    const typeFlag = typeByte === 0 ? "0" : String.fromCharCode(typeByte);
    let size = parseOctal(header, 124, 12);
    if (paxNext?.size !== undefined) {
      const paxSize = Number(paxNext.size);
      if (Number.isFinite(paxSize) && paxSize >= 0) size = paxSize;
    }

    const dataStart = offset;
    const dataEnd = dataStart + size;
    const paddedEnd = dataStart + Math.ceil(size / 512) * 512;
    if (dataEnd > tar.length) {
      throw new Error("TAR 아카이브 데이터가 잘렸거나 손상되었습니다.");
    }
    offset = paddedEnd;

    if (typeFlag === "g") {
      paxGlobal = { ...paxGlobal, ...parsePaxRecords(tar.subarray(dataStart, dataEnd)) };
      continue;
    }
    if (typeFlag === "x") {
      paxNext = parsePaxRecords(tar.subarray(dataStart, dataEnd));
      continue;
    }
    if (typeFlag === "L") {
      gnuLongName = tar.subarray(dataStart, dataEnd).toString("utf8").replace(/\0+$/, "");
      continue;
    }

    let rawName = gnuLongName
      ?? paxNext?.path
      ?? paxGlobal?.path
      ?? (() => {
        const namePart = parseNullString(header, 0, 100);
        const prefixPart = parseNullString(header, 345, 155);
        return prefixPart ? `${prefixPart}/${namePart}` : namePart;
      })();

    paxNext = null;
    gnuLongName = null;

    if (typeFlag === "5") continue; // directory
    if (typeFlag === "1" || typeFlag === "2") {
      throw new Error(`보안상 TAR 링크 항목은 허용되지 않습니다: ${rawName}`);
    }
    if (typeFlag !== "0") continue; // skip special metadata entries (e.g. PaxHeader)

    if (stripPackagePrefix) {
      rawName = rawName.replace(/^\.?\/?package\//i, "");
    }
    const cleanPath = safeArchivePath(rawName);
    if (cleanPath === null) {
      throw new Error(`허용되지 않는 TAR 경로입니다: ${rawName}`);
    }
    if (!cleanPath || cleanPath.endsWith("/")) continue;

    entryCount += 1;
    if (entryCount > maxEntries) throw new Error(`TAR 항목 수가 한도(${maxEntries})를 초과했습니다.`);
    if (size > maxSingleBytes) throw new Error(`TAR 항목 크기가 한도를 초과했습니다: ${cleanPath}`);
    totalBytes += size;
    if (totalBytes > maxTotalBytes) throw new Error("TAR 압축 해제 총 크기가 보안 한도를 초과했습니다.");

    files.set(cleanPath, Buffer.from(tar.subarray(dataStart, dataEnd)));
  }

  return files;
}
