import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { workerData } from "node:worker_threads";
import { withSmokeBridge } from "./local-bridge-smoke.mjs";

const cwd = path.resolve(import.meta.dirname, "..");
const event = "objects/objProbe/Create_0.gml";
const script = "scripts/scrProbe/scrProbe.gml";
const runtime = "scripts/GMLive/GMLive.gml";
const original = "if (live_call()) return live_result;\noldField = 1;";
const initialScript = "function oldFunction() { return 1; }";

function fixture(root) {
  const put = (file, value) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, typeof value === "string" ? value : JSON.stringify(value));
  };
  const resources = [];
  function add(folder, name, type, extra = {}) {
    const file = folder + "/" + name + "/" + name + ".yy";
    resources.push({ id: { name, path: file } });
    put(file, { name, resourceVersion: "2.0", resourceType: type, ...extra });
  }
  add("objects", "objProbe", "GMObject", { eventList: [{ eventType: 0, eventNum: 0 }] });
  add("scripts", "scrProbe", "GMScript");
  add("scripts", "GMLive", "GMScript");
  put(event, original);
  put(script, initialScript);
  put(runtime, "function live_call() { return true; }");
  put("Save.yyp", { name: "Save", resourceType: "GMProject", resourceVersion: "2.0", resources,
    configs: { name: "Default", children: [] }, MetaData: { IDEVersion: "2024.11.0.179" } });
}

async function waitUntil(file, timeout) {
  const start = performance.now();
  while (!fs.existsSync(file)) {
    if (performance.now() - start > timeout) throw new Error("Timed out waiting for " + path.basename(file));
    await delay(15);
  }
}

// Preload in the isolated bridge only. Hold the real worker before it can
// respond, instead of relying on a large project or machine-specific timings.
if (workerData?.gmlService) {
  fs.writeFileSync(path.join(process.env.GMA_DATA_DIR, "busy"), "");
  await waitUntil(path.join(process.env.GMA_DATA_DIR, "resume"), 12000);
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { blocksGmlAutoSave, checkGmlAutoSave, lintGml } = await import("../src/utils/gmlAutoSave.ts");
  const { checkExtensionAutoSave } = await import("../src/utils/extensionAutoSave.ts");
  const signal = new AbortController().signal;
  for (const code of ["undeclared-variable", "undeclared-global", "argument-type", "invalid-operation"]) {
    assert.equal(blocksGmlAutoSave({ severity: "warning", code }), true);
  }
  assert.equal(blocksGmlAutoSave({ severity: "error" }), true);
  assert.equal(blocksGmlAutoSave({ severity: "warning", code: "missing-docs" }), false);
  assert.equal(blocksGmlAutoSave({ severity: "info", code: "unused-function" }), false);
  assert.ok(await checkExtensionAutoSave("test.js", "const a = ;", signal));
  assert.equal(await checkExtensionAutoSave("test.js", "throw new Error('never executed');", signal), null);
  const originalFetch = globalThis.fetch;
  const lint = new AbortController();
  try {
    let requests = 0;
    globalThis.fetch = async () => {
      requests++;
      return Response.json({ ok: true, diagnostics: [] });
    };
    await lintGml({ relativePath: script, code: initialScript }, lint.signal);
    assert.equal(await checkGmlAutoSave(script, initialScript, signal), null);
    assert.equal(requests, 1);
    globalThis.fetch = async () => Response.json({ ok: false, diagnostics: [] });
    assert.ok(await checkGmlAutoSave(script, "broken(", signal));
    lint.abort();
    assert.ok(await checkGmlAutoSave(script, initialScript, signal));
  } finally {
    lint.abort();
    globalThis.fetch = originalFetch;
  }
  console.log("Autosave PASS: GML risks, harmless hints, exact live diagnostics, unavailable parser and JS syntax");
  await withSmokeBridge({ cwd, env: { NODE_OPTIONS: "--import=" + import.meta.url } }, async (port, temp) => {
    const root = path.join(temp, "fixture");
    fixture(root);
    const headers = { "Content-Type": "application/json" };
    async function api(route, body, expected = 200) {
      const res = await fetch("http://127.0.0.1:" + port + route, {
        headers, signal: AbortSignal.timeout(8000),
        ...(body && { method: "POST", body: JSON.stringify(body) })
      });
      const data = await res.json();
      assert.equal(res.status, expected, data.error);
      return data;
    }
    const workspace = await api("/local/workspace/open", { projectPath: root });
    headers["X-GMA-Workspace"] = workspace.workspaceId;
    const symbols = () => api("/local/gml/symbols");
    const saveEvent = (expected, code, status) => api("/local/objects/objProbe/event/save",
      { fileName: "Create_0.gml", expected, code }, status);
    const saveScript = (expected, code, status) => api("/local/scripts/save", { name: "scrProbe", expected, code }, status);
    const read = file => fs.readFileSync(path.join(root, file), "utf8");
    const first = symbols();
    const saved = "savedField = 2;";
    const replacement = "function savedFunction() { return 2; }";
    try {
      await waitUntil(path.join(temp, "busy"), 5000);
      const [a, b] = await Promise.all([saveEvent(original, saved), saveScript(initialScript, replacement)]);
      assert.equal(read(event), saved);
      assert.equal(read(script), replacement);
      assert.equal(read(path.join(a.backupPath, event)), original);
      assert.equal(read(path.join(b.backupPath, script)), initialScript);
      await saveEvent(original, "overwrite = 1;", 409);
      assert.equal(read(event), saved);
    } finally {
      fs.writeFileSync(path.join(temp, "resume"), "");
    }
    assert.equal((await first).ok, true);
    const next = await symbols();
    assert.ok(next.functions.some(f => f.name === "live_call"));
    assert.ok(next.functions.some(f => f.name === "savedFunction"));
    assert.ok(next.objects.objProbe.some(m => m.name === "savedField"));
    await saveEvent(saved, "temporaryField = 3;");
    await saveEvent("temporaryField = 3;", "latestField = 4;");
    await saveScript(replacement, "function latestFunction() { return 4; }");
    const latest = await symbols();
    assert.ok(latest.version > next.version);
    assert.ok(latest.functions.some(f => f.name === "latestFunction"));
    assert.ok(!latest.functions.some(f => f.name === "savedFunction"));
    assert.ok(latest.objects.objProbe.some(m => m.name === "latestField"));
    assert.ok(!latest.objects.objProbe.some(m => /^(temporary|saved)Field$/.test(m.name)));
    await api("/api/local/avoidance/save", { edits: [
      { path: script, before: read(script), after: "function fromStudio() { return 5; }" },
      { path: event, before: read(event), after: "studioField = 5;" }
    ] });
    const studio = await symbols();
    assert.ok(studio.functions.some(f => f.name === "fromStudio"));
    assert.ok(studio.objects.objProbe.some(m => m.name === "studioField"));
    // An IDE write within the self-write suppression interval is a new revision.
    fs.writeFileSync(path.join(root, script), "function fromExternalEditor() { return 6; }");
    let external = studio;
    for (let i = 0; i < 40 && !external.functions.some(f => f.name === "fromExternalEditor"); i++) {
      await delay(50);
      external = await symbols();
    }
    assert.ok(external.functions.some(f => f.name === "fromExternalEditor"));
    await saveScript("function fromStudio() { return 5; }", replacement, 409);
    assert.match(read(script), /fromExternalEditor/);
    const diag = await api("/local/gml/diagnostics", { relativePath: runtime, code: "function broken(;" });
    assert.ok(diag.ok && diag.diagnostics.some(d => d.code === "syntax"));
    console.log("Code save PASS: paused worker, backups, 409, batched symbols, Studio, external edits, GMLive syntax");
  });
}
