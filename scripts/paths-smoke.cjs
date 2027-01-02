const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const clientRoot = path.resolve(__dirname, "..");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "gm-paths-smoke-"));
const yypPath = path.join(tempRoot, "PathSmoke.yyp");
let server = null;

fs.writeFileSync(yypPath, `${JSON.stringify({
  resourceType: "GMProject",
  name: "PathSmoke",
  resourceVersion: "2.0",
  resources: [],
  Folders: [
    { name: "Fonts", folderPath: "folders/Fonts.yy" },
    { name: "FontSub", folderPath: "folders/FontSub.yy" },
    { name: "Paths", folderPath: "folders/Paths.yy" },
    { name: "PathSub", folderPath: "folders/PathSub.yy" }
  ],
  RoomOrderNodes: []
}, null, 2)}\n`, "utf8");

async function waitForServer(url) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Temporary Paths server did not start");
}

async function jsonRequest(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `${response.status} request failed`);
  return data;
}

async function main() {
  server = spawn(process.execPath, ["localServer.js"], {
    cwd: clientRoot,
    env: {
      ...process.env,
      GM_PROJECT_DIR: "", GMA_DATA_DIR: path.join(tempRoot, ".test-data"), GM_PROJECT_PATH: yypPath,
      PORT: "4999"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  server.stdout.resume();
  server.stderr.resume();

  await waitForServer("http://127.0.0.1:4999/local/paths");

  const fontCreated = await jsonRequest("http://127.0.0.1:4999/local/fonts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "fSmoke", folderPath: "FontSub" })
  });
  if (fontCreated.font?.folderPath !== "FontSub") {
    throw new Error("Font was not created in the requested folder");
  }
  const fontYyPath = path.join(tempRoot, "fonts", "fSmoke", "fSmoke.yy");
  const fontBefore = JSON.parse(fs.readFileSync(fontYyPath, "utf8"));
  fontBefore.glyphs = { "65": { x: 1, y: 2, w: 3, h: 4 } };
  fontBefore.customInternalMarker = { preserved: true };
  fs.writeFileSync(fontYyPath, `${JSON.stringify(fontBefore, null, 2)}\n`, "utf8");

  await jsonRequest("http://127.0.0.1:4999/local/fonts/fSmoke/parent", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ parent: { name: "Fonts", path: "folders/Fonts.yy" } })
  });
  const fontMoved = JSON.parse(fs.readFileSync(fontYyPath, "utf8"));
  if (fontMoved.parent?.path !== "folders/Fonts.yy") {
    throw new Error("Font parent move did not update parent");
  }
  if (JSON.stringify(fontMoved.glyphs) !== JSON.stringify(fontBefore.glyphs)) {
    throw new Error("Font glyphs were removed during parent move");
  }
  if (fontMoved.customInternalMarker?.preserved !== true) {
    throw new Error("Font unknown internal data was removed during parent move");
  }

  const created = await jsonRequest("http://127.0.0.1:4999/local/paths", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "pthSmoke", folderPath: "PathSub" })
  });
  if (created.path?.name !== "pthSmoke") throw new Error("Path creation response is invalid");
  if (created.path?.folderPath !== "PathSub") throw new Error("Path was not created in the requested folder");

  const yyPath = path.join(tempRoot, "paths", "pthSmoke", "pthSmoke.yy");
  const before = JSON.parse(fs.readFileSync(yyPath, "utf8"));
  if (before.resourceType !== "GMPath") throw new Error("Created .yy is missing GMPath resourceType");

  before.customInternalMarker = { preserved: true };
  fs.writeFileSync(yyPath, `${JSON.stringify(before, null, 2)}\n`, "utf8");

  await jsonRequest("http://127.0.0.1:4999/local/paths/pthSmoke/parent", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ folderPath: "Paths" })
  });
  const movedBeforeEdit = JSON.parse(fs.readFileSync(yyPath, "utf8"));
  if (movedBeforeEdit.customInternalMarker?.preserved !== true) {
    throw new Error("Path parent move removed unknown .yy data");
  }
  if (movedBeforeEdit.parent?.path !== "folders/Paths.yy") {
    throw new Error("Path parent move did not update parent");
  }

  await jsonRequest("http://127.0.0.1:4999/local/paths/pthSmoke", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kind: 1,
      closed: true,
      precision: 7,
      points: [
        { x: 16, y: 32, speed: 100 },
        { x: 48, y: 64, speed: 75 }
      ]
    })
  });

  const edited = JSON.parse(fs.readFileSync(yyPath, "utf8"));
  if (edited.kind !== 1 || edited.closed !== true || edited.precision !== 7) {
    throw new Error("Path edit values were not persisted");
  }
  if (!Array.isArray(edited.points) || edited.points.length !== 2) {
    throw new Error("Path points were not persisted");
  }
  for (const field of ["parent", "resourceType", "resourceVersion"]) {
    if (Object.hasOwn(before, field) && !Object.hasOwn(edited, field)) {
      throw new Error(`Existing .yy field ${field} was removed`);
    }
  }
  if (edited.customInternalMarker?.preserved !== true) {
    throw new Error("Existing unknown .yy field was removed");
  }
  if (JSON.stringify(edited.parent) !== JSON.stringify(movedBeforeEdit.parent)) {
    throw new Error("Existing parent field was changed");
  }

  const detail = await jsonRequest("http://127.0.0.1:4999/local/paths/pthSmoke");
  if (detail.kind !== 1 || detail.closed !== true || detail.precision !== 7 || detail.points.length !== 2) {
    throw new Error("Path detail response is invalid");
  }

  const list = await jsonRequest("http://127.0.0.1:4999/local/paths");
  const item = list.items.find((entry) => entry.name === "pthSmoke");
  if (!item || item.pointsCount !== 2 || item.kind !== 1 || item.closed !== true) {
    throw new Error("Path list response is invalid");
  }

  await jsonRequest("http://127.0.0.1:4999/local/fonts/fSmoke", { method: "DELETE" });
  if (fs.existsSync(path.dirname(fontYyPath))) throw new Error("Font folder was not deleted");
  const yypBeforeFontCleanup = JSON.parse(fs.readFileSync(yypPath, "utf8").replace(/,\s*([}\]])/g, "$1"));
  if ((yypBeforeFontCleanup.resources || []).some((entry) => String(entry.id?.path || "").includes("fSmoke"))) {
    throw new Error("Font resource remained registered in .yyp");
  }

  await jsonRequest("http://127.0.0.1:4999/local/paths/pthSmoke", { method: "DELETE" });
  if (fs.existsSync(path.dirname(yyPath))) throw new Error("Path folder was not deleted");

  const yyp = JSON.parse(fs.readFileSync(yypPath, "utf8").replace(/,\s*([}\]])/g, "$1"));
  if ((yyp.resources || []).some((entry) => String(entry.id?.path || "").includes("pthSmoke"))) {
    throw new Error("Path resource remained registered in .yyp");
  }

  console.log("Resource folder smoke: font/path create, parent move, merge-preserve, list, and delete passed");
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => {
    if (server && !server.killed) server.kill("SIGTERM");
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });
