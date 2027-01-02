import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

const RETRYABLE_CODES = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);
const RETRY_DELAYS_MS = [10, 15, 25, 40, 60, 80, 100];
const sleepArray = new Int32Array(new SharedArrayBuffer(4));
const selfWriteObservers = new Set();

function sleepSync(ms) {
  Atomics.wait(sleepArray, 0, 0, ms);
}

export function registerSelfWriteObserver(observer) {
  if (typeof observer !== "function") return () => {};
  selfWriteObservers.add(observer);
  return () => { selfWriteObservers.delete(observer); };
}

export function notifySelfWrite(filePath) {
  if (!filePath || !selfWriteObservers.size) return;
  const resolved = path.resolve(filePath);
  for (const observer of selfWriteObservers) {
    try { observer(resolved); } catch { /* Observer errors must not fail disk writes. */ }
  }
}

export function renameWithRetrySync(from, to) {
  let lastError;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      fs.renameSync(from, to);
      notifySelfWrite(to);
      return;
    } catch (error) {
      lastError = error;
      if (!RETRYABLE_CODES.has(error?.code) || attempt === RETRY_DELAYS_MS.length) throw error;
      sleepSync(RETRY_DELAYS_MS[attempt]);
    }
  }
  throw lastError;
}

export async function renameWithRetry(from, to) {
  let lastError;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      await fs.promises.rename(from, to);
      notifySelfWrite(to);
      return;
    } catch (error) {
      lastError = error;
      if (!RETRYABLE_CODES.has(error?.code) || attempt === RETRY_DELAYS_MS.length) throw error;
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
    }
  }
  throw lastError;
}

export function rmWithRetrySync(target, options = { force: true }) {
  let lastError;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      fs.rmSync(target, options);
      notifySelfWrite(target);
      return;
    } catch (error) {
      lastError = error;
      if (!RETRYABLE_CODES.has(error?.code) || attempt === RETRY_DELAYS_MS.length) throw error;
      sleepSync(RETRY_DELAYS_MS[attempt]);
    }
  }
  throw lastError;
}

export function rmdirWithRetrySync(target) {
  let lastError;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      fs.rmdirSync(target);
      notifySelfWrite(target);
      return;
    } catch (error) {
      lastError = error;
      if (!RETRYABLE_CODES.has(error?.code) || attempt === RETRY_DELAYS_MS.length) throw error;
      sleepSync(RETRY_DELAYS_MS[attempt]);
    }
  }
  throw lastError;
}

export function writeFileAtomicSync(filePath, data, encoding) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const temp = `${filePath}.${randomUUID()}.tmp`;
  try {
    const options = typeof encoding === "string"
      ? { encoding, flag: "wx" }
      : { ...(encoding && typeof encoding === "object" ? encoding : {}), flag: "wx" };
    fs.writeFileSync(temp, data, options);
    renameWithRetrySync(temp, filePath);
  } finally {
    try { fs.rmSync(temp, { force: true }); } catch { /* Best-effort temp cleanup. */ }
  }
}

export async function writeFileAtomic(filePath, data, encoding) {
  const dir = path.dirname(filePath);
  await fs.promises.mkdir(dir, { recursive: true });
  const temp = `${filePath}.${randomUUID()}.tmp`;
  try {
    const options = typeof encoding === "string"
      ? { encoding, flag: "wx" }
      : { ...(encoding && typeof encoding === "object" ? encoding : {}), flag: "wx" };
    await fs.promises.writeFile(temp, data, options);
    await renameWithRetry(temp, filePath);
  } finally {
    try { await fs.promises.rm(temp, { force: true }); } catch { /* Best-effort temp cleanup. */ }
  }
}

export function writeTextAtomicSync(filePath, text) {
  writeFileAtomicSync(filePath, String(text ?? ""), "utf8");
}

export function writeJsonAtomicSync(filePath, data) {
  writeFileAtomicSync(filePath, JSON.stringify(data, null, 2) + "\n", "utf8");
}
