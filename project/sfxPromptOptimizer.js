import {
  callGeminiGenerateContent,
  readGeminiPromptModel
} from "./geminiClient.js";

export function containsHangul(text) {
  return /[\uAC00-\uD7A3]/.test(String(text || ""));
}

export function buildSafeSfxFallbackPrompt(prompt) {
  const text = String(prompt || "").trim();
  if (!text) return null;

  if (/코인|coin/.test(text)) {
    return "Bright short video game coin pickup chime, crisp metallic bell with a quick pleasant ascending two-note ring, clean arcade SFX.";
  }
  if (/검|sword|칼/.test(text) && /타격|베기|slash|hit|검|sword/.test(text)) {
    return "Heavy steel sword slash hitting armor, sharp metallic clang with a brief punchy impact and short decay.";
  }
  if (/숲|바람|나뭇잎|forest|wind|leaves/.test(text)) {
    return "Gentle wind blowing through forest trees, soft rustling leaves, calm outdoor nature ambience.";
  }
  if (/폭발|explosion|blast/.test(text)) {
    return "Short powerful explosion with a tight low-frequency punch, crisp debris snap, and brief controlled room decay.";
  }
  if (/점프|jump/.test(text)) {
    return "Light quick cartoon jump sound, playful rising digital tone with a soft springy release and clean short decay.";
  }
  if (/버튼|ui|클릭|click/.test(text)) {
    return "Small crisp UI button click, clean short glassy tap with gentle high-frequency definition and no noise.";
  }
  if (/문|metal|금속/.test(text) && /닫|door|close/.test(text)) {
    return "Heavy metal door closes firmly, low mechanical impact, solid latch sound, and short controlled room decay.";
  }
  return null;
}

export function readSfxGeminiModel(env = process.env) {
  return readGeminiPromptModel(env);
}

export async function optimizeElevenLabsSfxPrompt(prompt, options = {}) {
  const originalPrompt = typeof prompt === "string" ? prompt.trim() : "";
  if (!originalPrompt) throw Object.assign(new Error("prompt is required"), { status: 400 });

  const env = options.env || process.env;
  const apiKey = String(options.apiKey || env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    const model = String(options.model || readSfxGeminiModel(env)).trim().replace(/^models\//i, "");
    console.error("[SFX prompt optimization] Gemini call failed", {
      model,
      endpoint: "https://generativelanguage.googleapis.com",
      upstreamStatus: null,
      reason: "API 키 미설정",
      message: "GEMINI_API_KEY가 설정되지 않았습니다.",
      rawResponseText: null
    });
    throw Object.assign(
      new Error("영문 프롬프트 변환에 실패했습니다: API 키 미설정"),
      {
        status: 503,
        code: "SFX_PROMPT_OPTIMIZATION_FAILED",
        reason: "API 키 미설정",
        model,
        endpoint: "https://generativelanguage.googleapis.com"
      }
    );
  }

  const model = String(options.model || readSfxGeminiModel(env)).trim().replace(/^models\//i, "");
  const systemPrompt =
    "Convert a user's sound effect request into a concise English SFX prompt for ElevenLabs Sound Effects API. " +
    "Use 15-35 words and no more than 200 characters. Describe concrete physical sources, materials, impact, decay, acoustics, and perspective. " +
    "Prefer natural audio terms over abstract or literary adjectives. " +
    "Include clean studio recording, crisp detail, no static, no harsh high-pitched feedback when appropriate. " +
    "Describe physical objects, environments, and effects only. Never include speech, vocals, dialogue, or music unless the user explicitly requests it. " +
    "Output ONLY one plain English paragraph. " +
    "Examples:\n" +
    "Input: 밝고 짧은 코인 획득 효과음. 맑은 금속 반짝임과 빠른 상승 톤.\n" +
    "Output: Bright short video game coin pickup chime, crisp metallic bell with a quick pleasant ascending two-note ring, clean arcade SFX.\n" +
    "Input: 무거운 검이 적중하는 타격음. 날카로운 금속 파열과 짧은 여운.\n" +
    "Output: Heavy steel sword slash hitting armor, sharp metallic clang with a brief punchy impact and short decay.\n" +
    "Input: 숲속의 잔잔한 바람과 나뭇잎 스치는 소리\n" +
    "Output: Gentle wind blowing through forest trees, soft rustling leaves, calm outdoor nature ambience.";

  try {
    let lastValidationError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const attemptSystemPrompt = attempt === 0
        ? systemPrompt
        : `${systemPrompt} This is a strict rewrite attempt. Return exactly 15-35 English words, no list, no quotation marks, no Korean text, and no more than 200 characters.`;
      let data;
      try {
        const result = await callGeminiGenerateContent({
          env,
          apiKey,
          model,
          systemPrompt: attemptSystemPrompt,
          userPrompt: originalPrompt,
          generationConfig: {
            maxOutputTokens: 100
          },
          fetchImpl: options.fetchImpl || fetch,
          signal: options.signal
        });
        data = result;
      } catch (error) {
        console.error("[SFX prompt optimization] Gemini call failed", {
          model: error.model || model,
          endpoint: error.endpoint || "https://generativelanguage.googleapis.com",
          upstreamStatus: error.upstreamStatus ?? null,
          reason: error.reason || "LLM 호출 실패",
          message: error.message,
          rawResponseText: error.rawResponseText || null
        });
        throw Object.assign(
          new Error(`영문 프롬프트 변환에 실패했습니다: ${error.reason || error.message}`),
          {
            status: error.status || 502,
            code: error.code === "GEMINI_DAILY_LIMIT_EXCEEDED"
              ? "GEMINI_DAILY_LIMIT_EXCEEDED"
              : "SFX_PROMPT_OPTIMIZATION_FAILED",
            reason: error.reason || "LLM 호출 실패",
            model: error.model || model,
            endpoint: error.endpoint,
            upstreamStatus: error.upstreamStatus,
            rawResponseText: error.rawResponseText,
            todayTotalTokens: error.todayTotalTokens,
            dailyLimit: error.dailyLimit,
            remainingTokens: error.remainingTokens,
            cause: error
          }
        );
      }
      const text = data?.candidates?.[0]?.content?.parts
        ?.map((part) => typeof part?.text === "string" ? part.text : "")
        .join(" ")
        .replace(/```(?:text)?/gi, "")
        .replace(/[\r\n]+/g, " ")
        .replace(/^["']|["']$/g, "")
        .replace(/\s+/g, " ")
        .trim();
      if (!text) {
        lastValidationError = new Error("Gemini returned an empty prompt");
        console.error("[SFX prompt optimization] Gemini validation failed", {
          model,
          reason: "응답이 비어 있음",
          rawResponseText: JSON.stringify(data).slice(0, 4000)
        });
        continue;
      }
      if (containsHangul(text)) {
        lastValidationError = new Error("Converted prompt still contains Hangul");
        console.error("[SFX prompt optimization] Gemini validation failed", {
          model,
          reason: "응답에 한글 포함",
          rawResponseText: text
        });
        continue;
      }
      if (text.length > 200) {
        lastValidationError = new Error("Converted prompt exceeds 200 characters");
        console.error("[SFX prompt optimization] Gemini validation failed", {
          model,
          reason: "응답이 200자 초과",
          rawResponseText: text
        });
        continue;
      }

      const wordCount = text.split(/\s+/).filter(Boolean).length;
      if (wordCount < 15 || wordCount > 35) {
        lastValidationError = new Error("Converted prompt is outside the 15-35 word target");
        console.error("[SFX prompt optimization] Gemini validation failed", {
          model,
          reason: "영문 단어 수가 15-35개 범위 밖",
          rawResponseText: text
        });
        continue;
      }

      return {
        usedPrompt: text,
        optimized: true,
        originalPrompt
      };
    }
    const fallbackPrompt = buildSafeSfxFallbackPrompt(originalPrompt);
    if (fallbackPrompt) {
      console.warn("[SFX prompt optimization] Using known safe fallback prompt", {
        model,
        originalPrompt,
        reason: lastValidationError?.message || "Gemini validation failed"
      });
      return {
        usedPrompt: fallbackPrompt,
        optimized: true,
        originalPrompt,
        fallback: true
      };
    }
    throw lastValidationError || new Error("Gemini prompt conversion validation failed");
  } catch (error) {
    if (error?.code === "SFX_PROMPT_OPTIMIZATION_FAILED") throw error;
    const validationMessage = String(error?.message || "");
    const reason = validationMessage === "Gemini returned an empty prompt"
      ? "응답이 비어 있음"
      : validationMessage === "Converted prompt still contains Hangul"
        ? "응답에 한글 포함"
        : validationMessage === "Converted prompt exceeds 200 characters"
          ? "응답이 200자 초과"
          : validationMessage === "Converted prompt is outside the 15-35 word target"
            ? "영문 단어 수가 15-35개 범위 밖"
            : validationMessage || "영문 프롬프트 검증 실패";
    console.error("[SFX prompt optimization] Prompt validation failed", {
      model,
      reason,
      rawResponseText: String(error?.message || "").slice(0, 4000)
    });
    throw Object.assign(
      new Error(`영문 프롬프트 변환에 실패했습니다: ${reason}`),
      {
        status: 502,
        code: "SFX_PROMPT_OPTIMIZATION_FAILED",
        reason,
        model,
        endpoint: "https://generativelanguage.googleapis.com",
        cause: error
      }
    );
  }
}
