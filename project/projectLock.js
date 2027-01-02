import { AsyncLocalStorage } from "node:async_hooks";

// Re-entrant async mutex keyed by AsyncLocalStorage so nested in-process calls
// (e.g. an agent tool or route invoking an internal CRUD handler) never deadlock.
export function createAsyncMutex() {
  const storage = new AsyncLocalStorage();
  const token = Symbol("mutex");
  let tail = Promise.resolve();
  let activeCount = 0;

  return {
    get locked() {
      return activeCount > 0;
    },
    get activeCount() {
      return activeCount;
    },
    isHeldInCurrentContext() {
      return storage.getStore() === token;
    },
    run(action) {
      if (storage.getStore() === token) {
        return Promise.resolve().then(action);
      }
      activeCount += 1;
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      const previous = tail;
      tail = previous.then(() => gate);
      return previous
        .then(() => storage.run(token, action))
        .finally(() => {
          activeCount -= 1;
          release();
        });
    }
  };
}

export function createProjectLocks() {
  return {
    write: createAsyncMutex(),
    chat: createAsyncMutex()
  };
}
