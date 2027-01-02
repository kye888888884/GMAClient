import { geminiRequest } from "../auth/gemini";
import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Bot,
  ChevronDown,
  ChevronRight,
  Loader2,
  Paperclip,
  RotateCcw,
  Sparkles,
  X
} from "lucide-react";
import GmObjectEventIcon from "./GmObjectEventIcon";
import GmAiThinkingLevelControl, {
  GM_AI_MODEL_STORAGE_KEYS,
  readGmAiModel,
  readGmAiThinkingLevel,
  writeGmAiModel
} from "./GmAiThinkingLevelControl";

type ObjectEventChange = {
  action: "create" | "update" | "delete";
  eventType: number;
  eventNum: number;
  collisionObjectName?: string | null;
  reason?: string;
  code: string;
  fileName: string;
  label: string;
  previousCode: string;
  diagnosticCount?: number;
  diagnostics?: Array<{ severity?: string; message?: string }>;
};

type AttachedFile = {
  type: "script" | "object" | "sprite" | "sound";
  name: string;
  path?: string;
};

type Props = {
  open: boolean;
  onClose: () => void;
  objectName: string;
  detail: any;
  activeEvent?: any | null;
  width: number;
  projectAssets: {
    scripts?: string[];
    objects?: string[];
    sprites?: string[];
    sounds?: string[];
  };
  beforeApply?: () => Promise<boolean>;
  onApplied: (data: any, changes: ObjectEventChange[]) => void;
  onRolledBack: (data: any) => void;
  showNotice?: (message: string) => void;
};

function buildLineDiff(previousCode: string, nextCode: string) {
  const before = String(previousCode || "").split(/\r\n|\r|\n/);
  const after = String(nextCode || "").split(/\r\n|\r|\n/);
  const commonPrefix = [];
  while (commonPrefix.length < before.length && commonPrefix.length < after.length &&
    before[commonPrefix.length] === after[commonPrefix.length]) {
    commonPrefix.push(before[commonPrefix.length]);
  }
  let beforeSuffix = before.length - 1;
  let afterSuffix = after.length - 1;
  while (beforeSuffix >= commonPrefix.length && afterSuffix >= commonPrefix.length &&
    before[beforeSuffix] === after[afterSuffix]) {
    beforeSuffix--;
    afterSuffix--;
  }
  const rows: Array<{ type: "equal" | "remove" | "add"; text: string }> = [];
  for (let index = 0; index < commonPrefix.length; index++) rows.push({ type: "equal", text: commonPrefix[index] });
  for (let index = commonPrefix.length; index <= beforeSuffix; index++) rows.push({ type: "remove", text: before[index] });
  for (let index = commonPrefix.length; index <= afterSuffix; index++) rows.push({ type: "add", text: after[index] });
  for (let index = beforeSuffix + 1; index < before.length; index++) {
    if (index > afterSuffix) rows.push({ type: "equal", text: before[index] });
  }
  return rows;
}

export default function GmObjectAiPanel({
  open,
  onClose,
  objectName,
  detail,
  activeEvent,
  width,
  projectAssets,
  beforeApply,
  onApplied,
  onRolledBack,
  showNotice
}: Props) {
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState(() => readGmAiModel(GM_AI_MODEL_STORAGE_KEYS.object));
  const [thinkingLevel, setThinkingLevel] = useState(readGmAiThinkingLevel);
  const updateModel = (nextModel: string) => {
    setModel(nextModel);
    writeGmAiModel(GM_AI_MODEL_STORAGE_KEYS.object, nextModel);
  };
  const [generating, setGenerating] = useState(false);
  const [applying, setApplying] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const [error, setError] = useState("");
  const [summary, setSummary] = useState("");
  const [changes, setChanges] = useState<ObjectEventChange[]>([]);
  const [selectedFiles, setSelectedFiles] = useState<Set<string>>(new Set());
  const [expandedFiles, setExpandedFiles] = useState<Set<string>>(new Set());
  const [attachments, setAttachments] = useState<AttachedFile[]>([]);
  const [attachmentOpen, setAttachmentOpen] = useState(false);
  const [history, setHistory] = useState<Array<{ role: "user" | "assistant"; content: string }>>([]);
  const [appliedSnapshot, setAppliedSnapshot] = useState<any>(null);
  const [appliedSnapshotId, setAppliedSnapshotId] = useState<string | null>(null);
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
    setSelectedFiles(new Set());
    setExpandedFiles(new Set());
    setAttachments([]);
    setAttachmentOpen(false);
    setHistory([]);
    setAppliedSnapshot(null);
    setAppliedSnapshotId(null);
  }, [objectName]);

  useEffect(() => () => {
    generateControllerRef.current?.abort();
  }, []);

  const toggleSelected = (fileName: string) => {
    setSelectedFiles((current) => {
      const next = new Set(current);
      if (next.has(fileName)) next.delete(fileName);
      else next.add(fileName);
      return next;
    });
  };

  const toggleExpanded = (fileName: string) => {
    setExpandedFiles((current) => {
      const next = new Set(current);
      if (next.has(fileName)) next.delete(fileName);
      else next.add(fileName);
      return next;
    });
  };

  const generate = async () => {
    const requestPrompt = prompt.trim();
    if (!requestPrompt) {
      setError("생성할 오브젝트 작업을 입력해 주세요.");
      promptRef.current?.focus();
      return;
    }
    generateControllerRef.current?.abort();
    const controller = new AbortController();
    generateControllerRef.current = controller;
    setGenerating(true);
    setError("");
    try {
      const response = await geminiRequest(`/local/objects/${encodeURIComponent(objectName)}/ai/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          prompt: requestPrompt,
          model,
          thinkingLevel,
          history,
          attachedFiles: attachments,
          activeEventFileName: activeEvent?.fileName
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "오브젝트 AI 생성에 실패했습니다.");
      window.dispatchEvent(new Event("ai-credits-refresh"));
      if (generateControllerRef.current !== controller) return;
      const nextChanges: ObjectEventChange[] = Array.isArray(data.changes) ? data.changes : [];
      setSummary(typeof data.summary === "string" ? data.summary : "변경안을 생성했습니다.");
      setChanges(nextChanges);
      setSelectedFiles(new Set(nextChanges.map((change) => change.fileName)));
      setExpandedFiles(new Set());
      setHistory((current) => [
        { role: "assistant" as const, content: typeof data.summary === "string" ? data.summary : "변경안 생성" },
        { role: "user" as const, content: requestPrompt },
        ...current
      ].slice(0, 12));
      setAppliedSnapshot(null);
      setAppliedSnapshotId(null);
    } catch (caught) {
      if (controller.signal.aborted) return;
      setError(caught instanceof Error ? caught.message : "오브젝트 AI 생성에 실패했습니다.");
    } finally {
      if (generateControllerRef.current === controller) {
        setGenerating(false);
        generateControllerRef.current = null;
      }
    }
  };

  const applySelected = async () => {
    const selected = changes.filter((change) => selectedFiles.has(change.fileName));
    if (!selected.length) {
      setError("적용할 변경사항을 하나 이상 선택해 주세요.");
      return;
    }
    if (beforeApply && !await beforeApply()) return;
    setApplying(true);
    setError("");
    try {
      const response = await fetch(`/local/objects/${encodeURIComponent(objectName)}/ai/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          changes: selected.map((change) => ({
            action: change.action,
            eventType: change.eventType,
            eventNum: change.eventNum,
            collisionObjectName: change.collisionObjectName || null,
            code: change.code
          }))
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "오브젝트 변경사항 적용에 실패했습니다.");
      setAppliedSnapshot(data.rollbackSnapshot || null);
      setAppliedSnapshotId(data.snapshotId || null);
      onApplied(data, selected);
      showNotice?.(`${selected.length}개의 오브젝트 이벤트 변경을 적용했습니다.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "오브젝트 변경사항 적용에 실패했습니다.");
    } finally {
      setApplying(false);
    }
  };

  const rollback = async () => {
    if (!appliedSnapshotId && !appliedSnapshot) return;
    setRollingBack(true);
    setError("");
    try {
      const response = await fetch(`/local/objects/${encodeURIComponent(objectName)}/ai/rollback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          snapshotId: appliedSnapshotId,
          rollbackSnapshot: appliedSnapshot
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "오브젝트 변경사항 롤백에 실패했습니다.");
      setAppliedSnapshot(null);
      setAppliedSnapshotId(null);
      onRolledBack(data);
      showNotice?.("적용된 오브젝트 이벤트 변경을 되돌렸습니다.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "오브젝트 변경사항 롤백에 실패했습니다.");
    } finally {
      setRollingBack(false);
    }
  };

  const toggleAttachment = (attachment: AttachedFile) => {
    setAttachments((current) => {
      const exists = current.some((item) => item.type === attachment.type && item.name === attachment.name);
      return exists
        ? current.filter((item) => !(item.type === attachment.type && item.name === attachment.name))
        : [...current, attachment];
    });
  };

  if (!open) return null;

  return (
    <aside
      className="flex h-full shrink-0 flex-col overflow-hidden rounded-[4px] border-l border-[#424242] bg-[#282828]"
      style={{ width, overscrollBehavior: "contain" }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[#141414] px-3">
        <Bot size={16} className="text-[#75D69C]" />
        <div className="min-w-0">
          <div className="truncate text-[12px] font-bold text-[#EFEFEF]">오브젝트 AI 어시스턴트</div>
          <div className="truncate text-[9px] text-[#8E9A91]">멀티 이벤트 생성 · Diff · 롤백</div>
        </div>
        <button type="button" onClick={onClose} className="ml-auto grid h-7 w-7 shrink-0 place-items-center rounded-[3px] text-[#AFAFAF] hover:bg-[#3A3A3A]" aria-label="AI 패널 닫기">
          <X size={15} />
        </button>
      </header>

      <div className="shrink-0 border-b border-[#171717] p-3">
        <div className="mb-2 flex flex-wrap gap-1">
          <span className="rounded-[3px] border border-[#4A5F68] bg-[#26343A] px-1.5 py-1 text-[9px] text-[#C2D8DF]">{objectName}</span>
          <span className="rounded-[3px] border border-[#454545] bg-[#303030] px-1.5 py-1 text-[9px] text-[#CFCFCF]">{detail?.eventList?.length || 0}개 이벤트</span>
          {detail?.parentObjectId?.name && (
            <span className="rounded-[3px] border border-[#454545] bg-[#303030] px-1.5 py-1 text-[9px] text-[#CFCFCF]">Parent {detail.parentObjectId.name}</span>
          )}
        </div>

        <div className="mb-2 flex items-center gap-2">
          <GmAiThinkingLevelControl
            value={thinkingLevel}
            onChange={setThinkingLevel}
            model={model}
            onModelChange={updateModel}
            modelDisabled={generating}
            className="min-w-0 flex-1"
          />
          <div className="relative">
            <button
              type="button"
              onClick={() => setAttachmentOpen((current) => !current)}
              className="secondary-button h-8 !min-h-8 px-2 text-[10px]"
            >
              <Paperclip size={12} /> 첨부
            </button>
            {attachmentOpen && (
              <div className="absolute right-0 top-9 z-20 max-h-[300px] w-[260px] overflow-y-auto rounded-[4px] border border-[#454545] bg-[#262626] p-2 shadow-xl">
                {([
                  ["script", projectAssets.scripts || []],
                  ["object", projectAssets.objects || []],
                  ["sprite", projectAssets.sprites || []],
                  ["sound", projectAssets.sounds || []]
                ] as const).map(([type, names]) => (
                  <div key={type} className="mb-2">
                    <div className="mb-1 text-[9px] font-bold uppercase text-[#888]">{type}</div>
                    {names.slice(0, 40).map((name) => {
                      const attached = attachments.some((item) => item.type === type && item.name === name);
                      return (
                        <button
                          key={`${type}:${name}`}
                          type="button"
                          onClick={() => toggleAttachment({ type, name })}
                          className={`mb-1 flex h-7 w-full items-center rounded-[3px] px-2 text-left text-[10px] ${attached ? "bg-[#31483A] text-[#DFF3E7]" : "text-[#DCDCDC] hover:bg-[#353535]"}`}
                        >
                          <span className="truncate">{name}</span>
                          {attached && <ChevronRight size={11} className="ml-auto" />}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {attachments.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1">
            {attachments.map((attachment) => (
              <button
                key={`${attachment.type}:${attachment.name}`}
                type="button"
                onClick={() => toggleAttachment(attachment)}
                className="flex h-6 items-center gap-1 rounded-[3px] border border-[#4A5F68] bg-[#26343A] px-1.5 text-[9px] text-[#C4D7DE]"
              >
                {attachment.type}/{attachment.name} <X size={10} />
              </button>
            ))}
          </div>
        )}

        <textarea
          ref={promptRef}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void generate();
            }
          }}
          placeholder="오브젝트의 여러 이벤트를 함께 수정할 작업을 입력하세요"
          className="h-[92px] w-full resize-none rounded-[4px] border border-[#454545] bg-[#1D1D1D] p-2.5 text-[11px] leading-5 text-[#E4E4E4] outline-none focus:border-[#4FAE74]"
        />
        <div className="mt-2 flex flex-wrap gap-1">
          {["현재 이벤트 리팩토링", "메모리 누수(Clean Up) 점검", "디버그 정보 Draw GUI 추가"].map((chip) => (
            <button
              key={chip}
              type="button"
              onClick={() => setPrompt(chip)}
              className="h-7 rounded-[3px] border border-[#454545] bg-[#303030] px-2 text-[9px] text-[#CFCFCF] hover:bg-[#383838]"
            >
              {chip}
            </button>
          ))}
        </div>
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
          {generating ? "생성 중..." : "이벤트 변경안 생성"}
        </button>
      </div>

      {summary && (
        <div className="shrink-0 border-b border-[#171717] p-3">
          <div className="text-[10px] leading-4 text-[#DCDCDC]">{summary}</div>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
        {changes.map((change) => {
          const expanded = expandedFiles.has(change.fileName);
          const selected = selectedFiles.has(change.fileName);
          const diff = buildLineDiff(change.previousCode, change.code);
          const actionLabel = change.action === "create" ? "신규 생성" : change.action === "update" ? "수정" : "삭제";
          const actionClass = change.action === "create"
            ? "border-[#4B6357] bg-[#2C4437] text-[#75D69C]"
            : change.action === "update"
              ? "border-[#4A6178] bg-[#2C3E4D] text-[#8EC5E8]"
              : "border-[#775050] bg-[#4A3030] text-[#FFAAAA]";
          return (
            <article key={change.fileName} className="mb-2 overflow-hidden rounded-[4px] border border-[#454545] bg-[#303030]">
              <div className="flex min-h-10 items-start gap-2 px-2 py-2">
                <input
                  type="checkbox"
                  checked={selected}
                  onChange={() => toggleSelected(change.fileName)}
                  className="mt-1 h-3.5 w-3.5 shrink-0"
                />
                <button type="button" onClick={() => toggleExpanded(change.fileName)} className="flex min-w-0 flex-1 items-start gap-2 text-left">
                  {expanded ? <ChevronDown size={13} className="mt-0.5 shrink-0" /> : <ChevronRight size={13} className="mt-0.5 shrink-0" />}
                  <GmObjectEventIcon eventType={change.eventType} size={16} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[11px] font-semibold text-[#EFEFEF]">{change.label} ({change.fileName})</span>
                    {change.reason && <span className="mt-1 block text-[9px] leading-4 text-[#AAAAAA]">{change.reason}</span>}
                  </span>
                </button>
                <span className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 text-[9px] ${actionClass}`}>{actionLabel}</span>
                {Number(change.diagnosticCount || 0) > 0 && (
                  <span className="shrink-0 rounded-[2px] border border-[#775050] bg-[#4A3030] px-1.5 py-0.5 text-[9px] text-[#FFAAAA]">
                    경고 {change.diagnosticCount}
                  </span>
                )}
              </div>
              {expanded && (
                <div className="border-t border-[#454545] bg-[#1E1E1E] p-2">
                  {change.diagnostics && change.diagnostics.length > 0 && (
                    <div className="mb-2 flex items-start gap-1.5 rounded-[3px] border border-[#775050] bg-[#392828] p-2 text-[9px] text-[#FFBBBB]">
                      <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                      <span className="line-clamp-3">{change.diagnostics.map((item) => item.message).join(" · ")}</span>
                    </div>
                  )}
                  {change.action === "create" ? (
                    <pre className="max-h-[320px] overflow-auto whitespace-pre-wrap break-words rounded-[3px] bg-[#26372B] p-2 text-[9px] leading-4 text-[#C4E5D0]">{change.code}</pre>
                  ) : (
                    <div className="max-h-[320px] overflow-auto rounded-[3px] font-mono text-[9px] leading-4">
                      {diff.map((row, index) => (
                        <div
                          key={`${row.type}-${index}`}
                          className={
                            row.type === "add"
                              ? "whitespace-pre-wrap bg-[#24382B] px-2 text-[#BDE5CA]"
                              : row.type === "remove"
                                ? "whitespace-pre-wrap bg-[#402828] px-2 text-[#F0B0B0]"
                                : "whitespace-pre-wrap px-2 text-[#B8B8B8]"
                          }
                        >
                          {row.type === "add" ? "+" : row.type === "remove" ? "-" : " "} {row.text || " "}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </article>
          );
        })}
        {changes.length === 0 && (
          <div className="grid h-32 place-items-center text-center text-[10px] leading-5 text-[#777]">
            이벤트 변경안을 생성하면<br />여기에 카드가 표시됩니다.
          </div>
        )}
      </div>

      <footer className="shrink-0 border-t border-[#171717] p-3">
        <button
          type="button"
          disabled={applying || selectedFiles.size === 0}
          onClick={() => void applySelected()}
          className="primary-button h-9 w-full !min-h-9 text-[10px]"
        >
          {applying ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
          선택한 변경사항 적용 ({selectedFiles.size}개)
        </button>
        {(appliedSnapshotId || appliedSnapshot) && (
          <button
            type="button"
            disabled={rollingBack}
            onClick={() => void rollback()}
            className="secondary-button mt-2 h-8 w-full !min-h-8 text-[10px]"
          >
            {rollingBack ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}
            적용 되돌리기 (원클릭 롤백)
          </button>
        )}
        {history.length > 0 && (
          <div className="mt-2 text-[9px] text-[#777]">최근 요청 {history.length}건</div>
        )}
      </footer>
    </aside>
  );
}
