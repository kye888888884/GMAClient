import { Worker, parentPort, workerData } from "node:worker_threads";
import { GmlParserManager } from "./gmlParserManager.js";

const GML_WORKER_OP_TIMEOUT_MS = 25_000;

// A single analyzer owns all parser state. Queue updates with queries so that
// completions, diagnostics and saves observe the same project revision.
if (workerData?.gmlService && parentPort) {
  let manager;
  let project;
  parentPort.on("message", async ({ yyp, method, args, changed, rebuild }) => {
    try {
      if (!manager || project !== yyp || rebuild) {
        project = yyp;
        manager = new GmlParserManager(() => project);
      } else if (changed.length && method !== "refresh" && method !== "reloadObjectInParser"
          && !(method === "symbols" && args[0])) {
        await manager.syncSavedFiles(changed);
      }
      let value;
      if (method === "symbols") {
        await manager.initialize(args[0]);
        value = manager.extractProjectSymbols();
      } else {
        value = await manager[method](...args);
      }
      // refresh/updateFile return the analyzer itself, which stays in the worker.
      parentPort.postMessage({ value: value === manager ? undefined : value });
    } catch (error) {
      // A failed batch may have updated only part of the index. Reopen from disk.
      manager = undefined;
      parentPort.postMessage({ error: error.message || String(error) });
    }
  });
}

export function createGmlService(findYyp) {
  let worker;
  let closed = false;
  let tail = Promise.resolve();
  const changed = new Set();
  let rebuild = false;

  // Record writes in query order, without starting a worker or blocking the
  // project write lock. The next non-cancelled query consumes one disk snapshot.
  function invalidate(paths) {
    tail = tail.then(() => {
      if (closed || rebuild) return;
      if (!paths) {
        changed.clear();
        rebuild = true;
      } else {
        for (const id of paths) changed.add(id);
      }
    });
  }

  function terminateWorker(target) {
    if (!target) return;
    if (worker === target) worker = undefined;
    void target.terminate().catch(() => {});
  }

  function enqueue(method, args, cancelled) {
    const run = () => new Promise((resolve, reject) => {
      if (closed || cancelled?.()) return resolve([]);
      const yyp = findYyp();
      if (!worker) {
        worker = new Worker(new URL(import.meta.url), { workerData: { gmlService: true } });
        const current = worker;
        // An idle worker has no request-scoped error listener.
        current.on("error", error => {
          terminateWorker(current);
          console.error("[GML worker]", error);
        });
        current.once("exit", () => { if (worker === current) worker = undefined; });
        current.unref();
      }
      const current = worker;
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        fail(new Error(`GML worker timed out (${method})`));
      }, GML_WORKER_OP_TIMEOUT_MS);
      function cleanup() {
        clearTimeout(timer);
        current.off("message", done);
        current.off("error", fail);
        current.off("exit", exited);
      }
      function done({ value, error }) {
        if (settled) return;
        settled = true;
        cleanup();
        if (error) reject(new Error(error));
        else resolve(value);
      }
      function fail(error) {
        if (settled) return;
        settled = true;
        cleanup();
        terminateWorker(current);
        reject(error);
      }
      function exited(code) { fail(new Error("GML worker exited (" + code + ")")); }
      current.once("message", done);
      current.once("error", fail);
      current.once("exit", exited);
      try {
        current.postMessage({ yyp, method, args, changed: [...changed], rebuild });
        changed.clear();
        rebuild = false;
      }
      catch (error) { fail(error); }
    });
    const result = tail.then(run);
    tail = result.catch(() => {});
    return result;
  }

  return {
    dispose() {
      closed = true;
      const current = worker;
      worker = undefined;
      return current?.terminate();
    },
    invalidate,
    symbols: (refresh, cancelled) => enqueue("symbols", [refresh], cancelled),
    refresh: () => enqueue("refresh", []),
    updateFile: (id, code) => enqueue("updateFile", [id, code]),
    reloadObjectInParser: name => enqueue("reloadObjectInParser", [name]),
    diagnose: (request, cancelled) => enqueue("diagnose", [request], cancelled),
    completions: (request, cancelled) => enqueue("completions", [request], cancelled)
  };
}
