import { cacheRelative } from "../projectCache.js";
import fs from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { z } from "zod";
import { parseGmJson } from "../gmYySchema.js";
import { projectFile, safeRelative } from "./transaction.js";
import { identifier, project, resourceTypes, tool, validateDocument } from "./registry.js";

const categories = Object.keys(resourceTypes);
const type = z.enum(categories);
const name = identifier;
const classic = new Set(["scripts","objects","sprites","shaders","sounds"]);
export const num = z.number();
export const uint = z.number().int().nonnegative();
export const colour = uint.max(4294967295);
export const optional = (keys, schema = num) => Object.fromEntries(keys.split(" ").map(key => [key, schema.optional()]));
export const named = { name, folderPath: z.string().optional().describe("생성 시 기존 가상 폴더 경로") };

export function targets(type, name) {
  const paths = [type + "/" + name];
  if (type === "rooms") paths.push(cacheRelative("room_3d") + "/" + name + ".json");
  if (type === "sprites") paths.push(cacheRelative("sprite_layers") + "/" + name);
  if (type === "tilesets") paths.push(...["autotile_meta","brush_builder"].map(dir => cacheRelative(dir) + "/" + name + ".json"));
  return paths;
}

export function dataOf(ctx, type, name, allowMissing = false) {
  const relative = `${type}/${name}/${name}.yy`;
  const file = projectFile(ctx, relative);
  const entry = project(ctx).resources.find(({ id }) => id.name.toLowerCase() === name.toLowerCase());
  if (!entry && allowMissing && !fs.existsSync(path.dirname(file))) return null;
  if (entry?.id.path !== relative || entry.id.name !== name || !fs.existsSync(file)) {
    throw new Error("리소스 이름과 실제 파일을 확인하세요. " + relative);
  }
  const data = parseGmJson(fs.readFileSync(file, "utf8"));
  validateDocument(relative, data);
  return data;
}

export function ref(ctx, type, name) {
  if (!name) return null;
  dataOf(ctx, type, name);
  return { name, path: `${type}/${name}/${name}.yy` };
}

export async function ensure(ctx, type, args, extra = {}, previous = dataOf(ctx, type, args.name, true)) {
  const { name, folderPath } = args;
  if (previous) return previous;
  if (folderPath) safeRelative(folderPath);
  await ctx.crud("POST /local/" + type + (classic.has(type) ? "/create" : ""), name, { name, folderPath, ...extra });
  return dataOf(ctx, type, name);
}

export const update = (ctx, type, name, patch) => ctx.crud("PUT /local/" + type + "/:name", name, patch);

export function upsert(type, toolName, description, shape, apply, inspect = false) {
  return tool(toolName, description, { ...named, ...shape },
    (args, ctx) => {
      if (inspect && Object.keys(args).length === 1) return null;
      const paths = targets(type, args.name);
      if (type === "sprites" && (args.origin || args.collision || args.playbackSpeed != null || args.playbackSpeedType != null)) {
        paths.push(...ctx.referencedTilesets(args.name));
      }
      return paths;
    },
    async (ctx, args) => {
      const { name, folderPath, ...patch } = args;
      if (inspect && Object.keys(args).length === 1) return dataOf(ctx, type, name);
      const old = dataOf(ctx, type, name, true);
      const previous = await ensure(ctx, type, args, type === "sprites" ? { width: patch.width, height: patch.height } : {}, old);
      if (apply) await apply(ctx, name, patch, previous, !old);
      else if (Object.keys(patch).length) await update(ctx, type, name, patch);
      const data = dataOf(ctx, type, name);
      return { name, resourceType: data.resourceType, saved: true };
    });
}

function entries(ctx, filter) {
  return project(ctx).resources.map(item => item.id).filter(id => !filter || id.path.startsWith(filter + "/"));
}

function codeFiles(ctx, id) {
  const folder = path.posix.dirname(id.path);
  return fs.readdirSync(projectFile(ctx, folder)).filter(file => /\.(gml|vsh|fsh|txt|js|glsl)$/i.test(file))
    .map(file => folder + "/" + file).filter(rel => fs.statSync(projectFile(ctx, rel)).isFile());
}

export function detail(ctx, type, name) {
  const metadata = dataOf(ctx, type, name);
  const paths = codeFiles(ctx, { path: `${type}/${name}/${name}.yy` });
  const files = paths.map(path => ({ path, content: fs.readFileSync(projectFile(ctx, path), "utf8") }));
  return { name, files, metadata };
}

// Untrusted regular expressions run outside the server event loop and have a hard deadline.
async function search(ctx, args) {
  const allPaths = entries(ctx).filter(id => /^(scripts|objects|timelines|rooms|shaders)\//.test(id.path))
    .flatMap(id => codeFiles(ctx, id)).filter(file => /\.(?:gml|vsh|fsh)$/i.test(file));
  let paths = allPaths;
  if (Array.isArray(args.paths) && args.paths.length) {
    const filters = args.paths
      .map(p => String(p).replace(/\\/g, "/").replace(/^\.?\//, "").replace(/\/+$/, "").toLowerCase())
      .filter(Boolean);
    paths = allPaths.filter(file => {
      const lower = file.toLowerCase();
      return filters.some(f => lower === f || lower.startsWith(f + "/"));
    });
  }
  const worker = new Worker(new URL("./searchWorker.js", import.meta.url), {
    workerData: { ...args, root: ctx.projectRoot, paths }, execArgv: []
  });
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000);
  let cancel;
  try {
    return await new Promise((resolve, reject) => {
      cancel = () => reject(new Error("GML 검색 시간이 초과되었거나 취소되었습니다."));
      signal.addEventListener("abort", cancel, { once: true });
      worker.once("message", resolve);
      worker.once("error", reject);
    });
  } finally {
    signal.removeEventListener("abort", cancel);
    await worker.terminate();
  }
}

function assertUnreferenced(ctx, type, name) {
  const target = ref(ctx, type, name);
  const symbol = new RegExp("\\b" + name + "\\b");
  for (const id of entries(ctx)) {
    if (id.path === target.path) continue;
    const raw = fs.readFileSync(projectFile(ctx, id.path), "utf8");
    if (raw.includes(target.path) || codeFiles(ctx, id).some(file => symbol.test(fs.readFileSync(projectFile(ctx, file), "utf8")))) {
      throw new Error("이 리소스를 참조하는 항목이 있습니다. " + id.name);
    }
  }
  if (type === "sprites") {
    const dir = cacheRelative("3d_models") + "/";
    const root = projectFile(ctx, dir.slice(0,-1));
    for (const file of fs.existsSync(root) ? fs.readdirSync(root) : []) {
      if (!file.endsWith(".json")) continue;
      const model = JSON.parse(fs.readFileSync(projectFile(ctx, dir + file), "utf8"));
      if (Object.values(model.materials ?? {}).some(m => m.spriteName === name)) throw new Error("3D 모델이 참조합니다. " + file);
    }
  }
}

export const resources = [
  tool("resource_list", "등록된 리소스 이름과 경로 목록. type 생략 시 전체.", {
    type: type.optional(), query: z.string().optional(), offset: uint.optional(), limit: uint.max(500).optional()
  }, null, (ctx, { type, query = "", offset = 0, limit = 200 }) => {
    const all = entries(ctx,type).filter(id => id.name.toLowerCase().includes(query.toLowerCase()));
    return { total: all.length, items: all.slice(offset,offset+limit) };
  }),
  tool("resource_get", "개별 리소스의 원본 속성과 GML, 셰이더, 텍스트. 토큰 절약을 위해 file(파일명/상대 경로)과 startLine/endLine(1-based)으로 필요한 구간만 조회하고, includeMetadata=false로 속성을 생략할 수 있다. 긴 결과는 offset으로 JSON 문자 단위 조회.", {
    type, name,
    file: z.string().min(1).max(320).optional(),
    startLine: z.number().int().min(1).optional(),
    endLine: z.number().int().min(1).optional(),
    includeMetadata: z.boolean().optional(),
    offset: uint.optional()
  }, null, (ctx, { type, name, file, startLine, endLine, includeMetadata, offset = 0 }) => {
    if (startLine != null && endLine != null && endLine < startLine) {
      throw new Error("endLine은 startLine 이상이어야 합니다.");
    }
    const targeted = file != null || startLine != null || endLine != null;
    const shouldIncludeMeta = includeMetadata ?? !targeted;
    let result;
    if (targeted) {
      const metadata = shouldIncludeMeta ? dataOf(ctx, type, name) : (dataOf(ctx, type, name), undefined);
      const available = codeFiles(ctx, { path: `${type}/${name}/${name}.yy` });
      let selected = available;
      if (file != null) {
        const needle = file.replace(/\\/g, "/").replace(/^\.?\//, "").toLowerCase();
        selected = available.filter(rel => rel.toLowerCase() === needle || path.posix.basename(rel).toLowerCase() === needle);
        if (!selected.length) {
          throw new Error(`리소스 '${name}'에서 파일을 찾을 수 없습니다: ${file}. 가능한 파일: ${available.map(rel => path.posix.basename(rel)).join(", ") || "없음"}`);
        }
      }
      const files = selected.map(rel => {
        const raw = fs.readFileSync(projectFile(ctx, rel), "utf8");
        if (startLine == null && endLine == null) return { path: rel, content: raw };
        const lines = raw.split(/\r?\n/);
        if (!lines.length) return { path: rel, totalLines: 0, startLine: 0, endLine: 0, content: "" };
        const from = Math.min(Math.max(1, startLine ?? 1), lines.length);
        const to = Math.min(Math.max(from, endLine ?? lines.length), lines.length);
        return { path: rel, totalLines: lines.length, startLine: from, endLine: to, content: lines.slice(from - 1, to).join("\n") };
      });
      result = shouldIncludeMeta ? { name, files, metadata } : { name, files };
    } else {
      const full = detail(ctx, type, name);
      result = shouldIncludeMeta ? full : { name: full.name, files: full.files };
    }
    const text = JSON.stringify(result);
    return text.length <= 44000 ? result : { total: text.length, offset, excerpt: text.slice(offset, offset + 20000) };
  }),
  tool("project_search_gml", "스크립트, 오브젝트, 타임라인, 룸, 셰이더(.vsh/.fsh) 코드 검색. paths(폴더/파일 필터), contextLines(주변 줄 0~5), maxResults(1~120)로 불필요한 조회를 줄일 수 있다.", {
    query: z.string().min(1).max(300), regex: z.boolean().optional(), caseSensitive: z.boolean().optional(),
    paths: z.array(z.string().min(1).max(320)).min(1).max(50).optional(),
    contextLines: z.number().int().min(0).max(5).optional(),
    maxResults: z.number().int().min(1).max(120).optional(),
    offset: uint.optional()
  }, null, search),
  ...["sounds","fonts"].map(kind => tool(kind.slice(0,-1) + "_list", kind + " 리소스 목록", {}, null, ctx => entries(ctx,kind))),
  tool("resource_delete", "명시적으로 삭제를 요청한 미참조 리소스 하나를 삭제.", {
    type: z.enum(categories.filter(t => t !== "notes")), name
  }, args => targets(args.type, args.name), async (ctx, { type, name }) => {
    assertUnreferenced(ctx,type,name);
    const route = classic.has(type) ? "POST /local/" + type + "/delete" : "DELETE /local/" + type + "/:name";
    await ctx.crud(route, name, { name });
    if (entries(ctx, type).some(id => id.name === name)) throw new Error("프로젝트 등록 해제 실패");
    return { deleted: name };
  })
];
