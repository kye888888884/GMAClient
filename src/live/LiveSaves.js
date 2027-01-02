// The path identifies a local project across bridge generations. Virtual
// filenames are opaque IndexedDB keys, never interpreted as filesystem paths.
let connection;
function openDatabase() {
  if (!connection) {
    connection = new Promise((resolve, reject) => {
      const request = indexedDB.open("gma-live-saves", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("files");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        db.onclose = () => { connection = undefined; };
        db.onversionchange = () => { db.close(); connection = undefined; };
        resolve(db);
      };
    }).catch(error => { connection = undefined; throw error; });
  }
  return connection;
}

export class LiveSaves {
  constructor(yypPath, warn) {
    this.project = yypPath.replaceAll("\\", "/").toLowerCase();
    this.warn = warn;
  }
  // A worker replacement can replay menu input. Start that replay with the
  // original slots so a new-game selection cannot turn into a load or delete.
  read() {
    return this.initial ??= this.load();
  }
  async load() {
    try {
      const db = this.db = await openDatabase();
      // IndexedDB serializes this read behind earlier write transactions,
      // including a save from a preview that was just closed.
      const entries = await new Promise((resolve, reject) => {
        const tx = db.transaction("files");
        const range = IDBKeyRange.bound([this.project], [this.project, []]);
        const request = tx.objectStore("files").getAll(range);
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error);
      });
      this.warn("");
      return entries;
    } catch {
      // Do not overwrite existing slots with defaults after a failed read.
      this.db = undefined;
      this.warn("이전 라이브 세이브를 읽지 못했습니다. 이번 실행에서는 임시 저장만 가능합니다.");
    }
  }
  write(entries) {
    if (!this.db) return;
    const failed = () => this.warn("라이브 세이브를 보관하지 못했습니다. 브라우저 저장 공간과 권한을 확인하세요.");
    let tx;
    try {
      tx = this.db.transaction("files", "readwrite");
      tx.onabort = failed;
      const files = tx.objectStore("files");
      for (const entry of entries) {
        const key = [this.project, entry.kind, entry.path];
        if (entry.value === null) files.delete(key);
        else files.put(entry, key);
      }
    } catch {
      tx?.abort();
      failed();
    }
  }
}
