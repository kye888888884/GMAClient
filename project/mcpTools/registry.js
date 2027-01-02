import { z } from "zod";
import { parseGmJson } from "../gmYySchema.js";
import { missingSequenceVersion } from "../spriteIntegrity.js";
import { safeRelative } from "./transaction.js";
import fs from "node:fs";

export const identifier = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
export const resourceTypes = {
  notes: "GMNotes", objects: "GMObject", scripts: "GMScript", shaders: "GMShader", rooms: "GMRoom", sprites: "GMSprite",
  sounds: "GMSound", fonts: "GMFont", animcurves: "GMAnimCurve", paths: "GMPath", tilesets: "GMTileSet",
  sequences: "GMSequence", particles: "GMParticleSystem", timelines: "GMTimeline", extensions: "GMExtension"
};

const requiredLists = {
  objects: ["eventList"], sprites: ["frames"], rooms: ["layers","instanceCreationOrder"], paths: ["points"],
  animcurves: ["channels"], sequences: ["tracks"], particles: ["emitters"], timelines: ["momentList"], extensions: ["files"]
};

export function validateDocument(relative, data) {
  if (relative.endsWith(".yyp")) {
    if (data?.resourceVersion !== "2.0" || !Array.isArray(data.resources) || data.resources.some(entry => !entry?.id?.name || typeof entry.id.path !== "string")) throw new Error("GameMaker 2.0 프로젝트가 필요합니다.");
    return;
  }
  const [dir, name] = relative.split("/");
  if (dir === "sprites" && data && missingSequenceVersion(data)) {
    throw Error("스프라이트 내부 GMSequence 버전 누락 · " + relative);
  }
  if (relative !== `${dir}/${name}/${name}.yy` || !resourceTypes[dir] || (requiredLists[dir] ?? []).some(key => !Array.isArray(data?.[key])) || data?.resourceType !== resourceTypes[dir] || data.resourceVersion !== "2.0" ||
      typeof data["$" + data.resourceType] !== "string" || data.name !== name || data["%Name"] !== name ||
      (dir === "sequences" && data.$GMSequence !== "v1")) throw new Error("GameMaker 스키마를 확인하세요. " + relative);
}

export function project(ctx) {
  const value = parseGmJson(fs.readFileSync(ctx.requireProjectYyp(), "utf8"));
  validateDocument("project.yyp", value);
  return value;
}

function checkArgs(value, depth = 0) {
  if (depth > 40 || (typeof value === "number" && !Number.isFinite(value))) throw new Error("잘못된 인자입니다.");
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (["__proto__","constructor","prototype"].includes(key)) throw new Error("허용되지 않은 필드입니다.");
      checkArgs(child, depth + 1);
    }
  }
}

// The write set is derived exclusively on the server, after schema validation.
// An inspect/update tool can choose a read-only invocation by returning no targets.
export function tool(name, description, shape, targets, run, prepare = null) {
  const schema = z.strictObject(shape);
  const { $schema, ...inputSchema } = z.toJSONSchema(schema, { target: "draft-7" });
  return {
    name, description, inputSchema, readOnly: !targets, annotations: { readOnlyHint: !targets },
    async handler(ctx, input = {}) {
      checkArgs(input);
      const args = schema.parse(input);
      ctx.signal?.throwIfAborted();
      const prepared = typeof prepare === "function" ? await prepare(ctx, args) : undefined;
      ctx.signal?.throwIfAborted();
      const paths = targets?.(args, ctx, prepared);
      if (!paths) return run(ctx, args, prepared);
      if (!paths.length) throw new Error("변경 대상이 없습니다.");
      project(ctx);
      return ctx.tx.write(paths.map(safeRelative), () => run(ctx, args, prepared));
    }
  };
}

// Use the union form supported by generateContent. Each branch has a
// distinct tag, so oneOf and anyOf accept exactly the same operations.
function geminiSchema(schema) {
  if (Array.isArray(schema)) return schema.map(geminiSchema);
  if (!schema || typeof schema !== "object") return schema;
  const result = {};
  for (const [key,value] of Object.entries(schema)) {
    if (key === "type" && Array.isArray(value)) result.anyOf = value.map(type => ({ type }));
    else if (key === "const") result.enum = [value];
    else if (key === "oneOf") result.anyOf = geminiSchema(value);
    else if (key === "exclusiveMinimum") result.minimum = value;
    else if (key === "exclusiveMaximum") result.maximum = value;
    else result[key] = geminiSchema(value);
  }
  return result;
}

export function declarations(tools) {
  return tools.map(({ name, description, inputSchema, readOnly }) => ({
    name, description: (name==="game_playtest" ? "[게임 실행] " : readOnly ? "[조회] " : "[편집 가능] ") + description, parametersJsonSchema: geminiSchema(inputSchema)
  }));
}

export const overview = tool("project_overview", "프로젝트 구조, 리소스 개수, 3D 런타임 설치 및 버전 확인", {}, null, async ctx => {
  const data = project(ctx);
  const counts = Object.fromEntries(Object.keys(resourceTypes).map(key => [key, 0]));
  for (const { id } of data.resources) {
    const dir = id.path.split("/")[0];
    if (Object.hasOwn(counts, dir)) counts[dir]++;
  }
  return { name: data.name, resourceVersion: data.resourceVersion, counts,
    folders: data.Folders?.map(f => f.folderPath), rooms: data.RoomOrderNodes?.map(r => r.roomId.name),
    includedFiles: data.IncludedFiles?.length, runtime: await ctx.crud("GET /local/models3d/runtime-status") };
});
