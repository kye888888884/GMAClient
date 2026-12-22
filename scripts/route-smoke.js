import { cachePath } from "../project/projectCache.js";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { MAX_TOOL_CALLS } from "../project/agentConfig.js";
import { appendMissingToolLog } from "../project/devMissingLogger.js";
import { executeGetObjectInfo } from "../project/objectInfoTool.js";

const clientPort = 4199;
const assetPort = 4999;
const projectRoot = path.resolve("E:/Projects/GMAssistant/YoYoYo_GM.yyp");
const assetRoot = path.resolve("E:/Projects/GMAssistant/asset-server");
const apiKey = process.env.API_KEY || "test-api-key";

const asset = spawn(process.execPath, ["src/index.js"], {
  cwd: assetRoot,
  env: { ...process.env, PORT: String(assetPort), API_KEY: apiKey, GM_PROJECT_PATH: projectRoot },
  stdio: ["ignore", "pipe", "pipe"]
});
const client = spawn(process.execPath, ["localServer.js"], {
  cwd: process.cwd(),
  env: { ...process.env, PORT: String(clientPort), ASSET_SERVER_URL: `http://127.0.0.1:${assetPort}`, API_KEY: apiKey, GM_PROJECT_PATH: projectRoot },
  stdio: ["ignore", "pipe", "pipe"]
});

async function waitFor(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function jsonFetch(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch {}
  return { status: response.status, contentType: response.headers.get("content-type") || "", text, data };
}

function smokeSearchGml(query, maxResults = 100) {
  const keywords = query.includes("|")
    ? query.split("|").map((keyword) => keyword.trim()).filter(Boolean)
    : [query.trim()];
  const matches = [];
  const visit = (directory) => {
    if (!fs.existsSync(directory)) return;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (matches.length >= maxResults) return;
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(fullPath);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(".gml")) {
        const lines = fs.readFileSync(fullPath, "utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
        for (let index = 0; index < lines.length && matches.length < maxResults; index += 1) {
          const foldedLine = lines[index].toLocaleLowerCase();
          if (keywords.some((keyword) => foldedLine.includes(keyword.toLocaleLowerCase()))) {
            matches.push({
              path: path.relative(projectRoot, fullPath).replace(/\\/g, "/"),
              line: index + 1,
              code: lines[index].slice(0, 500)
            });
          }
        }
      }
    }
  };
  visit(path.join(projectRoot, "objects"));
  visit(path.join(projectRoot, "scripts"));
  return matches;
}

try {
  await waitFor(`http://127.0.0.1:${assetPort}/api/health`);
  await waitFor(`http://127.0.0.1:${clientPort}/api/local/project`);

  if (MAX_TOOL_CALLS !== 20) throw new Error("Unexpected agent tool call limit");
  const registry = await jsonFetch(`http://127.0.0.1:${clientPort}/api/local/agent/tools`);
  if (!registry.data?.tools?.some(tool => tool.name === "project_overview" && tool.readOnly)) {
    throw new Error("Project Agent tool registry missing");
  }
  const exactObject = executeGetObjectInfo({
    objectName: "objT1Manager",
    projectRoot,
    toRelative: (filePath) => path.relative(projectRoot, filePath).replace(/\\/g, "/")
  });
  if (!exactObject.ok || !Array.isArray(exactObject.eventFiles)) {
    throw new Error(`get_object_info objT1Manager failed: ${JSON.stringify(exactObject)}`);
  }
  if (exactObject.registeredInYyp !== true) {
    throw new Error(`objT1Manager .yyp registration smoke failed: ${JSON.stringify(exactObject)}`);
  }
  const yypText = fs.readFileSync(path.join(projectRoot, "YoYoYo_GM.yyp"), "utf8");
  const resourceOrderText = fs.readFileSync(path.join(projectRoot, "YoYoYo_GM.resource_order"), "utf8");
  if (!yypText.includes('"name":"objT1Manager","path":"objects/objT1Manager/objT1Manager.yy"') &&
      !yypText.includes('"name": "objT1Manager"')) {
    throw new Error("objT1Manager is missing from .yyp resources");
  }
  if (!resourceOrderText.includes('"name":"objT1Manager"') &&
      !resourceOrderText.includes('"name": "objT1Manager"')) {
    throw new Error("objT1Manager is missing from .resource_order");
  }
  const roomText = fs.readFileSync(path.join(projectRoot, "rooms", "rTest01", "rTest01.yy"), "utf8");
  if (!roomText.includes('"name":"objT1Manager","path":"objects/objT1Manager/objT1Manager.yy"') &&
      !roomText.includes('"name": "objT1Manager"')) {
    throw new Error("rTest01 objT1Manager objectId is invalid");
  }
  const typoObject = executeGetObjectInfo({
    objectName: "objT1Manaer",
    projectRoot,
    toRelative: (filePath) => path.relative(projectRoot, filePath).replace(/\\/g, "/")
  });
  const menuObject = executeGetObjectInfo({
    objectName: "objMenu",
    projectRoot,
    toRelative: (filePath) => path.relative(projectRoot, filePath).replace(/\\/g, "/")
  });
  if (typoObject.ok !== false || !String(typoObject.hint || "").includes("objT1Manager")) {
    throw new Error(`get_object_info typo hint failed: ${JSON.stringify(typoObject)}`);
  }
  const searchMatches = smokeSearchGml("instance_create|room_goto|global.");
  console.log(
    `[Smoke] search_gml(instance_create|room_goto|global.)=${searchMatches.length} ` +
    `get_object_info(objMenu)=${JSON.stringify(menuObject.hint)} ` +
    `get_object_info(objT1Manaer)=${JSON.stringify(typoObject.hint)}`
  );
  console.log(`[Smoke] get_object_info exact=${JSON.stringify(exactObject)} typo=${JSON.stringify(typoObject)} menu=${JSON.stringify(menuObject)}`);
  process.env.GMA_DEV_LOG_MISSING_TOOLS = "true";
  const devLogWritten = appendMissingToolLog({
    projectRoot,
    userMessage: "devMissing smoke",
    effort: "medium",
    stepCount: 2,
    missingCapabilities: [{ kind: "patch_action", name: "test_action", reason: "route smoke verification" }],
    lastTools: ["get_manual"]
  });
  const devLogPath = cachePath(projectRoot, "dev_logs", "missing_tools.jsonl");
  if (!devLogWritten || !fs.existsSync(devLogPath)) {
    throw new Error("DEV missing-tools log was not created");
  }
  const devLogLines = fs.readFileSync(devLogPath, "utf8").trim().split(/\r?\n/).filter(Boolean);
  const devLogEntry = JSON.parse(devLogLines[devLogLines.length - 1]);
  if (devLogEntry.effort !== "medium" || !Array.isArray(devLogEntry.missingCapabilities)) {
    throw new Error("DEV missing-tools log entry is invalid");
  }
  console.log(`[Smoke] maxCalls=${MAX_TOOL_CALLS} tools=${registry.data.tools.length} devLog=${devLogPath}`);

  const manualResponse = await jsonFetch(`http://127.0.0.1:${assetPort}/api/agent/manuals`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": apiKey },
    body: JSON.stringify({
      topics: [
        "action:delete_object_event",
        "action:room_update_instance",
        "action:delete_resource",
        "action:upsert_font",
        "action:update_sound_properties",
        "action:upsert_sequence"
      ]
    })
  });
  const manualTopics = Array.isArray(manualResponse.data?.manuals)
    ? manualResponse.data.manuals.map((manual) => manual.topic)
    : [];
  if (manualResponse.status !== 200 || manualTopics.length !== 6) {
    throw new Error(`Core action manuals failed: ${JSON.stringify(manualResponse.data)}`);
  }

  const roomToolResponse = await jsonFetch(`http://127.0.0.1:${clientPort}/api/local/tools/execute`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "get_room_info", args: { roomName: "rTest01" } })
  });
  const roomInfo = roomToolResponse.data;
  const roomInstances = Array.isArray(roomInfo?.instances) ? roomInfo.instances : [];
  const managerInstance = roomInstances.find((instance) => instance.objectName === "objT1Manager");
  if (roomToolResponse.status !== 200 || !roomInfo?.ok || roomInstances.length === 0) {
    throw new Error(`get_room_info rTest01 failed: ${JSON.stringify(roomInfo)}`);
  }

  console.log(
    `[Smoke] manuals=${manualTopics.join(",")} ` +
    `get_room_info=rTest01 layers=${roomInfo.instanceLayers.map((layer) => layer.name).join(",")} ` +
    `instances=${roomInstances.length}/${roomInfo.totalInstances} objT1Manager=${managerInstance ? "present" : "missing"}`
  );

  const chatResponse = await fetch(`http://127.0.0.1:${clientPort}/api/local/agent/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Accept": "text/event-stream",
      ...(process.env.GMA_SMOKE_GEMINI_KEY ? { "X-GMA-Gemini-Key": process.env.GMA_SMOKE_GEMINI_KEY } : {}) },
    redirect: "error",
    body: JSON.stringify({
      prompt: "rTest01 룸의 인스턴스 레이어 목록만 알려줘",
      thinkingLevel: "LOW",
      attachedPaths: [],
      chatHistory: []
    })
  });
  const chatText = await chatResponse.text();
  const chatContentType = chatResponse.headers.get("content-type") || "";
  console.log(`[Smoke] local chat route status=${chatResponse.status} sse=${chatContentType.includes("text/event-stream")} final=${chatText.includes("event: final")} error=${chatText.includes("event: error")}`);
  if (chatResponse.status === 404 || chatResponse.status >= 500) throw new Error(`POST /api/local/agent/chat returned ${chatResponse.status}`);
  if (!process.env.GMA_SMOKE_GEMINI_KEY) {
    if (chatResponse.status !== 401) throw new Error("Unauthenticated agent request must return 401");
  } else if (!chatContentType.includes("text/event-stream") || !chatText.includes("event: final")) {
    throw new Error("POST /api/local/agent/chat did not return final SSE");
  }

  const clientMissing = await jsonFetch(`http://127.0.0.1:${clientPort}/api/local/__missing_route`);
  if (clientMissing.status !== 404 || !clientMissing.data || clientMissing.data.error !== "Not Found") {
    throw new Error("Client API 404 fallback did not return JSON");
  }

  const assetMissing = await jsonFetch(`http://127.0.0.1:${assetPort}/api/__missing_route`);
  if (assetMissing.status !== 404 || !assetMissing.data || assetMissing.data.error !== "Not Found") {
    throw new Error("Asset API 404 fallback did not return JSON");
  }

  const roomPath = path.join(projectRoot, "rooms", "rTest01", "rTest01.yy");
  const stripTrailing = (text) => text.replace(/,\s*([}\]])/g, "$1");
  const room = JSON.parse(stripTrailing(fs.readFileSync(roomPath, "utf8")));
  const layers = [];
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (node["$GMRInstanceLayer"] !== undefined || node.resourceType === "GMRInstanceLayer") {
      const name = node.name || node["%Name"];
      if (typeof name === "string" && name.trim()) layers.push(name.trim());
    }
    if (Array.isArray(node.layers)) node.layers.forEach(visit);
  };
  (Array.isArray(room.layers) ? room.layers : []).forEach(visit);
  const uniqueLayers = [...new Set(layers)];
  console.log(`[Smoke] get_room_info rTest01=${JSON.stringify(uniqueLayers)}`);
  if (!uniqueLayers.includes("Player_Below") && room["%Name"] === "rTest01") {
    console.log("[Smoke] rTest01 does not currently define Player_Below");
  }

  console.log("[Smoke] route validation passed");
} finally {
  client.kill("SIGTERM");
  asset.kill("SIGTERM");
}
