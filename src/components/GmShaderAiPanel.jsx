import { geminiRequest } from "../auth/gemini";
import { useEffect, useRef, useState } from "react";
import {
  GM_AI_MODEL_STORAGE_KEYS,
  GmAiModelSelect,
  readGmAiModel,
  writeGmAiModel
} from "./GmAiThinkingLevelControl";
import {
  AlertTriangle,
  Bot,
  Check,
  Loader2,
  RotateCcw,
  Sparkles,
  WandSparkles,
  X
} from "lucide-react";

const EXAMPLES = [
  "1px 외곽선 + 피격 깜빡임",
  "픽셀 디졸브 소멸",
  "바람에 흔들리는 풀 (.vsh)",
  "홀로그램 글리치"
];

export default function GmShaderAiPanel({
  open,
  onClose,
  shaderName,
  vsh,
  fsh,
  compileError,
  width,
  onApply,
  showNotice
}) {
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState(() => readGmAiModel(GM_AI_MODEL_STORAGE_KEYS.shader));
  const [useContext, setUseContext] = useState(true);
  const updateModel = (nextModel) => {
    setModel(nextModel);
    writeGmAiModel(GM_AI_MODEL_STORAGE_KEYS.shader, nextModel);
  };
  const [applyImmediately, setApplyImmediately] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [requestError, setRequestError] = useState("");
  const [result, setResult] = useState(null);
  const [previousSnapshot, setPreviousSnapshot] = useState(null);
  const [appliedSnapshot, setAppliedSnapshot] = useState(null);
  const [applyState, setApplyState] = useState("idle");
  const [history, setHistory] = useState([]);
  const promptRef = useRef(null);
  const currentShaderNameRef = useRef(shaderName);

  useEffect(() => {
    currentShaderNameRef.current = shaderName;
    setPreviousSnapshot(null);
    setAppliedSnapshot(null);
    setApplyState("idle");
    setResult(null);
    setRequestError("");
    setHistory([]);
  }, [shaderName]);

  async function generate(mode = "modify") {
    const requestPrompt = prompt.trim();
    if (!requestPrompt) {
      setRequestError("생성할 효과를 입력해 주세요.");
      promptRef.current?.focus();
      return;
    }
    const requestShaderName = shaderName;
    setGenerating(true);
    setRequestError("");
    const snapshot = { vsh, fsh };
    try {
      const response = await geminiRequest("/local/shaders/ai-generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: requestPrompt,
          currentVsh: useContext || mode === "fix_error" ? vsh : undefined,
          currentFsh: useContext || mode === "fix_error" ? fsh : undefined,
          mode: mode === "fix_error" ? "fix_error" : useContext ? "modify" : "generate",
          compileError: mode === "fix_error" && compileError
            ? `[${compileError.stage}] ${compileError.message}`
            : undefined,
          shaderName,
          model
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "AI 셰이더 생성에 실패했습니다.");
      if (currentShaderNameRef.current !== requestShaderName) return;

      const nextVsh = typeof data.vsh === "string" ? data.vsh : vsh;
      const nextFsh = typeof data.fsh === "string" ? data.fsh : fsh;
      const generatedResult = {
        summary: data.summary || "셰이더가 생성되었습니다.",
        vsh: typeof data.vsh === "string" ? data.vsh : null,
        fsh: typeof data.fsh === "string" ? data.fsh : null,
        nextVsh,
        nextFsh
      };

      setResult(generatedResult);
      setPreviousSnapshot(snapshot);
      setAppliedSnapshot({ vsh: nextVsh, fsh: nextFsh });
      setHistory((current) => [{
        id: `${Date.now()}-${current.length}`,
        prompt: requestPrompt,
        summary: generatedResult.summary,
        snapshot,
        result: generatedResult
      }, ...current].slice(0, 5));

      if (applyImmediately) {
        onApply(nextVsh, nextFsh);
        setApplyState("applied");
        showNotice?.("AI 셰이더를 에디터에 적용했습니다. 저장 전까지 dirty 상태입니다.");
      } else {
        setApplyState("pending");
      }
    } catch (error) {
      if (currentShaderNameRef.current !== requestShaderName) return;
      setRequestError(error instanceof Error ? error.message : "AI 셰이더 생성에 실패했습니다.");
    } finally {
      setGenerating(false);
    }
  }

  function restoreAppliedResult() {
    if (!previousSnapshot) return;
    onApply(previousSnapshot.vsh, previousSnapshot.fsh);
    setApplyState("reverted");
    showNotice?.("이전 셰이더 코드로 복원했습니다.");
  }

  function reapplyOrApplyResult() {
    if (!appliedSnapshot) return;
    if (applyState === "reverted") {
      setPreviousSnapshot({ vsh, fsh });
    }
    onApply(appliedSnapshot.vsh, appliedSnapshot.fsh);
    setApplyState("applied");
    showNotice?.("생성된 셰이더를 에디터에 다시 적용했습니다.");
  }

  function restoreHistoryEntry(entry) {
    if (!entry?.snapshot || !entry.result) return;
    setPreviousSnapshot(entry.snapshot);
    setAppliedSnapshot({
      vsh: entry.result.nextVsh,
      fsh: entry.result.nextFsh
    });
    setResult(entry.result);
    onApply(entry.snapshot.vsh, entry.snapshot.fsh);
    setApplyState("reverted");
    showNotice?.("이전 생성 결과의 기준 코드로 복원했습니다.");
  }

  if (!open) return null;

  return (
    <aside
      className="ml-0 flex shrink-0 flex-col overflow-y-auto rounded-[4px] border border-[#424242] bg-[#282828]"
      style={{ width: width || 352, overscrollBehavior: "contain" }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[#141414] px-3">
        <Bot size={16} className="text-[#75D69C]" />
        <div>
          <div className="text-[12px] font-bold text-[#EFEFEF]">AI 셰이더 생성</div>
          <div className="text-[9px] text-[#8E9A91]">GameMaker GLSL ES 1.00</div>
        </div>
        <button type="button" onClick={onClose} className="ml-auto grid h-7 w-7 place-items-center rounded-[3px] text-[#AFAFAF] hover:bg-[#3A3A3A]" aria-label="AI 패널 닫기">
          <X size={15} />
        </button>
      </header>

      {compileError && (
        <div className="m-2 rounded-[4px] border border-[#774040] bg-[#4A2424] p-2">
          <div className="flex items-start gap-2 text-[10px] text-[#FFAAAA]">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <div className="min-w-0">
              <div className="font-bold">WebGL 컴파일 에러</div>
              <div className="mt-1 max-h-16 overflow-y-auto whitespace-pre-wrap break-words text-[9px] leading-4">
                {compileError.message}
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={generating}
            onClick={() => generate("fix_error")}
            className="primary-button mt-2 h-8 w-full !min-h-8 text-[10px]"
          >
            {generating ? <Loader2 size={13} className="animate-spin" /> : <WandSparkles size={13} />}
            에러 자동 수정
          </button>
        </div>
      )}

      <div className="border-b border-[#171717] p-3">
        <div className="mb-2 flex items-center">
          <GmAiModelSelect value={model} onChange={updateModel} disabled={generating} />
        </div>
        <textarea
          ref={promptRef}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
              event.preventDefault();
              generate();
            }
          }}
          spellCheck="false"
          placeholder="예: 알파를 유지하는 1px 외곽선과 피격 깜빡임을 만들어줘"
          className="h-[132px] w-full resize-none rounded-[4px] border border-[#454545] bg-[#1D1D1D] p-2.5 text-[11px] leading-5 text-[#E4E4E4] outline-none focus:border-[#4FAE74]"
        />
        <div className="mt-2 flex flex-wrap gap-1">
          {EXAMPLES.map((example) => (
            <button
              key={example}
              type="button"
              onClick={() => setPrompt(example)}
              className="rounded-full border border-[#454545] bg-[#303030] px-2 py-1 text-[9px] text-[#BDBDBD] hover:border-[#56B67B] hover:text-[#E3F7EA]"
            >
              {example}
            </button>
          ))}
        </div>

        <div className="mt-3 space-y-2">
          <label className="flex items-center gap-2 text-[10px] text-[#DCDCDC]">
            <input type="checkbox" checked={useContext} onChange={(event) => setUseContext(event.target.checked)} />
            현재 코드 기반으로 수정
          </label>
          <label className="flex items-center gap-2 text-[10px] text-[#DCDCDC]">
            <input type="checkbox" checked={applyImmediately} onChange={(event) => setApplyImmediately(event.target.checked)} />
            생성 즉시 에디터에 적용
          </label>
        </div>

        {requestError && (
          <div className="mt-2 rounded-[3px] border border-[#774040] bg-[#4A2424] px-2 py-1.5 text-[9px] text-[#FFAAAA]">
            {requestError}
          </div>
        )}

        <button
          type="button"
          disabled={generating}
          onClick={() => generate()}
          className="primary-button mt-3 h-9 w-full !min-h-9 text-[11px]"
        >
          {generating ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
          {generating ? "생성 중..." : "생성 (Ctrl+Enter)"}
        </button>
      </div>

      {(result || previousSnapshot) && (
        <div className="border-b border-[#171717] p-3">
          {result && (
            <>
              <div className="mb-2 flex items-start gap-2">
                <Check size={14} className="mt-0.5 shrink-0 text-[#75D69C]" />
                <p className="text-[10px] leading-4 text-[#DCDCDC]">{result.summary}</p>
              </div>
              <div className="mb-2 flex gap-1">
                {result.fsh && <span className="rounded-[2px] border border-[#4B6A58] bg-[#2C4838] px-1.5 py-0.5 text-[9px] text-[#9DE0B8]">.fsh 변경</span>}
                {result.vsh && <span className="rounded-[2px] border border-[#4B6A58] bg-[#2C4838] px-1.5 py-0.5 text-[9px] text-[#9DE0B8]">.vsh 변경</span>}
              </div>
            </>
          )}
          <div className="flex gap-2">
            {applyState === "pending" && appliedSnapshot && (
              <button type="button" onClick={reapplyOrApplyResult} className="primary-button h-8 flex-1 !min-h-8 text-[10px]">
                에디터에 적용
              </button>
            )}
            {applyState === "applied" && previousSnapshot && (
              <button type="button" onClick={restoreAppliedResult} className="secondary-button h-8 flex-1 !min-h-8 text-[10px]">
                <RotateCcw size={12} /> 이전 코드로 복원
              </button>
            )}
            {applyState === "reverted" && appliedSnapshot && (
              <button type="button" onClick={reapplyOrApplyResult} className="primary-button h-8 flex-1 !min-h-8 text-[10px]">
                <RotateCcw size={12} /> 다시 적용
              </button>
            )}
          </div>
        </div>
      )}

      <div className="min-h-24 flex-1 p-3">
        <div className="mb-2 text-[9px] font-bold uppercase tracking-[0.08em] text-[#777]">최근 생성</div>
        {history.length === 0 ? (
          <p className="text-[10px] text-[#777]">최근 AI 생성 기록이 없습니다.</p>
        ) : (
          <div className="space-y-2">
            {history.map((entry) => (
              <div key={entry.id} className="rounded-[4px] border border-[#3A3A3A] bg-[#232323] p-2">
                <div className="truncate text-[9px] text-[#999]" title={entry.prompt}>{entry.prompt}</div>
                <div className="mt-1 line-clamp-2 text-[10px] leading-4 text-[#DCDCDC]">{entry.summary}</div>
                <button type="button" onClick={() => restoreHistoryEntry(entry)} className="mt-2 h-7 w-full rounded-[3px] border border-[#454545] text-[9px] text-[#BDBDBD] hover:bg-[#353535]">
                  이 결과로 복원
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
