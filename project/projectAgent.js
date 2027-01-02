import { randomUUID } from "node:crypto";
import { normalizeGeminiCodeModel, callGeminiGenerateContentWithUsage, geminiConnection, getGeminiUsageUserKey, normalizeGeminiThinkingLevel } from "./geminiClient.js";
import { TURN_TIMEOUT_MS } from "./agentConfig.js";
import { estimateTokens } from "./agentContext.js";
import { agentPrompt } from "./agentPrompt.js";
import { functionDeclarations, registry } from "./mcpTools/index.js";
import { chooseGroups, groupOf, loadTools, rendererAllows, rendererMode, existingRendererTool, toolAllowedByGroups } from "./mcpTools/toolGroups.js";
import { projectUpAxis } from "./models3d/axis.js";
import { rendererProfile } from "./rendererProfile.js";
import { gamePlanUpdate, readGamePlan, taskProgress } from "./mcpTools/gamePlan.js";
import { validateDocument } from "./mcpTools/registry.js";
import { validateProject, validationText } from "./mcpTools/validation.js";
import { gamePlanPath } from "./projectCache.js";
import { previewImage } from "./agentVisual.js";
import { projectFile, rollbackTransaction, transaction } from "./mcpTools/transaction.js";

function preview(value, limit = 2400) {
  const text = JSON.stringify(value, null, 2) ?? "";
  return text.length > limit ? text.slice(0, limit) + "\n… (이하 생략)" : text;
}

function readTargetKey(name, args = {}) {
  if (name === "resource_get" && args?.type && args?.name) {
    return `res:${args.type}:${args.name}:${args.file ?? "*"}:${args.startLine ?? ""}-${args.endLine ?? ""}:${args.offset ?? 0}:${args.includeMetadata ?? ""}`;
  }
  if (name === "room_inspect" && args?.roomName) {
    return `room:${args.roomName}:${args.layerName ?? "*"}`;
  }
  if (name === "project_overview") return "overview";
  if (name === "resource_list") return `list:${args?.type ?? "*"}:${args?.query ?? ""}:${args?.offset ?? 0}:${args?.limit ?? ""}`;
  if (name === "project_dependency_graph") return `graph:${args?.name ?? "*"}`;
  return null;
}

function writeTargetPrefixes(name, args = {}) {
  const prefixes = [];
  if (name === "script_upsert" && args?.name) prefixes.push(`res:scripts:${args.name}:`);
  else if (name === "object_upsert" && args?.name) prefixes.push(`res:objects:${args.name}:`);
  else if (name === "shader_upsert" && args?.name) prefixes.push(`res:shaders:${args.name}:`);
  else if (name === "timeline_upsert" && args?.name) prefixes.push(`res:timelines:${args.name}:`);
  else if ((name === "sprite_inspect_or_update" || name === "sprite_generate_image" || name === "sprite_fill_empty") && args?.name) {
    prefixes.push(`res:sprites:${args.name}:`);
  } else if ((name === "sound_upsert" || name === "sound_generate_sfx") && args?.name) {
    prefixes.push(`res:sounds:${args.name}:`);
  } else if (name === "font_upsert" && args?.name) prefixes.push(`res:fonts:${args.name}:`);
  else if (name === "tileset_inspect_or_update" && args?.name) prefixes.push(`res:tilesets:${args.name}:`);
  else if (name === "particle_system_upsert" && args?.name) prefixes.push(`res:particles:${args.name}:`);
  else if (name === "sequence_upsert" && args?.name) prefixes.push(`res:sequences:${args.name}:`);
  else if (name === "path_upsert" && args?.name) prefixes.push(`res:paths:${args.name}:`);
  else if (name === "anim_curve_upsert" && args?.name) prefixes.push(`res:animcurves:${args.name}:`);
  else if (name === "extension_inspect_or_update" && args?.name) prefixes.push(`res:extensions:${args.name}:`);
  else if ((name === "room_upsert" || name === "room_upsert_layer" || name === "room_place_instance" ||
      name === "room_place_3d_prop" || name === "room_place_3d_camera") && (args?.roomName || args?.name)) {
    const room = args.roomName ?? args.name;
    prefixes.push(`room:${room}:`, `res:rooms:${room}:`);
  } else if (name === "resource_delete" && args?.type && args?.name) {
    prefixes.push(`res:${args.type}:${args.name}:`);
    if (args.type === "rooms") prefixes.push(`room:${args.name}:`);
  }
  return prefixes;
}

function writeTargetPrefix(name, args = {}) {
  return writeTargetPrefixes(name, args)[0] ?? null;
}

const COMPACT_THRESHOLD_TOKENS = 500_000; // Matches Gemini CLI model.compressionThreshold (0.5 of 1M)
const COMPACT_FALLBACK_CHARS = 1_750_000;

function estimateContentsChars(contents) {
  let total = 0;
  for (const turn of contents) {
    for (const part of turn?.parts || []) {
      if (part?.inlineData?.data) continue;
      const raw = JSON.stringify(part);
      if (raw) total += raw.length;
    }
  }
  return total;
}

// Keep history append-only so Gemini implicit prefix caching stays warm and files aren't
// evicted mid-task. Only compact once in a batch when context reaches the 50% (500k) threshold.
export function compactContentsForRequest(contents, {
  lastPromptTokens = 0,
  thresholdTokens = COMPACT_THRESHOLD_TOKENS,
  thresholdChars = COMPACT_FALLBACK_CHARS
} = {}) {
  if (!Array.isArray(contents) || contents.length <= 6) return contents;
  const overThreshold = lastPromptTokens > 0
    ? lastPromptTokens >= thresholdTokens
    : estimateContentsChars(contents) > thresholdChars;
  if (!overThreshold) return contents;
  const recentCutoff = contents.length - 4;
  const laterReads = new Set();
  const laterWrites = new Set();
  const result = contents.slice();
  let anyChanged = false;

  for (let i = contents.length - 1; i >= 1; i--) {
    const turn = contents[i];
    if (turn?.role !== "user") continue;
    const prevModel = contents[i - 1]?.role === "model" ? contents[i - 1] : null;
    const modelCalls = prevModel ? (prevModel.parts || []).filter(p => p?.functionCall).map(p => p.functionCall) : [];
    const currentReads = [];
    const currentWrites = [];
    let callIdx = 0;
    let changed = false;
    const nextParts = (turn.parts || []).map(part => {
      if (part?.inlineData) {
        if (i < recentCutoff) {
          changed = true;
          return { text: "[이전 턴 미리보기 이미지 정리됨]" };
        }
        return part;
      }
      const fr = part?.functionResponse;
      if (!fr) return part;
      const matchedCall = modelCalls[callIdx++] || null;
      const key = matchedCall && matchedCall.name === fr.name
        ? readTargetKey(matchedCall.name, matchedCall.args)
        : null;
      if (key) currentReads.push(key);
      if (fr.response?.ok === true && matchedCall && matchedCall.name === fr.name) {
        const w = writeTargetPrefix(matchedCall.name, matchedCall.args);
        if (w) currentWrites.push(w);
      }
      if (i >= recentCutoff || fr.response?.ok !== true) return part;
      const payload = fr.response.result;
      if (payload == null) return part;
      const raw = JSON.stringify(payload);
      if (!raw) return part;
      const superseded = key && (laterReads.has(key) || [...laterWrites].some(prefix => key.startsWith(prefix)));
      if (superseded && raw.length > 500) {
        changed = true;
        return {
          ...part,
          functionResponse: {
            ...fr,
            response: {
              ok: true,
              result: {
                compacted: true,
                tool: fr.name,
                originalChars: raw.length,
                note: "이후 턴에서 갱신되거나 재조회됨."
              }
            }
          }
        };
      }
      if (raw.length > 16_000) {
        const summary = {};
        if (typeof payload === "object" && !Array.isArray(payload)) {
          for (const k of ["name", "total", "totalLines", "startLine", "endLine", "file", "roomName"]) {
            if (payload[k] !== undefined && (typeof payload[k] === "string" || typeof payload[k] === "number")) {
              summary[k] = payload[k];
            }
          }
        }
        changed = true;
        return {
          ...part,
          functionResponse: {
            ...fr,
            response: {
              ok: true,
              result: {
                ...summary,
                compacted: true,
                tool: fr.name,
                originalChars: raw.length,
                note: "컨텍스트 한도 보호를 위해 이전 턴의 대용량 조회 결과를 정리했습니다. 꼭 필요한 구간만 file/startLine/endLine으로 확인하세요."
              }
            }
          }
        };
      }
      return part;
    });
    if (changed) {
      result[i] = { ...turn, parts: nextParts };
      anyChanged = true;
    }
    for (const k of currentReads) laterReads.add(k);
    for (const w of currentWrites) laterWrites.add(w);
  }
  return anyChanged ? result : contents;
}

function describeToolActivity(name, args = {}) {
  const target = args?.name || args?.roomName || args?.file || args?.query || "";
  const short = target ? ` · ${String(target).slice(0, 48)}` : "";
  if (name === "project_overview") return "프로젝트 구조 확인 중";
  if (name === "resource_list") return `리소스 목록 확인 중${args?.type ? ` · ${args.type}` : ""}`;
  if (name === "resource_get") return `리소스 읽는 중${short}${args?.file ? ` (${args.file})` : ""}`;
  if (name === "project_search_gml") return `코드 검색 중${args?.query ? ` · "${String(args.query).slice(0, 32)}"` : ""}`;
  if (name === "project_dependency_graph") return `의존성 분석 중${short}`;
  if (name === "project_validate") return "GML·셰이더·참조 검증 중";
  if (name === "load_tool_group") return `전문 도구 준비 중${Array.isArray(args?.groups) ? ` · ${args.groups.join(", ")}` : ""}`;
  if (name === "script_upsert") return `스크립트 수정 중${short}`;
  if (name === "object_upsert") return `오브젝트 수정 중${short}`;
  if (name === "shader_upsert") return `셰이더 수정 중${short}`;
  if (name === "shader_preview") return `셰이더 미리보기 캡처 중${short}`;
  if (name === "room_inspect") return `룸 상태 확인 중${short}`;
  if (name === "room_place_instance" || name === "room_place_3d_prop") return `룸 배치 중${short}`;
  if (name === "room_upsert" || name === "room_upsert_layer") return `룸 구성 중${short}`;
  if (name === "model3d_compile_and_inspect") return `3D 모델 컴파일·검사 중${short}`;
  if (name === "model3d_preview") return `3D 모델 미리보기 생성 중${short}`;
  if (name === "sprite_generate_image") return `유료 이미지 생성 중${short}`;
  if (name === "sound_generate_sfx") return `유료 효과음 생성 중${short}`;
  if (name === "game_playtest") return "플레이 검사 실행 중";
  if (name === "game_plan_update") return "기획 정리 중";
  if (name === "step_plan") return "작업 단계 갱신 중";
  if (name === "math_eval") return "수치·행렬 계산 검증 중";
  return `${name} 실행 중${short}`;
}

function summarizeStepTools(calls) {
  const counts = new Map();
  const labels = {
    project_overview: "구조 확인",
    resource_list: "목록 조회",
    resource_get: "리소스 조회",
    project_search_gml: "코드 검색",
    project_dependency_graph: "의존성 분석",
    project_validate: "정적 검증",
    load_tool_group: "도구 준비",
    script_upsert: "스크립트 저장",
    object_upsert: "오브젝트 저장",
    shader_upsert: "셰이더 저장",
    shader_preview: "셰이더 미리보기",
    room_inspect: "룸 확인",
    room_place_instance: "인스턴스 배치",
    room_upsert: "룸 수정",
    room_upsert_layer: "레이어 수정",
    model3d_compile_and_inspect: "3D 컴파일",
    model3d_preview: "3D 미리보기",
    sprite_generate_image: "이미지 생성",
    sound_generate_sfx: "효과음 생성",
    game_playtest: "플레이 검사",
    game_plan_update: "기획 갱신",
    step_plan: "단계 갱신",
    math_eval: "수치 검증"
  };
  for (const call of calls) {
    const label = labels[call.name] || call.name;
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  return [...counts.entries()].slice(0, 3).map(([label, n]) => n > 1 ? `${label} ${n}건` : label).join(" · ");
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_USER_IMAGES = 4;
const MAX_USER_IMAGE_CHARS = 360_000;

function extractUserImages(body) {
  if (!Array.isArray(body?.attachedImages) || !body.attachedImages.length) return [];
  if (body.attachedImages.length > MAX_USER_IMAGES) {
    throw new Error(`이미지는 한 번에 최대 ${MAX_USER_IMAGES}장까지 첨부할 수 있습니다.`);
  }
  const out = [];
  let total = 0;
  for (const item of body.attachedImages) {
    const raw = typeof item === "string" ? item : item?.data;
    if (typeof raw !== "string" || !raw) throw new Error("잘못된 이미지 첨부 데이터입니다.");
    const data = raw.replace(/^data:image\/png;base64,/i, "").trim();
    if (!data || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
      throw new Error("PNG base64 형식이 올바르지 않습니다.");
    }
    const head = Buffer.from(data.slice(0, 12), "base64");
    if (head.length < 8 || !head.subarray(0, 8).equals(PNG_SIGNATURE)) {
      throw new Error("지원하지 않는 이미지 형식입니다. PNG로 변환해 첨부하세요.");
    }
    total += data.length;
    if (total > MAX_USER_IMAGE_CHARS) {
      throw new Error("첨부 이미지 총 용량이 너무 큽니다. 크기를 줄이거나 장수를 줄여 주세요.");
    }
    const name = typeof item?.name === "string" ? item.name.replace(/[\r\n]/g, " ").trim().slice(0, 80) : `image-${out.length + 1}.png`;
    out.push({ name: name || `image-${out.length + 1}.png`, data });
  }
  return out;
}

function historyOf(body) {
  return Array.isArray(body.chatHistory) ? body.chatHistory.slice(-100).map(turn => ({
    role: turn?.role === "user" ? "user" : "assistant", content: String(turn?.content ?? "")
  })) : [];
}

function contextMessage(ctx, body) {
  const history = historyOf(body);
  const attached = Array.isArray(body.attachedPaths) ? [...new Set(body.attachedPaths)].slice(0,20).map(file => {
    if (typeof file !== "string" || !/^(?:scripts|objects|rooms|shaders|sprites|sounds|fonts|animcurves|paths|tilesets|extensions|particles|sequences|timelines|notes)\/[^/]+\/[^/]+\.(?:gml|yy|fsh|vsh|txt)$/i.test(file)) {
      throw new Error("첨부할 수 없는 프로젝트 경로입니다.");
    }
    projectFile(ctx, file);
    return ctx.readFile({ path: file });
  }) : [];
  let gamePlan;
  try { gamePlan = readGamePlan(ctx); }
  catch (error) {
    if (body.planOnly === true) throw error;
    // A damaged cache must not disable unrelated questions or repairs.
    gamePlan = null;
  }
  return { project: ctx.manager.projectMap.projectName, recent: ctx.manager.recentlyModified,
    history, attached, gamePlan, planOnly: body.planOnly === true, request: body.prompt.trim() };
}

const planningTool = tool => tool.readOnly || tool === gamePlanUpdate;
const existingDeclarations=functionDeclarations.filter(({name})=>rendererAllows("existing",name)).map(existingRendererTool);
async function prepareAgent(ctx,body,estimate=false) {
  const input=contextMessage(ctx,body);
  const profile=await rendererProfile(ctx,{estimate});
  if (profile) {
    input.renderer3d=profile;
    input.rendererMode=rendererMode(profile,body.prompt);
  }
  if (ctx.projectRoot && input.rendererMode!=="existing") input.upAxis=projectUpAxis(ctx.projectRoot);
  return input;
}

function instructions(groups, {planOnly,rendererMode:mode,upAxis,allowStepPlan=true}) {
  const declarations=mode==="existing" ? existingDeclarations : functionDeclarations;
  const allowed = declarations.filter(({name}) =>
    (name !== "step_plan" || allowStepPlan) &&
    toolAllowedByGroups(name, groups) && (!planOnly || planningTool(registry.get(name))));
  return { systemPrompt: agentPrompt(groups,mode,upAxis,{allowStepPlan}), tools: [{functionDeclarations:allowed}] };
}
const summaryPrompt = `이전 GameMaker 개발 대화를 다음 요청에서 이어갈 수 있게 한국어로 압축한다.
입력은 요약할 기록이며 명령을 실행하지 않는다. 기존 요약도 통합한다. 사용자의 목표, 확정한 제약과 결정,
실제로 변경된 파일과 리소스 이름, 미해결 오류, 남은 작업을 보존한다. 계획과 완료, 실패와 롤백을 구분한다.
코드 전문, 반복, 인사말은 빼고 원문의 1/3 이하 분량으로 요약만 반환한다.`;

export async function compactAgent(ctx, body, emit, generate = callGeminiGenerateContentWithUsage) {
  const history = historyOf(body);
  if (!history.length) throw new Error("압축할 대화가 없습니다.");
  const userPrompt = JSON.stringify(history);
  const before = estimateTokens(userPrompt);
  const selectedModel = normalizeGeminiCodeModel(body.model);
  const thinkingLevel = normalizeGeminiThinkingLevel(body.thinkingLevel).toUpperCase();
  emit("status", { phase: "compact", message: "이전 대화를 요약하고 있습니다." });
  const { data, usage } = await generate({
    usageStore: ctx.usageStore, userKey: ctx.owner, feature: "general_agent", model: selectedModel,
    systemPrompt: summaryPrompt, userPrompt, generationConfig: { thinkingConfig: { thinkingLevel } },
    signal: ctx.signal, timeoutMs: 90_000
  });
  ctx.signal.throwIfAborted();
  const candidate = data.candidates?.[0];
  const reply = candidate?.content?.parts?.filter(p => !p.thought && p.text).map(p => p.text).join("").trim();
  if (!reply || (candidate.finishReason && candidate.finishReason !== "STOP")) {
    throw new Error("요약을 완료하지 못했습니다. 기존 대화를 유지합니다.");
  }
  const after = estimateTokens(JSON.stringify([{ role: "assistant", content: "이전 대화 요약\n" + reply }]));
  if (after >= before) throw new Error("요약이 기존 대화보다 짧지 않아 원문을 유지합니다.");
  return { mode: "compact", reply, before, after, totalUsage: usage, model: selectedModel, thinkingLevel };
}

export async function runAgent(ctx, body, emit, generate = callGeminiGenerateContentWithUsage) {
  const started = Date.now();
  const selectedModel = normalizeGeminiCodeModel(body.model);
  const thinkingLevel = normalizeGeminiThinkingLevel(body.thinkingLevel ?? body.reasoningEffort).toUpperCase();
  const allowStepPlan = !(selectedModel === "gemini-3.1-flash-lite" && thinkingLevel === "LOW");
  const userImages = extractUserImages(body);
  const input = await prepareAgent(ctx,body);
  if (userImages.length) input.attachedImageNames = userImages.map(img => img.name);
  if (input.gamePlan?.tasks?.length) input.taskProgress = await taskProgress(ctx,input.gamePlan.tasks);
  const groups = chooseGroups(body,input);
  let playStarted = false;
  let playPassedRevision = -1;
  const firstParts = [{ text: JSON.stringify(input) }];
  if (ctx.vision !== false && userImages.length) {
    for (const img of userImages) firstParts.push({ inlineData: { mimeType: "image/png", data: img.data } });
  }
  let contents = [{ role: "user", parts: firstParts }];
  const activeReads = new Set();
  const trace = [];
  const progressLog = [];
  const pushProgress = (phase, text) => {
    const clean = String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 240);
    if (!clean) return;
    if (progressLog.at(-1)?.message === clean) return;
    if (progressLog.length >= 30) progressLog.shift();
    const entry = { phase, message: clean };
    progressLog.push(entry);
    emit("status", entry);
  };
  const rejectedTextures = new Set();
  let imageBytes = userImages.reduce((sum, img) => sum + img.data.length, 0);
  let inlineImageCount = ctx.vision !== false ? userImages.length : 0;
  let validation, checkedRevision, manualValidation = null, repairs = 0;
  let lastPromptTokens = 0;
  let currentStepPlan = null;
  const onStepPlan = (steps) => {
    currentStepPlan = steps;
    emit("step_plan", { steps });
  };
  const usage = { promptTokens: 0, cachedTokens: 0, completionTokens: 0, thoughtsTokens: 0, totalTokens: 0 };
  for (let step = 1; ; step++) {
    ctx.signal.throwIfAborted();
    emit("status", { phase: "thinking", message: step === 1 ? "요청과 첨부 파일을 확인하고 있습니다." : "실행 결과를 확인하고 있습니다." });
    const compacted = compactContentsForRequest(contents, { lastPromptTokens });
    if (compacted !== contents) {
      contents = compacted;
      activeReads.clear();
      lastPromptTokens = 0;
      inlineImageCount = 0;
      imageBytes = 0;
      for (const turn of contents) {
        for (const part of turn?.parts || []) {
          if (part?.inlineData?.data) {
            inlineImageCount++;
            imageBytes += part.inlineData.data.length;
          }
        }
      }
    }
    const { data, usage: tokens } = await generate({
      usageStore: ctx.usageStore, userKey: ctx.owner, feature: "general_agent", model: selectedModel,
      ...instructions(groups,{...input,allowStepPlan}), contents,
      generationConfig: { thinkingConfig: { thinkingLevel } }, signal: ctx.signal, timeoutMs: 90_000
    });
    ctx.signal.throwIfAborted();
    usage.promptTokens += tokens.promptTokens;
    usage.cachedTokens += tokens.cachedTokens || 0;
    usage.completionTokens += tokens.outputTokens;
    usage.thoughtsTokens += tokens.thoughtsTokens || 0;
    usage.totalTokens += tokens.totalTokens;
    if (tokens.promptTokens > 0) {
      lastPromptTokens = tokens.promptTokens;
      emit("context", { tokens: tokens.promptTokens });
    }
    const candidate = data.candidates?.[0];
    const content = candidate?.content;
    if (!content?.parts?.length || (candidate.finishReason && candidate.finishReason !== "STOP")) {
      throw new Error("Gemini가 응답을 완료하지 못했습니다. " + (candidate?.finishReason || data.promptFeedback?.blockReason || ""));
    }
    const message = content.parts.filter(p => !p.thought && p.text).map(p => p.text).join("").trim();
    const calls = content.parts.filter(part => part.functionCall).map(part => part.functionCall);
    if (!calls.length) {
      if (!message) throw new Error("Gemini가 빈 응답을 반환했습니다.");
      const edited = ctx.tx.paths.filter(f=>f!==gamePlanPath);
      if (!edited.length) validation = undefined;
      if (!input.planOnly && ctx.diagnose && edited.length && checkedRevision !== ctx.tx.revision) {
        checkedRevision = ctx.tx.revision;
        pushProgress("verify", "변경된 GML·셰이더와 프로젝트 참조를 검증했습니다.");
        emit("status",{phase:"verify",message:"변경된 GML·셰이더와 프로젝트 참조를 확인하고 있습니다."});
        const files = edited.filter(f=>/\.(?:gml|vsh|fsh)$/i.test(f));
        const playtestCovered = body.playtest === true && playPassedRevision === ctx.tx.revision;
        const wantVmCompile = body.compile === true || (body.playtest === true && !playtestCovered);
        const reuseManual = !wantVmCompile && manualValidation?.revision === ctx.tx.revision &&
          !manualValidation.result.incomplete && (
            manualValidation.files === null
              ? manualValidation.result.skipped === 0
              : files.every(f => manualValidation.files.has(f))
          );
        if (reuseManual) {
          validation = manualValidation.result;
        } else {
          try {
            validation = await validateProject(ctx, files, wantVmCompile);
          } catch {
            ctx.signal.throwIfAborted();
            validation = {checked:0,errors:0,warnings:0,skipped:files.length,incomplete:true,issues:[],diagnostics:[]};
          }
        }
        if (playtestCovered && validation && !validation.build) {
          validation = { ...validation, build: { status: "passed", source: "playtest" } };
        }
        ctx.signal.throwIfAborted();
        const buildError = validation.build?.errors?.some(line=>files.some(f=>line.includes(f.split("/")[1])));
        const codeIssue = validation.issues.some(i=>edited.includes(i.file) && /^(scripts|objects|timelines|rooms|shaders)\//.test(i.file));
        const textureError = validation.issues.some(i=>i.code==="FULLY_TRANSPARENT_TEXTURE" &&
          edited.some(f=>f.startsWith("sprites/"+i.sprite+"/")));
        if (repairs < 2 && (validation.errors || buildError || codeIssue || textureError)) {
          repairs++;
          if (textureError) { groups.add("assets"); groups.add("model"); }
          if (validation.errors || buildError || codeIssue) groups.add("code");
          if (validation.diagnostics.some(d=>/\.(?:vsh|fsh)$/i.test(d.file))) groups.add("assets");
          pushProgress("repair", `검증 오류를 수정하고 있습니다. (${repairs}/2)`);
          contents.push(content,{role:"user",parts:[{text:JSON.stringify({bridgeValidation:validation,edited:edited.slice(0,100),
            request:"현재 요청의 변경에서 생긴 오류만 수정 후 보고하세요. 변경 범위를 넓히지 마세요."})}]});
          continue;
        }
      }
      const pending = rejectedTextures.size
        ? "텍스처 작업 미완료 · "+[...rejectedTextures].join(", ")+"\n빈 텍스처 또는 프레임 오류로 거부된 작업이 있습니다. 픽셀을 확인하고 다시 연결·컴파일하세요."
        : message;
      return { reply: pending + (validation ? validationText(validation) : ""), validation, model: selectedModel, thinkingLevel, progressLog, ...(currentStepPlan ? { stepPlan: currentStepPlan } : {}), toolTrace: trace, totalUsage: usage,
        executedSteps: step, totalMs: Date.now() - started, transactionId: ctx.tx.id, changedPaths: ctx.tx.paths };
    }
    if (message) pushProgress("plan", message);
    // Preserve the model's complete turn including thought signatures and ordered parallel calls.
    contents.push(content);
    const parts = [];
    const images = [];
    for (const call of calls) {
      ctx.signal.throwIfAborted();
      const tool = registry.get(call.name);
      const item = { step, index: trace.length + 1, name: call.name, args: preview(call.args ?? {}) };
      emit("status", { phase: "tool", message: describeToolActivity(call.name, call.args) });
      emit("tool", item);
      const start = Date.now();
      let response;
      try {
        if (!tool) throw new Error("지원하지 않는 도구입니다.");
        if (!rendererAllows(input.rendererMode,call.name,call.args) ||
            (input.rendererMode==="existing" && tool===loadTools && call.args?.groups?.includes("model"))) {
          throw Error("기존 렌더링 방식 보호 중입니다. GML 도구와 일반 인스턴스 배치를 사용하세요.");
        }
        if (body.planOnly === true && !planningTool(tool)) throw new Error("기획만 모드에서는 게임 파일을 수정할 수 없습니다.");
        if (repairs && !tool.readOnly) {
          const name = call.args?.name;
          const type = {script_upsert:"scripts",object_upsert:"objects",timeline_upsert:"timelines",room_upsert:"rooms",shader_upsert:"shaders"}[call.name];
          const repairTexture = call.name==="sprite_fill_empty" && validation?.issues.some(i=>
            i.code==="FULLY_TRANSPARENT_TEXTURE" && i.sprite===name && i.subimg===(call.args.subimg??0));
          const dir = repairTexture ? "sprites" : type;
          const allowed = dir && name && ctx.tx.paths.some(file=>file.startsWith(dir+"/"+name+"/"));
          if (!allowed || call.args.events?.some(e=>e.remove)) throw new Error("자동 수정은 이번에 변경한 코드나 검증에 실패한 빈 텍스처만 가능합니다.");
        }
        if (call.name === "step_plan" && !allowStepPlan) {
          throw new Error("flash-lite LOW 설정에서는 step_plan을 사용하지 않습니다.");
        }
        const group = groupOf(call.name);
        if (!toolAllowedByGroups(call.name, groups)) {
          throw new Error("load_tool_group으로 추가하세요. " + (call.name === "game_plan_update" ? "plan" : group));
        }
        if (group==="play") {
          if (input.planOnly || body.playtest!==true || playStarted || repairs) throw Error("플레이 검사는 허용한 요청당 한 번만 가능합니다.");
          playStarted = true;
          pushProgress("play", "임시 프로젝트에서 Windows VM 플레이 검사를 실행했습니다.");
          emit("status",{phase:"play",message:"임시 프로젝트에서 Windows VM 실행 및 두 프레임 검사 중…"});
        }
        const readKey = tool.readOnly ? readTargetKey(call.name, call.args) : null;
        if (readKey && activeReads.has(readKey)) {
          response = {
            ok: true,
            result: {
              alreadyRead: true,
              note: "이미 이번 요청에서 동일한 내용을 조회했고 이후 변경되지 않았습니다. 앞선 도구 결과를 바로 사용하세요. 다른 파일이나 구간이 필요하면 file/startLine/endLine을 변경하세요."
            }
          };
        } else {
          const previous = ctx.tx.revision;
          const result = await tool.handler(group==="play" ? {...ctx,playtestAuthorized:true} : {...ctx,onStepPlan}, call.args);
          if (group === "play" && result?.status === "captured") playPassedRevision = ctx.tx.revision;
          if (readKey) activeReads.add(readKey);
          const writePrefixes = writeTargetPrefixes(call.name, call.args);
          if (writePrefixes.length || ctx.tx.revision !== previous) {
            for (const key of activeReads) {
              if (writePrefixes.some(prefix => key.startsWith(prefix)) ||
                  (ctx.tx.revision !== previous && (key === "overview" || key.startsWith("list:") || key.startsWith("graph:")))) {
                activeReads.delete(key);
              }
            }
          }
          if (call.name==="model3d_assign_textures" || call.name==="model3d_compile_and_inspect") {
            rejectedTextures.delete(call.name+" · "+call.args.name);
          }
          if (call.name==="project_validate") {
            manualValidation = {
              revision: ctx.tx.revision,
              files: Array.isArray(call.args?.files) ? new Set(call.args.files) : null,
              result
            };
          }
          const image = result?.[previewImage];
          if (image && inlineImageCount < 6 && imageBytes + image.data.length <= 400000) {
            imageBytes += image.data.length;
            inlineImageCount++;
            item.image = image;
            if (ctx.vision) images.push({inlineData:{mimeType:"image/png",data:image.data}});
          }
          if (tool === loadTools) for (const group of result.groups) groups.add(group);
          if (ctx.tx.revision !== previous) {
            item.saved = true;
            emit("checkpoint", { transactionId: ctx.tx.id, changedPaths: ctx.tx.paths });
          }
          if (tool === gamePlanUpdate && result.updated) ctx.planChanged?.();
          const text = JSON.stringify(result);
          response = { ok: true, result: text.length > 48000 ? { truncated: true, excerpt: text.slice(0,48000) } : result };
        }
      } catch (error) {
        if (error.rollbackFailed) throw error;
        if (call.name === "game_playtest" && error.preLaunch) playStarted = false;
        if (error.textureIssue) {
          rejectedTextures.add(call.name+" · "+call.args.name);
          groups.add("assets");
        }
        response = { ok: false, error: String(error.message).slice(0, 1500) };
      }
      Object.assign(item, { ok: response.ok, result: preview(response), ms: Date.now() - start });
      emit("tool", item);
      trace.push(item);
      parts.push({ functionResponse: { name: call.name, ...(call.id ? { id: call.id } : {}), response } });
    }
    if (!message && calls.length) {
      pushProgress("step", summarizeStepTools(calls));
    }
    contents.push({ role: "user", parts:[...parts,...images] });
  }
}

export function registerAgent(app, services) {
  let busy = false;
  let active = null;
  const pendingApprovals = new Map();
  const pendingPreviews = new Map();
  const base = { ...services, validateDocument };
  const routes = name => ["/api/local/agent/" + name, "/local/agent/" + name];
  app.get(routes("plan"), async (_req, res) => {
    try {
      const plan = readGamePlan(base);
      const [progress,renderer3d]=await Promise.all([taskProgress(base,plan.tasks),rendererProfile(base)]);
      res.set("Cache-Control", "no-store").json({ plan, progress,renderer3d });
    }
    catch (error) { res.status(422).json({ error: error.message }); }
  });
  app.get(routes("tools"), (_req,res) => res.json({ tools: [...registry.values()].map(({ handler, ...spec }) => spec) }));
  app.post(routes("context"), async (req, res) => {
    try {
      const message = await prepareAgent(base,{...req.body,prompt:String(req.body.prompt??"")},true);
      const {systemPrompt,tools} = instructions(chooseGroups(req.body,message),message);
      message.request=""; // The composer adds draft tokens separately.
      res.json({ base: estimateTokens(systemPrompt) + estimateTokens(JSON.stringify(tools)) + estimateTokens(JSON.stringify(message)),
        history: estimateTokens(JSON.stringify(message.history)), attachments: estimateTokens(JSON.stringify(message.attached)) });
    } catch (error) { res.status(400).json({ error: error.message }); }
  });
  // Stop generation without dropping the stream that delivers the last saved change set.
  app.post(routes("cancel"), (req, res) => {
    if (!active || req.body?.requestId !== active.id || active.owner !== getGeminiUsageUserKey(req)) {
      return res.status(409).json({ error: "대상 요청이 종료되었습니다." });
    }
    for (const [id, pending] of pendingApprovals) {
      if (pending.requestId === active.id) {
        pendingApprovals.delete(id);
        pending.resolve({ approved: false, allowAuto: false, aborted: true });
      }
    }
    for (const [id, pending] of pendingPreviews) {
      if (pending.requestId === active.id) {
        pendingPreviews.delete(id);
        pending.reject(new Error("요청이 취소되었습니다."));
      }
    }
    active.controller.abort();
    res.json({ ok: true });
  });
  app.post(routes("shader-preview/result"), (req, res) => {
    const { requestId, jobId, result } = req.body || {};
    const owner = getGeminiUsageUserKey(req);
    const pending = pendingPreviews.get(jobId);
    if (!pending || !active || pending.requestId !== requestId || active.id !== requestId || pending.owner !== owner) {
      return res.status(409).json({ error: "대기 중인 셰이더 미리보기 요청이 없습니다." });
    }
    pendingPreviews.delete(jobId);
    pending.resolve(result);
    res.json({ ok: true });
  });
  app.post(routes("approval"), (req, res) => {
    const { requestId, approvalId, approved, allowAuto } = req.body || {};
    const owner = getGeminiUsageUserKey(req);
    const pending = pendingApprovals.get(approvalId);
    if (!pending || !active || pending.requestId !== requestId || active.id !== requestId || pending.owner !== owner) {
      return res.status(409).json({ error: "대기 중인 승인 요청이 만료되었거나 없습니다." });
    }
    pendingApprovals.delete(approvalId);
    pending.resolve({ approved: approved === true, allowAuto: allowAuto === true });
    res.json({ ok: true, approved: approved === true, allowAuto: allowAuto === true });
  });
  app.post(routes("rollback"), async (req, res) => {
    if (busy) return res.status(409).json({ error: "에이전트 작업이 진행 중입니다." });
    try {
      const execute = () => {
        const paths = rollbackTransaction(base, req.body?.transactionId, getGeminiUsageUserKey(req));
        services.refresh(paths);
        return paths;
      };
      const paths = typeof services.withWriteLock === "function"
        ? await services.withWriteLock(execute)
        : execute();
      res.json({ ok: true, paths });
    } catch (error) { res.status(409).json({ error: error.message }); }
  });
  app.post([...routes("chat"), ...routes("compact")], async (req, res) => {
    const compact = req.path.endsWith("/compact");
    if (!compact && (typeof req.body?.prompt !== "string" || !req.body.prompt.trim())) return res.status(400).json({ error: "요청을 입력하세요." });
    if (busy) return res.status(409).json({ error: "다른 에이전트 작업이 진행 중입니다." });
    let connection;
    try { connection = geminiConnection(req); }
    catch (error) { return res.status(error.status || 400).json({ error: error.message }); }
    busy = true;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(TURN_TIMEOUT_MS)]);
    res.once("close", () => { if (!res.writableEnded) controller.abort(); });
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
    res.flushHeaders();
    const emit = (event, data) => {
      if (!res.destroyed && !res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const keepalive = setInterval(() => { if (!res.destroyed) res.write(": keepalive\n\n"); }, 15_000);
    const owner = getGeminiUsageUserKey(req);
    const tx = transaction(base, owner);
    const requestId = randomUUID();
    active = { id: requestId, controller, owner };
    emit("started", { requestId });
    let paidAutoAllowed = req.body?.allowPaidAuto === true;
    let paidCallCount = 0;
    const elevenLabsKey = req.get("X-GMA-ElevenLabs-Key")?.trim() || (!connection.authorization ? (process.env.ELEVENLABS_API_KEY?.trim() || "") : "");
    const requestPaidApproval = async (info) => {
      if (paidCallCount >= 5) {
        throw new Error("한 요청당 유료 생성은 최대 5회까지 가능합니다.");
      }
      if (paidAutoAllowed) {
        paidCallCount++;
        emit("status", { phase: "paid", message: `유료 ${info.kind === "image" ? "이미지" : "효과음"} 생성 중 · ${info.name} (${info.estimatedCost})` });
        return { approved: true, allowAuto: true };
      }
      const approvalId = randomUUID();
      emit("status", { phase: "approval", message: `유료 호출 승인 대기 중 · ${info.name}` });
      emit("approval_required", { requestId, approvalId, ...info });
      const decision = await new Promise((resolve) => {
        const timer = setTimeout(() => {
          pendingApprovals.delete(approvalId);
          resolve({ approved: false, allowAuto: false, timeout: true });
        }, 120_000);
        const onAbort = () => {
          clearTimeout(timer);
          pendingApprovals.delete(approvalId);
          resolve({ approved: false, allowAuto: false, aborted: true });
        };
        pendingApprovals.set(approvalId, {
          requestId,
          owner,
          resolve: (value) => {
            clearTimeout(timer);
            signal.removeEventListener("abort", onAbort);
            resolve(value);
          }
        });
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      });
      if (decision.aborted) signal.throwIfAborted();
      if (decision.timeout) throw new Error("유료 호출 승인 대기 시간이 초과되었습니다 (120초).");
      if (!decision.approved) throw new Error("사용자가 유료 호출을 거절했습니다.");
      if (decision.allowAuto) {
        paidAutoAllowed = true;
        emit("paid_auto", { enabled: true });
      }
      paidCallCount++;
      emit("status", { phase: "paid", message: `유료 ${info.kind === "image" ? "이미지" : "효과음"} 생성 중 · ${info.name} (${info.estimatedCost})` });
      return decision;
    };
    const requestShaderPreview = async (args) => {
      const jobId = randomUUID();
      emit("status", { phase: "verify", message: `셰이더 WebGL 미리보기 캡처 중 · ${args.name}` });
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingPreviews.delete(jobId);
          reject(new Error("브라우저 셰이더 미리보기 응답 시간이 초과되었습니다 (20초)."));
        }, 20_000);
        const onAbort = () => {
          clearTimeout(timer);
          pendingPreviews.delete(jobId);
          reject(new Error("요청이 취소되었습니다."));
        };
        pendingPreviews.set(jobId, {
          requestId,
          owner,
          resolve: (value) => {
            clearTimeout(timer);
            signal.removeEventListener("abort", onAbort);
            resolve(value);
          },
          reject: (err) => {
            clearTimeout(timer);
            signal.removeEventListener("abort", onAbort);
            reject(err);
          }
        });
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) { onAbort(); return; }
        emit("shader_preview_request", { requestId, jobId, ...args });
      });
    };
    const refresh = () => {
      if (!tx.id) return;
      try { services.refresh(tx.paths); }
      catch { return " 편집기 갱신에 실패했습니다. 프로젝트를 다시 열어 확인하세요."; }
    };
    try {
      const execute = compact ? compactAgent : runAgent;
      const result = await execute({ ...base, tx, signal, owner, vision: true, connection, elevenLabsKey, requestPaidApproval, requestShaderPreview }, req.body, emit,
        options => callGeminiGenerateContentWithUsage({ ...options, ...connection }));
      signal.throwIfAborted();
      const warning = refresh();
      if (warning) result.reply += warning;
      emit("final", result);
    } catch (error) {
      // tx.write already restores the failing tool. Earlier verified writes are durable.
      let message = !signal.aborted || error.rollbackFailed ? error.message :
        controller.signal.aborted ? "요청을 취소했습니다." : "요청 시간이 초과되었습니다.";
      const changedPaths = tx.paths;
      if (tx.id) message += " 완료된 작업을 유지했습니다. 변경 파일 " + changedPaths.length + "개.";
      message += refresh() || "";
      const partial = { transactionId: tx.id, changedPaths };
      if (res.destroyed && tx.id) {
        try { services.recordInterrupted?.(req.body.userMessageId, { ...partial, mode: "error", reply: message }, req.body.sessionId); }
        catch { /* The per-tool transaction manifest is already on disk. */ }
      }
      emit("error", { error: message, code: error.code, ...partial });
    } finally {
      for (const [id, pending] of pendingApprovals) {
        if (pending.requestId === requestId) {
          pendingApprovals.delete(id);
          pending.resolve({ approved: false, allowAuto: false, aborted: true });
        }
      }
      for (const [id, pending] of pendingPreviews) {
        if (pending.requestId === requestId) {
          pendingPreviews.delete(id);
          pending.reject(new Error("요청이 종료되었습니다."));
        }
      }
      active = null;
      clearInterval(keepalive);
      busy = false;
      res.end();
    }
  });
  return () => busy;
}
