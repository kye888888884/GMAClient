import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { monitorGame, subscribeProject, pollVisible, backgroundJson } from "../src/utils/localConnections.js";
import { geminiConnection, callGeminiGenerateContent } from "../project/geminiClient.js";
import { compactAgent, registerAgent, runAgent } from "../project/projectAgent.js";
import { TURN_TIMEOUT_MS, normalizeGeminiCodeModel } from "../project/agentConfig.js";
import { registry } from "../project/mcpTools/index.js";
import { chatWindow, contextHistory } from "../project/agentContext.js";

test("Helium fixes autocomplete at MINIMAL and preserves manual reasoning on both connections", async () => {
  for (const connection of [{ apiKey: "test" }, { authorization: "Bearer mock" }]) {
    for (const feature of ["inline_suggest", "inline_fix", "general_agent", "script_agent", "object_agent", "shader_agent", "timeline_agent"]) {
      for (const level of ["LOW", "MEDIUM", "HIGH", "MINIMAL", "XHIGH", undefined]) {
        let request;
        await callGeminiGenerateContent({
          ...connection, feature, model: "ignored", systemPrompt: "test", userPrompt: "test",
          generationConfig: { thinkingConfig: { thinkingLevel: level, thinkingBudget: 5 }, frequencyPenalty: 1, maxOutputTokens: 256 },
          fetchImpl: async (url, options) => {
            request = { url, body: JSON.parse(options.body) };
            return Response.json({});
          }
        });
        if (connection.authorization) {
          assert.ok(request.url.endsWith("/api/ai/gemini/generate"));
          assert.equal(request.body.feature, feature);
          assert.equal(request.body.model, "gemini-helium");
        } else {
          assert.equal(request.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-helium:generateContent");
        }
        const manual = ["LOW", "MEDIUM", "HIGH"].includes(level) ? level : "MEDIUM";
        assert.deepEqual(request.body.generationConfig, {
          thinkingConfig: { thinkingLevel: feature === "inline_suggest" ? "MINIMAL" : manual }, maxOutputTokens: 256
        });
      }
    }
  }
  for (const model of ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemini-helium"]) {
    for (const connection of [{ apiKey: "test" }, { authorization: "Bearer mock" }]) {
      let request;
      await callGeminiGenerateContent({
        ...connection, feature: "script_agent", model, systemPrompt: "test", userPrompt: "test",
        generationConfig: { thinkingConfig: { thinkingLevel: "LOW" } },
        fetchImpl: async (url, options) => {
          request = { url, body: JSON.parse(options.body) };
          return Response.json({});
        }
      });
      if (connection.authorization) {
        assert.equal(request.body.model, model);
      } else {
        assert.equal(request.url, `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`);
      }
    }
  }
  {
    assert.equal(normalizeGeminiCodeModel("gemini-3.8-flash"), "gemini-helium");
    assert.equal(normalizeGeminiCodeModel("mai-code-2-flash"), "gemini-helium");
  }
});

test("3D height axis agrees across primitives, editing, import and compiled data", async () => {
  const {buildMeshes,compileMeshes,newPart}=await import("../src/components/models3d/geometry.js");
  const {toEditable,resizePart}=await import("../src/components/models3d/editableMesh.js");
  const {decodeGmvb}=await import("../src/shared/gmvbCodec.js");
  const {agentPrompt}=await import("../project/agentPrompt.js");
  const {BoxGeometry}=await import("three");
  function size(model, imported) {
    const meshes=buildMeshes(model,imported);
    try {
      const {bounds}=decodeGmvb(compileMeshes(meshes,{}));
      return ["X","Y","Z"].map(axis=>Math.round(bounds["max"+axis]-bounds["min"+axis]));
    } finally {for (const mesh of meshes) mesh.geometry.dispose();}
  }
  for (const upAxis of ["+Z","-Y"]) {
    const zUp=upAxis==="+Z";
    const prompt=agentPrompt(new Set(["model"]),"gma",upAxis);
    assert.ok(prompt.includes(zUp?"윗면 nz > 0.7":"윗면 ny < -0.7"));
    for (const type of ["Box","Cylinder","Ramp","Sphere","Plane"]) {
      const part={...newPart(type,0,upAxis),width:24,height:42,depth:76};
      const expected=type==="Plane" ? [24,zUp?76:42,0] : zUp?[24,76,42]:[24,42,76];
      assert.deepEqual(size({parts:[part]}),expected);
      const edited={...part,editableMesh:toEditable(part)};
      assert.deepEqual(size({parts:[edited]}),expected);
      if (type!=="Plane") assert.deepEqual(size({parts:[resizePart(edited,{height:84})]}),zUp?[24,76,84]:[24,84,76]);
    }
    const geometry=new BoxGeometry(24,42,76).toNonIndexed();
    const imported=[{geometry,name:"box"}];
    assert.deepEqual(size({mode:"import",transform:{upAxis,yUp:true}},imported),zUp?[24,76,42]:[24,42,76]);
    assert.deepEqual(size({mode:"import",transform:{upAxis,yUp:false}},imported),[24,42,76]);
    geometry.dispose();
  }
});

test("sphere preview and editable mesh have identical outward geometry", async () => {
  const {buildMeshes,compileMeshes,newPart}=await import("../src/components/models3d/geometry.js");
  const {toEditable}=await import("../src/components/models3d/editableMesh.js");
  const {renderModel,previewImage}=await import("../project/agentVisual.js");
  const {Vector3}=await import("three");
  for (const segments of [4,16,23,64]) {
    const part={...newPart("Sphere"),segments};
    let original;
    for (const edit of [false,true]) {
      if (edit) part.editableMesh=toEditable(part);
      const meshes=buildMeshes({parts:[part]});
      const geometry=meshes[0].geometry;
      const {position}=geometry.attributes;
      for (let i=0;i<position.count;i+=3) {
        const [a,b,c]=[0,1,2].map(j=>new Vector3().fromBufferAttribute(position,i+j));
        assert.ok(b.sub(a).cross(c.sub(a)).dot(a)>0);
      }
      const r=renderModel(compileMeshes(meshes,{}));
      assert.equal(r.triangleCount,2*segments*(Math.ceil(segments/2)-1));
      assert.ok(r[previewImage].data.startsWith("iVBOR"));
      if (edit) assert.deepEqual(r.views.front.silhouette,original);
      original=r.views.front.silhouette;
      geometry.dispose();
    }
  }
});

test("playtest is opt-in, unavailable in plan mode, once per turn, and attaches PNG only when vision is enabled", async t => {
  const {compareFrames}=await import("../project/agentPlaytest.js");
  const tool=registry.get("game_playtest");
  await assert.rejects(tool.handler(agentFixture()),/플레이 검사/);
  const testImage=compareFrames([Buffer.alloc(128*72*4),Buffer.alloc(128*72*4,200)]);
  assert.equal(testImage.changedPixels,128*72);
  const mocked=t.mock.method(tool,"handler",async ctx=>{
    assert.equal(ctx.playtestAuthorized,true);
    return testImage;
  });
  for (const [planOnly,playtest,vision] of [[false,false,false],[true,true,true],[false,true,false],[false,true,true]]) {
    const enabled=!planOnly && playtest;
    const result=await runAgent({...agentFixture(),vision},{prompt:"플레이 검사",planOnly,playtest},()=>{},async ({tools,contents})=>{
      assert.equal(tools[0].functionDeclarations.some(d=>d.name===tool.name),enabled);
      if (contents.length===1) return modelResponse([1,2].map(()=>({functionCall:{name:tool.name,args:{}}})));
      assert.equal(contents.at(-1).parts.some(p=>p.inlineData),enabled&&vision);
      assert.equal(JSON.stringify(contents).includes("iVBOR"),enabled&&vision);
      return modelResponse([{text:"확인"}]);
    });
    assert.deepEqual(result.toolTrace.map(item=>item.ok),[enabled,false]);
    assert.equal(!!result.toolTrace[0].image,enabled);
  }
  assert.equal(mocked.mock.callCount(),2);
});

test("dependency graph distinguishes local IDs, inferred symbols, stale models and missing references", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"gma-graph-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
  const write = (file,data) => {
    const dest = path.join(root,file);
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    fs.writeFileSync(dest,typeof data==="string" ? data : JSON.stringify(data));
  };
  const resources = [];
  function add(type,name,resourceType,extra={}) {
    const id = {name,path:type+"/"+name+"/"+name+".yy"};
    resources.push({id});
    write(id.path,{name,resourceType,...extra});
    return id;
  }
  const spriteId = add("sprites","sprBall","GMSprite",{Id:{name:"frame-uuid",path:"sprites/sprBall/sprBall.yy"}});
  const objectId = add("objects","objBall","GMObject",{spriteId,eventList:[{eventType:3,eventNum:0}]});
  add("objects","objUnused","GMObject");
  add("scripts","scrMove","GMScript");
  write("scripts/scrMove/scrMove.gml","function ball_move() {}");
  const step = "objects/objBall/Step_0.gml";
  write(step,'// objUnused\nball_move(); show_debug_message("objUnused"); gma_3d_model_get("ball");');
  const roomId = add("rooms","Room1","GMRoom",{layers:[{instances:[{objectId}]}],
    instanceCreationOrder:[{name:"inst_abc",path:"rooms/Room1/Room1.yy"}]});
  write("Test.yyp",{resources,resourceVersion:"2.0",RoomOrderNodes:[{roomId}]});
  write(".gm_cache/3d_models/ball.json",{materials:[{spriteName:"sprMissing"}]});
  const ctx = { ...agentFixture(),projectRoot:root,requireProjectYyp:()=>path.join(root,"Test.yyp"),
    crud:async()=>({models:[{name:"ball",state:"stale",registered:true}]}),assertSafeProjectPath:f=>f };
  const graph = registry.get("project_dependency_graph");
  const full = await graph.handler(ctx);
  assert.equal(full.firstRoom,"Room1");
  assert.deepEqual(full.issues.map(i=>i.reason),["참조 확인 필요 · sprMissing"]);
  assert.equal(full.edges.some(e=>e.to==="objUnused"),false);
  assert.ok(full.edges.some(e=>e.to==="scrMove" && e.line===2 && e.kind==="symbol"));
  assert.ok(full.edges.some(e=>e.to==="model:ball" && e.kind==="literal"));
  const reverse = await graph.handler(ctx,{name:"sprBall",direction:"in",depth:2});
  assert.ok(reverse.nodes.some(n=>n.name==="Room1"));
  assert.equal(reverse.nodes.some(n=>n.name==="scrMove"),false);
  const {taskProgress} = await import("../project/mcpTools/gamePlan.js");
  const tasks = [{kind:"placement",room:"Room1",target:"objBall"},{kind:"event",target:"objBall",event:"Step_0.gml"},
    {kind:"model",target:"ball"},{kind:"resource",target:"objMissing"}];
  assert.deepEqual(await taskProgress(ctx,tasks),["배치 확인","코드 있음","빌드 필요","미등록"]);
  write(step,"// removed");
  assert.equal((await taskProgress(ctx,tasks))[1],"코드 확인 필요");
  let pass = 0;
  ctx.tx = {revision:1,paths:[step]};
  ctx.diagnose = async ()=>pass++ ? [] : [{severity:"error",line:1,column:2,message:"invalid"}];
  const upsert = t.mock.method(registry.get("object_upsert"),"handler",async()=>{ctx.tx.revision++;return {};});
  const result = await runAgent(ctx,{prompt:"코드 오류 수정"},()=>{}, async ({contents})=>{
    if (contents.length===3) {
      assert.equal(JSON.parse(contents.at(-1).parts[0].text).bridgeValidation.errors,1);
      return modelResponse(["objUnused","objBall"].map(name=>({functionCall:{name:"object_upsert",args:{name}}})));
    }
    return modelResponse([{text:"확인"}]);
  });
  assert.equal(upsert.mock.callCount(),1);
  assert.equal(upsert.mock.calls[0].arguments[1].name,"objBall");
  assert.equal(result.validation.errors,0);
  assert.equal(pass,2);
});

test("allowed tools stay fixed upfront for caching without bypassing plan-only restrictions", async () => {
  for (const planOnly of [false,true]) {
    let firstNames;
    let firstPrompt;
    await runAgent(agentFixture(),{prompt:"룸 구성 조회. 파일 변경 금지",planOnly},()=>{},async ({contents,tools,systemPrompt})=>{
      const names = tools[0].functionDeclarations.map(t=>t.name);
      assert.ok(names.includes("room_inspect") && names.includes("model3d_list") && names.includes("sound_list"));
      assert.equal(names.includes("script_upsert"),!planOnly);
      assert.match(systemPrompt,/GmaCamera3D/);
      if (contents.length===1) {
        firstNames = names;
        firstPrompt = systemPrompt;
        return modelResponse([{functionCall:{name:"load_tool_group",args:{groups:["model","code"]}}}]);
      }
      assert.deepEqual(names, firstNames);
      assert.equal(systemPrompt, firstPrompt);
      return modelResponse([{text:"확인"}]);
    });
  }
});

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

test("math_eval runs GML matrix helpers safely, works in plan mode, and blocks escapes/timeouts", async () => {
  const tool = registry.get("math_eval");
  assert.ok(tool && tool.readOnly);

  // Verify GML row-vector matrix round-trip (invView * lightView)
  const calc = await tool.handler(agentFixture(), {
    code: `
      const V = gmLookat(0, -100, 220, 0, -16, 0, 0, -1, 0);
      const invV = gmMatInverse(V);
      const L = gmLookat(480, -780, 400, 0, -16, 0, 0, -1, 0);
      const V2L = gmMatMul(invV, L);
      const vp = gmMatTransform(V, 100, -16, -200);
      const direct = gmMatTransform(L, 100, -16, -200);
      const via = gmMatTransform(V2L, vp.x, vp.y, vp.z);
      const P = gmProjPerspectiveFov(60, 16/9, 1, 1000);
      const O = gmProjOrtho(900, 900, 1, 2400);
      log("ok", { dx: Math.abs(direct.x - via.x) });
      return {
        err: Math.hypot(direct.x - via.x, direct.y - via.y, direct.z - via.z),
        projYPositive: P[5] > 0,
        orthoScale: O[0]
      };
    `
  });
  assert.equal(calc.ok, true);
  assert.ok(calc.result.err < 1e-4, "expected inverse/multiply round-trip error < 1e-4");
  assert.equal(calc.result.projYPositive, true);
  assert.ok(Math.abs(calc.result.orthoScale - 2 / 900) < 1e-5);
  assert.equal(calc.logs.length, 1);

  // Available in planOnly and existing renderer modes
  await runAgent({ ...agentFixture(), vision: false }, { prompt: "행렬 확인", planOnly: true }, () => {}, async ({ tools, contents }) => {
    assert.equal(tools[0].functionDeclarations.some(d => d.name === "math_eval"), true);
    if (contents.length === 1) return modelResponse([{ functionCall: { name: "math_eval", args: { code: "return 2+2;" } } }]);
    return modelResponse([{ text: "4" }]);
  });

  // Sandbox blocks host access, dynamic code gen, and infinite loops
  const blockedProc = await tool.handler(agentFixture(), { code: "return typeof process + ':' + typeof require;" });
  assert.equal(blockedProc.ok, true);
  assert.equal(blockedProc.result, "undefined:undefined");

  const blockedEscape = await tool.handler(agentFixture(), { code: "return ({}).constructor.constructor('return 1')();" });
  assert.equal(blockedEscape.ok, false);

  const blockedEval = await tool.handler(agentFixture(), { code: "return eval('1+1');" });
  assert.equal(blockedEval.ok, false);

  const timedOut = await tool.handler(agentFixture(), { code: "while (true) {}" });
  assert.equal(timedOut.ok, false);
  assert.match(timedOut.error, /시간 초과/);
});

test("playtest log extraction strips frame chunks, preserves errors, and supports 320x180 frames", async () => {
  const { extractPlaytestLogs, compareFrames } = await import("../project/agentPlaytest.js");
  const tag = "GMA0123456789abcdef0123456789abcdef";
  const fakeChunk = tag + "0:1:" + "A".repeat(768) + "!";
  const output = [
    "Compiling project...",
    fakeChunk,
    "show_debug: player spawned at 0,-32,0",
    "ERROR in action number 1 of Draw Event: variable not set",
    tag + "1:1:" + "B".repeat(768) + "! trailing message",
    "Game finished."
  ].join("\n");
  const logs = extractPlaytestLogs(output, tag);
  assert.equal(logs.text.includes("AAAA"), false);
  assert.equal(logs.text.includes("BBBB"), false);
  assert.equal(logs.text.includes("player spawned"), true);
  assert.equal(logs.text.includes("ERROR in action number 1"), true);
  assert.equal(logs.text.includes("trailing message"), true);
  assert.equal(logs.truncated, false);

  const longOutput = "ERROR: boom\n" + "info line ".repeat(600) + "\nfinal line";
  const truncated = extractPlaytestLogs(longOutput, tag, 400);
  assert.equal(truncated.truncated, true);
  assert.equal(truncated.text.includes("ERROR: boom"), true);
  assert.equal(truncated.text.includes("final line"), true);
  assert.ok(truncated.text.length <= 400);

  const hi = compareFrames([Buffer.alloc(320 * 180 * 4), Buffer.alloc(320 * 180 * 4, 255)], {
    width: 320, height: 180, roomName: "rStage01", logs
  });
  assert.equal(hi.width, 320);
  assert.equal(hi.height, 180);
  assert.equal(hi.room, "rStage01");
  assert.equal(hi.changedPixels, 320 * 180);
  assert.ok(hi.logs.includes("player spawned"));
});

test("playtest stage 2 supports multi-capture grid, gml timing validation, and strips chunks 0-3", async () => {
  const { normalizeCaptures, compareFrames, extractPlaytestLogs } = await import("../project/agentPlaytest.js");
  const tag = "GMA0123456789abcdef0123456789abcdef";

  // Reject duplicate frames and too-close gml captures
  assert.throws(() => normalizeCaptures([{ frame: 15 }, { frame: 15 }]), /중복/);
  assert.throws(() => normalizeCaptures([{ frame: 15 }, { frame: 17, gml: "x = 1;" }]), /최소 3프레임/);

  const caps = normalizeCaptures([
    { frame: 40, label: "shadow", gml: "shadow_debug_view = true;" },
    { frame: 10, label: "default" },
    { frame: 25, label: "flip_off", gml: "shadow_flip_y = false;" }
  ]);
  assert.deepEqual(caps.map(c => c.frame), [10, 25, 40]);

  const samples = [0, 100, 200].map(v => Buffer.alloc(256 * 144 * 4, v));
  const grid = compareFrames(samples, { roomName: "rStage01", captures: caps });
  assert.equal(grid.width, 256);
  assert.equal(grid.height, 144);
  assert.equal(grid.stats.length, 3);
  assert.equal(grid.stats[1].label, "flip_off");
  assert.equal(grid.stats[1].changedFromPrev, 256 * 144);

  const multiLog = extractPlaytestLogs([
    tag + "0:1:" + "A".repeat(768) + "!",
    tag + "2:1:" + "C".repeat(768) + "!",
    tag + "3:1:" + "D".repeat(768) + "!",
    "GMA_CAPTURE_2 frame=40",
    "GMA_STEP_ERR_1(25f): ok"
  ].join("\n"), tag);
  assert.equal(multiLog.text.includes("CCCC"), false);
  assert.equal(multiLog.text.includes("DDDD"), false);
  assert.equal(multiLog.text.includes("GMA_CAPTURE_2 frame=40"), true);
});

test("math_eval accepts array/scalar args, object events accept .gml aliases, and playtest keys + preLaunch retry work", async () => {
  // 1) math_eval array and scalar equivalence
  const mathTool = registry.get("math_eval");
  const evalRes = await mathTool.handler(agentFixture(), {
    code: `
      const eye = [0, -100, 220], tgt = [0, -16, 0], up = [0, -1, 0];
      const vArr = gmLookat(eye, tgt, up);
      const vNum = gmLookat(0, -100, 220, 0, -16, 0, 0, -1, 0);
      const pArr = gmMatTransform(vArr, [10, -20, 30]);
      const pObj = gmMatTransform(vArr, { x: 10, y: -20, z: 30 });
      const pNum = gmMatTransform(vNum, 10, -20, 30);
      return {
        matDiff: Math.max(...vArr.map((v, i) => Math.abs(v - vNum[i]))),
        ptDiff: Math.hypot(pArr.x - pNum.x, pArr.y - pNum.y, pArr.z - pNum.z),
        objDiff: Math.hypot(pObj.x - pNum.x, pObj.y - pNum.y, pObj.z - pNum.z)
      };
    `
  });
  assert.equal(evalRes.ok, true);
  assert.ok(evalRes.result.matDiff < 1e-6);
  assert.ok(evalRes.result.ptDiff < 1e-6);
  assert.ok(evalRes.result.objDiff < 1e-6);

  const badMat = await mathTool.handler(agentFixture(), { code: "return gmLookat([0,0], [1,1,1], [0,-1,0]);" });
  assert.equal(badMat.ok, false);
  assert.match(badMat.error, /gmLookat/);

  // 2) object_upsert event filename aliases
  const { resolveObjectEventSpec } = await import("../project/gmCliBridge.js");
  assert.equal(resolveObjectEventSpec("Create_0.gml").fileName, "Create_0.gml");
  assert.equal(resolveObjectEventSpec("Step_0.gml").fileName, "Step_0.gml");
  assert.equal(resolveObjectEventSpec("Draw_73.gml").fileName, "Draw_73.gml");
  assert.equal(resolveObjectEventSpec("Other_4.gml").fileName, "Other_4.gml");
  assert.equal(resolveObjectEventSpec("Collision_objWall.gml").fileName, "Collision_objWall.gml");

  // 3) playtest keys validation + label + preLaunch error allows retry
  const { resolvePlaytestKeyGml, normalizeCaptures, compareFrames } = await import("../project/agentPlaytest.js");
  assert.equal(resolvePlaytestKeyGml("b"), 'ord("B")');
  assert.equal(resolvePlaytestKeyGml("W"), 'ord("W")');
  assert.equal(resolvePlaytestKeyGml("up"), "vk_up");
  assert.equal(resolvePlaytestKeyGml("space"), "vk_space");
  assert.equal(resolvePlaytestKeyGml("f5"), "vk_f5");
  assert.throws(() => resolvePlaytestKeyGml('ord("X"); game_end()'), /지원하지 않는/);
  assert.throws(() => normalizeCaptures([{ frame: 10 }, { frame: 11, keys: ["B"] }]), /최소 2프레임/);

  const keyCaps = normalizeCaptures([
    { frame: 5, label: "init" },
    { frame: 10, label: "press_b", keys: ["B"] },
    { frame: 45, label: "hold_w", keys: [{ key: "W", holdFrames: 30 }] }
  ]);
  assert.equal(keyCaps[1].keys[0].gmlKey, 'ord("B")');
  assert.equal(keyCaps[1].keys[0].holdFrames, 2);
  assert.equal(keyCaps[2].keys[0].holdFrames, 30);
  const keyGrid = compareFrames(
    [0, 50, 100].map(v => Buffer.alloc(256 * 144 * 4, v)),
    { roomName: "rStage01", captures: keyCaps }
  );
  assert.equal(keyGrid.stats.length, 3);
  assert.equal(keyGrid.stats[1].label, "press_b");
});
