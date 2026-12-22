import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { cachePath, gamePlanPath, writeJsonAtomic } from "../projectCache.js";
import { tool } from "./registry.js";
import { projectFile } from "./transaction.js";
import { scanDependencies } from "./dependencyGraph.js";

const list = description => z.array(z.string().trim().min(1).max(500)).max(40).describe(description).optional();
const fields = {
  tasks: z.array(z.strictObject({
    title:z.string().trim().min(1).max(120),
    kind:z.enum(["resource","model","event","placement"]),
    target:z.string().trim().min(1).max(128).describe("실제 리소스 또는 모델 이름. 이벤트·배치는 오브젝트 이름"),
    room:z.string().trim().min(1).max(128).optional().describe("배치 대상 룸 이름"),
    event:z.string().regex(/^[A-Za-z_]\w*\.gml$/).optional().describe("이벤트 파일명 예 Step_0.gml")
  })).max(60).optional().describe("파일로 확인할 제작 순서. model은 컴파일 및 등록, event는 event 필수, placement는 room 필수"),
  concept: list("게임 종류, 플레이어의 역할과 목표"),
  controls: list("입력과 대응 동작"),
  progression: list("플레이 순서, 스테이지와 성장"),
  rules: list("판정, 승리, 실패와 재시작"),
  assets: list("필요한 스프라이트, 3D 모델, 사운드와 용도"),
  objects: list("오브젝트별 역할과 리소스 연결"),
  behaviors: list("이벤트, GML 기능과 상호작용"),
  rooms: list("룸별 구성, 인스턴스 배치와 전환"),
  questions: list("미결정 사항과 사용자에게 확인할 질문"),
  next: list("다음에 진행할 구체적인 작업")
};
const schema = z.strictObject(fields);

export async function taskProgress(ctx, tasks) {
  if (!tasks?.length) return [];
  try {
    const focus = new Set(tasks.flatMap(t=>[t.kind==="model" ? "model:"+t.target : t.target,t.room]));
    const {nodes,edges,sources,incomplete} = await scanDependencies(ctx,focus);
    return tasks.map(({kind,target,room,event})=>{
      const item = nodes.get(kind==="model" ? "model:"+target : target);
      if (!item) return incomplete ? "확인 필요" : "미등록";
      if (!item.checked) return "확인 필요";
      if (kind==="model") return item.registered && item.state==="built" ? "빌드 확인" : "빌드 필요";
      if (kind==="placement") {
        if (item.type !== "objects" || nodes.get(room)?.type !== "rooms" || !nodes.get(room)?.checked) return "룸·대상 확인 필요";
        return edges.some(e=>e.from===room && e.to===target && e.kind==="instance" && !e.missing)
          ? "배치 확인" : incomplete ? "확인 필요" : "미배치";
      }
      if (kind==="event") {
        if (!item.events?.includes(event)) return "이벤트 미등록";
        return sources.get("objects/"+target+"/"+event)?.clean.trim() ? "코드 있음" : "코드 확인 필요";
      }
      if (item.type==="scripts" && !sources.has("scripts/"+target+"/"+target+".gml")) return "코드 확인 필요";
      return "등록 확인";
    });
  } catch { return tasks.map(()=>"확인 필요"); }
}

export function readGamePlan(ctx) {
  if (!ctx.projectRoot) return {};
  const file = cachePath(ctx.projectRoot, "history", "game_plan.json");
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return {};
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 150000) throw new Error("기획 파일을 확인하세요.");
  try {
    const plan = schema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
    if (JSON.stringify(plan).length > 32000) throw new Error();
    return plan;
  } catch {
    throw new Error("저장된 기획을 읽을 수 없습니다. 원본을 보존했습니다.");
  }
}

function merge(ctx, patch) {
  const current = readGamePlan(ctx);
  const plan = { ...current };
  for (const [key, items] of Object.entries(patch)) {
    if (key==="tasks" && items.some(t=>(t.kind==="event" && !t.event) || (t.kind==="placement" && !t.room))) {
      throw new Error("이벤트에는 event, 배치에는 room이 필요합니다.");
    }
    if (items.length) plan[key] = key==="tasks" ? [...new Map(items.map(item=>[JSON.stringify(item),item])).values()] : [...new Set(items)];
    else delete plan[key];
  }
  if (JSON.stringify(plan).length > 32000) throw new Error("기획이 깁니다. 핵심 내용을 간추려 32,000자 이내로 정리하세요.");
  return isDeepStrictEqual(current, plan) ? null : plan;
}

export const gamePlanUpdate = tool("game_plan_update",
  "게임 기획 패널을 갱신한다. 변경할 항목만 전달한다. 배열은 기존 유지할 내용까지 포함해 교체한다. []는 해당 항목 삭제다.",
  fields, (patch, ctx) => {
    if (!Object.keys(patch).length) throw new Error("변경할 기획 항목을 지정하세요.");
    return merge(ctx, patch) ? [gamePlanPath] : null;
  }, (ctx, patch) => {
    const plan = merge(ctx, patch);
    if (!plan) return { updated: false };
    writeJsonAtomic(projectFile(ctx, gamePlanPath), plan);
    return { updated: true, sections: Object.keys(patch) };
  });
