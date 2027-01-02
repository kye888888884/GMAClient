import { geminiRequest } from "../auth/gemini";
import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Bot,
  ChevronDown,
  ChevronRight,
  Loader2,
  RotateCcw,
  Sparkles,
  X
} from "lucide-react";
import GmAiThinkingLevelControl, {
  GM_AI_MODEL_STORAGE_KEYS,
  readGmAiModel,
  readGmAiThinkingLevel,
  writeGmAiModel
} from "./GmAiThinkingLevelControl";

type TimelineMoment = {
  moment: number;
  code: string;
  description?: string;
};

type TimelineChange = {
  action: "create" | "update" | "delete" | "move";
  moment: number;
  newMoment?: number;
  description?: string;
  code?: string;
  summary?: string;
  reason?: string;
  previousCode?: string;
  diagnostics?: Array<{ severity?: string; message?: string }>;
  diagnosticCount?: number;
};

type Props = {
  open: boolean;
  onClose: () => void;
  timelineName: string;
  moments: TimelineMoment[];
  activeMoment: number | null;
  width: number;
  beforeApply?: () => Promise<boolean>;
  onApplied: (data: any, changes: TimelineChange[]) => void;
  onRolledBack: (data: any) => void;
  showNotice?: (message: string) => void;
};

function buildLineDiff(previousCode: string, nextCode: string) {
  const before = String(previousCode || "").split(/\r\n|\r|\n/);
  const after = String(nextCode || "").split(/\r\n|\r|\n/);
  const prefix: string[] = [];
  while (prefix.length < before.length && prefix.length < after.length
    && before[prefix.length] === after[prefix.length]) {
    prefix.push(before[prefix.length]);
  }
  let beforeSuffix = before.length - 1;
  let afterSuffix = after.length - 1;
  while (beforeSuffix >= prefix.length && afterSuffix >= prefix.length
    && before[beforeSuffix] === after[afterSuffix]) {
    beforeSuffix--;
    afterSuffix--;
  }
  const rows: Array<{ type: "equal" | "remove" | "add"; text: string }> = [];
  for (let index = 0; index < prefix.length; index += 1) rows.push({ type: "equal", text: prefix[index] });
  for (let index = prefix.length; index <= beforeSuffix; index += 1) rows.push({ type: "remove", text: before[index] });
  for (let index = prefix.length; index <= afterSuffix; index += 1) rows.push({ type: "add", text: after[index] });
  for (let index = beforeSuffix + 1; index < before.length; index += 1) rows.push({ type: "equal", text: before[index] });
  return rows;
}

function changeKey(change: TimelineChange) {
  return `${change.action}:${change.moment}:${change.newMoment ?? ""}`;
}

export default function GmTimelineAiPanel({
  open,
  onClose,
  timelineName,
  moments,
  activeMoment,
  width,
  beforeApply,
  onApplied,
  onRolledBack,
  showNotice
}: Props) {
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState(() => readGmAiModel(GM_AI_MODEL_STORAGE_KEYS.timeline));
  const [thinkingLevel, setThinkingLevel] = useState(readGmAiThinkingLevel);
  const updateModel = (nextModel: string) => {
    setModel(nextModel);
    writeGmAiModel(GM_AI_MODEL_STORAGE_KEYS.timeline, nextModel);
  };
  const [generating, setGenerating] = useState(false);
  const [applying, setApplying] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const [error, setError] = useState("");
  const [summary, setSummary] = useState("");
  const [changes, setChanges] = useState<TimelineChange[]>([]);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set());
  const [orderWarnings, setOrderWarnings] = useState<Array<any>>([]);
  const [diagnostics, setDiagnostics] = useState<Array<any>>([]);
  const [snapshot, setSnapshot] = useState<any>(null);
  const [snapshotId, setSnapshotId] = useState<string | null>(null);
  const [history, setHistory] = useState<Array<{ role: "user" | "assistant"; content: string }>>([]);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const generateControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    generateControllerRef.current?.abort();
    generateControllerRef.current = null;
    setGenerating(false);
    setError("");
    setPrompt("");
    setSummary("");
    setChanges([]);
    setSelectedKeys(new Set());
    setExpandedKeys(new Set());
    setOrderWarnings([]);
    setDiagnostics([]);
    setSnapshot(null);
    setSnapshotId(null);
    setHistory([]);
  }, [timelineName]);

  useEffect(() => () => generateControllerRef.current?.abort(), []);

  const generate = async () => {
    const requestPrompt = prompt.trim();
    if (!requestPrompt) {
      setError("생성할 타임라인 작업을 입력해 주세요.");
      promptRef.current?.focus();
      return;
    }
    generateControllerRef.current?.abort();
    const controller = new AbortController();
    generateControllerRef.current = controller;
    setGenerating(true);
    setError("");
    try {
      const response = await geminiRequest(`/local/timelines/${encodeURIComponent(timelineName)}/ai/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          prompt: requestPrompt,
          model,
          thinkingLevel,
          activeMoment,
          history
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "타임라인 AI 생성에 실패했습니다.");
      window.dispatchEvent(new Event("ai-credits-refresh"));
      if (generateControllerRef.current !== controller) return;
      const nextChanges: TimelineChange[] = Array.isArray(data.changes) ? data.changes : [];
      setSummary(typeof data.explanation === "string"
        ? data.explanation
        : typeof data.summary === "string"
          ? data.summary
          : "타임라인 변경안을 생성했습니다.");
      setChanges(nextChanges);
      setSelectedKeys(new Set(nextChanges.map(changeKey)));
      setExpandedKeys(new Set());
      setOrderWarnings(Array.isArray(data.orderWarnings) ? data.orderWarnings : []);
      setDiagnostics(Array.isArray(data.diagnostics) ? data.diagnostics : []);
      setHistory((current) => [
        { role: "assistant" as const, content: typeof data.explanation === "string" ? data.explanation : typeof data.summary === "string" ? data.summary : "타임라인 변경안 생성" },
        { role: "user" as const, content: requestPrompt },
        ...current
      ].slice(0, 12));
    } catch (caught) {
      if (controller.signal.aborted) return;
      setError(caught instanceof Error ? caught.message : "타임라인 AI 생성에 실패했습니다.");
    } finally {
      if (generateControllerRef.current === controller) {
        setGenerating(false);
        generateControllerRef.current = null;
      }
    }
  };

  const applySelected = async () => {
    const selected = changes.filter((change) => selectedKeys.has(changeKey(change)));
    if (!selected.length) {
      setError("적용할 모멘트 변경을 하나 이상 선택해 주세요.");
      return;
    }
    if (beforeApply && !await beforeApply()) return;
    setApplying(true);
    setError("");
    try {
      const response = await fetch(`/local/timelines/${encodeURIComponent(timelineName)}/ai/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          changes: selected.map((change) => ({
            action: change.action,
            moment: change.moment,
            newMoment: change.newMoment,
            description: change.description,
            code: change.code,
            summary: change.summary,
            reason: change.reason || change.summary
          }))
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "타임라인 변경사항 적용에 실패했습니다.");
      setSnapshot(data.rollbackSnapshot || null);
      setSnapshotId(data.snapshotId || null);
      onApplied(data, selected);
      showNotice?.(`${selected.length}개 모멘트 변경을 적용했습니다.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "타임라인 변경사항 적용에 실패했습니다.");
    } finally {
      setApplying(false);
    }
  };

  const rollback = async () => {
    if (!snapshotId && !snapshot) return;
    setRollingBack(true);
    setError("");
    try {
      const response = await fetch(`/local/timelines/${encodeURIComponent(timelineName)}/ai/rollback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ snapshotId, rollbackSnapshot: snapshot })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "타임라인 변경사항 되돌리기에 실패했습니다.");
      setSnapshot(null);
      setSnapshotId(null);
      onRolledBack(data);
      showNotice?.("적용된 타임라인 변경을 되돌렸습니다.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "타임라인 변경사항 되돌리기에 실패했습니다.");
    } finally {
      setRollingBack(false);
    }
  };

  if (!open) return null;

  return (
    <aside
      className="flex h-full shrink-0 flex-col overflow-hidden border-l border-[#424242] bg-[#282828]"
      style={{ width, overscrollBehavior: "contain" }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[#141414] px-3">
        <Bot size={16} className="text-[#75D69C]" />
        <div className="min-w-0">
          <div className="truncate text-[12px] font-bold text-[#EFEFEF]">타임라인 AI 어시스턴트</div>
          <div className="truncate text-[9px] text-[#8E9A91]">멀티 모멘트 · Diff · 시간순 검사</div>
        </div>
        <button type="button" onClick={onClose} className="ml-auto grid h-7 w-7 shrink-0 place-items-center rounded-[3px] text-[#AFAFAF] hover:bg-[#3A3A3A]" aria-label="AI 패널 닫기">
          <X size={15} />
        </button>
      </header>

      <div className="shrink-0 border-b border-[#171717] p-3">
        <div className="mb-2 flex flex-wrap gap-1">
          <span className="rounded-[3px] border border-[#4A5F68] bg-[#26343A] px-1.5 py-1 text-[9px] text-[#C2D8DF]">{timelineName}</span>
          <span className="rounded-[3px] border border-[#454545] bg-[#303030] px-1.5 py-1 text-[9px] text-[#CFCFCF]">{moments.length}개 모멘트</span>
          {activeMoment !== null && (
            <span className="rounded-[3px] border border-[#454545] bg-[#303030] px-1.5 py-1 text-[9px] text-[#CFCFCF]">Active {activeMoment}</span>
          )}
        </div>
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
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              void generate();
            }
          }}
          placeholder={"예: 0스텝에서 변수 초기화하고 30, 60, 90스텝에 탄막 발사 패턴을 추가해줘"}
          className="h-[92px] w-full resize-none rounded-[4px] border border-[#454545] bg-[#1D1D1D] p-2.5 text-[11px] leading-5 text-[#E4E4E4] outline-none focus:border-[#4FAE74]"
        />
        {error && (
          <div className="mt-2 rounded-[3px] border border-[#774040] bg-[#4A2424] px-2 py-1.5 text-[9px] text-[#FFAAAA]">{error}</div>
        )}
        <button
          type="button"
          disabled={generating}
          onClick={() => void generate()}
          className="primary-button mt-3 h-9 w-full !min-h-9 text-[11px]"
        >
          {generating ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
          {generating ? "생성 중..." : "모멘트 변경안 생성"}
        </button>
      </div>

      {(summary || orderWarnings.length > 0 || diagnostics.length > 0) && (
        <div className="shrink-0 border-b border-[#171717] p-3">
          {summary && <div className="text-[10px] leading-4 text-[#DCDCDC]">{summary}</div>}
          {orderWarnings.length > 0 && (
            <div className="mt-2 flex items-start gap-2 rounded-[3px] border border-[#76633A] bg-[#4A4026] px-2 py-1.5 text-[9px] text-[#E7D18A]">
              <AlertTriangle size={12} className="mt-0.5 shrink-0" />
              시간순 초기화 경고 {orderWarnings.length}건
            </div>
          )}
          {diagnostics.length > 0 && (
            <div className="mt-2 rounded-[3px] border border-[#774040] bg-[#4A2424] px-2 py-1.5 text-[9px] text-[#FFAAAA]">
              GML 린트 진단 {diagnostics.length}건
            </div>
          )}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
        {changes.map((change) => {
          const key = changeKey(change);
          const expanded = expandedKeys.has(key);
          const selected = selectedKeys.has(key);
          const targetMoment = change.action === "move" ? change.newMoment ?? change.moment : change.moment;
          const actionLabel = change.action === "create" ? "+ Moment" : change.action === "update" ? "~ Moment" : change.action === "delete" ? "- Moment" : "↔ Moment";
          const diff = buildLineDiff(change.previousCode || "", change.action === "delete" ? "" : change.code || "");
          const changeWarnings = orderWarnings.filter((warning) =>
            warning.moment === change.moment ||
            warning.moment === targetMoment ||
            warning.initializedAt === targetMoment
          );
          const changeDiagnostics = (change.diagnostics || []).filter((diagnostic) =>
            (diagnostic as any)?.moment === change.moment ||
            (diagnostic as any)?.moment === targetMoment
          );
          return (
            <article key={key} className="mb-2 overflow-hidden rounded-[4px] border border-[#454545] bg-[#303030]">
              <div className="flex min-h-10 items-start gap-2 px-2 py-2">
                <input
                  type="checkbox"
                  checked={selected}
                  onChange={() => setSelectedKeys((current) => {
                    const next = new Set(current);
                    if (next.has(key)) next.delete(key);
                    else next.add(key);
                    return next;
                  })}
                  className="mt-1 h-3.5 w-3.5 shrink-0"
                />
                <button type="button" onClick={() => setExpandedKeys((current) => {
                  const next = new Set(current);
                  if (next.has(key)) next.delete(key);
                  else next.add(key);
                  return next;
                })} className="flex min-w-0 flex-1 items-start gap-2 text-left">
                  {expanded ? <ChevronDown size={13} className="mt-0.5 shrink-0" /> : <ChevronRight size={13} className="mt-0.5 shrink-0" />}
                  <span className="min-w-0 flex-1 text-[10px] text-[#DCDCDC]">
                    <b>{actionLabel} {targetMoment}</b>
                    {change.action === "move" && <span className="text-[#9E9E9E]"> (from {change.moment})</span>}
                    {change.description && <span className="mt-1 block truncate text-[#BFD7C7]">Description: {change.description}</span>}
                    {(change.reason || change.summary) && <span className="mt-1 block truncate text-[#AFAFAF]">{change.reason || change.summary}</span>}
                    {(changeWarnings.length > 0 || changeDiagnostics.length > 0) && (
                      <span className="mt-1 flex items-center gap-1 text-[#E7D18A]">
                        <AlertTriangle size={11} />
                        {changeWarnings.length > 0 ? `시간순 경고 ${changeWarnings.length}` : `GML 진단 ${changeDiagnostics.length}`}
                      </span>
                    )}
                  </span>
                </button>
              </div>
              {expanded && (
                <div className="border-t border-[#414141] bg-[#202020] p-2">
                  {changeWarnings.length > 0 && (
                    <div className="mb-2 flex items-center gap-1 text-[9px] text-[#E7D18A]">
                      <AlertTriangle size={11} />
                      {changeWarnings.map((warning) => warning.message).join(" / ")}
                    </div>
                  )}
                  {changeDiagnostics.length > 0 && (
                    <div className="mb-2 flex items-center gap-1 text-[9px] text-[#FFAAAA]">
                      <AlertTriangle size={11} />
                      {changeDiagnostics.map((diagnostic) => diagnostic.message).join(" / ")}
                    </div>
                  )}
                  {diff.map((row, index) => (
                    <div
                      key={`${key}-diff-${index}`}
                      className={`overflow-hidden whitespace-pre-wrap break-all font-mono text-[9px] leading-4 ${
                        row.type === "remove" ? "bg-[#4A2525] text-[#FFAAAA]" :
                        row.type === "add" ? "bg-[#244333] text-[#A8DDBB]" : "text-[#AFAFAF]"
                      }`}
                    >
                      {row.type === "remove" ? "- " : row.type === "add" ? "+ " : "  "}{row.text}
                    </div>
                  ))}
                </div>
              )}
            </article>
          );
        })}
        {changes.length === 0 && (
          <p className="text-[10px] text-[#777]">생성된 모멘트 변경안이 없습니다.</p>
        )}
      </div>

      <footer className="flex shrink-0 gap-2 border-t border-[#171717] p-3">
        <button type="button" disabled={applying || !selectedKeys.size} onClick={() => void applySelected()} className="primary-button h-8 min-w-0 flex-1 !min-h-8 text-[10px]">
          {applying ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />} 적용
        </button>
        <button type="button" disabled={rollingBack || (!snapshotId && !snapshot)} onClick={() => void rollback()} className="secondary-button h-8 min-w-0 flex-1 !min-h-8 text-[10px]">
          {rollingBack ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />} 되돌리기
        </button>
      </footer>
    </aside>
  );
}
