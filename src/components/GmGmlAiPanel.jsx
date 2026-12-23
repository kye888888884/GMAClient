import { geminiRequest } from "../auth/gemini";
import { useEffect, useRef, useState } from "react";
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
import GmAiThinkingLevelControl, {
  GM_AI_MODEL_STORAGE_KEYS,
  readGmAiModel,
  readGmAiThinkingLevel,
  writeGmAiModel
} from "./GmAiThinkingLevelControl";

function buildFocusSelection(code, selection) {
  if (!selection || selection.empty || !selection.selectedText) return null;
  const lines = String(code || "").split(/\r\n|\r|\n/);
  const beforeStart = Math.max(0, selection.startLine - 16);
  const surroundingBefore = lines.slice(beforeStart, Math.max(0, selection.startLine - 1)).join("\n");
  const surroundingAfter = lines.slice(Math.min(lines.length, selection.endLine), Math.min(lines.length, selection.endLine + 15)).join("\n");
  return {
    selectedCode: selection.selectedText,
    startLine: selection.startLine,
    endLine: selection.endLine,
    surroundingBefore,
    surroundingAfter
  };
}

export default function GmGmlAiPanel({
  open,
  onClose,
  scriptName,
  code,
  diagnostics,
  projectAssets,
  width,
  selection,
  onClearSelection,
  onApply,
  showNotice
}) {
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState(() => readGmAiModel(GM_AI_MODEL_STORAGE_KEYS.script));
  const [thinkingLevel, setThinkingLevel] = useState(readGmAiThinkingLevel);
  const updateModel = (nextModel) => {
    setModel(nextModel);
    writeGmAiModel(GM_AI_MODEL_STORAGE_KEYS.script, nextModel);
  };
  const [useContext, setUseContext] = useState(true);
  const [applyImmediately, setApplyImmediately] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [requestError, setRequestError] = useState("");
  const [result, setResult] = useState(null);
  const [previousSnapshot, setPreviousSnapshot] = useState(null);
  const [appliedSnapshot, setAppliedSnapshot] = useState(null);
  const [applyState, setApplyState] = useState("idle");
  const [history, setHistory] = useState([]);
  const promptRef = useRef(null);
  const currentScriptNameRef = useRef(scriptName);
  const partialSelectionRef = useRef(null);
  const appliedReplacementRef = useRef(null);

  useEffect(() => {
    currentScriptNameRef.current = scriptName;
    setPreviousSnapshot(null);
    setAppliedSnapshot(null);
    setApplyState("idle");
    setResult(null);
    setRequestError("");
    setHistory([]);
    partialSelectionRef.current = null;
    appliedReplacementRef.current = null;
  }, [scriptName]);

  async function generate(mode = "modify") {
    const requestPrompt = prompt.trim();
    if (!requestPrompt) {
      setRequestError("생성할 GML 내용을 입력해 주세요.");
      promptRef.current?.focus();
      return;
    }
    const requestScriptName = scriptName;
    setGenerating(true);
    setRequestError("");
    const snapshot = code;
    const activeSelection = selection && !selection.empty && selection.from !== selection.to
      ? selection
      : null;
    const focusSelection = buildFocusSelection(code, activeSelection);
    try {
      const response = await geminiRequest("/local/scripts/ai-generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: requestPrompt,
          scriptName: requestScriptName,
          currentCode: useContext || mode === "fix_error" ? code : undefined,
          mode: mode === "fix_error" ? "fix_error" : useContext ? "modify" : "generate",
          diagnostics: mode === "fix_error" ? diagnostics : undefined,
          projectAssets,
          focusSelection: focusSelection || undefined,
          model,
          thinkingLevel
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "AI GML 생성에 실패했습니다.");
      window.dispatchEvent(new Event("ai-credits-refresh"));
      if (currentScriptNameRef.current !== requestScriptName) return;

      const nextCode = typeof data.code === "string" ? data.code : code;
      const generatedResult = {
        summary: data.summary || "GML 스크립트를 생성했습니다.",
        code: nextCode
      };

      let finalAppliedSnapshot = nextCode;
      partialSelectionRef.current = activeSelection
        ? {
            ...activeSelection,
            selectedCode: activeSelection.selectedText
          }
        : null;
      appliedReplacementRef.current = activeSelection ? nextCode : null;

      if (activeSelection) {
        const safeFrom = Math.max(0, Math.min(code.length, activeSelection.from));
        const safeTo = Math.max(safeFrom, Math.min(code.length, activeSelection.to));
        finalAppliedSnapshot = `${code.slice(0, safeFrom)}${nextCode}${code.slice(safeTo)}`;
      }

      setResult(generatedResult);
      setPreviousSnapshot(snapshot);
      setAppliedSnapshot(finalAppliedSnapshot);
      setHistory((current) => [{
        id: `${Date.now()}-${current.length}`,
        prompt: requestPrompt,
        summary: generatedResult.summary,
        snapshot,
        result: generatedResult,
        selection: activeSelection,
        replacementCode: activeSelection ? nextCode : null,
        appliedSnapshot: finalAppliedSnapshot
      }, ...current].slice(0, 5));

      if (applyImmediately) {
        if (activeSelection) {
          const safeFrom = Math.max(0, Math.min(code.length, activeSelection.from));
          const safeTo = Math.max(safeFrom, Math.min(code.length, activeSelection.to));
          onApply(nextCode, { replaceFrom: safeFrom, replaceTo: safeTo });
        } else {
          onApply(nextCode);
        }
        setApplyState("applied");
        showNotice?.("AI GML을 에디터에 적용했습니다. Ctrl+S로 저장하세요.");
      } else {
        setApplyState("pending");
      }
    } catch (error) {
      if (currentScriptNameRef.current !== requestScriptName) return;
      setRequestError(error instanceof Error ? error.message : "AI GML 생성에 실패했습니다.");
    } finally {
      setGenerating(false);
    }
  }

  function restoreAppliedResult() {
    if (previousSnapshot === null) return;
    onApply(previousSnapshot);
    setApplyState("reverted");
    showNotice?.("이전 GML 코드로 복원했습니다.");
  }

  function reapplyOrApplyResult() {
    if (appliedSnapshot === null) return;
    const partial = partialSelectionRef.current;
    if (applyState === "reverted") {
      setPreviousSnapshot(code);
    }
    if (partial && appliedReplacementRef.current !== null) {
      let from = Math.max(0, Math.min(code.length, partial.from));
      let to = Math.max(from, Math.min(code.length, partial.to));
      if (partial.selectedCode) {
        let match = -1;
        let searchFrom = 0;
        while (true) {
          const found = code.indexOf(partial.selectedCode, searchFrom);
          if (found < 0) break;
          if (match < 0 || Math.abs(found - partial.from) < Math.abs(match - partial.from)) {
            match = found;
          }
          searchFrom = found + 1;
        }
        if (match >= 0) {
          from = match;
          to = match + partial.selectedCode.length;
        }
      }
      const replacement = appliedReplacementRef.current;
      const nextFullCode = `${code.slice(0, from)}${replacement}${code.slice(to)}`;
      onApply(replacement, { replaceFrom: from, replaceTo: to });
      setAppliedSnapshot(nextFullCode);
    } else {
      onApply(appliedSnapshot);
    }
    setApplyState("applied");
    showNotice?.("생성된 GML을 에디터에 다시 적용했습니다.");
  }

  function restoreHistoryEntry(entry) {
    if (entry?.snapshot == null || !entry.result) return;
    setPreviousSnapshot(entry.snapshot);
    partialSelectionRef.current = entry.selection || null;
    appliedReplacementRef.current = entry.replacementCode ?? null;
    setAppliedSnapshot(entry.appliedSnapshot || entry.result.code);
    setResult(entry.result);
    onApply(entry.snapshot);
    setApplyState("reverted");
    showNotice?.("이전 생성 결과의 기준 코드로 복원했습니다.");
  }

  if (!open) return null;

  const fixableDiagnostics = (diagnostics || []).filter((item) =>
    item.severity === "error" || item.severity === "warning"
  );
  const firstDiagnostic = fixableDiagnostics[0];

  return (
    <aside
      className="ml-0 flex shrink-0 flex-col overflow-y-auto rounded-[4px] border border-[#424242] bg-[#282828]"
      style={{ width: width || 350, overscrollBehavior: "contain" }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[#141414] px-3">
        <Bot size={16} className="text-[#75D69C]" />
        <div>
          <div className="text-[12px] font-bold text-[#EFEFEF]">AI GML 생성</div>
          <div className="text-[9px] text-[#8E9A91]">GameMaker 2.3+ GML</div>
        </div>
        <button type="button" onClick={onClose} className="ml-auto grid h-7 w-7 place-items-center rounded-[3px] text-[#AFAFAF] hover:bg-[#3A3A3A]" aria-label="AI 패널 닫기">
          <X size={15} />
        </button>
      </header>

      {fixableDiagnostics.length > 0 && (
        <div className="m-2 rounded-[4px] border border-[#774040] bg-[#4A2424] p-2">
          <div className="flex items-start gap-2 text-[10px] text-[#FFAAAA]">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <div className="min-w-0">
              <div className="font-bold">GML 린트 문제 {fixableDiagnostics.length}건</div>
              {firstDiagnostic && (
                <div className="mt-1 max-h-16 overflow-y-auto whitespace-pre-wrap break-words text-[9px] leading-4">
                  {firstDiagnostic.line ? `Ln ${firstDiagnostic.line}: ` : ""}{firstDiagnostic.message}
                </div>
              )}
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
        <GmAiThinkingLevelControl
          value={thinkingLevel}
          onChange={setThinkingLevel}
          model={model}
          onModelChange={updateModel}
          modelDisabled={generating}
          className="mb-2"
        />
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
          placeholder="예: 탑다운 이동과 충돌 판정을 추가해줘"
          className="h-[132px] w-full resize-none rounded-[4px] border border-[#454545] bg-[#1D1D1D] p-2.5 text-[11px] leading-5 text-[#E4E4E4] outline-none focus:border-[#4FAE74]"
        />
        {selection && !selection.empty && selection.selectedText && (
          <div className="mt-2 rounded-[4px] border border-[#4A5F68] bg-[#26343A] px-2 py-1.5">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <div className="text-[9px] font-bold text-[#BFD6DF]">
                  선택됨 · L{selection.startLine}:{selection.startColumn} ~ L{selection.endLine}:{selection.endColumn}
                  {" "}({selection.lineCount}줄, {selection.selectedText.length}자)
                </div>
                <div className="mt-1 truncate font-mono text-[9px] text-[#9FB0B7]" title={selection.selectedText}>
                  {selection.selectedText.split(/\r\n|\r|\n/).find((line) => line.trim())?.trim() || "(빈 선택)"}
                </div>
              </div>
              <button
                type="button"
                onClick={onClearSelection}
                className="grid h-5 w-5 shrink-0 place-items-center rounded-[3px] text-[#9FB0B7] hover:bg-[#38505A] hover:text-[#E4F1F5]"
                aria-label="선택 해제"
                title="선택 해제"
              >
                <X size={12} />
              </button>
            </div>
          </div>
        )}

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

      {(result || previousSnapshot !== null) && (
        <div className="border-b border-[#171717] p-3">
          {result && (
            <div className="mb-2 flex items-start gap-2">
              <Check size={14} className="mt-0.5 shrink-0 text-[#75D69C]" />
              <p className="text-[10px] leading-4 text-[#DCDCDC]">{result.summary}</p>
            </div>
          )}
          <div className="flex gap-2">
            {applyState === "pending" && appliedSnapshot !== null && (
              <button type="button" onClick={reapplyOrApplyResult} className="primary-button h-8 flex-1 !min-h-8 text-[10px]">
                에디터에 적용
              </button>
            )}
            {applyState === "applied" && previousSnapshot !== null && (
              <button type="button" onClick={restoreAppliedResult} className="secondary-button h-8 flex-1 !min-h-8 text-[10px]">
                <RotateCcw size={12} /> 이전 코드로 복원
              </button>
            )}
            {applyState === "reverted" && appliedSnapshot !== null && (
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
