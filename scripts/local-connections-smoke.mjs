import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { monitorGame, subscribeProject, pollVisible, backgroundJson } from "../src/utils/localConnections.js";
import { geminiConnection, callGeminiGenerateContent } from "../project/geminiClient.js";
import { compactAgent, registerAgent, runAgent } from "../project/projectAgent.js";
import { TURN_TIMEOUT_MS } from "../project/agentConfig.js";
import { registry } from "../project/mcpTools/index.js";
import { chatWindow, contextHistory } from "../project/agentContext.js";

const agentFixture = () => ({
  manager: { projectMap: { projectName: "context-test" }, recentlyModified: [] },
  signal: new AbortController().signal, tx: { paths: [] }
});
const modelResponse = parts => ({
  data: { candidates: [{ finishReason: "STOP", content: { role: "model", parts } }] },
  usage: { promptTokens: 100, outputTokens: 10, totalTokens: 110 }
});

test("planning mode exposes only inspection and game design, and rejects undeclared writes", async t => {
  const ctx = agentFixture();
  const notify = t.mock.fn();
  ctx.planChanged = notify;
  const blocked = t.mock.method(registry.get("script_upsert"), "handler", async () => ({}));
  t.mock.method(registry.get("game_plan_update"), "handler", async () => ({ updated: true }));
  const result = await runAgent(ctx, { prompt: "기획 정리", planOnly: true }, () => {}, async ({ contents, tools }) => {
    const { planOnly, gamePlan } = JSON.parse(contents[0].parts[0].text);
    assert.equal(planOnly, true);
    assert.deepEqual(gamePlan, {});
    const names = tools[0].functionDeclarations.map(d => d.name);
    assert.ok(names.includes("project_overview") && names.includes("game_plan_update"));
    assert.ok(names.every(name => name === "game_plan_update" || registry.get(name).readOnly));
    return contents.length === 1 ? modelResponse([
      { functionCall: { name: "game_plan_update", args: { controls: ["WASD"] } } },
      { functionCall: { name: "script_upsert", args: {} } }
    ]) : modelResponse([{ text: "완료" }]);
  });
  assert.equal(notify.mock.callCount(), 1);
  assert.equal(blocked.mock.callCount(), 0);
  assert.deepEqual(result.toolTrace.map(t => t.ok), [true, false]);
});

for (const interruption of ["upstream", "timeout", "cancel", "disconnect"]) {
  test("saved changes survive " + interruption + " and can be rolled back manually", async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gma-agent-step-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
    const relative = "scripts/Probe/Probe.gml";
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "original");
    const routes = new Map();
    const refresh = t.mock.fn(), recordInterrupted = t.mock.fn();
    const manager = { ...agentFixture().manager, initialize() {}, toRelative: f => path.relative(root, f) };
    registerAgent({ get() {}, post: (names, fn) => routes.set(names[0], fn) }, {
      manager, projectRoot: root, refresh, recordInterrupted, assertSafeProjectPath: f => f,
      requireProjectYyp: () => path.join(root, "Test.yyp"),
      getProjectResourceOrderPath: () => path.join(root, "Test.resource_order")
    });
    const deadline = new AbortController();
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    t.mock.method(AbortSignal, "timeout", ms => ms === TURN_TIMEOUT_MS ? deadline.signal : timeout(ms));
    t.mock.method(registry.get("script_upsert"), "handler", (ctx, { fail }) => ctx.tx.write([relative], () => {
      fs.writeFileSync(file, fail ? "unfinished" : "saved");
      if (fail) throw new Error("deliberate tool failure");
      return { ok: true };
    }));
    const events = {};
    const res = Object.assign(new EventEmitter(), {
      set() {}, flushHeaders() {}, end() {},
      write(chunk) {
        const [, name, json] = /^event: (.+)\ndata: (.+)/.exec(chunk);
        events[name] = JSON.parse(json);
      }
    });
    let rounds = 0;
    t.mock.method(globalThis, "fetch", async () => {
      if (!rounds++) return Response.json(modelResponse([false, true].map(fail => ({
        functionCall: { name: "script_upsert", args: { fail } }
      }))).data);
      if (interruption === "timeout") deadline.abort();
      if (interruption === "disconnect") { res.destroyed = true; res.emit("close"); }
      if (interruption === "cancel") routes.get("/api/local/agent/cancel")(
        { body: { requestId: events.started.requestId } }, { json() {} });
      return Response.json({ error: "unavailable" }, { status: 503 });
    });
    await routes.get("/api/local/agent/chat")({
      path: "/api/local/agent/chat", body: { prompt: "test", userMessageId: "test-user" },
      get: key => key === "X-GMA-Gemini-Key" ? "fixture" : undefined
    }, res);
    assert.equal(events.tool.ok, false);
    assert.match(events.tool.result, /deliberate tool failure/);
    assert.equal(fs.readFileSync(file, "utf8"), "saved");
    const result = events.error ?? recordInterrupted.mock.calls[0].arguments[1];
    assert.ok(result.transactionId);
    assert.equal(result.transactionId, events.checkpoint.transactionId);
    assert.deepEqual(result.changedPaths, [relative]);
    assert.deepEqual(refresh.mock.calls[0].arguments[0], [relative]);
    const rollback = () => {
      let status = 200;
      routes.get("/api/local/agent/rollback")({ body: result }, { status(s) { status = s; return this; }, json() {} });
      return status;
    };
    fs.writeFileSync(file, "manual edit");
    assert.equal(rollback(), 409);
    assert.equal(fs.readFileSync(file, "utf8"), "manual edit");
    fs.writeFileSync(file, "saved");
    assert.equal(rollback(), 200);
    assert.equal(fs.readFileSync(file, "utf8"), "original");
  });
}

test("long tool loops retain the tools, thought signatures and latest prompt count", async t => {
  t.mock.method(registry.get("project_overview"), "handler", async () => ({ ok: true }));
  let round = 0;
  const readings = [];
  const result = await runAgent(agentFixture(), { prompt: "test" }, (name, data) => {
    if (name === "context") readings.push(data.tokens);
  }, async ({ contents, tools }) => {
    assert.ok(tools[0].functionDeclarations.length);
    if (round) {
      assert.equal(contents.at(-2).parts[0].thoughtSignature, "signature");
      assert.ok(contents.at(-1).parts.every(part => part.functionResponse.response.ok));
    }
    if (++round === 26) return modelResponse([{ text: "complete" }]);
    return modelResponse(Array.from({ length: round === 20 ? 6 : 1 }, () => ({
      functionCall: { name: "project_overview", args: {} }, thoughtSignature: "signature"
    })));
  });
  assert.equal(result.toolTrace.length, 30);
  assert.equal(result.executedSteps, 26);
  assert.equal(readings.at(-1), 100);
  assert.equal(result.totalUsage.promptTokens, 2600);
});

test("compact keeps the transcript and sends only the latest summary with subsequent turns", async () => {
  const turns = [{ role: "user", content: "goal ".repeat(200) }, { role: "assistant", data: { reply: "result" } }];
  const body = { chatHistory: contextHistory(turns) };
  const data = await compactAgent(agentFixture(), body, () => {}, async options => {
    assert.equal(options.tools, undefined);
    assert.deepEqual(JSON.parse(options.userPrompt), body.chatHistory);
    return modelResponse([{ thought: true, text: "hidden" }, { text: "summary" }]);
  });
  assert.ok(data.after < data.before);
  const marker = { role: "assistant", data };
  const saved = chatWindow([...turns, marker, { role: "user", content: "next" }]);
  assert.equal(saved.length, 4);
  assert.deepEqual(contextHistory(saved).map(t => t.content), ["이전 대화 요약\nsummary", "next"]);
  assert.equal(chatWindow([...saved, ...Array(100).fill(turns[0])])[0], marker);
  await assert.rejects(compactAgent(agentFixture(), body, () => {}, async () => modelResponse([])));
  await assert.rejects(compactAgent(agentFixture(), body, () => {}, async () => modelResponse([{ text: "a".repeat(2000) }])));
});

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
