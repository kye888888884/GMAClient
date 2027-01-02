const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const port = 4998;
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "gm-animcurve-smoke-"));
const yypPath = path.join(tempRoot, "AnimCurveSmoke.yyp");
const serverLogPath = path.join(tempRoot, "server.log");
const serverLog = fs.openSync(serverLogPath, "w");
let server;

function writeFixture() {
  fs.writeFileSync(yypPath, `${JSON.stringify({
    $GMProject: "",
    "%Name": "AnimCurveSmoke",
    resourceType: "GMProject",
    resourceVersion: "2.0",
    resources: [],
    Folders: [
      {
        "$GMFolder": "",
        "%Name": "Source",
        folderPath: "folders/Source.yy",
        name: "Source",
        parent: { name: "", path: "" },
        resourceType: "GMFolder",
        resourceVersion: "2.0"
      },
      {
        "$GMFolder": "",
        "%Name": "Target",
        folderPath: "folders/Target.yy",
        name: "Target",
        parent: { name: "", path: "" },
        resourceType: "GMFolder",
        resourceVersion: "2.0"
      }
    ]
  }, null, 2)}\n`, "utf8");
}

async function request(method, pathname, body) {
  const response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`Invalid JSON response: ${text}`);
  }
  if (!response.ok) throw new Error(data.error || `${method} ${pathname} failed (${response.status})`);
  return data;
}

async function waitForServer() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      await request("GET", "/local/animcurves");
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
  throw new Error("Temporary server did not become ready");
}

(async () => {
  const { abgrUint32ToHexRgb, hexRgbToAbgrUint32 } =
    await import("../src/utils/animCurveColor.js");
  writeFixture();
  server = spawn(process.execPath, ["localServer.js"], {
    cwd: path.resolve(__dirname, ".."),
    env: {
      ...process.env,
      GM_PROJECT_DIR: "", GMA_DATA_DIR: path.join(tempRoot, ".test-data"), GM_PROJECT_PATH: tempRoot,
      PORT: String(port)
    },
    stdio: ["ignore", serverLog, serverLog]
  });

  try {
    await waitForServer();

    const created = await request("POST", "/local/animcurves", {
      name: "SmokeCurve",
      folderPath: "Source"
    });
    if (!created.path || created.path.name !== "SmokeCurve") throw new Error("Curve creation returned unexpected result");

    const yyPath = path.join(tempRoot, "animcurves", "SmokeCurve", "SmokeCurve.yy");
    if (!fs.existsSync(yyPath)) throw new Error("Created .yy file is missing");
    const metadata = JSON.parse(fs.readFileSync(yyPath, "utf8"));
    metadata.resourceType = "GMAnimCurve";
    metadata.resourceVersion = "9.9";
    metadata.customTopLevel = "preserved";
    metadata.channels[0].customChannel = "preserved-channel";
    metadata.channels[0].points[0].customPoint = "preserved-point";
    fs.writeFileSync(yyPath, `${JSON.stringify(metadata, null, 2)}\n`, "utf8");

    await request("PUT", "/local/animcurves/SmokeCurve", {
      function: 2,
      channels: [{
        name: "main",
        colour: hexRgbToAbgrUint32("#24C8FF"),
        visible: true,
        points: [
          { x: 1.25, y: 0.8, th0: -0.1, tv0: 0.2, th1: 0.1, tv1: -0.2 },
          { x: -0.5, y: -0.3, th0: -0.2, tv0: -0.1, th1: 0.2, tv1: 0.1 }
        ]
      }]
    });

    const editedText = fs.readFileSync(yyPath, "utf8");
    const edited = JSON.parse(editedText);
    if (edited.resourceType !== "GMAnimCurve" || edited.resourceVersion !== "9.9") {
      throw new Error("Top-level GameMaker internal fields were not preserved");
    }
    if (edited.customTopLevel !== "preserved") throw new Error("Unknown top-level field was not preserved");
    if (edited.function !== 2) throw new Error("Curve function was not saved");
    if (edited.channels[0].customChannel !== "preserved-channel") throw new Error("Channel internal field was not preserved");
    if (edited.channels[0].colour !== hexRgbToAbgrUint32("#24C8FF")) throw new Error("ABGR channel colour was not saved correctly");
    if (edited.channels[0].points.length !== 2) throw new Error("Edited point count changed unexpectedly");
    if (edited.channels[0].points[0].x !== 0 || edited.channels[0].points[1].x !== 1) {
      throw new Error("Points were not clamped and sorted by x");
    }
    if (edited.channels[0].points[0].customPoint !== "preserved-point") {
      throw new Error("Point internal field was not preserved");
    }

    await request("PUT", "/local/animcurves/SmokeCurve/parent", {
      folderPath: "Target"
    });
    const moved = JSON.parse(fs.readFileSync(yyPath, "utf8"));
    if (!["folders/Target", "folders/Target.yy"].includes(moved.parent?.path)) {
      throw new Error(`Curve folder move was not applied: ${moved.parent?.path}`);
    }
    if (moved.resourceType !== "GMAnimCurve" || moved.resourceVersion !== "9.9") {
      throw new Error("Internal fields changed during folder move");
    }

    const roundTripHex = abgrUint32ToHexRgb(hexRgbToAbgrUint32("#24C8FF"));
    if (roundTripHex !== "#24C8FF") throw new Error(`ABGR round trip failed: ${roundTripHex}`);

    await request("DELETE", "/local/animcurves/SmokeCurve");
    if (fs.existsSync(path.join(tempRoot, "animcurves", "SmokeCurve"))) {
      throw new Error("Curve directory was not deleted");
    }
    const yypAfterDelete = fs.readFileSync(yypPath, "utf8");
    if (yypAfterDelete.includes("animcurves/SmokeCurve/SmokeCurve.yy")) {
      throw new Error("Curve resource registration remained after deletion");
    }

    console.log("Anim Curves smoke: create/edit/ABGR/folder-move/delete passed");
  } finally {
    if (server && !server.killed) server.kill("SIGTERM");
    fs.closeSync(serverLog);
  }
})().catch((error) => {
  if (server && !server.killed) server.kill("SIGTERM");
  try { fs.closeSync(serverLog); } catch {}
  let log = "";
  try { log = fs.readFileSync(serverLogPath, "utf8"); } catch {}
  console.error(`Anim Curves smoke failed: ${error.message}`);
  if (log) console.error(log.slice(-4000));
  fs.rmSync(tempRoot, { recursive: true, force: true });
  process.exitCode = 1;
}).finally(() => {
  setTimeout(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }, 50).unref();
});
