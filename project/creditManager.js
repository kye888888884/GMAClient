export const GEMINI_TOKENS_PER_CREDIT = 10_000;
// Gemini 2.5 / 3.x implicit context caching bills cached input tokens at 0.1x (90% discount).
export const GEMINI_CACHE_TOKEN_WEIGHT = 0.1;
export const GEMINI_BASE_MODEL = "gemini-helium";
// 2027-05-18 00:00:00 KST (UTC+9): mai-code-2-flash promotional pricing ends and doubles.
export const MAI_CODE_2_FLASH_PROMO_END_MS = Date.UTC(2027, 4, 17, 15, 0, 0);
// USD per 1M tokens. Credit weights are normalized against gemini-helium (input=1.0, output=1.0).
export const GEMINI_MODEL_PRICING = {
  "mai-code-2-flash": {
    input: 0.05,
    output: 0.25,
    future: { startMs: MAI_CODE_2_FLASH_PROMO_END_MS, input: 0.1, output: 0.5 }
  },
  "gemini-3.1-flash-lite": { input: 0.25, output: 1.5 },
  "gemini-3.5-flash-lite": { input: 0.3, output: 2.5 },
  "gemini-helium": { input: 1.5, output: 7.5 }
};

export function getGeminiModelWeights(model = GEMINI_BASE_MODEL, nowMs = Date.now()) {
  const base = GEMINI_MODEL_PRICING[GEMINI_BASE_MODEL];
  const normalized = String(model || "").trim().replace(/^models\//i, "");
  const pricing = GEMINI_MODEL_PRICING[normalized] || base;
  const active = pricing.future && nowMs >= pricing.future.startMs ? pricing.future : pricing;
  return {
    inputWeight: active.input / base.input,
    cacheWeight: (active.input / base.input) * GEMINI_CACHE_TOKEN_WEIGHT,
    outputWeight: active.output / base.output
  };
}
const agentLimit = env => String(env?.GEMINI_WEEKLY_CREDIT_LIMIT ?? "").trim() || String(env?.AI_AGENT_WEEKLY_CREDIT_LIMIT ?? "").trim();
const soundLimit = env => String(env?.SOUND_WEEKLY_CREDIT_LIMIT ?? "").trim() || String(env?.ELEVENLABS_WEEKLY_CREDIT_LIMIT ?? "").trim();

export function readKoreanWeekStart(nowMs = Date.now()) {
  const kstNow = new Date(nowMs + 9 * 60 * 60 * 1000);
  const day = kstNow.getUTCDay();
  const mondayOffset = day === 0 ? -6 : 1 - day;
  kstNow.setUTCDate(kstNow.getUTCDate() + mondayOffset);
  kstNow.setUTCHours(0, 0, 0, 0);
  return kstNow.toISOString().slice(0, 10);
}

export function readAIAgentWeeklyCreditLimit(env = process.env) {
  const raw = agentLimit(env);
  if (/^\d+$/.test(raw)) {
    const parsed = Number(raw);
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return 1000;
}

export function readElevenLabsWeeklyCreditLimit(env = process.env) {
  const raw = soundLimit(env);
  if (/^\d+$/.test(raw)) {
    const parsed = Number(raw);
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return 2000;
}

export function readImageAIWeeklyLimit(env = process.env) {
  const raw = String(env?.IMAGE_AI_WEEKLY_LIMIT ?? "").trim();
  if (/^\d+$/.test(raw)) {
    const parsed = Number(raw);
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return 50;
}

export function isAIAgentQuotaDisabled(env = process.env) {
  const unlimited = agentLimit(env).toLowerCase() === "unlimited";
  const disableFlag = String(env?.DISABLE_AI_QUOTA ?? "").trim().toLowerCase();
  return unlimited || ["true", "1", "yes", "on"].includes(disableFlag);
}

export function isElevenLabsQuotaDisabled(env = process.env) {
  const unlimited = soundLimit(env).toLowerCase() === "unlimited";
  const disableFlag = String(env?.DISABLE_AI_QUOTA ?? "").trim().toLowerCase();
  return unlimited || ["true", "1", "yes", "on"].includes(disableFlag);
}

export function isImageAIQuotaDisabled(env = process.env) {
  const unlimited = String(env?.IMAGE_AI_WEEKLY_LIMIT ?? "").trim().toLowerCase() === "unlimited";
  const disableFlag = String(env?.DISABLE_AI_QUOTA ?? "").trim().toLowerCase();
  return unlimited || ["true", "1", "yes", "on"].includes(disableFlag);
}

export function getEffectiveWeeklyLimits({ usageStore, userKey, env = process.env }) {
  const defaults = {
    agent: readAIAgentWeeklyCreditLimit(env),
    sound: readElevenLabsWeeklyCreditLimit(env),
    image: readImageAIWeeklyLimit(env)
  };
  if (usageStore?.getEffectiveWeeklyLimits) {
    return usageStore.getEffectiveWeeklyLimits(userKey, defaults);
  }
  return {
    agent: { weeklyLimit: defaults.agent, isOverride: false, isUnlimited: false },
    sound: { weeklyLimit: defaults.sound, isOverride: false, isUnlimited: false },
    image: { weeklyLimit: defaults.image, isOverride: false, isUnlimited: false }
  };
}

export function getCreditUserKey(req) {
  if (req?.user?.id) return String(req.user.id).trim();
  const forwarded = String(req?.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
  const ip = forwarded
    || (typeof req?.ip === "string" ? req.ip : "")
    || (typeof req?.socket?.remoteAddress === "string" ? req.socket.remoteAddress : "");
  return ip ? `ip:${ip}` : "local";
}

export function weightedAIAgentTokens(provider, rawTokens, usage = null, model = GEMINI_BASE_MODEL, nowMs = Date.now()) {
  const raw = Number(rawTokens);
  const total = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
  if (provider === "gemini") {
    const { inputWeight, cacheWeight, outputWeight } = getGeminiModelWeights(model, nowMs);
    if (usage) {
      const prompt = Number.isFinite(Number(usage.promptTokens)) && Number(usage.promptTokens) > 0
        ? Math.floor(Number(usage.promptTokens))
        : 0;
      const output = Number.isFinite(Number(usage.outputTokens)) && Number(usage.outputTokens) > 0
        ? Math.floor(Number(usage.outputTokens))
        : 0;
      const cachedRaw = Number(usage.cachedTokens);
      const cached = Number.isFinite(cachedRaw) && cachedRaw > 0
        ? Math.min(prompt || total, Math.floor(cachedRaw))
        : 0;
      if (prompt > 0 || output > 0 || cached > 0) {
        const nonCachedInput = prompt > 0
          ? Math.max(0, prompt - cached)
          : Math.max(0, total - cached - output);
        const weighted = nonCachedInput * inputWeight + cached * cacheWeight + output * outputWeight;
        return Math.ceil(Math.max(0, weighted - 1e-9));
      }
    }
    return Math.ceil(Math.max(0, total * inputWeight - 1e-9));
  }
  return total;
}

export function calculateElevenLabsEstimatedCredits(durationSeconds, candidateCount) {
  const candidates = Number.isFinite(Number(candidateCount))
    ? Math.max(1, Math.min(3, Math.round(Number(candidateCount))))
    : 1;
  const duration = durationSeconds == null ? 0.5 : Number(durationSeconds);
  const clamped = Number.isFinite(duration) ? Math.max(0.5, Math.min(10, duration)) : 0.5;
  const perCall = Math.ceil(clamped * 14);
  return { perCall, estimatedCredits: perCall * candidates };
}

export function checkAIAgentLimit({ usageStore, userKey, env = process.env }) {
  if (isAIAgentQuotaDisabled(env)) return null;
  const effective = getEffectiveWeeklyLimits({ usageStore, userKey, env });
  if (effective.agent.isUnlimited) return null;
  const weeklyLimit = effective.agent.weeklyLimit;
  const usage = usageStore?.getAIAgentUsage
    ? usageStore.getAIAgentUsage(userKey, weeklyLimit)
    : null;
  if (usage && usage.usedWeightedTokens >= usage.weeklyWeightedLimit) {
    console.warn(
      `[AI_QUOTA_BLOCKED] provider=agent userKey=${userKey} week=${usage.weekStart} ` +
      `todayWeighted=${usage.usedWeightedTokens} limit=${usage.weeklyWeightedLimit}`
    );
    throw Object.assign(
      new Error(`주간 AI 에이전트 크레딧 한도(${usage.weeklyLimit} 크레딧)를 초과했습니다.`),
      {
        status: 429,
        code: "AI_AGENT_WEEKLY_LIMIT_EXCEEDED",
        credits: {
          usedCredits: usage.usedCredits,
          weeklyLimit: usage.weeklyLimit,
          remainingCredits: usage.remainingCredits,
          usedWeightedTokens: usage.usedWeightedTokens,
          weeklyWeightedLimit: usage.weeklyWeightedLimit
        }
      }
    );
  }
  return usage;
}

export function checkSoundLimit({ usageStore, userKey, estimatedCredits, env = process.env }) {
  if (isElevenLabsQuotaDisabled(env)) return null;
  const effective = getEffectiveWeeklyLimits({ usageStore, userKey, env });
  if (effective.sound.isUnlimited) return null;
  const weeklyLimit = effective.sound.weeklyLimit;
  const usage = usageStore?.getSoundUsage
    ? usageStore.getSoundUsage(userKey, weeklyLimit)
    : { usedCredits: 0, weeklyLimit, remainingCredits: weeklyLimit };
  const estimated = Number.isFinite(Number(estimatedCredits))
    ? Math.max(0, Math.ceil(Number(estimatedCredits)))
    : 0;
  if (usage.usedCredits + estimated > usage.weeklyLimit) {
    console.warn(
      `[SOUND_QUOTA_BLOCKED] userKey=${userKey} week=${usage.weekStart} ` +
      `used=${usage.usedCredits} estimated=${estimated} limit=${usage.weeklyLimit}`
    );
    throw Object.assign(
      new Error("주간 ElevenLabs 사운드 AI 크레딧 한도를 초과했습니다."),
      {
        status: 429,
        code: "SOUND_AI_WEEKLY_LIMIT_EXCEEDED",
        credits: {
          usedCredits: usage.usedCredits,
          weeklyLimit: usage.weeklyLimit,
          remainingCredits: usage.remainingCredits,
          estimatedCredits: estimated
        }
      }
    );
  }
  return usage;
}

export function checkImageLimit({ usageStore, userKey, requestedCount, env = process.env }) {
  if (isImageAIQuotaDisabled(env)) return null;
  const effective = getEffectiveWeeklyLimits({ usageStore, userKey, env });
  if (effective.image.isUnlimited) return null;
  const weeklyLimit = effective.image.weeklyLimit;
  const usage = usageStore?.getImageUsage
    ? usageStore.getImageUsage(userKey, weeklyLimit)
    : { usedCount: 0, weeklyLimit, remainingCount: weeklyLimit, weekStart: readKoreanWeekStart() };
  const requested = Number.isFinite(Number(requestedCount))
    ? Math.max(1, Math.ceil(Number(requestedCount)))
    : 1;
  if (usage.usedCount + requested > usage.weeklyLimit) {
    console.warn(
      `[IMAGE_QUOTA_BLOCKED] userKey=${userKey} week=${usage.weekStart} ` +
      `used=${usage.usedCount} requested=${requested} limit=${usage.weeklyLimit}`
    );
    throw Object.assign(
      new Error(`주간 AI 이미지 생성 한도(${usage.weeklyLimit}개)를 초과했습니다.`),
      {
        status: 429,
        code: "IMAGE_AI_WEEKLY_LIMIT_EXCEEDED",
        credits: {
          usedCount: usage.usedCount,
          weeklyLimit: usage.weeklyLimit,
          remainingCount: usage.remainingCount,
          requestedCount: requested
        }
      }
    );
  }
  return usage;
}
