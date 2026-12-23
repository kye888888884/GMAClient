import { GEMINI_CODE_MODEL } from "../../project/agentConfig";

export type GmAiThinkingLevel = "low" | "medium" | "high";

export const GM_AI_THINKING_LEVEL_STORAGE_KEY = "gm_ai_thinking_level";

export function readGmAiThinkingLevel(): GmAiThinkingLevel {
  if (typeof window === "undefined") return "medium";
  const saved = window.localStorage.getItem(GM_AI_THINKING_LEVEL_STORAGE_KEY);
  return saved === "low" || saved === "high" ? saved : "medium";
}

type Props = {
  value: GmAiThinkingLevel;
  onChange: (value: GmAiThinkingLevel) => void;
  className?: string;
};

export default function GmAiThinkingLevelControl({ value, onChange, className = "" }: Props) {
  const setThinkingLevel = (level: GmAiThinkingLevel) => {
    try {
      window.localStorage.setItem(GM_AI_THINKING_LEVEL_STORAGE_KEY, level);
    } catch {
      // localStorage may be unavailable in privacy-restricted contexts.
    }
    onChange(level);
  };

  return (
    <div className={`flex min-w-0 items-center gap-2 whitespace-nowrap ${className}`}>
      <span
        className="shrink-0 rounded-[3px] border border-[#45584C] bg-[#26382E] px-1.5 py-1 text-[8px] text-[#A7C8B3]"
        title="코드 수정과 에이전트에 선택한 강도를 적용합니다. 자동완성은 Minimal로 고정됩니다."
      >
        {GEMINI_CODE_MODEL}
      </span>
      <div className="flex h-7 shrink-0 items-center rounded-[4px] border border-[#454545] bg-[#1D1D1D] p-0.5" aria-label="추론 수준">
        {(["low", "medium", "high"] as const).map((level) => (
          <button
            key={level}
            type="button"
            aria-pressed={value === level}
            onClick={() => setThinkingLevel(level)}
            className={`h-6 whitespace-nowrap px-2 text-[9px] ${
              value === level
                ? "rounded-[3px] bg-[#4FAE74] text-[#102016]"
                : "text-[#AFAFAF] hover:text-[#EFEFEF]"
            }`}
          >
            {level === "low" ? "Low" : level === "medium" ? "Medium" : "High"}
          </button>
        ))}
      </div>
    </div>
  );
}
