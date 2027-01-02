export const GEMINI_CODE_MODEL = "gemini-helium";
export const MAI_CODE_2_FLASH_MODEL = "mai-code-2-flash";
export const GEMINI_FLASH_LITE_35_MODEL = "gemini-3.5-flash-lite";
export const GEMINI_FLASH_LITE_MODEL = "gemini-3.1-flash-lite";
export const GEMINI_CODE_MODELS = [
  { id: GEMINI_FLASH_LITE_MODEL, description: "가장 쉬운 작업" },
  { id: GEMINI_FLASH_LITE_35_MODEL, description: "쉬운 작업" },
  { id: GEMINI_CODE_MODEL, description: "어려운 작업" }
];
const ALLOWED_GEMINI_CODE_MODELS = new Set(GEMINI_CODE_MODELS.map((item) => item.id));

export function normalizeGeminiCodeModel(value) {
  const normalized = String(value || "").trim().replace(/^models\//i, "");
  return ALLOWED_GEMINI_CODE_MODELS.has(normalized) ? normalized : GEMINI_CODE_MODEL;
}

export const TURN_TIMEOUT_MS = 300_000;
export const CONTEXT_TOKENS = 1_048_576;
