import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createBackup } from "../project/backupManager.js";
import { GmCliBridge } from "../project/gmCliBridge.js";
import { projectArgument } from "../project/localConfig.js";
import { executeGetObjectInfo } from "../project/objectInfoTool.js";
import { cachePath, prepareCache } from "../project/projectCache.js";
import { ProjectManager } from "../project/projectManager.js";
import { readWorkspaceConfig, resolveProject } from "../project/projectPath.js";
import { withSmokeBridge } from "./local-bridge-smoke.mjs";

const cwd = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "gma-selection-"));
function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
}
function fixture(folder, name) {
  const root = path.join(temp, folder);
  const file = path.join(root, name + ".yyp");
  const object = "obj" + name;
  const id = { name: object, path: "objects/" + object + "/" + object + ".yy" };
  write(file, { name, resourceType: "GMProject", resourceVersion: "2.0", resources: [{ id }] });
  write(path.join(root, id.path), { name: object, resourceType: "GMObject", resourceVersion: "2.0" });
  return resolveProject(file);
}

try {
  const a = fixture("Folder A.yyp", "Alpha");
  const b = fixture("한글 폴더", "Beta");
  assert.equal(resolveProject(a.rootPath).yypPath, a.yypPath);
  assert.equal(projectArgument(["--project=" + b.yypPath]), b.yypPath);
  assert.throws(() => projectArgument(["--project"]), /--project/);
  assert.throws(() => resolveProject(temp), /\.yyp/);
  const old = path.join(a.rootPath, "_gm_client", ".gm_history", "old.json");
  write(old, { owner: "Alpha" });
  const env = { GM_PROJECT_DIR: a.rootPath, GM_PROJECT_PATH: b.yypPath };
  await withSmokeBridge({ cwd, env }, async (port, dataDir) => {
    const request = async (route, options) => {
      const response = await fetch("http://127.0.0.1:" + port + route, options);
      assert.equal(response.status, 200, route);
      return response.json();
    };
    const json = (method, body) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.equal((await request("/local/workspace/status")).yypPath, a.yypPath);
    assert.ok(fs.existsSync(cachePath(a.rootPath, "history", "old.json")));
    assert.ok(!fs.existsSync(path.join(b.rootPath, ".gm_cache")));
    const meta = "/local/metadata/path_grid/Test";
    await request(meta, json("PUT", { value: "A" }));
    await request("/local/workspace/open", json("POST", { projectPath: b.rootPath }));
    assert.equal((await request("/api/local/project")).projectMap.yypPath, "Beta.yyp");
    assert.equal((await request(meta)).value, null);
    await request(meta, json("PUT", { value: "B" }));
    assert.equal(readWorkspaceConfig(path.join(dataDir, "config.json")).lastProjectPath, b.yypPath);
    assert.ok(!fs.existsSync(cachePath(b.rootPath, "history", "old.json")));
    for (const [project, expected] of [[a, "A"], [b, "B"]]) {
      const file = cachePath(project.rootPath, "path_grid", "Test.json");
      assert.equal(JSON.parse(fs.readFileSync(file, "utf8")), expected);
    }
  });
  await withSmokeBridge({ cwd, env, args: ["--project", b.yypPath] }, async port => {
    const status = await fetch("http://127.0.0.1:" + port + "/local/workspace/status");
    assert.equal((await status.json()).yypPath, b.yypPath);
  });
  const hubDir = path.join(temp, "hub");
  for (const [settings, expected] of [
    [{}, a.yypPath],
    [{ GM_PROJECT_PATH: b.yypPath }, b.yypPath],
    [{ GM_PROJECT_DIR: path.join(temp, "missing") }, null]
  ]) {
    write(path.join(hubDir, "config.json"), { lastProjectPath: a.yypPath });
    await withSmokeBridge({ cwd, env: { GMA_DATA_DIR: hubDir, ...settings } }, async port => {
      const result = await fetch("http://127.0.0.1:" + port + "/local/workspace/status");
      const status = await result.json();
      assert.equal(status.yypPath, expected);
      assert.equal(Boolean(status.startupError), expected === null);
    });
  }

  // Even a fixture created without selectedYyp must stay inside its supplied root.
  process.env.GM_PROJECT_PATH = a.yypPath;
  assert.equal(new GmCliBridge(b.rootPath).yypPath, b.yypPath);
  assert.equal(new ProjectManager(b.rootPath).findYyp(), b.yypPath);
  assert.ok(executeGetObjectInfo({ projectRoot: b.rootPath, objectName: "objBeta" }).registeredInYyp);
  assert.match(createBackup(b.rootPath, b.yypPath), /^\.gm_cache\/backup\/.+\/Beta\.yyp$/);
  assert.throws(() => createBackup(a.rootPath, b.yypPath), /Invalid backup/);
  const moved = path.join(temp, "moved-client");
  write(path.join(moved, ".gm_history", "test.json"), "legacy");
  write(path.join(moved, ".gm_history", "keep.json"), "obsolete");
  const keep = cachePath(b.rootPath, "history", "keep.json");
  write(keep, "newer");
  assert.deepEqual(await prepareCache(b.rootPath, moved), ["history"]);
  assert.equal(JSON.parse(fs.readFileSync(keep, "utf8")), "newer");
  const imported = cachePath(b.rootPath, "history", "test.json");
  fs.unlinkSync(imported);
  assert.deepEqual(await prepareCache(b.rootPath, moved), []);
  assert.ok(!fs.existsSync(imported) && fs.existsSync(path.join(moved, ".gm_history", "test.json")));
  fixture("Folder A.yyp", "Second");
  assert.throws(() => resolveProject(a.rootPath), /여러 개/);
  assert.equal(resolveProject(a.yypPath).name, "Alpha");
  console.log("Project selection, switch, backup and migration passed");
} finally {
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
}
