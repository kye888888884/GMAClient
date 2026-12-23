import fs from "node:fs";
import { z } from "zod";
import { resolveObjectEventSpec } from "../gmCliBridge.js";
import { mapGmObjectEvent, resolveGmObjectEvent } from "../gmObjectEvents.js";
import { writeGmYy } from "../gmYySchema.js";
import { property } from "../models3d/templates.js";
import { identifier, validateDocument } from "./registry.js";
import { projectFile } from "./transaction.js";
import { dataOf, num, optional, ref, uint, update, upsert } from "./resources.js";

const code = z.string().max(500000);
const textPatch = z.strictObject({
  search: z.string().min(1).max(200000),
  replace: z.string().max(200000)
});
const patchesSchema = z.array(textPatch).min(1).max(50);

function applyPatches(originalContent, patches, label) {
  const original = String(originalContent ?? "");
  const eol = original.includes("\r\n") ? "\r\n" : "\n";
  let current = original.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  for (let i = 0; i < patches.length; i++) {
    const search = patches[i].search.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const replace = patches[i].replace.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const matchCount = current.split(search).length - 1;
    if (matchCount !== 1) {
      throw new Error(
        matchCount === 0
          ? `${label} 패치 #${i + 1} 실패: 대상 코드를 찾을 수 없습니다. 정확한 원문 줄을 확인하세요.`
          : `${label} 패치 #${i + 1} 실패: 대상 코드가 ${matchCount}곳에 중복 일치합니다. 주변 줄을 더 포함하세요.`
      );
    }
    current = current.replace(search, () => replace);
  }
  return eol === "\r\n" ? current.replace(/\n/g, "\r\n") : current;
}

const event = z.strictObject({
  event: z.string().optional().describe("Create, Destroy, CleanUp, Step, BeginStep, EndStep, Draw, Draw_GUI, Draw_Begin, Draw_End, RoomStart, RoomEnd, AnimationEnd, Alarm_0..11 등 (CleanUp_0 같은 파일명도 허용). 또는 eventType과 eventNum 사용"),
  eventType: uint.max(14).optional(), eventNum: uint.optional(), collisionObjectName: identifier.optional(),
  code: code.optional(), patches: patchesSchema.optional(), remove: z.boolean().optional()
});
const variable = z.strictObject({
  name: identifier, value: z.string(), varType: uint.max(7).optional().describe("0 real, 1 integer, 2 string, 3 boolean"),
  ...optional("rangeMin rangeMax"), rangeEnabled: z.boolean().optional(), listItems: z.array(z.string()).optional()
});

async function writeObject(ctx, name, { events = [], properties = [], ...settings }) {
  for (const key of ["spriteName","spriteMaskName"]) if (settings[key]) ref(ctx,"sprites",settings[key]);
  const seen = new Set([name]);
  for (let parent = settings.parentObjectName; parent; parent = dataOf(ctx,"objects",parent).parentObjectId?.name) {
    if (seen.has(parent)) throw new Error("오브젝트 상속 순환입니다.");
    seen.add(parent);
  }
  // Pre-validate every event edit and patch in memory before modifying disk or reloading parser.
  const currentDoc = dataOf(ctx,"objects",name);
  const preparedEvents = [];
  for (const edit of events) {
    const { eventType, eventNum = 0, collisionObjectId } = edit.event ? resolveObjectEventSpec(edit.event) : edit;
    if (eventType == null) throw new Error("event 또는 eventType이 필요합니다.");
    const target = edit.collisionObjectName ?? collisionObjectId?.name;
    if (target) ref(ctx,"objects",target);
    const spec = resolveGmObjectEvent(eventType,eventNum,target);
    const existing = currentDoc.eventList.find(e => mapGmObjectEvent(e).fileName === spec.fileName);
    if (edit.remove) {
      if (edit.code != null || edit.patches != null) throw new Error(`${spec.fileName}: remove와 code/patches는 함께 사용할 수 없습니다.`);
      preparedEvents.push({ remove: true, spec, target, existing });
      continue;
    }
    if (edit.code != null && edit.patches != null) throw new Error(`${spec.fileName}: code와 patches 중 하나만 전달하세요.`);
    if (edit.code == null && edit.patches == null) throw new Error(`${spec.fileName}: code 또는 patches가 필요합니다.`);
    if (existing?.isDnD) throw new Error("DnD 이벤트는 보존해야 합니다.");
    let finalCode = edit.code;
    if (edit.patches != null) {
      const relative = `objects/${name}/${spec.fileName}`;
      const gmlPath = projectFile(ctx, relative);
      if (!existing || !fs.existsSync(gmlPath)) throw new Error(`패치할 기존 이벤트가 없습니다: ${spec.fileName}`);
      finalCode = applyPatches(fs.readFileSync(gmlPath, "utf8"), edit.patches, relative);
    }
    preparedEvents.push({ remove: false, spec, target, existing, code: finalCode });
  }
  const route = "POST /local/objects/:name/";
  const skipParserReload = typeof ctx.reloadObjectParser === "function";
  const hasSettings = Object.keys(settings).length > 0;
  if (hasSettings) await ctx.crud(route + "properties", name, skipParserReload ? { ...settings, skipParserReload: true } : settings);
  for (const item of preparedEvents) {
    const body = { eventType: item.spec.eventType, eventNum: item.spec.eventNum, collisionObjectName: item.target };
    if (item.remove) {
      await ctx.crud(route + "event/delete", name, skipParserReload ? { ...body, skipParserReload: true } : body);
      continue;
    }
    if (!item.existing) await ctx.crud(route + "event/add", name, skipParserReload ? { ...body, skipParserReload: true } : body);
    await ctx.crud(route + "event/save", name, {
      fileName: item.spec.fileName,
      code: item.code,
      ...(skipParserReload ? { skipParserReload: true } : {})
    });
  }
  if (properties.length) {
    const doc = dataOf(ctx,"objects",name);
    doc.properties ??= [];
    for (const patch of properties) {
      const old = doc.properties.find(p => p.name === patch.name);
      if (old) Object.assign(old, patch);
      else doc.properties.push({ ...property(patch.name,patch.value,patch.varType), ...patch });
    }
    const relative = `objects/${name}/${name}.yy`;
    validateDocument(relative,doc);
    writeGmYy(projectFile(ctx, relative), doc);
  }
  if (skipParserReload && (hasSettings || preparedEvents.length || properties.length)) {
    await ctx.reloadObjectParser(name);
  }
}

export const codeTools = [
  upsert("scripts","script_upsert","스크립트 GML 생성 또는 수정. 기존 코드의 작은 수정은 전체 교체(code) 대신 patches(search/replace, 각 1곳 정확 일치)를 우선 사용.",{
    code: code.optional(), patches: patchesSchema.optional()
  },
    (ctx,name,{code:nextCode,patches},_previous,created) => {
      if (nextCode != null && patches != null) throw new Error("code와 patches 중 하나만 전달하세요.");
      if (nextCode == null && patches == null) throw new Error("code 또는 patches가 필요합니다.");
      if (patches != null) {
        if (created) throw new Error("새 스크립트 생성에는 code가 필요합니다.");
        const relative = `scripts/${name}/${name}.gml`;
        const current = fs.readFileSync(projectFile(ctx, relative), "utf8");
        nextCode = applyPatches(current, patches, relative);
      }
      return ctx.crud("POST /local/scripts/save",name,{name,code:nextCode});
    }),
  upsert("objects","object_upsert","오브젝트 설정과 이벤트 GML, Variable Definitions를 이름별로 추가·수정. 기존 이벤트의 작은 수정은 code 대신 patches(search/replace) 우선 사용. 이벤트 삭제는 remove.",{
    ...optional("spriteName spriteMaskName parentObjectName",identifier.nullable()),
    ...optional("visible solid persistent managed physicsObject physicsKinematic physicsSensor physicsStartAwake",z.boolean()),
    ...optional("physicsAngularDamping physicsDensity physicsFriction physicsGroup physicsLinearDamping physicsRestitution physicsShape"),
    events: z.array(event).max(100).optional(), properties: z.array(variable).optional()
  },writeObject),
  upsert("timelines","timeline_upsert","모멘트별 GML 추가·변경. replaceAll=true일 때만 누락 모멘트 삭제.",{
    moments: z.array(z.strictObject({ moment: uint, code })), replaceAll: z.boolean().optional()
  },async (ctx,name,{moments,replaceAll}) => {
    const edits = new Map(moments.map(m => [m.moment,m]));
    if (edits.size !== moments.length) throw new Error("중복된 모멘트 번호입니다.");
    if (!replaceAll) {
      const previous = await ctx.crud("GET /local/timelines/:name",name);
      for (const item of previous.moments) if (!edits.has(item.moment)) edits.set(item.moment,item);
    }
    await update(ctx,"timelines",name,{moments:[...edits.values()]});
  }),
  upsert("shaders","shader_upsert","셰이더 생성·편집. 생략한 단계는 유지. 기존 셰이더의 작은 수정은 vshPatches/fshPatches(search/replace)를 우선 사용.",{
    ...optional("vsh fsh",code), vshPatches: patchesSchema.optional(), fshPatches: patchesSchema.optional()
  },
    (ctx,name,patch,_previous,created) => {
      const resolveStage = (ext, patches) => {
        if (patch[ext] != null && patches != null) throw new Error(`${ext}와 ${ext}Patches 중 하나만 전달하세요.`);
        const relative = `shaders/${name}/${name}.${ext}`;
        if (patches != null) {
          if (created) throw new Error(`새 셰이더 생성에는 ${ext} 소스가 필요합니다.`);
          return applyPatches(fs.readFileSync(projectFile(ctx, relative), "utf8"), patches, relative);
        }
        return patch[ext] ?? fs.readFileSync(projectFile(ctx, relative),"utf8");
      };
      return ctx.crud("POST /local/shaders/save",name,{name,vsh:resolveStage("vsh",patch.vshPatches),fsh:resolveStage("fsh",patch.fshPatches)});
    }),
  upsert("paths","path_upsert","패스 생성·수정. points는 전체 점 목록.",{
    kind:uint.max(1).optional(), closed:z.boolean().optional(), precision:uint.max(8).optional(),
    ...optional("hsnap vsnap",uint), points:z.array(z.strictObject({ x:num,y:num,speed:num.optional() })).optional()
  }),
  upsert("animcurves","anim_curve_upsert","커브 생성·수정. channels는 전체 채널 목록. 핸들은 부호 있는 오프셋.",{
    function:uint.max(2).optional(), channels:z.array(z.strictObject({
      name:z.string(), visible:z.boolean().optional(), colour:uint.optional(), points:z.array(z.strictObject({
        x:num.min(0).max(1), y:num, ...optional("th0 th1 tv0 tv1")
      })).min(2)
    })).min(1).optional()
  })
];
