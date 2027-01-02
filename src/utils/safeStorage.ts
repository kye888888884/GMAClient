export function safeStorageGet(storage: Storage | null | undefined, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function safeStorageSet(storage: Storage | null | undefined, key: string, value: string): boolean {
  try {
    storage?.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function safeStorageRemove(storage: Storage | null | undefined, key: string): void {
  try {
    storage?.removeItem(key);
  } catch {
    // Ignore storage access errors in restricted browser contexts.
  }
}

export const KEEPALIVE_MAX_BYTES = 60_000;

export function sendKeepaliveJson(url: string, body: string, method: "POST" | "PUT" = "POST"): boolean {
  if (!url || new Blob([body]).size > KEEPALIVE_MAX_BYTES) return false;
  void fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body,
    keepalive: true
  }).catch(() => {});
  return true;
}
