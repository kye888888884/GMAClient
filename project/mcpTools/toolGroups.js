import { z } from "zod";
import { tool } from "./registry.js";

const groups = {
  code: /gml|script|obj|event|코드|스크립트|오브젝트|이벤트|로직|물리|버그|오류|수정|구현|개발|기능|동작|진단|컴파일/i,
  room: /room|layer|instance|룸|방 배치|레이어|인스턴스|스테이지|배치|맵|코스/i,
  model: /3d|모델|메시(?!지)|블록|입체|카메라|model|mesh|camera/i,
  assets: /sprite|sound|font|tile|shader|sequence|timeline|path|curve|particle|extension|included|스프라이트|그림|사운드|음악|폰트|타일|셰이더|쉐이더|시퀀스|타임라인|경로|커브|파티클|확장|포함 파일|에셋|텍스처/i
};
export const loadTools = tool("load_tool_group",
  "다음 턴부터 필요한 전문 도구와 지침을 추가한다. code 스크립트·오브젝트, room 룸·배치, model 3D, assets 기타 에셋·시퀀스·셰이더·파일.",
  { groups:z.array(z.enum(Object.keys(groups))).min(1).max(4) }, null,
  (_ctx,{groups}) => ({ groups }));

export function chooseGroups(body, message) {
  const selected = new Set();
  const prompt = String(body.prompt ?? "");
  const resume = /이어서|계속|다음 작업|남은 작업|진행해|continue|resume/i.test(prompt);
  const text = [prompt,...(Array.isArray(body.attachedPaths)?body.attachedPaths.slice(0,20):[]),
    ...(resume ? [JSON.stringify(message.gamePlan),...message.history.slice(-4).map(m=>m.content)] : [])].join(" ");
  for (const [group,re] of Object.entries(groups)) if (re.test(text)) selected.add(group);
  if (selected.has("model")) selected.add("room");
  if (!selected.size && !message.planOnly) selected.add("code");
  if (!message.planOnly && body.playtest===true) selected.add("play");
  return selected;
}

export function groupOf(name) {
  if (name==="game_playtest") return "play";
  if (/^(project_|game_plan_|resource_|load_tool_group)/.test(name)) return "core";
  if (/^(script_|object_|gml_)/.test(name)) return "code";
  if (name.startsWith("room_")) return "room";
  if (name.startsWith("model3d_")) return "model";
  return "assets";
}
