import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseGmJson } from "../project/gmYySchema.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.resolve(__dirname, "..");
const port = 4199;
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "gm-timeline-ai-smoke-"));
const timelineName = "SmokeTimeline";
const timelineDir = path.join(tempRoot, "timelines", timelineName);
const yyPath = path.join(timelineDir, `${timelineName}.yy`);

function writeTimelineMetadata() {
  fs.mkdirSync(timelineDir, { recursive: true });
  const metadata = {
    "$GMTimeline": "",
    "%Name": timelineName,
    momentList: [
      {
        "$GMMoment": "",
        "%Name": "",
        evnt: {
          "$GMEvent": "v1",
          "%Name": "",
          collisionObjectId: null,
          eventNum: 0,
          eventType: 0,
          isDnD: false,
          name: "",
          resourceType: "GMEvent",
          resourceVersion: "2.0"
        },
        moment: 0,
        name: "",
        resourceType: "GMMoment",
        resourceVersion: "2.0"
      },
      {
        "$GMMoment": "",
        "%Name": "",
        evnt: {
          "$GMEvent": "v1",
          "%Name": "",
          collisionObjectId: null,
          eventNum: 10,
          eventType: 0,
          isDnD: false,
          name: "",
          resourceType: "GMEvent",
          resourceVersion: "2.0"
        },
        moment: 10,
        name: "",
        resourceType: "GMMoment",
        resourceVersion: "2.0"
      }
    ],
    name: timelineName,
    parent: {
      name: "Timelines",
      path: "folders/Timelines.yy"
    },
    resourceType: "GMTimeline",
    resourceVersion: "2.0"
  };
  fs.writeFileSync(yyPath, `${JSON.stringify(metadata, null, 2)}\n`, "utf8");
  fs.writeFileSync(path.join(timelineDir, "moment_0.gml"), "a = 1;\n", "utf8");
  fs.writeFileSync(path.join(timelineDir, "moment_10.gml"), "a += 1;\n", "utf8");
  fs.writeFileSync(path.join(tempRoot, "SmokeTimeline.yyp"), JSON.stringify({
    resources: [
      {
        id: {
          name: timelineName,
          path: `timelines/${timelineName}/${timelineName}.yy`
        },
        order: 0
      }
    ],
    Folders: [
      {
        folderPath: "folders/Timelines",
        name: "Timelines",
        resourceType: "GMFolder",
        resourceVersion: "1.0"
      }
    ],
    resourceType: "GMProject",
    resourceVersion: "1.0"
  }, null, 2), "utf8");
}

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

async function jsonFetch(url, options) {
  const response = await fetch(url, options);
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch {}
  if (!response.ok) throw new Error(data?.error || `HTTP ${response.status}: ${text}`);
  return data;
}

writeTimelineMetadata();
const originalYy = fs.readFileSync(yyPath, "utf8");
const originalMoment0 = fs.readFileSync(path.join(timelineDir, "moment_0.gml"), "utf8");
const originalMoment10 = fs.readFileSync(path.join(timelineDir, "moment_10.gml"), "utf8");

const server = spawn(process.execPath, ["localServer.js"], {
  cwd: clientRoot,
  env: {
    ...process.env,
    PORT: String(port),
    GM_PROJECT_DIR: "", GMA_DATA_DIR: path.join(tempRoot, ".test-data"), GM_PROJECT_PATH: tempRoot
  },
  stdio: ["ignore", "pipe", "pipe"]
});

let serverOutput = "";
server.stdout?.on("data", (chunk) => { serverOutput += chunk.toString(); });
server.stderr?.on("data", (chunk) => { serverOutput += chunk.toString(); });

try {
  await waitFor(`http://127.0.0.1:${port}/local/timelines/${timelineName}`);

  const applyData = await jsonFetch(`http://127.0.0.1:${port}/local/timelines/${timelineName}/ai/apply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      changes: [
        { action: "update", moment: 0, code: "a = 2;\n", description: "initialize a", reason: "Update initial value" },
        { action: "create", moment: 30, code: "instance_create_layer(x, y, \"Instances\", objShot);\n", description: "burst 30", reason: "Create burst at 30" },
        { action: "create", moment: 60, code: "instance_create_layer(x + 4, y, \"Instances\", objShot);\n", description: "burst 60", reason: "Create burst at 60" },
        { action: "move", moment: 10, newMoment: 20, code: "a += 2;\n", description: "update a", reason: "Move and update a" }
      ]
    })
  });

  const snapshotId = applyData.snapshotId;
  if (!snapshotId) throw new Error("Apply did not return rollbackId/snapshotId");
  if (!Array.isArray(applyData.moments)) throw new Error("Apply did not return updated moments");

  const appliedYyText = fs.readFileSync(yyPath, "utf8");
  const appliedYy = parseGmJson(appliedYyText);
  const rootKeys = Object.keys(appliedYy);
  const expectedRootKeys = ["$GMTimeline", "%Name", "momentList", "name", "parent", "resourceType", "resourceVersion"];
  if (JSON.stringify(rootKeys) !== JSON.stringify(expectedRootKeys)) {
    throw new Error(`Timeline root key order mismatch: ${JSON.stringify(rootKeys)}`);
  }
  const appliedNumbers = appliedYy.momentList.map((entry) => entry.moment);
  if (JSON.stringify(appliedNumbers) !== JSON.stringify([0, 20, 30, 60])) {
    throw new Error(`Applied moment order mismatch: ${JSON.stringify(appliedNumbers)}`);
  }
  for (const entry of appliedYy.momentList) {
    const momentKeys = Object.keys(entry);
    const eventKeys = Object.keys(entry.evnt);
    if (JSON.stringify(momentKeys) !== JSON.stringify(["$GMMoment", "%Name", "evnt", "moment", "name", "resourceType", "resourceVersion"])) {
      throw new Error(`GMMoment key order mismatch at ${entry.moment}: ${JSON.stringify(momentKeys)}`);
    }
    if (JSON.stringify(eventKeys) !== JSON.stringify(["$GMEvent", "%Name", "collisionObjectId", "eventNum", "eventType", "isDnD", "name", "resourceType", "resourceVersion"])) {
      throw new Error(`GMEvent key order mismatch at ${entry.moment}: ${JSON.stringify(eventKeys)}`);
    }
    if (entry.evnt.eventNum !== entry.moment) {
      throw new Error(`evnt.eventNum mismatch at ${entry.moment}: ${entry.evnt.eventNum}`);
    }
  }

  for (const moment of [0, 20, 30, 60]) {
    if (!fs.existsSync(path.join(timelineDir, `moment_${moment}.gml`))) {
      throw new Error(`Missing moment_${moment}.gml after apply`);
    }
  }
  if (fs.existsSync(path.join(timelineDir, "moment_10.gml"))) {
    throw new Error("Orphan moment_10.gml remains after move");
  }

  const rollbackData = await jsonFetch(`http://127.0.0.1:${port}/local/timelines/${timelineName}/ai/rollback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ snapshotId })
  });
  if (!rollbackData.ok) throw new Error("Rollback did not return ok=true");

  if (fs.readFileSync(yyPath, "utf8") !== originalYy) {
    throw new Error("Rollback did not restore the original .yy exactly");
  }
  if (fs.readFileSync(path.join(timelineDir, "moment_0.gml"), "utf8") !== originalMoment0) {
    throw new Error("Rollback did not restore moment_0.gml");
  }
  if (fs.readFileSync(path.join(timelineDir, "moment_10.gml"), "utf8") !== originalMoment10) {
    throw new Error("Rollback did not restore moment_10.gml");
  }
  if (fs.existsSync(path.join(timelineDir, "moment_30.gml")) || fs.existsSync(path.join(timelineDir, "moment_60.gml"))) {
    throw new Error("Rollback left newly created moment GML files behind");
  }

  console.log(JSON.stringify({
    appliedMoments: appliedNumbers,
    keyOrderVerified: true,
    orphanMoment10Removed: true,
    rollbackRestoredYy: true,
    rollbackRemovedCreatedFiles: true
  }, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  if (serverOutput) console.error(serverOutput.slice(-4000));
  process.exitCode = 1;
} finally {
  if (server.pid) server.kill("SIGTERM");
  await new Promise((resolve) => {
    if (server.exitCode !== null) return resolve();
    server.once("exit", resolve);
    setTimeout(resolve, 1500);
  });
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
