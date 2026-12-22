import assert from "node:assert/strict";
import test from "node:test";
import { monitorGame, subscribeProject, pollVisible, backgroundJson } from "../src/utils/localConnections.js";
import { geminiConnection, callGeminiGenerateContent } from "../project/geminiClient.js";

test("Gemini connection rejects ambiguous requests and keeps BYOK separate from desktop login", async () => {
  const connection = headers => geminiConnection({ get: name => headers[name] });
  const login = { Authorization: "Bearer " + "t".repeat(43) };
  const byok = { "X-GMA-Gemini-Key": "fake-personal-key" };
  assert.throws(() => connection({}), { status: 401 });
  assert.throws(() => connection({ ...login, ...byok }), { status: 400 });
  const requests = [];
  const send = headers => callGeminiGenerateContent({
    ...connection(headers), env: { GEMINI_API_KEY: "unused" }, systemPrompt: "test", userPrompt: "ping",
    feature: "general_agent", fetchImpl: async (url, options) => {
      requests.push({ url: new URL(url), ...options });
      return options.headers.Authorization ? Response.json({}, { status: 401 }) : Response.json({ ok: true });
    }
  });
  assert.deepEqual(await send(byok), { ok: true });
  await assert.rejects(send(login), { code: "GEMINI_LOGIN_EXPIRED" });
  assert.equal(requests.length, 2);
  const [direct, central] = requests;
  assert.equal(direct.url.hostname, "generativelanguage.googleapis.com");
  assert.equal(direct.headers["x-goog-api-key"], "fake-personal-key");
  assert.equal(direct.headers.Authorization, undefined);
  assert.equal(central.url.pathname, "/api/ai/gemini/generate");
  assert.equal(central.headers.Authorization, login.Authorization);
  assert.equal(central.headers["x-goog-api-key"], undefined);
  for (const req of requests) {
    assert.equal(req.redirect, "error");
    assert.doesNotMatch(req.body, /fake-personal-key|Bearer|unused/);
  }
});

function setup(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = new EventTarget();
  const saved = { document: global.document, EventSource: global.EventSource, fetch: global.fetch };
  global.document = page;
  t.after(() => Object.assign(global, saved));
  return {
    async tick(ms) {
      t.mock.timers.tick(ms);
      await new Promise(resolve => setImmediate(resolve));
    },
    hide(hidden) {
      page.hidden = hidden;
      page.dispatchEvent(new Event("visibilitychange"));
    }
  };
}

test("SSE closes failed and hidden connections, caps backoff, resets after snapshot", async t => {
  const { tick, hide } = setup(t);
  const opened = [];
  global.EventSource = class {
    constructor() { opened.push(this); }
    close() { this.closed = true; }
  };
  const stop = subscribeProject(() => {}, () => {});
  await tick(0);
  for (const ms of [1000, 2000, 5000, 10000, 15000, 15000]) {
    const current = opened.at(-1);
    current.onerror();
    assert.ok(current.closed);
    await tick(ms - 1);
    assert.equal(opened.at(-1), current);
    await tick(1);
    assert.notEqual(opened.at(-1), current);
  }
  const current = opened.at(-1);
  current.onmessage({ data: '{"status":"synchronized"}' });
  current.onerror();
  await tick(1000);
  assert.notEqual(opened.at(-1), current);
  hide(true);
  assert.ok(opened.at(-1).closed);
  const count = opened.length;
  await tick(30000);
  assert.equal(opened.length, count);
  hide(false);
  await tick(0);
  assert.equal(opened.length, count + 1);
  stop();
  assert.ok(opened.at(-1).closed);
  await tick(30000);
  assert.equal(opened.length, count + 1);
});

test("game polling handles refusal, timeout, failed logs, exit, visibility and unmount", async t => {
  const { tick, hide } = setup(t);
  let mode = "refuse";
  let running = false;
  let statuses = 0;
  let logs = 0;
  let pending;
  const output = [];
  global.fetch = async (url, { signal }) => {
    if (url.endsWith("/status")) statuses++;
    else logs++;
    if (mode === "refuse") throw new TypeError("Failed to fetch");
    if (mode === "hang") {
      pending = signal;
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    }
    const ok = mode !== "badLogs" || url.endsWith("/status");
    return { ok, status: ok ? 200 : 503, json: async () => ({
      status: running ? "running" : "idle", running, logs: [running ? "start" : "exit"]
    }) };
  };
  const stop = monitorGame(() => {}, lines => output.push(...lines));
  await tick(0);
  for (const ms of [1000, 2000, 5000, 10000, 15000, 15000]) {
    const count = statuses;
    await tick(ms - 1);
    assert.equal(statuses, count);
    await tick(1);
    assert.equal(statuses, count + 1);
  }
  mode = "ok";
  await tick(15000);
  const count = statuses;
  await tick(500);
  assert.equal(statuses, count + 1);
  assert.equal(logs, 0);
  running = true;
  mode = "badLogs";
  await tick(500);
  assert.equal(logs, 1);
  await tick(999);
  assert.equal(logs, 1);
  mode = "ok";
  await tick(1);
  running = false;
  await tick(500);
  await tick(500);
  assert.equal(logs, 3);
  assert.deepEqual(output, ["start", "exit"]);
  mode = "hang";
  await tick(500);
  const requests = statuses;
  await tick(7999);
  assert.equal(statuses, requests);
  await tick(1);
  assert.ok(pending.aborted);
  await tick(1000);
  assert.equal(statuses, requests + 1);
  hide(true);
  assert.ok(pending.aborted);
  await tick(30000);
  assert.equal(statuses, requests + 1);
  hide(false);
  await tick(0);
  assert.equal(statuses, requests + 2);
  stop();
  assert.ok(pending.aborted);
  await tick(30000);
  assert.equal(statuses, requests + 2);
});

test("unauthorized polling stops permanently including after visibility changes", async t => {
  const { tick, hide } = setup(t);
  let calls = 0;
  global.fetch = async () => { calls++; return { ok: false, status: 401 }; };
  const stop = pollVisible(signal => backgroundJson("/api/jobs", signal), 1000);
  await tick(0);
  await tick(60000);
  hide(true);
  hide(false);
  await tick(10000);
  assert.equal(calls, 1);
  stop();
});
