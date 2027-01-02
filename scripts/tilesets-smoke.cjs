const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { PNG } = require("pngjs");

const clientDir = path.resolve(__dirname, "..");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "gm-tilesets-smoke-"));
const yypPath = path.join(tempRoot, "TilesetSmoke.yyp");
const baseUrl = "http://127.0.0.1:4999";

fs.writeFileSync(yypPath, JSON.stringify({
  "$GMProject": "v1",
  "%Name": "TilesetSmoke",
  "resourceType": "GMProject",
  "name": "TilesetSmoke",
  "resourceVersion": "2.0",
  "Folders": [
    {
      "$GMFolder": "",
      "%Name": "Tile Sets",
      "folderPath": "folders/Tile Sets.yy",
      "name": "Tile Sets",
      "resourceType": "GMFolder",
      "resourceVersion": "2.0"
    },
    {
      "$GMFolder": "",
      "%Name": "Tests",
      "folderPath": "folders/Tests.yy",
      "name": "Tests",
      "resourceType": "GMFolder",
      "resourceVersion": "2.0"
    }
  ],
  "resources": []
}, null, 2));
fs.mkdirSync(path.join(tempRoot, "folders"), { recursive: true });
fs.mkdirSync(path.join(tempRoot, "tilesets"), { recursive: true });
fs.mkdirSync(path.join(tempRoot, "sprites", "sprSmoke"), { recursive: true });
fs.writeFileSync(path.join(tempRoot, "sprites", "sprSmoke", "sprSmoke.yy"), JSON.stringify({
  "$GMSprite": "v2",
  "%Name": "sprSmoke",
  "frames": [{
    "$GMSpriteFrame": "v1",
    "%Name": "sprSmokeFrame",
    "name": "sprSmokeFrame",
    "resourceType": "GMSpriteFrame",
    "resourceVersion": "2.0"
  }],
  "height": 128,
  "name": "sprSmoke",
  "width": 160
}, null, 2));
const sourcePng = new PNG({ width: 160, height: 128 });
fs.writeFileSync(path.join(tempRoot, "sprites", "sprSmoke", "sprSmokeFrame.png"), PNG.sync.write(sourcePng));

const child = spawn(process.execPath, ["localServer.js"], {
  cwd: clientDir,
  env: {
    ...process.env,
    GM_PROJECT_DIR: "", GMA_DATA_DIR: path.join(tempRoot, ".test-data"), GM_PROJECT_PATH: yypPath,
    PORT: "4999"
  },
  stdio: ["ignore", "pipe", "pipe"]
});

let serverOutput = "";
child.stdout.on("data", (chunk) => { serverOutput += chunk.toString(); });
child.stderr.on("data", (chunk) => { serverOutput += chunk.toString(); });

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer() {
  for (let index = 0; index < 60; index += 1) {
    try {
      const response = await fetch(`${baseUrl}/local/tilesets`);
      if (response.ok) return;
    } catch {}
    await sleep(100);
  }
  throw new Error(`Tileset server did not become ready:\n${serverOutput}`);
}

async function request(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `${response.status} ${response.statusText}`);
  return data;
}

async function main() {
  await waitForServer();

  const created = await request(`${baseUrl}/local/tilesets`, {
    method: "POST",
    body: JSON.stringify({
      name: "tlsSmoke",
      folderPath: "Tile Sets"
    })
  });
  if (created.path?.name !== "tlsSmoke") throw new Error("Tile set create response missing name");

  const yyPath = path.join(tempRoot, "tilesets", "tlsSmoke", "tlsSmoke.yy");
  if (!fs.existsSync(yyPath)) throw new Error("Temporary GMTileSet yy was not created");
  const metadata = JSON.parse(fs.readFileSync(yyPath, "utf8").replace(/,\s*([}\]])/g, "$1"));
  metadata.autoTileSets = [{
    "$GMAutoTileSet": "",
    "%Name": "SmokeAuto",
    closed_edge: false,
    name: "SmokeAuto",
    resourceType: "GMAutoTileSet",
    resourceVersion: "2.0",
    tiles: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]
  }];
  metadata.macroPageTiles = {
    SerialiseHeight: 4,
    SerialiseWidth: 5,
    TileSerialiseData: [1, 2, 3]
  };
  fs.writeFileSync(yyPath, `${JSON.stringify(metadata, null, 2)}\n`, "utf8");

  await request(`${baseUrl}/local/tilesets/tlsSmoke`, {
    method: "PUT",
    body: JSON.stringify({
      spriteId: {
        name: "sprSmoke",
        path: "sprites/sprSmoke/sprSmoke.yy"
      },
      tileWidth: 16,
      tileHeight: 16,
      tilexoff: 1,
      tileyoff: 2,
      tilehsep: 1,
      tilevsep: 1,
      tilehborder: 3,
      tilevborder: 4,
      spriteNoExport: true,
      tileAnimationFrames: [1, 3, 5],
      tileAnimationSpeed: 30
    })
  });

  const saved = JSON.parse(fs.readFileSync(yyPath, "utf8"));
  if (saved.tileWidth !== 16 || saved.tileHeight !== 16) throw new Error("Tile sizing did not round-trip");
  if (saved.tilexoff !== 1 || saved.tileyoff !== 2) throw new Error("Tile offsets did not round-trip");
  if (saved.tilehsep !== 1 || saved.tilevsep !== 1) throw new Error("Tile separations did not round-trip");
  if (saved.out_tilehborder !== 3 || saved.out_tilevborder !== 4) throw new Error("Output borders did not round-trip");
  if (!saved.spriteNoExport) throw new Error("spriteNoExport did not round-trip");
  if (JSON.stringify(saved.tileAnimationFrames) !== "[1,3,5]") throw new Error("Animation frames did not round-trip");
  if (saved.tileAnimationSpeed !== 30) throw new Error("Animation speed did not round-trip");
  if (saved.tile_count !== 63) throw new Error(`tile_count mismatch: ${saved.tile_count} (expected 63)`);
  if (saved.out_columns !== 7) throw new Error(`out_columns mismatch: ${saved.out_columns} (expected 7)`);
  if (!Array.isArray(saved.autoTileSets) || saved.autoTileSets[0]?.name !== "SmokeAuto") throw new Error("autoTileSets were not preserved");
  if (saved.macroPageTiles?.SerialiseWidth !== 5) throw new Error("macroPageTiles were not preserved");
  if (saved.resourceType !== "GMTileSet" || saved.resourceVersion !== "2.0") throw new Error("GMTileSet identity fields were not preserved");
  const outputPngPath = path.join(tempRoot, "tilesets", "tlsSmoke", "output_tileset.png");
  if (!fs.existsSync(outputPngPath)) throw new Error("output_tileset.png was not generated");
  const outputPng = PNG.sync.read(fs.readFileSync(outputPngPath));
  if (outputPng.width !== 154 || outputPng.height !== 216) {
    throw new Error(`output_tileset.png dimensions mismatch: ${outputPng.width}x${outputPng.height}`);
  }

  await request(`${baseUrl}/local/tilesets/tlsSmoke`, {
    method: "PUT",
    body: JSON.stringify({ out_columns: 7 })
  });
  const preservedOutColumns = JSON.parse(fs.readFileSync(yyPath, "utf8"));
  if (preservedOutColumns.out_columns !== 7) throw new Error("out_columns was not preserved separately from sheet grid");
  if (preservedOutColumns.tile_count !== 63) throw new Error("out_columns patch contaminated tile_count");

  await request(`${baseUrl}/local/tilesets/tlsSmoke/parent`, {
    method: "PUT",
    body: JSON.stringify({ folderPath: "Tests" })
  });
  const moved = JSON.parse(fs.readFileSync(yyPath, "utf8"));
  if (moved.parent?.name !== "Tests" || moved.parent?.path !== "folders/Tests.yy") {
    throw new Error("Tile set folder move did not update parent");
  }

  await request(`${baseUrl}/local/tilesets/tlsSmoke`, {
    method: "DELETE"
  });
  if (fs.existsSync(path.dirname(yyPath))) throw new Error("Temporary tile set directory was not deleted");
  const yyp = JSON.parse(fs.readFileSync(yypPath, "utf8"));
  if ((yyp.resources || []).some((entry) => entry.id?.path === "tilesets/tlsSmoke/tlsSmoke.yy")) {
    throw new Error("Tile set remained registered in the yyp");
  }

  console.log("tilesets smoke: create/update/preserve/move/delete passed");
}

main().finally(async () => {
  if (!child.killed) {
    child.kill("SIGTERM");
  }
  await Promise.race([
    new Promise((resolve) => child.once("exit", resolve)),
    sleep(2000)
  ]);
  fs.rmSync(tempRoot, { recursive: true, force: true });
}).catch(async (error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  if (!child.killed) child.kill("SIGTERM");
  await Promise.race([
    new Promise((resolve) => child.once("exit", resolve)),
    sleep(2000)
  ]);
  fs.rmSync(tempRoot, { recursive: true, force: true });
  process.exitCode = 1;
});
