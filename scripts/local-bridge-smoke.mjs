import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { resolve } from "node:path";

export async function withSmokeBridge({ cwd, args = [], env = {} }, run) {
  const slot = createServer();
  slot.listen(0, "127.0.0.1");
  await once(slot, "listening");
  const port = slot.address().port;
  await new Promise(done => slot.close(done));
  const dataDir = mkdtempSync(resolve(tmpdir(), "gma-bridge-smoke-"));
  const child = fork(resolve(cwd, "localServer.js"), args, {
    cwd, silent: true, execArgv: ["--experimental-strip-types"],
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP,
      PORT: String(port), GMA_DATA_DIR: dataDir, GM_PROJECT_DIR: "", GM_PROJECT_PATH: "", ...env }
  });
  const exit = once(child, "exit");
  let log = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { log += chunk; });
  try {
    const ready = await Promise.race([
      once(child, "message", { signal: AbortSignal.timeout(30000) }),
      exit.then(() => { throw new Error("Early exit: " + log); })
    ]);
    assert.equal(ready[0].port, port);
    await run(port, env.GMA_DATA_DIR || dataDir);
  } finally {
    if (child.connected) child.disconnect();
    const timeout = setTimeout(() => child.kill(), 8000);
    const [code] = await exit;
    clearTimeout(timeout);
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
    assert.equal(code, 0, log);
  }
  assert.doesNotMatch(log, /\[ADMIN\]|ADMIN_ROUTE_SLUG|SQLite|\[Studio background\]/i);
  return port;
}

export async function smokeLocal(cwd) {
  const port = await withSmokeBridge({ cwd }, async port => {
    const request = path => fetch("http://127.0.0.1:" + port + path, { signal: AbortSignal.timeout(5000) });
    const status = await request("/local/workspace/status");
    assert.equal(status.status, 200);
    assert.equal((await status.json()).selected, false);
    assert.equal((await request("/")).status, 200);
    const studio = await request("/avoidance/");
    assert.equal(studio.status, 200);
    assert.match(await studio.text(), /assets\/avoidance-[\w-]+\.js/);
    for (const path of ["/auth/me", "/ai/credits", "/admin", "/api/jobs"]) {
      assert.equal((await request(path)).status, 404, path);
    }
    const events = await request("/api/local/events");
    assert.match(events.headers.get("content-type"), /^text\/event-stream/);
    const reader = events.body.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value), /^data: /);
    await reader.cancel();
  });
  console.log("Local bridge PASS", { port, workspace: 200, selected: false, sse: true, adminLogs: 0, exit: 0 });
}

if (process.argv[1]?.endsWith("local-bridge-smoke.mjs")) await smokeLocal(resolve(process.argv[2] || "."));
