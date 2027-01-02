import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseGmJson } from "./gmYySchema.js";

export function workspaceConfigPath() {
  const dir = process.env.GMA_DATA_DIR || path.join(process.env.LOCALAPPDATA || os.homedir(), "GMAssistant");
  return path.join(dir, "config.json");
}

export function readWorkspaceConfig(file = workspaceConfigPath()) {
  if (!fs.existsSync(file)) return {};
  const config = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("Invalid config");
  return config;
}

export function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

export function absolute(value) {
  if (typeof value !== "string" || !path.isAbsolute(value.trim()) || value.includes("\0")) {
    fail("폴더 또는 .yyp 파일의 전체 경로를 입력하세요.");
  }
  return path.resolve(value.trim());
}

// A context already has a root. Never re-read startup settings after a hub switch.
export function findProjectYyp(root) {
  if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) return null;
  const files = fs.readdirSync(root, { withFileTypes: true }).filter(item => item.isFile() && /\.yyp$/i.test(item.name));
  if (files.length > 1) fail(".yyp 파일이 여러 개입니다. 파일 경로를 직접 입력하세요.");
  return files.length ? path.join(root, files[0].name) : null;
}

export function resolveProject(input) {
  let file = absolute(input);
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat) fail("프로젝트 경로를 찾을 수 없습니다.", 404);
  if (stat.isDirectory()) {
    file = findProjectYyp(file);
    if (!file) fail("선택한 폴더에 .yyp 파일이 없습니다.");
  }
  const yypPath = fs.realpathSync.native(file);
  if (!/\.yyp$/i.test(yypPath) || !fs.statSync(yypPath).isFile()) fail(".yyp 파일을 선택하세요.");
  let data;
  try { data = parseGmJson(fs.readFileSync(yypPath, "utf8")); }
  catch { fail("프로젝트 파일을 읽을 수 없습니다. .yyp 형식을 확인하세요."); }
  if (data?.resourceType !== "GMProject" || !Array.isArray(data.resources) ||
      data.resources.some(item => typeof item?.id?.path !== "string" ||
        /^(?:[\\/]|[a-z]:)|(?:^|[\\/])(?:\.\.|\.gm_cache)(?:[\\/]|$)/i.test(item.id.path))) {
    fail("유효한 GameMaker 프로젝트가 아닙니다.");
  }
  const name = [data.name, data["%Name"]].find(n => typeof n === "string" && n.trim()) || path.parse(yypPath).name;
  return { name, rootPath: path.dirname(yypPath), yypPath };
}
