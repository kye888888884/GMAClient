import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import {
  GEMINI_CODE_MODEL,
  GEMINI_CODE_MODELS,
  normalizeGeminiCodeModel
} from "../../project/agentConfig";

export type GmAiThinkingLevel = "low" | "medium" | "high";

export const GM_AI_THINKING_LEVEL_STORAGE_KEY = "gm_ai_thinking_level";
export const GM_AI_MODEL_STORAGE_KEYS = {
  agent: "gm_ai_model_agent",
  script: "gm_ai_model_script",
  timeline: "gm_ai_model_timeline",
  shader: "gm_ai_model_shader",
  object: "gm_ai_model_object"
} as const;

export function readGmAiThinkingLevel(): GmAiThinkingLevel {
  if (typeof window === "undefined") return "medium";
  const saved = window.localStorage.getItem(GM_AI_THINKING_LEVEL_STORAGE_KEY);
  return saved === "low" || saved === "high" ? saved : "medium";
}

export function readGmAiModel(storageKey: string): string {
  if (typeof window === "undefined") return GEMINI_CODE_MODEL;
  try {
    return normalizeGeminiCodeModel(window.localStorage.getItem(storageKey));
  } catch {
    return GEMINI_CODE_MODEL;
  }
}

export function writeGmAiModel(storageKey: string, model: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey, normalizeGeminiCodeModel(model));
  } catch {
    // localStorage may be unavailable in privacy-restricted contexts.
  }
}

type ModelSelectProps = {
  value: string;
  onChange: (model: string) => void;
  disabled?: boolean;
  placement?: "bottom" | "top";
  align?: "left" | "right";
  variant?: "badge" | "text";
  className?: string;
};

export function GmAiModelSelect({
  value,
  onChange,
  disabled = false,
  placement = "bottom",
  align = "left",
  variant = "badge",
  className = ""
}: ModelSelectProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const selectedModel = normalizeGeminiCodeModel(value);

  useEffect(() => {
    if (!open) return undefined;
    const handlePointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  const positionClass = `${placement === "top" ? "bottom-full mb-1.5" : "top-full mt-1"} ${
    align === "right" ? "right-0" : "left-0"
  }`;

  const triggerClass = variant === "text"
    ? "flex shrink-0 items-center gap-1 rounded-[3px] px-1.5 py-1 text-[11px] text-[#98DDB3] hover:bg-[#333333] disabled:cursor-not-allowed disabled:opacity-50"
    : "flex shrink-0 items-center gap-1 rounded-[3px] border border-[#45584C] bg-[#26382E] px-1.5 py-1 text-[9px] text-[#A7C8B3] hover:border-[#5D876E] hover:text-[#D5F0DF] disabled:cursor-not-allowed disabled:opacity-50";

  return (
    <div ref={rootRef} className={`relative shrink-0 ${className}`}>
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        title="클릭하여 AI 모델을 선택합니다."
        onClick={() => setOpen((current) => !current)}
        className={triggerClass}
      >
        <span>{selectedModel}</span>
        <ChevronDown size={variant === "text" ? 12 : 10} className={`transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div
          role="listbox"
          aria-label="AI 모델 선택"
          className={`absolute z-30 w-[216px] rounded-[4px] border border-[#4B4B4B] bg-[#242424] p-1 shadow-xl ${positionClass}`}
        >
          {GEMINI_CODE_MODELS.map((option) => {
            const active = option.id === selectedModel;
            return (
              <button
                key={option.id}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  onChange(option.id);
                  setOpen(false);
                }}
                className={`flex w-full items-start justify-between gap-2 rounded-[3px] px-2 py-1.5 text-left transition-colors ${
                  active
                    ? "bg-[#2C4838] text-[#E6F8ED]"
                    : "text-[#D4D4D4] hover:bg-[#333333]"
                }`}
              >
                <div className="min-w-0">
                  <div className="truncate text-[11px] font-medium">{option.id}</div>
                  <div className="mt-0.5 text-[10px] text-[#9EB2A6]">{option.description}</div>
                </div>
                {active && <Check size={13} className="mt-0.5 shrink-0 text-[#5CD68D]" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

type Props = {
  value: GmAiThinkingLevel;
  onChange: (value: GmAiThinkingLevel) => void;
  model?: string;
  onModelChange?: (model: string) => void;
  modelDisabled?: boolean;
  modelPlacement?: "bottom" | "top";
  className?: string;
};

export default function GmAiThinkingLevelControl({
  value,
  onChange,
  model,
  onModelChange,
  modelDisabled = false,
  modelPlacement = "bottom",
  className = ""
}: Props) {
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
      {onModelChange ? (
        <GmAiModelSelect
          value={model || GEMINI_CODE_MODEL}
          onChange={onModelChange}
          disabled={modelDisabled}
          placement={modelPlacement}
        />
      ) : (
        <span
          className="shrink-0 rounded-[3px] border border-[#45584C] bg-[#26382E] px-1.5 py-1 text-[8px] text-[#A7C8B3]"
          title="코드 수정과 에이전트에 선택한 강도를 적용합니다. 자동완성은 Minimal로 고정됩니다."
        >
          {GEMINI_CODE_MODEL}
        </span>
      )}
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
