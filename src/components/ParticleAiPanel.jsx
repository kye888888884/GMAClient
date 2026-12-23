import { useState } from "react";
import { Loader2, Sparkles, Undo2, WandSparkles, X } from "lucide-react";
import { geminiRequest } from "../auth/gemini";
import GmAiThinkingLevelControl, { readGmAiThinkingLevel } from "./GmAiThinkingLevelControl";

const PRESETS = [
  ["불꽃", "위로 타오르며 주황→빨강→검은 연기로 사라지는 불꽃 파티클"],
  ["폭발", "중심에서 사방으로 강하게 터지며 불티와 연기가 남는 폭발 효과"],
  ["마법 반짝임", "부드럽게 떠다니는 하늘색과 보라색 별빛 마법 오라"],
  ["눈 내림", "천천히 흔들리며 떨어지는 하얀 눈송이 파티클"],
  ["연기", "회색 반투명 구름이 커지며 천천히 위로 흩어지는 연기"],
  ["치유 오라", "초록색 빛 입자가 나선처럼 위로 떠오르는 회복 이펙트"]
];

export default function ParticleAiPanel({
  open,
  onClose,
  currentSystem,
  sprites,
  onApply,
  onUndoApply,
  canUndoApply
}) {
  const [prompt, setPrompt] = useState("");
  const [mode, setMode] = useState("replace"); // "replace" | "append"
  const [thinkingLevel, setThinkingLevel] = useState(() => readGmAiThinkingLevel());
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState("");
  const [lastResult, setLastResult] = useState(null);

  if (!open) return null;

  const handleGenerate = async (event) => {
    event?.preventDefault();
    const trimmed = prompt.trim();
    if (!trimmed || generating) return;
    setGenerating(true);
    setError("");
    try {
      const response = await geminiRequest("/local/particles/ai-generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: trimmed,
          mode,
          thinkingLevel,
          currentSystem,
          availableSprites: (sprites || []).slice(0, 120).map((item) => item.name)
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) {
        throw new Error(data.error || "파티클 AI 생성에 실패했습니다.");
      }
      setLastResult(data);
      onApply(data, mode);
    } catch (err) {
      setError(err instanceof Error ? err.message : "파티클 AI 생성에 실패했습니다.");
    } finally {
      setGenerating(false);
    }
  };

  return (
    <aside
      data-particle-ai-panel
      className="gm-particle-editor absolute inset-y-0 right-0 z-20 flex w-[300px] max-w-full shrink-0 flex-col border-l border-[#454545] bg-[#222222] text-[#DCDCDC] shadow-2xl"
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[#141414] px-3">
        <WandSparkles size={15} className="shrink-0 text-[#84C9A1]" />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[12px] font-bold text-[#EFEFEF]">파티클 AI 생성</h3>
          <p className="truncate text-[10px] text-[#9E9E9E]">원하는 효과를 설명하면 자동 구성</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          title="닫기"
          aria-label="파티클 AI 패널 닫기"
          className="grid h-6 w-6 shrink-0 place-items-center rounded-[3px] text-[#9E9E9E] hover:bg-[#363636] hover:text-white"
        >
          <X size={14} />
        </button>
      </header>

      <form onSubmit={handleGenerate} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        <div>
          <span className="field-label mb-1.5 block">빠른 프리셋</span>
          <div className="flex flex-wrap gap-1">
            {PRESETS.map(([label, text]) => (
              <button
                key={label}
                type="button"
                onClick={() => setPrompt(text)}
                className="rounded-[3px] border border-[#424242] bg-[#2D2D2D] px-2 py-1 text-[10px] text-[#D8D8D8] hover:border-[#5CD68D] hover:bg-[#2C3A32]"
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <label className="block">
          <span className="field-label mb-1 block">효과 설명</span>
          <textarea
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            rows={4}
            placeholder="예: 보라색 마법진이 바닥에 퍼지고, 반짝이는 입자가 위로 떠오르는 효과"
            className="field min-h-[84px] resize-y !p-2 !text-[11px] leading-relaxed"
          />
        </label>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            aria-pressed={mode === "replace"}
            onClick={() => setMode("replace")}
            className={`h-7 rounded-[3px] border text-[10px] ${mode === "replace" ? "border-[#36A364] bg-[#2D4035] text-[#D6F5E3]" : "border-[#424242] bg-[#2C2C2C] text-[#BDBDBD]"}`}
          >
            전체 교체
          </button>
          <button
            type="button"
            aria-pressed={mode === "append"}
            onClick={() => setMode("append")}
            onKeyDown={() => {}}
            className={`h-7 rounded-[3px] border text-[10px] ${mode === "append" ? "border-[#36A364] bg-[#2D4035] text-[#D6F5E3]" : "border-[#424242] bg-[#2C2C2C] text-[#BDBDBD]"}`}
          >
            에미터 추가
          </button>
        </div>

        <div>
          <GmAiThinkingLevelControl value={thinkingLevel} onChange={setThinkingLevel} />
        </div>

        <button
          type="submit"
          disabled={generating || !prompt.trim()}
          className="primary-button !h-8 !min-h-8 w-full text-[11px]"
        >
          {generating ? (
            <>
              <Loader2 size={13} className="animate-spin" /> 생성 중...
            </>
          ) : (
            <>
              <Sparkles size={13} /> AI 생성 및 적용
            </>
          )}
        </button>

        {canUndoApply && (
          <button
            type="button"
            onClick={onUndoApply}
            className="secondary-button !h-7 !min-h-7 w-full text-[10px]"
          >
            <Undo2 size={12} /> 이전 상태로 되돌리기
          </button>
        )}

        {error && (
          <div role="alert" className="rounded-[3px] border border-[#7D3A3A] bg-[#342020] p-2 text-[10px] leading-relaxed text-[#FFACAC]">
            {error}
          </div>
        )}

        {lastResult && !error && (
          <div className="space-y-1.5 rounded-[3px] border border-[#3B5947] bg-[#222F27] p-2.5 text-[10px]">
            <div className="font-semibold text-[#84DFAB]">적용 완료</div>
            <p className="leading-relaxed text-[#D8E7DE]">{lastResult.summary}</p>
            <div className="border-t border-[#32473B] pt-1.5 text-[#A7C4B3]">
              생성된 에미터: {(lastResult.emitters || []).map((entry) => entry.name).join(", ") || "없음"}
            </div>
          </div>
        )}
      </form>
    </aside>
  );
}
