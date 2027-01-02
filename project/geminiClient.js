import { GEMINI_CODE_MODEL, MAI_CODE_2_FLASH_MODEL, normalizeGeminiCodeModel } from "./agentConfig.js";
import { publicAssetUrl } from "./localConfig.js";
import {
  checkAIAgentLimit,
  GEMINI_TOKENS_PER_CREDIT,
  getEffectiveWeeklyLimits,
  weightedAIAgentTokens
} from "./creditManager.js";

export function readGeminiApiKey(env = process.env) {
  return String(env.GEMINI_API_KEY || "").trim();
}

export { GEMINI_CODE_MODEL, normalizeGeminiCodeModel };

// Resolve credentials per HTTP request. Never inherit the bridge process's
// environment key or send credentials to a user-configured asset server.
export function geminiConnection(req) {
  const apiKey = req.get("X-GMA-Gemini-Key")?.trim();
  const authorization = req.get("Authorization");
  if (apiKey && authorization) throw Object.assign(new Error("Gemini 연결 방식은 한 가지만 선택하세요."), { status: 400 });
  if (apiKey) return { apiKey };
  if (/^Bearer [\w-]{43}$/i.test(authorization || "")) return { authorization };
  throw Object.assign(new Error("로그인하거나 Connection settings에서 개인 Gemini API 키를 입력하세요."), { status: 401 });
}

export function normalizeGeminiModel(model) {
  return String(model || "").trim().replace(/^models\//i, "");
}

export function readGeminiMainModel(env = process.env) {
  return GEMINI_CODE_MODEL;
}

export function readGeminiInlineModel(env = process.env) {
  return GEMINI_CODE_MODEL;
}

export function readGeminiPromptModel(env = process.env) {
  return GEMINI_CODE_MODEL;
}

export function normalizeGeminiThinkingLevel(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return ["low", "medium", "high"].includes(normalized) ? normalized : "medium";
}

export function sanitizeGeminiGenerationConfig(generationConfig = {}, thinkingLevel = "medium", feature) {
  const normalizedThinkingLevel = normalizeGeminiThinkingLevel(
    generationConfig?.thinkingConfig?.thinkingLevel || thinkingLevel
  );
  const sanitized = {
    thinkingConfig: { thinkingLevel: feature === "inline_suggest" ? "MINIMAL" : normalizedThinkingLevel.toUpperCase() }
  };
  if (typeof generationConfig?.responseMimeType === "string" && generationConfig.responseMimeType) {
    sanitized.responseMimeType = generationConfig.responseMimeType;
  }
  if (Number.isInteger(generationConfig?.maxOutputTokens) && generationConfig.maxOutputTokens > 0) {
    sanitized.maxOutputTokens = generationConfig.maxOutputTokens;
  }
  return sanitized;
}

export function classifyGeminiFailure(upstreamStatus, rawText) {
  let detail = String(rawText || "").trim();
  let parsedMessage = "";
  try {
    const parsed = JSON.parse(detail);
    parsedMessage = String(parsed?.error?.message || parsed?.message || "").trim();
  } catch {
    // Keep the original response text when Gemini does not return JSON.
  }
  const message = parsedMessage || detail;

  if (upstreamStatus === 401 || upstreamStatus === 403) {
    return { reason: "API 키 인증 실패", detail: message };
  }
  if (upstreamStatus === 404) {
    return { reason: "모델 404 (모델명을 찾을 수 없음)", detail: message };
  }
  if (upstreamStatus === 429) {
    return { reason: "할당량 초과 또는 요청 제한", detail: message };
  }
  if (upstreamStatus >= 500) {
    return { reason: "Gemini 서버 오류", detail: message };
  }
  if (upstreamStatus === 400) {
    return { reason: "잘못된 Gemini 요청", detail: message };
  }
  return { reason: `Gemini HTTP ${upstreamStatus}`, detail: message };
}

export async function callGeminiGenerateContent({
  env = process.env,
  apiKey,
  authorization,
  feature,
  model,
  systemPrompt,
  userPrompt,
  contents,
  tools,
  generationConfig,
  fetchImpl = fetch,
  signal,
  timeoutMs = 30_000
}) {
  const key = authorization ? "" : String(apiKey ?? readGeminiApiKey(env)).trim();
  if (!authorization && !key) {
    throw Object.assign(new Error("GEMINI_API_KEY가 설정되지 않았습니다."), {
      status: 503,
      code: "GEMINI_API_KEY_MISSING",
      reason: "API 키 미설정",
      model: GEMINI_CODE_MODEL,
      endpoint: "https://generativelanguage.googleapis.com"
    });
  }

  const selectedModel = normalizeGeminiCodeModel(model);
  if (!authorization && selectedModel === MAI_CODE_2_FLASH_MODEL) {
    throw Object.assign(new Error("mai-code-2-flash는 로그인 상태에서만 사용할 수 있습니다."), {
      status: 400,
      code: "FOUNDRY_REQUIRES_LOGIN",
      reason: "로그인 필요 모델",
      model: selectedModel
    });
  }
  const sanitizedGenerationConfig = sanitizeGeminiGenerationConfig(generationConfig, "medium", feature);

  const endpoint = authorization ? publicAssetUrl + "/api/ai/gemini/generate"
    : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(selectedModel)}:generateContent`;
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
      headers: {
        "Content-Type": "application/json",
        ...(authorization ? { Authorization: authorization } : { "x-goog-api-key": key })
      },
      body: JSON.stringify({
        ...(authorization ? { feature, model: selectedModel } : {}),
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: contents ?? [{ role: "user", parts: [{ text: userPrompt }] }],
        ...(tools ? { tools } : {}),
        ...(sanitizedGenerationConfig ? { generationConfig: sanitizedGenerationConfig } : {})
      })
    });
  } catch (error) {
    throw Object.assign(
      new Error(error?.name === "TimeoutError" ? "Gemini 요청 시간이 초과되었습니다." : "Gemini 네트워크 요청에 실패했습니다."),
      {
        status: 502,
        code: "GEMINI_NETWORK_ERROR",
        reason: error?.name === "TimeoutError" ? "LLM 요청 타임아웃" : "LLM 네트워크 오류",
        model: selectedModel,
        endpoint,
        cause: error
      }
    );
  }

  if (!response.ok) {
    if (authorization) {
      const expired = response.status === 401;
      const detail = await response.json().catch(() => null);
      const message = expired ? "로그인이 만료되었습니다. 다시 로그인하세요."
        : response.status === 404 ? "중앙 서버의 Gemini 연결을 업데이트해야 합니다."
        : detail?.error || "중앙 서버 Gemini 요청에 실패했습니다.";
      throw Object.assign(new Error(message), {
        status: response.status, code: expired ? "GEMINI_LOGIN_EXPIRED" : "GEMINI_SERVER_ERROR"
      });
    }
    const rawResponseText = (await response.text()).replaceAll(key, "[redacted]");
    const classification = classifyGeminiFailure(response.status, rawResponseText);
    throw Object.assign(
      new Error(`${classification.reason}: ${classification.detail || `HTTP ${response.status}`}`),
      {
        status: 502,
        code: "GEMINI_HTTP_ERROR",
        upstreamStatus: response.status,
        reason: classification.reason,
        model: selectedModel,
        endpoint,
        rawResponseText: rawResponseText.slice(0, 4000)
      }
    );
  }

  const data = await response.json();
  return data;
}

export function readGeminiDailyTokenLimit(env = process.env) {
  const raw = String(env?.GEMINI_DAILY_TOKEN_LIMIT ?? "").trim();
  if (/^\d+$/.test(raw)) {
    const parsed = Number(raw);
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return 300000;
}

export function isGeminiQuotaDisabled(env = process.env) {
  const unlimited = String(env?.GEMINI_DAILY_TOKEN_LIMIT ?? "").trim().toLowerCase() === "unlimited";
  const disableFlag = String(env?.DISABLE_AI_QUOTA ?? "").trim().toLowerCase();
  return unlimited || ["true", "1", "yes", "on"].includes(disableFlag);
}

export function extractGeminiUsageMetadata(data) {
  const metadata = data?.usageMetadata || data?.usage_metadata || {};
  const normalizeCount = (value) => {
    const parsed = Number(value || 0);
    return Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : 0;
  };
  const promptTokens = normalizeCount(metadata.promptTokenCount);
  const cachedTokens = normalizeCount(metadata.cachedContentTokenCount);
  const candidatesTokens = normalizeCount(metadata.candidatesTokenCount);
  const thoughtsTokens = normalizeCount(metadata.thoughtsTokenCount);
  const outputTokens = candidatesTokens + thoughtsTokens;
  const reportedTotal = normalizeCount(metadata.totalTokenCount);
  return {
    promptTokens: Number.isFinite(promptTokens) ? promptTokens : 0,
    cachedTokens: Number.isFinite(cachedTokens) ? cachedTokens : 0,
    candidatesTokens: Number.isFinite(candidatesTokens) ? candidatesTokens : 0,
    thoughtsTokens: Number.isFinite(thoughtsTokens) ? thoughtsTokens : 0,
    outputTokens,
    totalTokens: reportedTotal || promptTokens + outputTokens
  };
}

export function getGeminiUsageUserKey(req) {
  if (req?.user?.id) return String(req.user.id).trim();
  const forwarded = String(req?.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
  const ip = forwarded
    || (typeof req?.ip === "string" ? req.ip : "")
    || (typeof req?.socket?.remoteAddress === "string" ? req.socket.remoteAddress : "");
  return ip ? `ip:${ip}` : "local";
}

function recordGeminiUsageAndLog({
  usageStore,
  userKey,
  feature,
  model,
  data,
  env
}) {
  const usage = extractGeminiUsageMetadata(data);
  const weightedTokens = weightedAIAgentTokens("gemini", usage.totalTokens, usage, model);
  const effective = getEffectiveWeeklyLimits({ usageStore, userKey, env });
  const weeklyCreditLimit = effective.agent.isUnlimited
    ? -1
    : effective.agent.weeklyLimit;
  if (usageStore?.recordGeminiUsage) {
    usageStore.recordGeminiUsage(
      userKey,
      feature,
      model,
      usage,
      { dailyLimit: readGeminiDailyTokenLimit(env) }
    );
  }
  const recorded = usageStore?.recordAIAgentUsage
    ? usageStore.recordAIAgentUsage(
        userKey,
        "gemini",
        feature,
        model,
        weightedTokens,
        { weeklyCreditLimit }
      )
    : null;
  const creditsUsed = recorded?.usedCredits
    ?? weightedTokens / GEMINI_TOKENS_PER_CREDIT;
  console.log(
    `[AI_USAGE] provider=gemini feature=${feature} model=${model} raw=${usage.totalTokens} ` +
    `weighted=${weightedTokens} creditsUsed=${creditsUsed}`
  );
  console.log(
    `[GEMINI_USAGE] feature=${feature} model=${model} prompt=${usage.promptTokens} ` +
    `cached=${usage.cachedTokens} output=${usage.outputTokens} candidates=${usage.candidatesTokens} thoughts=${usage.thoughtsTokens} ` +
    `total=${usage.totalTokens}`
  );
  return usage;
}

export async function callGeminiGenerateContentWithUsage({
  usageStore,
  userKey = "local",
  feature = "unknown",
  env = process.env,
  apiKey,
  authorization,
  model,
  systemPrompt,
  userPrompt,
  contents,
  tools,
  generationConfig,
  fetchImpl = fetch,
  signal,
  timeoutMs = 30_000
}) {
  checkAIAgentLimit({ usageStore, userKey, env });
  const selectedModel = normalizeGeminiCodeModel(model);
  const data = await callGeminiGenerateContent({
    env,
    apiKey,
    authorization,
    feature,
    model: selectedModel,
    systemPrompt,
    userPrompt,
    contents,
    tools,
    generationConfig,
    fetchImpl,
    signal,
    timeoutMs
  });
  const usage = recordGeminiUsageAndLog({
    usageStore,
    userKey,
    feature,
    model: selectedModel,
    data,
    env
  });
  return { data, usage };
}

export async function callGeminiStreamGenerateContentWithUsage({
  usageStore,
  userKey = "local",
  feature = "unknown",
  env = process.env,
  apiKey,
  model,
  systemPrompt,
  userPrompt,
  generationConfig,
  fetchImpl = fetch,
  signal,
  timeoutMs = 30_000
}) {
  checkAIAgentLimit({ usageStore, userKey, env });
  const key = String(apiKey || readGeminiApiKey(env)).trim();
  const selectedModel = normalizeGeminiCodeModel(model);
  if (selectedModel === MAI_CODE_2_FLASH_MODEL) {
    throw Object.assign(new Error("mai-code-2-flash는 로그인 상태에서만 사용할 수 있습니다."), {
      status: 400,
      code: "FOUNDRY_REQUIRES_LOGIN",
      reason: "로그인 필요 모델",
      model: selectedModel
    });
  }
  const sanitizedGenerationConfig = sanitizeGeminiGenerationConfig(generationConfig, "medium", feature);
  if (!key) {
    throw Object.assign(new Error("GEMINI_API_KEY가 설정되지 않았습니다."), {
      status: 503,
      code: "GEMINI_API_KEY_MISSING",
      reason: "API 키 미설정",
      model: selectedModel || "미선택"
    });
  }
  if (!selectedModel) {
    throw Object.assign(new Error("Gemini 모델이 설정되지 않았습니다."), {
      status: 503,
      code: "GEMINI_MODEL_MISSING",
      reason: "모델 미설정",
      model: "미선택"
    });
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(selectedModel)}:streamGenerateContent?alt=sse`;
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      signal: signal || AbortSignal.timeout(timeoutMs),
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": key
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts: [{ text: userPrompt }] }],
        ...(sanitizedGenerationConfig ? { generationConfig: sanitizedGenerationConfig } : {})
      })
    });
  } catch (error) {
    throw Object.assign(
      new Error(error?.name === "TimeoutError" ? "Gemini 요청 시간이 초과되었습니다." : "Gemini 네트워크 요청에 실패했습니다."),
      {
        status: 502,
        code: "GEMINI_NETWORK_ERROR",
        reason: error?.name === "TimeoutError" ? "LLM 요청 타임아웃" : "LLM 네트워크 오류",
        model: selectedModel,
        endpoint
      }
    );
  }

  if (!response.ok) {
    const rawResponseText = await response.text();
    const classification = classifyGeminiFailure(response.status, rawResponseText);
    throw Object.assign(
      new Error(`${classification.reason}: ${classification.detail || `HTTP ${response.status}`}`),
      {
        status: 502,
        code: "GEMINI_HTTP_ERROR",
        upstreamStatus: response.status,
        reason: classification.reason,
        model: selectedModel,
        endpoint,
        rawResponseText: rawResponseText.slice(0, 4000)
      }
    );
  }

  const streamText = typeof response.text === "function"
    ? await response.text()
    : "";
  let lastData = null;
  const chunks = [];
  for (const line of String(streamText).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const parsed = JSON.parse(payload);
      chunks.push(parsed);
      if (parsed?.usageMetadata) lastData = parsed;
      else if (!lastData) lastData = parsed;
    } catch {
      // Ignore malformed stream frames; the usage metadata frame is handled when valid JSON is present.
    }
  }
  const text = chunks
    .flatMap((chunk) => chunk?.candidates?.[0]?.content?.parts || [])
    .map((part) => typeof part?.text === "string" ? part.text : "")
    .join("");
  const usageData = {
    ...(lastData || {}),
    usageMetadata: chunks
      .map((chunk) => chunk?.usageMetadata)
      .filter(Boolean)
      .at(-1) || lastData?.usageMetadata
  };
  const usage = recordGeminiUsageAndLog({
    usageStore,
    userKey,
    feature,
    model: selectedModel,
    data: usageData,
    env
  });
  return { data: usageData, text, chunks, usage };
}
