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
const event = z.strictObject({
  event: z.string().optional().describe("Create, Step, Draw, Alarm_0 등. 또는 eventType과 eventNum 사용"),
  eventType: uint.max(14).optional(), eventNum: uint.optional(), collisionObjectName: identifier.optional(),
  code: code.optional(), remove: z.boolean().optional()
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
  const route = "POST /local/objects/:name/";
  if (Object.keys(settings).length) await ctx.crud(route + "properties", name, settings);
  for (const edit of events) {
    const { eventType, eventNum = 0, collisionObjectId } = edit.event ? resolveObjectEventSpec(edit.event) : edit;
    if (eventType == null) throw new Error("event 또는 eventType이 필요합니다.");
    const target = edit.collisionObjectName ?? collisionObjectId?.name;
    if (target) ref(ctx,"objects",target);
    const spec = resolveGmObjectEvent(eventType,eventNum,target);
    const body = { eventType, eventNum, collisionObjectName: target };
    if (edit.remove) {
      await ctx.crud(route + "event/delete", name, body);
      continue;
    }
    if (edit.code == null) throw new Error("이벤트 코드가 필요합니다.");
    const existing = dataOf(ctx,"objects",name).eventList.find(e => mapGmObjectEvent(e).fileName === spec.fileName);
    if (existing?.isDnD) throw new Error("DnD 이벤트는 보존해야 합니다.");
    if (!existing) await ctx.crud(route + "event/add", name, body);
    await ctx.crud(route + "event/save", name, { fileName: spec.fileName, code: edit.code });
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
}

export const codeTools = [
  upsert("scripts","script_upsert","스크립트 전체 GML 생성 또는 교체. 기존 코드를 먼저 조회.",{ code },
    (ctx,name,{code}) => ctx.crud("POST /local/scripts/save",name,{name,code})),
  upsert("objects","object_upsert","오브젝트 설정과 이벤트 GML, Variable Definitions를 이름별로 추가·수정. 이벤트 삭제는 remove.",{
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
  upsert("shaders","shader_upsert","셰이더 생성·편집. 생략한 단계의 소스는 유지.",{...optional("vsh fsh",code)},
    (ctx,name,patch) => {
      const source = ext => patch[ext] ?? fs.readFileSync(projectFile(ctx,`shaders/${name}/${name}.${ext}`),"utf8");
      return ctx.crud("POST /local/shaders/save",name,{name,vsh:source("vsh"),fsh:source("fsh")});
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
