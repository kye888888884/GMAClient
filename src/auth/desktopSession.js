// Keep the token out of plaintext web storage. The browser holds a non-exportable
// key for this origin. Server validation and revocation remain authoritative.
async function browserKey(create) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("gma-desktop", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("keys");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const candidate = create && await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]
    );
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("keys", create ? "readwrite" : "readonly");
      const store = tx.objectStore("keys");
      const read = store.get("login");
      read.onsuccess = () => { if (!read.result && create) store.put(candidate, "login"); };
      tx.oncomplete = () => resolve(read.result || candidate);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

const encode = text => new TextEncoder().encode(text);
const params = (iv, scope, expiresAt) => ({ name: "AES-GCM", iv, additionalData: encode(JSON.stringify([scope, expiresAt])) });

export async function sealSession(scope, token, expiresAt) {
  const key = await browserKey(true);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(params(iv, scope, expiresAt), key, encode(token));
  return JSON.stringify({ iv: [...iv], data: [...new Uint8Array(data)], expiresAt });
}

export async function openSession(scope, saved) {
  const { iv, data, expiresAt } = JSON.parse(saved);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return null;
  const key = await browserKey(false);
  if (!key) return null;
  const plain = await crypto.subtle.decrypt(params(new Uint8Array(iv), scope, expiresAt), key, new Uint8Array(data));
  return { token: new TextDecoder().decode(plain), expiresAt };
}
