import { z } from "zod";
import { tool } from "./registry.js";

const groups = {
  code: /\bgml\b|\bscript\b|\bobj\w*|\bevent\b|코드|스크립트|오브젝트|이벤트|로직|물리|버그|오류|수정|구현|개발|기능|동작|진단|컴파일/i,
  room: /\broom\b|\blayer\b|\binstance\b|룸|방 배치|레이어|인스턴스|스테이지|배치|맵|코스/i,
  model: /\b3d\b|\bmodel\b|\bmesh\b|\bcamera\b|모델|메시(?!지)|블록|입체|카메라/i,
  assets: /\b(sprite|sound|sfx|font|tile|shader|glsl|ssao|vsh|fsh|sequence|timeline|path|curve|particle|extension|included)\b|스프라이트|그림|이미지|사운드|효과음|음악|폰트|타일|셰이더|쉐이더|시퀀스|타임라인|경로|커브|파티클|확장|포함 파일|에셋|텍스처/i,
  plan: /기획|아이디어|계획|설계|요구사항|정리|만들고\s*싶|새\s*게임|\b(plan|design|spec|idea)\b/i
};

const assetSubgroups = {
  assets_shader: /shader|glsl|ssao|vsh|fsh|셰이더|쉐이더|조명|그림자/i,
  assets_media: /sprite|sound|sfx|font|tile|스프라이트|그림|이미지|사운드|효과음|음악|폰트|타일|텍스처/i,
  assets_particle: /particle|curve|파티클|커브|애니메이션\s*커브/i,
  assets_sequence: /sequence|timeline|path|시퀀스|타임라인|경로/i,
  assets_files: /extension|included|확장|포함\s*파일|데이터\s*파일/i
};

const loadableGroups = ["code", "room", "model", "assets", "plan"];
export const loadTools = tool("load_tool_group",
  "다음 턴부터 필요한 도구와 지침을 추가한다. code·room·model·assets·plan.",
  { groups:z.array(z.enum(loadableGroups)).min(1).max(loadableGroups.length) }, null,
  (_ctx,{groups}) => ({ groups }));

// Only an explicit prefix in this request can opt a protected project into
// GMA tooling. Attachments, plan text and previous requests cannot do so.
export function rendererMode(profile, prompt) {
  if (!profile || profile.kind==="gma") return "gma";
  return /^\s*\[GMA 3D\](?:\s|$)/i.test(prompt) ? "gma" : "existing";
}

export function rendererAllows(mode,name,args) {
  if (mode!=="existing") return true;
  if (/^(model3d_|room_place_3d_)/.test(name)) return false;
  if (name==="room_upsert_layer" && args?.type==="3D") return false;
  if (name==="room_place_instance" && /^obj_gma_3d_(prop|camera)$/.test(args?.objectName)) return false;
  return true;
}

// Match the schemas offered to Gemini to the execution guard. The registry
// is shared with GMA projects, so never edit its declarations in place.
export function existingRendererTool(spec) {
  if (spec.name!=="load_tool_group" && spec.name!=="room_upsert_layer") return spec;
  const copy=structuredClone(spec);
  const props=copy.parametersJsonSchema.properties;
  if (spec.name==="load_tool_group") {
    copy.description="[조회] GML 코드, 룸, 에셋 또는 기획 도구를 추가한다.";
    props.groups.items.enum=props.groups.items.enum.filter(group=>group!=="model");
    props.groups.maxItems=props.groups.items.enum.length;
  } else {
    copy.description="[편집 가능] 레이어 생성·수정. 없는 룸은 생성. 일반 인스턴스 레이어는 Instance, 타일은 행 우선.";
    props.type.enum=props.type.enum.filter(type=>type!=="3D");
    delete props.floorPlane;
  }
  return copy;
}

export function assetSubgroupOf(name) {
  if (/^shader_/.test(name)) return "assets_shader";
  if (/^(sprite_|sound_|font_|tileset_)/.test(name)) return "assets_media";
  if (/^(particle_system_|anim_curve_)/.test(name)) return "assets_particle";
  if (/^(sequence_|timeline_|path_)/.test(name)) return "assets_sequence";
  if (/^(included_file_|extension_)/.test(name)) return "assets_files";
  return "assets";
}

export function toolAllowedByGroups(name, selected) {
  if (name === "game_plan_update") return selected.has("plan");
  const g = groupOf(name);
  if (g === "core") return true;
  if (selected.has(g)) return true;
  if (g === "assets") return selected.has(assetSubgroupOf(name));
  return false;
}

export function chooseGroups(body, message) {
  const selected = new Set();
  const prompt = String(body.prompt ?? "");
  const resume = /이어서|계속|다음 작업|남은 작업|진행해|continue|resume/i.test(prompt);
  const attached = Array.isArray(body.attachedPaths) ? body.attachedPaths.slice(0,20) : [];
  const text = [prompt,...attached,
    ...(resume ? [JSON.stringify(message.gamePlan),...message.history.slice(-4).map(m=>m.content)] : [])].join(" ");
  for (const [group,re] of Object.entries(groups)) {
    if (group === "assets") continue;
    if (re.test(text)) selected.add(group);
  }
  // Load only the matching asset subgroup(s) implicitly to avoid sending all 21 asset schemas every step.
  let matchedAssetSub = false;
  for (const [sub, re] of Object.entries(assetSubgroups)) {
    if (re.test(text)) {
      selected.add(sub);
      matchedAssetSub = true;
    }
  }
  if (!matchedAssetSub && /에셋|asset/i.test(text)) selected.add("assets");
  if (message.planOnly || resume) selected.add("plan");
  if (selected.has("model")) selected.add("room");
  if (message.rendererMode==="existing") {
    selected.delete("model");
    selected.add("code");
    selected.add("room");
    if (message.renderer3d?.calls?.includes("sprite_get_texture")) selected.add("assets_media");
  }
  if (!selected.size && !message.planOnly) selected.add("code");
  if (!message.planOnly && body.playtest===true) selected.add("play");
  return selected;
}

export function groupOf(name) {
  if (name==="game_playtest") return "play";
  if (/^(project_|game_plan_|resource_|load_tool_group|step_plan$)/.test(name)) return "core";
  if (/^(script_|object_|gml_)/.test(name)) return "code";
  if (name.startsWith("room_")) return "room";
  if (name.startsWith("model3d_")) return "model";
  return "assets";
}
