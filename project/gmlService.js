import { Worker, parentPort, workerData } from "node:worker_threads";
import { GmlParserManager } from "./gmlParserManager.js";

// A single analyzer owns all parser state. Queue updates with queries so that
// completions, diagnostics and saves observe the same project revision.
if (workerData?.gmlService && parentPort) {
  let manager;
  let project;
  parentPort.on("message", async ({ yyp, method, args }) => {
    try {
      if (!manager || project !== yyp) {
        project = yyp;
        manager = new GmlParserManager(() => project);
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
      parentPort.postMessage({ error: error.message || String(error) });
    }
  });
}

export function createGmlService(findYyp) {
  let worker;
  let closed = false;
  let tail = Promise.resolve();

  function enqueue(method, args, cancelled) {
    const run = () => new Promise((resolve, reject) => {
      if (closed || cancelled?.()) return resolve([]);
      const yyp = findYyp();
      if (!worker) {
        worker = new Worker(new URL(import.meta.url), { workerData: { gmlService: true } });
        const current = worker;
        // An idle worker has no request-scoped error listener.
        current.on("error", error => {
          if (worker === current) worker = undefined;
          console.error("[GML worker]", error);
        });
        current.once("exit", () => { if (worker === current) worker = undefined; });
        current.unref();
      }
      const current = worker;
      function cleanup() {
        current.off("message", done);
        current.off("error", fail);
        current.off("exit", exited);
      }
      function done({ value, error }) {
        cleanup();
        if (error) reject(new Error(error));
        else resolve(value);
      }
      function fail(error) {
        cleanup();
        worker = undefined;
        reject(error);
      }
      function exited(code) { fail(new Error("GML worker exited (" + code + ")")); }
      current.once("message", done);
      current.once("error", fail);
      current.once("exit", exited);
      try { current.postMessage({ yyp, method, args }); }
      catch (error) { cleanup(); reject(error); }
    });
    const result = tail.then(run);
    tail = result.catch(() => {});
    return result;
  }

  return {
    dispose() { closed = true; return worker?.terminate(); },
    symbols: refresh => enqueue("symbols", [refresh]),
    refresh: () => enqueue("refresh", []),
    updateFile: (id, code) => enqueue("updateFile", [id, code]),
    reloadObjectInParser: name => enqueue("reloadObjectInParser", [name]),
    diagnose: (request, cancelled) => enqueue("diagnose", [request], cancelled),
    completions: (request, cancelled) => enqueue("completions", [request], cancelled)
  };
}
