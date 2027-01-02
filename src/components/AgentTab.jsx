import { useAgentChanges } from "../utils/agentChanges";
import { useAuth } from "../auth/AuthContext";
import { clearToken, currentToken } from "../auth/remote";
import { geminiCredentials, geminiMode, geminiRequest } from "../auth/gemini";
import { useTabEffect } from "../utils/tabActivity";
import { useEffect, useMemo, useRef, useState } from "react";
import AgentComposer from "./AgentComposer";
import { GM_AI_MODEL_STORAGE_KEYS, readGmAiModel, writeGmAiModel } from "./GmAiThinkingLevelControl";
import { captureShaderPreviewPng } from "../utils/gmShaderPreview3d";
import AgentAttachmentPicker from "./AgentAttachmentPicker";
import { activeTurns, chatWindow, contextHistory } from "../../project/agentContext";
import { createPortal } from "react-dom";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  Loader2,
  MessageSquare,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Search,
  Trash2,
  X
} from "lucide-react";
import { formatGmFileLabel } from "../utils/gmFileLabel";

function normalizeProjectPath(filePath) {
  return String(filePath || "").replace(/\\/g, "/").replace(/^\.\//, "");
}

async function fetchJsonResponse(response) {
  const contentType = String(response.headers.get("content-type") || "").toLowerCase();
  const text = await response.text();
  if (!contentType.includes("application/json")) {
    throw new Error(`HTTP ${response.status} ${response.statusText || ""}: ${text.slice(0, 120)}`.trim());
  }
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`HTTP ${response.status}: invalid JSON: ${text.slice(0, 120)}`);
  }
}

async function readSseResponse(response, onEvent) {
  if (!response.body) {
    return fetchJsonResponse(response);
  }
  const contentType = String(response.headers.get("content-type") || "").toLowerCase();
  if (!contentType.includes("text/event-stream")) {
    return fetchJsonResponse(response);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finalData = null;

  const parseBlock = (block) => {
    let eventName = "message";
    let dataText = "";
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("event:")) eventName = line.slice(6).trim();
      if (line.startsWith("data:")) dataText += `${line.slice(5).trim()}\n`;
    }
    if (!dataText.trim()) return;
    let data;
    try {
      data = JSON.parse(dataText.trim());
    } catch (error) {
      throw new Error(`SSE 데이터가 유효한 JSON이 아닙니다: ${String(error)}; data=${dataText.trim().slice(0, 120)}`);
    }
    onEvent?.(eventName, data);
    if (eventName === "final") finalData = data;
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    buffer = buffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    let separator = buffer.indexOf("\n\n");
    while (separator >= 0) {
      parseBlock(buffer.slice(0, separator));
      buffer = buffer.slice(separator + 2);
      separator = buffer.indexOf("\n\n");
    }
  }
  buffer = `${buffer}${decoder.decode()}`;
  if (buffer.trim()) parseBlock(buffer.trim());
  if (!finalData) throw new Error("스트림이 종료되었지만 final 이벤트를 받지 못했습니다.");
  return finalData;
}

function makeProjectChatKey(projectMap) {
  const yypPath = normalizeProjectPath(projectMap?.yypPath);
  const projectName = String(projectMap?.projectName || "").trim();
  const projectKey = yypPath || projectName || "default";
  return `gm_assistant_chat_${encodeURIComponent(projectKey)}`;
}

function extractFollowupFilePaths(prompt, conversation) {
  if (!/(그렇게 수정|적용할 수 있게|그대로 적용|이대로 수정|그렇게 고쳐|그렇게 해줘)/.test(prompt)) return [];
  const source = [...conversation].slice(-8).reverse()
    .map((turn) => {
      if (turn.role === "user") return `${turn.content || ""} ${JSON.stringify(turn.attachments || [])}`;
      if (turn.applyState?.status === "applied") return turn.data?.appliedSummary || turn.data?.reply || "";
      return `${turn.content || ""} ${turn.data?.reply || ""} ${JSON.stringify(turn.data?.actions || [])}`;
    })
    .join("\n");
  const paths = new Set();
  for (const match of source.matchAll(/(?:^|[\s`[(])((?:objects|scripts)\/[A-Za-z0-9_./-]+\.gml)\b/g)) {
    paths.add(normalizeProjectPath(match[1]));
  }
  return [...paths];
}

function DiffView({ original = "", proposed = "" }) {
  const [open, setOpen] = useState(false);
  const before = String(original || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const after = String(proposed || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");

  function buildUnifiedDiff(oldLines, newLines, contextLines = 4) {
    const matrix = Array.from({ length: oldLines.length + 1 }, () =>
      Array(newLines.length + 1).fill(0)
    );
    for (let i = oldLines.length - 1; i >= 0; i -= 1) {
      for (let j = newLines.length - 1; j >= 0; j -= 1) {
        matrix[i][j] = oldLines[i] === newLines[j]
          ? matrix[i + 1][j + 1] + 1
          : Math.max(matrix[i + 1][j], matrix[i][j + 1]);
      }
    }
    const operations = [];
    let i = 0;
    let j = 0;
    while (i < oldLines.length || j < newLines.length) {
      if (i < oldLines.length && j < newLines.length && oldLines[i] === newLines[j]) {
        operations.push({ type: " ", oldIndex: i, newIndex: j, text: oldLines[i] });
        i += 1;
        j += 1;
      } else if (j < newLines.length && (i === oldLines.length || matrix[i][j + 1] >= matrix[i + 1][j])) {
        operations.push({ type: "+", oldIndex: i, newIndex: j, text: newLines[j] });
        j += 1;
      } else {
        operations.push({ type: "-", oldIndex: i, newIndex: j, text: oldLines[i] });
        i += 1;
      }
    }
    const changedIndexes = operations.map((op, index) => op.type === " " ? -1 : index).filter((index) => index >= 0);
    if (!changedIndexes.length) return [];
    const ranges = [];
    for (const changedIndex of changedIndexes) {
      const start = Math.max(0, changedIndex - contextLines);
      const end = Math.min(operations.length - 1, changedIndex + contextLines);
      const previous = ranges[ranges.length - 1];
      if (previous && start <= previous.end + 1) previous.end = Math.max(previous.end, end);
      else ranges.push({ start, end });
    }
    return ranges.map((range) => operations.slice(range.start, range.end + 1));
  }

  const hunks = buildUnifiedDiff(before, after);
  const lineCount = before.length === after.length && before.every((line, index) => line === after[index])
    ? 0
    : Math.max(before.length, after.length);

  return (
    <div className="overflow-hidden rounded-[4px] border border-[#424242]">
      <button type="button" onClick={() => setOpen((value) => !value)} className="flex w-full items-center gap-2 bg-[#222222] px-3 py-2 text-left text-xs text-[#DCDCDC]">
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        코드 변경 Diff
        <span className="ml-auto text-[10px] text-[#6E6E6E]">{lineCount ? `${lineCount} lines` : "변경 없음"}</span>
      </button>
      {open && (
        <div className="max-h-72 overflow-auto bg-[#1E1E1E] p-2 font-mono text-[11px] leading-5">
          {!hunks.length && <div className="text-[#9E9E9E]">변경 사항이 없습니다.</div>}
          {hunks.map((hunk, hunkIndex) => (
            <div key={hunkIndex} className="mb-2">
              {hunkIndex > 0 && <div className="my-1 border-t border-[#333333]" />}
              {hunk.map((op, index) => {
                const lineNumber = op.type === "+" ? op.newIndex + 1 : op.oldIndex + 1;
                if (op.type === " ") return <div key={index} className="text-[#9E9E9E]"><span className="mr-3 text-[#6E6E6E]">{lineNumber}</span>{op.text || ""}</div>;
                if (op.type === "-") return <div key={index} className="bg-[rgba(190,65,65,0.22)] text-[#DCDCDC]"><span className="mr-3 text-[#BE4141]">{lineNumber}</span>- {op.text}</div>;
                return <div key={index} className="bg-[rgba(45,138,86,0.22)] text-[#DCDCDC]"><span className="mr-3 text-[#5CD68D]">{lineNumber}</span>+ {op.text}</div>;
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function MarkdownReply({ reply }) {
  const copyText = (text) => navigator.clipboard.writeText(text);
  return (
    <div className="max-w-none space-y-2 text-sm leading-relaxed text-[#DCDCDC] [&_a]:text-[#5CD68D] [&_blockquote]:border-l-2 [&_blockquote]:border-[#424242] [&_blockquote]:pl-3 [&_blockquote]:text-[#9E9E9E] [&_h1]:mt-3 [&_h1]:mb-2 [&_h1]:text-xl [&_h1]:font-bold [&_h1]:text-[#DCDCDC] [&_h2]:mt-3 [&_h2]:mb-2 [&_h2]:text-lg [&_h2]:font-bold [&_h2]:text-[#DCDCDC] [&_h3]:mt-2 [&_h3]:mb-1 [&_h3]:font-bold [&_h3]:text-[#DCDCDC] [&_ol]:ml-5 [&_ol]:list-decimal [&_ol]:space-y-1 [&_p]:whitespace-pre-wrap [&_strong]:font-semibold [&_strong]:text-[#DCDCDC] [&_table]:w-full [&_table]:border-collapse [&_th]:border [&_th]:border-[#424242] [&_th]:bg-[#333333] [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_td]:border [&_td]:border-[#424242] [&_td]:px-2 [&_td]:py-1 [&_ul]:ml-5 [&_ul]:list-disc [&_ul]:space-y-1">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkBreaks]}
        components={{
          code: ({ className, children, ...props }) => {
            const isBlock = Boolean(className);
            if (isBlock) {
              return <code className={`${className || ""} font-mono text-[12px] text-[#E2B97B]`} {...props}>{children}</code>;
            }
            return (
              <code className="rounded-[2px] bg-[#333333] px-1.5 py-0.5 font-mono text-[0.9em] text-[#E2B97B]" {...props}>
                {children}
              </code>
            );
          },
          pre: ({ children }) => {
            const codeElement = Array.isArray(children) ? children[0] : children;
            const codeText = String(codeElement?.props?.children || "").replace(/\n$/, "");
            const language = codeElement?.props?.className?.replace("language-", "") || "text";
            return (
              <div className="my-3 overflow-hidden rounded-[3px] border border-[#3A3A3A] bg-[#1E1E1E]">
                <div className="flex h-9 items-center border-b border-[#3A3A3A] bg-[#222222] px-3">
                  <span className="font-mono text-[10px] uppercase text-[#9E9E9E]">{language}</span>
                  <button type="button" onClick={() => copyText(codeText)} className="ml-auto flex items-center gap-1 rounded-[2px] px-2 py-1 text-[10px] text-[#9E9E9E] hover:bg-[#333333] hover:text-[#DCDCDC]" title="코드 복사">
                    <Copy size={12} /> 복사
                  </button>
            </div>
                <pre className="overflow-x-auto p-3 font-mono text-[12px] leading-5">{children}</pre>
              </div>
            );
          }
        }}
      >
        {reply || ""}
      </ReactMarkdown>
    </div>
  );
}

function formatTokenShort(value) {
  const tokens = Math.max(0, Number(value || 0));
  if (tokens >= 1000) {
    return `${(tokens / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  }
  return `${tokens}`;
}

function formatTokenCount(totalTokens) {
  return `${formatTokenShort(totalTokens)} tok`;
}

function formatTokenPair(usage) {
  if (!usage) return "";
  const prompt = Number(usage.promptTokens || 0);
  const output = Number(usage.completionTokens || 0);
  if (prompt > 0 || output > 0) {
    return `${formatTokenShort(prompt)}/${formatTokenShort(output)} tok`;
  }
  if (Number(usage.totalTokens || 0) > 0) return formatTokenCount(usage.totalTokens);
  return "";
}

function formatTokenTitle(usage) {
  if (!usage) return undefined;
  const prompt = Number(usage.promptTokens || 0);
  const output = Number(usage.completionTokens || 0);
  const cached = Number(usage.cachedTokens || 0);
  const thoughts = Number(usage.thoughtsTokens || 0);
  const parts = [];
  if (prompt > 0) {
    parts.push(`입력 ${formatTokenShort(prompt)}${cached > 0 ? ` (캐시 ${formatTokenShort(cached)})` : ""}`);
  } else if (cached > 0) {
    parts.push(`캐시 ${formatTokenShort(cached)}`);
  }
  if (output > 0) {
    parts.push(`출력 ${formatTokenShort(output)}${thoughts > 0 ? ` (사고 ${formatTokenShort(thoughts)})` : ""}`);
  }
  return parts.length ? parts.join(" · ") : undefined;
}

async function copyTextToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.cssText = "position:fixed;left:-9999px;top:0";
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand("copy");
      textarea.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

function formatToolTraceMarkdown(trace, restored = false, stopped = false) {
  if (!trace?.length) return "";
  const lines = ["### Tool Trace"];
  trace.forEach((tool, i) => {
    const status = tool.ok == null
      ? (stopped ? "중단" : "실행 중")
      : !tool.ok ? "실패" : restored ? "실행 기록" : tool.saved ? "저장" : "완료";
    const ms = tool.ms != null ? ` · ${tool.ms} ms` : "";
    const step = tool.step != null ? ` · S${tool.step}` : "";
    lines.push(`#### ${i + 1}. [${status}] \`${tool.name}\`${step}${ms}`);
    const argsVal = tool.args ?? tool.argsSummary;
    if (argsVal) {
      const text = typeof argsVal === "string" ? argsVal : JSON.stringify(argsVal, null, 2);
      lines.push("**입력**", "```json", text, "```");
    }
    if (tool.image?.label) lines.push(`> 이미지: ${tool.image.label}`);
    const resVal = tool.result ?? tool.resultSummary;
    if (resVal) {
      const text = typeof resVal === "string" ? resVal : JSON.stringify(resVal, null, 2);
      lines.push("**결과**", "```text", text, "```");
    }
  });
  return lines.join("\n");
}

function formatTurnForCopy(turn) {
  if (!turn) return "";
  if (turn.data?.mode === "compact") {
    return [
      `## [Compact] 약 ${Number(turn.data.before || 0).toLocaleString()} → ${Number(turn.data.after || 0).toLocaleString()} 토큰`,
      turn.data.reply || ""
    ].filter(Boolean).join("\n\n");
  }
  if (turn.role === "user") {
    const header = `## [User]${turn.planOnly ? " (기획만)" : ""}`;
    const parts = [header, turn.content || ""];
    if (turn.attachments?.length) {
      parts.push(`첨부 파일: ${turn.attachments.join(", ")}`);
    }
    return parts.filter(Boolean).join("\n\n");
  }
  const data = turn.data || {};
  const level = data.thinkingLevel || data.reasoningEffort || data.effort;
  const meta = [
    data.model || "Project Agent",
    level ? level.toUpperCase() : "",
    `${Number(turn.elapsed || 0).toFixed(1)}초`,
    formatTokenPair(data.totalUsage),
    data.totalUsage?.cachedTokens > 0 ? `캐시 ${formatTokenShort(data.totalUsage.cachedTokens)}` : "",
    data.totalUsage?.thoughtsTokens > 0 ? `사고 ${formatTokenShort(data.totalUsage.thoughtsTokens)}` : ""
  ].filter(Boolean).join(" · ");
  const restored = data.rolledBack || (data.mode === "error" && data.reply?.includes("변경을 자동 복원했습니다."));
  const parts = [`## [Assistant] (${meta})`];
  if (restored) parts.push("> 상태: 이 요청의 변경이 복원되었습니다.");
  else if (data.mode === "error" && data.transactionId) parts.push("> 상태: 작업 중단 · 저장된 변경 유지");
  if (data.changedPaths?.length) {
    parts.push(`### 변경된 파일 (${data.changedPaths.length})\n${data.changedPaths.map((p) => `- ${p}`).join("\n")}`);
  }
  const traceMd = formatToolTraceMarkdown(data.toolTrace, restored, data.mode === "error");
  if (traceMd) parts.push(traceMd);
  if (data.mode === "clarify") {
    const q = String(data.question || data.text || data.message || data.summary || data.reply || "").trim();
    if (q) parts.push(`### 응답\n${q}`);
    if (data.options?.length) parts.push(`옵션: ${data.options.join(" | ")}`);
  } else if (data.reply) {
    parts.push(`### 응답\n${data.reply}`);
  }
  if (data.actions?.length) {
    parts.push(`### Actions (${data.actions.length})\n\`\`\`json\n${JSON.stringify(data.actions, null, 2)}\n\`\`\``);
  }
  return parts.join("\n\n");
}

const MAX_ATTACHED_IMAGES = 4;
const MAX_TOTAL_IMAGE_B64 = 350_000;
const MAX_SINGLE_IMAGE_B64 = 175_000;

async function decodeImageFile(file) {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      return { source: bitmap, width: bitmap.width, height: bitmap.height, dispose: () => bitmap.close?.() };
    } catch {
      // Fallback to HTMLImageElement below
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("이미지를 불러올 수 없습니다."));
      el.src = url;
    });
    return { source: img, width: img.naturalWidth || img.width, height: img.naturalHeight || img.height, dispose: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

async function encodeImageFileToPng(file, maxChars) {
  const loaded = await decodeImageFile(file);
  try {
    const { source, width, height } = loaded;
    if (!width || !height) throw new Error("유효하지 않은 이미지 크기입니다.");
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("이미지 변환 캔버스를 만들 수 없습니다.");
    const maxDims = [1024, 800, 640, 512, 384, 256, 192];
    let last = null;
    for (const maxDim of maxDims) {
      const scale = Math.min(1, maxDim / Math.max(width, height));
      const w = Math.max(1, Math.round(width * scale));
      const h = Math.max(1, Math.round(height * scale));
      canvas.width = w;
      canvas.height = h;
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(source, 0, 0, w, h);
      const dataUrl = canvas.toDataURL("image/png");
      const data = dataUrl.replace(/^data:image\/png;base64,/i, "");
      last = { data, width: w, height: h };
      if (data.length <= maxChars) break;
    }
    if (!last || last.data.length > maxChars) {
      throw new Error("이미지가 너무 커서 전송 제한 용량에 맞출 수 없습니다.");
    }
    return {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: file.name && file.name !== "image.png" ? file.name : "pasted-image.png",
      data: last.data,
      width: last.width,
      height: last.height
    };
  } finally {
    loaded.dispose();
  }
}

function summarizeTurnTitle(text) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "(빈 메시지)";
  return clean.length > 48 ? `${clean.slice(0, 48)}…` : clean;
}

function ChatJumpRail({ turns, activeId, onJump }) {
  const [hovered, setHovered] = useState(false);
  const closeTimerRef = useRef(0);

  const openMenu = () => {
    window.clearTimeout(closeTimerRef.current);
    setHovered(true);
  };

  const scheduleClose = () => {
    window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => setHovered(false), 120);
  };

  useEffect(() => () => window.clearTimeout(closeTimerRef.current), []);

  if (!turns?.length) return null;
  return (
    <nav
      aria-label="대화 바로가기"
      className="pointer-events-none absolute inset-y-3 right-3 z-20 flex items-center"
    >
      <div
        className="pointer-events-auto relative flex max-h-full items-center"
        onMouseEnter={openMenu}
        onMouseLeave={scheduleClose}
      >
        {hovered && (
          <div className="pointer-events-auto absolute right-full top-1/2 -translate-y-1/2 pr-2">
          <div
            role="menu"
            aria-label="지난 대화 목록"
            className="max-h-[60vh] w-[260px] overflow-y-auto rounded-[6px] border border-[#454545] bg-[#1F1F1F]/95 p-1.5 shadow-2xl backdrop-blur-sm"
          >
            <div className="mb-1 px-2 py-0.5 text-[10px] font-semibold text-[#8E9E94]">
              대화 이동 ({turns.length})
            </div>
            <div className="space-y-0.5">
              {turns.map((turn, index) => {
                const active = turn.id === activeId;
                return (
                  <button
                    key={turn.id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onJump(turn.id);
                      window.clearTimeout(closeTimerRef.current);
                      setHovered(false);
                    }}
                    className={`flex w-full items-center gap-2 rounded-[4px] px-2 py-1.5 text-left text-[11px] transition-colors ${
                      active
                        ? "bg-[#273B30] text-[#E6F8ED]"
                        : "text-[#C6C6C6] hover:bg-[#303030] hover:text-white"
                    }`}
                  >
                    <span className={`w-4 shrink-0 text-right font-mono text-[9px] ${active ? "text-[#5CD68D]" : "text-[#7A7A7A]"}`}>
                      {index + 1}
                    </span>
                    <span className="min-w-0 truncate">{summarizeTurnTitle(turn.content)}</span>
                  </button>
                );
              })}
            </div>
          </div>
          </div>
        )}
        <div className="flex max-h-full flex-col items-center gap-1.5 overflow-y-auto rounded-full border border-[#363636]/80 bg-[#1B1B1B]/75 px-1.5 py-2 backdrop-blur-sm">
          {turns.map((turn, index) => {
            const active = turn.id === activeId;
            return (
              <button
                key={turn.id}
                type="button"
                aria-label={`${index + 1}번째 대화로 이동: ${summarizeTurnTitle(turn.content)}`}
                aria-current={active ? "true" : undefined}
                onClick={() => {
                  onJump(turn.id);
                  window.clearTimeout(closeTimerRef.current);
                  setHovered(false);
                }}
                className={`shrink-0 rounded-full transition-all ${
                  active
                    ? "h-3 w-1.5 bg-[#5CD68D] shadow-[0_0_6px_rgba(92,214,141,0.55)]"
                    : "h-1.5 w-1.5 bg-[#666666] hover:scale-125 hover:bg-[#9BD8B2]"
                }`}
              />
            );
          })}
        </div>
      </div>
    </nav>
  );
}

function StepChecklist({ steps, collapsed = false }) {
  if (!steps?.length) return null;
  const doneCount = steps.filter(s => s.status === "done" || s.status === "skipped").length;
  const list = <ul className="space-y-1 text-[11px] leading-4 text-[#C6C6C6]">
    {steps.map((step, i) => {
      const done = step.status === "done";
      const active = step.status === "in_progress";
      const skipped = step.status === "skipped";
      const icon = done ? "✓" : active ? "◉" : skipped ? "–" : "○";
      const iconClass = done ? "text-[#5CD68D]" : active ? "text-[#80D4FF]" : "text-[#777]";
      const textClass = done ? "text-[#A7D7BA]" : active ? "font-medium text-[#EFEFEF]" : skipped ? "text-[#777] line-through" : "text-[#9A9A9A]";
      return (
        <li key={`${i}-${step.title}`} className="flex items-start gap-1.5">
          <span className={`w-3 shrink-0 text-center font-mono text-[10px] ${iconClass}`} aria-hidden="true">{icon}</span>
          <span className={`min-w-0 break-words ${textClass}`}>{step.title}</span>
        </li>
      );
    })}
  </ul>;
  if (!collapsed) {
    return <div className="mt-2 rounded-[4px] border border-[#343434] bg-[#202020] px-2.5 py-2" aria-label="작업 단계">
      <div className="mb-1.5 text-[10px] font-semibold text-[#9EB2A6]">작업 단계 · {doneCount}/{steps.length}</div>
      {list}
    </div>;
  }
  return <details className="mt-2 rounded-[4px] border border-[#333333] bg-[#212121]">
    <summary className="cursor-pointer select-none px-2.5 py-1.5 text-[11px] text-[#9E9E9E] hover:text-[#DCDCDC]">
      작업 단계 <span className="text-[#7E9E8B]">· {doneCount}/{steps.length} 완료</span>
    </summary>
    <div className="px-2.5 pb-2">{list}</div>
  </details>;
}

function ProgressLog({ log }) {
  if (!log?.length) return null;
  return <ul className="mt-2 space-y-1 border-l border-[#3A3A3A] pl-2.5 text-[11px] leading-4 text-[#A9A9A9]">
    {log.map((entry, i) => (
      <li key={`${entry.phase || "step"}-${i}`} className="flex items-start gap-1.5">
        <span className={entry.phase === "repair" ? "text-[#F0C66B]" : entry.phase === "plan" ? "text-[#80B9EB]" : "text-[#5CD68D]"}>•</span>
        <span className="min-w-0 break-words">{entry.message}</span>
      </li>
    ))}
  </ul>;
}

function ToolCards({ trace, restored = false, stopped = false, collapsed = true }) {
  if (!trace?.length) return null;
  const savedCount = trace.filter(tool => tool?.ok && tool?.saved).length;
  const failCount = trace.filter(tool => tool?.ok === false).length;
  const totalMs = trace.reduce((sum, tool) => sum + (Number(tool?.ms) || 0), 0);
  const images = trace.filter(tool => tool?.image?.data);
  const list = <div className="mt-1.5 min-w-0 space-y-1">
    {trace.map((tool, i) => (
      <details key={tool.index ?? i} className="rounded border border-[#414141] bg-[#202020] text-xs">
        <summary className="cursor-pointer break-all px-2 py-2 text-[#DCDCDC]">
          <span className={restored || (stopped && tool.ok == null) ? "text-[#aaa]" : tool.ok == null ? "text-[#80B9EB]" : tool.ok ? "text-[#5CD68D]" : "text-[#F0C66B]"}>
            {tool.ok == null ? stopped ? "중단" : "실행 중" : !tool.ok ? "실패" : restored ? "실행 기록" : tool.saved ? "저장" : "완료"}
          </span> · <code>{tool.name}</code> {tool.ms != null && <span className="text-[#999]"> · {tool.ms} ms</span>}
        </summary>
        {tool.image?.data && <figure className="mx-2 mb-3">
          <img className="max-w-full rounded" src={"data:image/png;base64,"+tool.image.data} alt={tool.image.label}/>
          <figcaption className="mt-1 text-[#bbb]">{tool.image.label}</figcaption>
        </figure>}
        {[["입력",tool.args ?? tool.argsSummary],["결과",tool.result ?? tool.resultSummary]].map(([label, value]) =>
          value && <div className="mx-2 mb-2" key={label}>
            <span className="text-[#AAAAAA]">{label}</span>
            <pre className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-all text-[#D3D3D3]">{typeof value === "string" ? value : JSON.stringify(value)}</pre>
          </div>)}
      </details>
    ))}
  </div>;
  if (!collapsed) return <div className="mt-2">{list}</div>;
  return <div className="mt-2 min-w-0">
    {images.map((tool, i) => (
      <figure key={`img-${tool.index ?? i}`} className="mb-2">
        <img className="max-w-full rounded border border-[#3A3A3A]" src={"data:image/png;base64," + tool.image.data} alt={tool.image.label} />
        <figcaption className="mt-1 text-[11px] text-[#AAA]">{tool.image.label}</figcaption>
      </figure>
    ))}
    <details className="rounded border border-[#353535] bg-[#1E1E1E] text-[11px] text-[#A8A8A8]">
      <summary className="cursor-pointer select-none px-2.5 py-1.5 hover:text-[#DCDCDC]">
        세부 작업 {trace.length}건
        {savedCount > 0 && <span className="text-[#92D8AE]"> · 저장 {savedCount}</span>}
        {failCount > 0 && <span className="text-[#F0C66B]"> · 실패 {failCount}</span>}
        {totalMs > 0 && <span className="text-[#888]"> · {totalMs >= 1000 ? `${(totalMs / 1000).toFixed(1)}s` : `${totalMs} ms`}</span>}
      </summary>
      <div className="px-2 pb-2">{list}</div>
    </details>
  </div>;
}

function ResponseMeta({ turn }) {
  const data = turn.data;
  const restored = data.rolledBack || (data.mode === "error" && data.reply?.includes("변경을 자동 복원했습니다."));
  const level = data.thinkingLevel || data.reasoningEffort || data.effort;
  return <div className="min-w-0 flex-1">
    <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#AAA]">
      <strong className="text-[#92D8AE]">{data.model || "Project Agent"}</strong>
      {level && <span>{level.toUpperCase()}</span>}
      <span>{Number(turn.elapsed || 0).toFixed(1)}초</span>
      {(data.totalUsage?.totalTokens > 0 || data.totalUsage?.promptTokens > 0 || data.totalUsage?.completionTokens > 0) && (
        <span title={formatTokenTitle(data.totalUsage)}>
          {formatTokenPair(data.totalUsage)}
          {data.totalUsage.cachedTokens > 0 ? ` (캐시 ${formatTokenShort(data.totalUsage.cachedTokens)})` : ""}
        </span>
      )}
    </div>
    {restored ? <p className="mt-2 text-xs text-[#bbb]">이 요청의 변경은 복원됐습니다. 아래는 당시 실행 기록입니다.</p>
      : data.mode === "error" && data.transactionId && <p className="mt-2 text-xs font-semibold text-[#F0C66B]">
        작업 중단 · 저장된 변경 유지
      </p>}
    <StepChecklist steps={data.stepPlan} collapsed />
    <ProgressLog log={data.progressLog} />
    <ToolCards trace={data.toolTrace} restored={restored} stopped={data.mode === "error"} />
  </div>;
}

export default function AgentTab({ planOnly, setPlanOnly, planRevision, initialPrompt = "", initialAttachedPaths = [], onConnectionSettings }) {
  const [playtest, setPlaytest] = useState(false);
  const [allowPaidAuto, setAllowPaidAuto] = useState(false);
  const [pendingApproval, setPendingApproval] = useState(null);
  const { authenticated, loading: checkingLogin } = useAuth();
  const [prompt, setPrompt] = useState("");
  const [projectMap, setProjectMap] = useState(null);
  const [recentFiles, setRecentFiles] = useState([]);
  useAgentChanges(({ projectMap, recentlyModified }) => {
    if (projectMap) setProjectMap(current => ({ ...current, ...projectMap }));
    if (recentlyModified) setRecentFiles(recentlyModified);
  });
  const [attachedPaths, setAttachedPaths] = useState([]);
  const [attachedImages, setAttachedImages] = useState([]);
  const [imageDragOver, setImageDragOver] = useState(false);
  const imageDragDepthRef = useRef(0);
  const attachedImagesRef = useRef([]);
  useEffect(() => { attachedImagesRef.current = attachedImages; }, [attachedImages]);

  async function addImageFiles(fileList) {
    const files = [...(fileList || [])].filter((file) => file && typeof file.type === "string" && file.type.startsWith("image/"));
    if (!files.length) return;
    const current = attachedImagesRef.current;
    const slots = MAX_ATTACHED_IMAGES - current.length;
    if (slots <= 0) {
      setMessage(`이미지는 최대 ${MAX_ATTACHED_IMAGES}장까지 첨부할 수 있습니다.`);
      return;
    }
    let usedChars = current.reduce((sum, img) => sum + img.data.length, 0);
    const added = [];
    const errors = [];
    for (const file of files.slice(0, slots)) {
      const remaining = MAX_TOTAL_IMAGE_B64 - usedChars;
      if (remaining < 16_000) {
        errors.push("총 이미지 용량 제한에 도달했습니다.");
        break;
      }
      try {
        const encoded = await encodeImageFileToPng(file, Math.min(MAX_SINGLE_IMAGE_B64, remaining));
        usedChars += encoded.data.length;
        added.push(encoded);
      } catch (err) {
        errors.push(err?.message || "이미지 변환 실패");
      }
    }
    if (added.length) {
      setAttachedImages((prev) => [...prev, ...added].slice(0, MAX_ATTACHED_IMAGES));
      setMessage(`이미지 ${added.length}장을 첨부했습니다.`);
    } else if (errors.length) {
      setMessage(errors[0]);
    }
  }

  function removeAttachedImage(id) {
    setAttachedImages((prev) => prev.filter((img) => img.id !== id));
  }
  const [suggestion, setSuggestion] = useState(null);
  const [conversation, setConversation] = useState([]);
  const [liveTokens, setLiveTokens] = useState(0);
  const chatHistory = useMemo(() => contextHistory(conversation), [conversation]);
  const requestAttachments = useMemo(() => [...new Set([
    ...attachedPaths, ...extractFollowupFilePaths(prompt, activeTurns(conversation))
  ])], [attachedPaths, prompt, conversation]);
  const [message, setMessage] = useState("");
  const [model, setModel] = useState(() => readGmAiModel(GM_AI_MODEL_STORAGE_KEYS.agent));
  const [thinkingLevel, setThinkingLevel] = useState(() => {
    const level = localStorage.getItem("gm_agent_thinkingLevel") || localStorage.getItem("gm_assistant_reasoningEffort")?.toUpperCase();
    return ["LOW", "MEDIUM", "HIGH"].includes(level) ? level : "MEDIUM";
  });
  const [explorerOpen, setExplorerOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [applyError, setApplyError] = useState(null);
  const [applySuccess, setApplySuccess] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const [liveStatus, setLiveStatus] = useState(null);
  const [liveStepTrace, setLiveStepTrace] = useState([]);
  const [liveProgressLog, setLiveProgressLog] = useState([]);
  const [liveStepPlan, setLiveStepPlan] = useState([]);
  const [projectChatKey, setProjectChatKey] = useState(null);
  const [sessions, setSessions] = useState([]);
  const [activeSessionId, setActiveSessionId] = useState(null);
  const [runningSessionId, setRunningSessionId] = useState(null);
  const activeSessionIdRef = useRef(null);
  const runningSessionIdRef = useRef(null);
  const originMessagesRef = useRef(null);
  useEffect(() => { activeSessionIdRef.current = activeSessionId; }, [activeSessionId]);
  useEffect(() => { runningSessionIdRef.current = runningSessionId; }, [runningSessionId]);
  const viewingRunningSession = isLoading && activeSessionId === runningSessionId;
  const viewingOtherBusySession = isLoading && activeSessionId !== runningSessionId;
  const [sessionsOpen, setSessionsOpen] = useState(() => localStorage.getItem("gm_agent_sessions_open") !== "false");
  const [sessionHydrated, setSessionHydrated] = useState(false);
  const [applyStates, setApplyStates] = useState({});
  const [copiedKey, setCopiedKey] = useState(null);
  const copyTimerRef = useRef(0);
  const chatScrollRef = useRef(null);
  const userTurnRefs = useRef(new Map());
  const scrollRafRef = useRef(0);
  const highlightTimerRef = useRef(0);
  const [activeJumpId, setActiveJumpId] = useState(null);
  const [highlightedTurnId, setHighlightedTurnId] = useState(null);
  const userTurns = useMemo(
    () => conversation.filter((turn) => turn.role === "user" && turn.data?.mode !== "compact"),
    [conversation]
  );

  const updateActiveJumpTurn = () => {
    const container = chatScrollRef.current;
    if (!container || !userTurns.length) {
      setActiveJumpId(null);
      return;
    }
    const containerTop = container.getBoundingClientRect().top;
    let currentId = userTurns[0].id;
    for (const turn of userTurns) {
      const node = userTurnRefs.current.get(turn.id);
      if (!node) continue;
      if (node.getBoundingClientRect().top - containerTop <= 100) {
        currentId = turn.id;
      } else {
        break;
      }
    }
    setActiveJumpId(currentId);
  };

  useEffect(() => {
    updateActiveJumpTurn();
  }, [userTurns]);

  useEffect(() => () => {
    window.cancelAnimationFrame(scrollRafRef.current);
    window.clearTimeout(highlightTimerRef.current);
  }, []);

  const jumpToUserTurn = (turnId) => {
    const node = userTurnRefs.current.get(turnId);
    if (!node) return;
    setActiveJumpId(turnId);
    node.scrollIntoView({ behavior: "smooth", block: "start" });
    setHighlightedTurnId(turnId);
    window.clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedTurnId((current) => (current === turnId ? null : current));
    }, 1200);
  };
  useEffect(() => () => window.clearTimeout(copyTimerRef.current), []);
  async function handleCopy(key, text) {
    if (!text) return;
    if (await copyTextToClipboard(text)) {
      setCopiedKey(key);
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1800);
    }
  }
  const [explorerPosition, setExplorerPosition] = useState({ top: 0, left: 0 });
  const [libraryModalOpen, setLibraryModalOpen] = useState(false);
  const [libraryStatusAvailable, setLibraryStatusAvailable] = useState(true);
  const [libraries, setLibraries] = useState([]);
  const [selectedLibraries, setSelectedLibraries] = useState([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [librarySummary, setLibrarySummary] = useState("");
  const [backupNotice, setBackupNotice] = useState("");
  const requestControllerRef = useRef(null);
  const requestIdRef = useRef(null);
  const [savedCount, setSavedCount] = useState(0);
  const requestStartedAtRef = useRef(null);
  const feedEndRef = useRef(null);
  const skipNextPersistenceRef = useRef(false);
  const pendingHistory = useRef(Promise.resolve());
  const explorerButtonRef = useRef(null);
  const explorerRef = useRef(null);
  const searchInputRef = useRef(null);

  useEffect(() => {
    if (sessionHydrated && initialPrompt) setPrompt(initialPrompt);
  }, [sessionHydrated, initialPrompt]);

  useEffect(() => {
    if (!sessionHydrated || !initialAttachedPaths.length) return;
    setAttachedPaths((current) => [
      ...new Set([...current, ...initialAttachedPaths.map(normalizeProjectPath)])
    ]);
  }, [sessionHydrated, initialAttachedPaths]);

  useEffect(() => {
    fetch("/api/local/project")
      .then((response) => response.json())
      .then(async (data) => {
        setProjectMap({ ...data.projectMap, availableLibraries: data.availableLibraries || [] });
        setRecentFiles(data.recentlyModified || []);
        const chatKey = makeProjectChatKey({ ...data.projectMap, yypPath: data.projectRoot + "/" + data.projectMap.yypPath });
        setProjectChatKey(chatKey);
        let remoteMessages = null;
        try {
          const sessionResponse = await fetch("/api/local/chat-sessions");
          if (sessionResponse.ok) {
            const sessionData = await sessionResponse.json();
            if (Array.isArray(sessionData.sessions)) {
              setSessions(sessionData.sessions);
              setActiveSessionId(sessionData.activeSessionId || sessionData.sessions[0]?.id || null);
            }
            remoteMessages = Array.isArray(sessionData.messages) ? sessionData.messages : null;
          } else {
            const chatResponse = await fetch("/api/local/chat-history");
            if (chatResponse.ok) {
              const chatData = await chatResponse.json();
              remoteMessages = Array.isArray(chatData.messages) ? chatData.messages : null;
            }
          }
        } catch {
          remoteMessages = null;
        }
        if (remoteMessages) {
          setConversation(chatWindow(remoteMessages));
          const restoredStates = {};
          for (const turn of remoteMessages) {
            if (turn.applyState) restoredStates[turn.id] = turn.applyState;
          }
          setApplyStates(restoredStates);
          try {
            const saved = JSON.parse(localStorage.getItem(chatKey) || "null");
            setAttachedPaths(Array.isArray(saved?.attachedPaths) ? saved.attachedPaths : []);
            setPrompt(typeof saved?.prompt === "string" ? saved.prompt : "");
            setSuggestion(saved?.suggestion && typeof saved.suggestion === "object" ? saved.suggestion : null);
          } catch {
            setAttachedPaths([]);
          }
        } else {
        try {
          const saved = JSON.parse(localStorage.getItem(chatKey) || "null");
          if (saved && typeof saved === "object") {
            setConversation(Array.isArray(saved.conversation) ? chatWindow(saved.conversation, 50) : []);
            setAttachedPaths(Array.isArray(saved.attachedPaths) ? saved.attachedPaths : []);
            setPrompt(typeof saved.prompt === "string" ? saved.prompt : "");
            setSuggestion(saved.suggestion && typeof saved.suggestion === "object" ? saved.suggestion : null);
          }
        } catch {
          localStorage.removeItem(chatKey);
        }
        }
        setSessionHydrated(true);
      })
      .catch(() => { setSessionHydrated(true); setMessage("로컬 프로젝트 정보를 읽지 못했습니다."); });
  }, []);

  useEffect(() => {
    refreshLibraryStatus(false);
  }, []);

  useEffect(() => {
    writeGmAiModel(GM_AI_MODEL_STORAGE_KEYS.agent, model);
  }, [model]);

  useEffect(() => {
    try { localStorage.setItem("gm_agent_thinkingLevel", thinkingLevel); } catch { /* ignore quota */ }
  }, [thinkingLevel]);

  useTabEffect(() => {
    if (!isLoading) return undefined;
    const timer = window.setInterval(() => {
      if (requestStartedAtRef.current) setElapsed((Date.now() - requestStartedAtRef.current) / 1000);
    }, 100);
    return () => window.clearInterval(timer);
  }, [isLoading]);

  useEffect(() => {
    if (!projectChatKey || !sessionHydrated) return;
    if (skipNextPersistenceRef.current) return;
    const persistDraft = () => {
      // Strip large base64 images before writing to localStorage so the 5MB quota is never exhausted.
      const slimConversation = chatWindow(conversation, 50).map((turn) => {
        if (!turn || typeof turn !== "object" || !Array.isArray(turn.images) || !turn.images.length) return turn;
        return { ...turn, images: turn.images.map((img) => (typeof img === "object" && img ? { name: img.name } : undefined)).filter(Boolean) };
      });
      const payload = {
        conversation: slimConversation,
        attachedPaths,
        prompt,
        suggestion
      };
      try { localStorage.setItem(projectChatKey, JSON.stringify(payload)); } catch { /* Server history is independent of browser quota. */ }
    };
    const timer = window.setTimeout(persistDraft, 400);
    return () => {
      window.clearTimeout(timer);
    };
  }, [projectChatKey, sessionHydrated, conversation, attachedPaths, prompt, suggestion]);

  useEffect(() => {
    try { localStorage.setItem("gm_agent_sessions_open", String(sessionsOpen)); } catch { /* ignore quota */ }
  }, [sessionsOpen]);

  useEffect(() => {
    if (!projectChatKey || !sessionHydrated) return;
    if (skipNextPersistenceRef.current) {
      skipNextPersistenceRef.current = false;
      return;
    }
    const targetSessionId = activeSessionId;
    const payload = chatWindow(conversation);
    pendingHistory.current = pendingHistory.current.then(async () => {
      const response = targetSessionId
        ? await fetch(`/api/local/chat-sessions/${encodeURIComponent(targetSessionId)}/messages`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ messages: payload })
          })
        : await fetch("/api/local/chat-history", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ messages: payload })
          });
      if (!response.ok) throw new Error();
      if (targetSessionId) {
        const data = await response.json().catch(() => null);
        if (Array.isArray(data?.sessions)) setSessions(data.sessions);
      }
    }).catch(() => setMessage("프로젝트에 채팅 기록을 저장하지 못했습니다."));
  }, [projectChatKey, sessionHydrated, conversation, activeSessionId]);

  useEffect(() => () => requestControllerRef.current?.abort(), []);

  useTabEffect(() => {
    if (viewingOtherBusySession) return;
    feedEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [conversation, viewingRunningSession, viewingOtherBusySession, liveStepTrace.length, liveProgressLog.length]);

  function updateExplorerPosition() {
    if (!explorerButtonRef.current) return;
    const rect = explorerButtonRef.current.getBoundingClientRect();
    const width = Math.min(360, window.innerWidth - 24);
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
    const estimatedHeight = 460;
    const below = rect.bottom + 8;
    const top = below + estimatedHeight <= window.innerHeight - 12
      ? below
      : Math.max(12, rect.top - estimatedHeight - 8);
    setExplorerPosition({ top, left });
  }

  function toggleExplorer() {
    setExplorerOpen((open) => {
      if (!open) {
        window.requestAnimationFrame(updateExplorerPosition);
      }
      return !open;
    });
  }

  function applyLoadedSession(messages, { preserveLive = false } = {}) {
    const windowed = Array.isArray(messages) ? chatWindow(messages) : [];
    const restoredStates = {};
    for (const turn of windowed) {
      if (turn.applyState) restoredStates[turn.id] = turn.applyState;
    }
    skipNextPersistenceRef.current = true;
    setConversation(windowed);
    setApplyStates(restoredStates);
    setSuggestion(null);
    setApplyError(null);
    setApplySuccess(null);
    setAttachedPaths([]);
    setAttachedImages([]);
    setPrompt("");
    if (!preserveLive) {
      setLiveTokens(0);
      setLiveProgressLog([]);
      setLiveStepPlan([]);
      setLiveStepTrace([]);
    }
    setMessage("");
  }

  async function createSession() {
    if (isApplying) return;
    try {
      await pendingHistory.current;
      const response = await fetch("/api/local/chat-sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({})
      });
      const data = await fetchJsonResponse(response);
      if (!response.ok) throw new Error(data.error || "새 세션을 만들지 못했습니다.");
      setSessions(Array.isArray(data.sessions) ? data.sessions : []);
      setActiveSessionId(data.activeSessionId || data.session?.id || null);
      applyLoadedSession([], { preserveLive: isLoading });
      setMessage(isLoading ? "새 대화 세션을 만들었습니다. 에이전트가 다른 작업을 진행중입니다." : "새 대화 세션을 만들었습니다.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "새 세션을 만들지 못했습니다.");
    }
  }

  async function selectSession(id) {
    if (!id || id === activeSessionId || isApplying) return;
    try {
      await pendingHistory.current;
      const response = await fetch(`/api/local/chat-sessions/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ activate: true })
      });
      const data = await fetchJsonResponse(response);
      if (!response.ok) throw new Error(data.error || "세션을 불러오지 못했습니다.");
      setSessions(Array.isArray(data.sessions) ? data.sessions : []);
      const nextActiveId = data.activeSessionId || id;
      setActiveSessionId(nextActiveId);
      const loadedMessages = isLoading && nextActiveId === runningSessionIdRef.current && Array.isArray(originMessagesRef.current)
        ? originMessagesRef.current
        : data.messages;
      applyLoadedSession(loadedMessages, { preserveLive: isLoading });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "세션을 불러오지 못했습니다.");
    }
  }

  async function deleteSession(id, event) {
    event?.stopPropagation();
    if (!id || isApplying || (isLoading && id === runningSessionIdRef.current)) return;
    try {
      await pendingHistory.current;
      const response = await fetch(`/api/local/chat-sessions/${encodeURIComponent(id)}`, {
        method: "DELETE"
      });
      const data = await fetchJsonResponse(response);
      if (!response.ok) throw new Error(data.error || "세션을 삭제하지 못했습니다.");
      setSessions(Array.isArray(data.sessions) ? data.sessions : []);
      const nextActiveId = data.activeSessionId || null;
      const deletedActive = id === activeSessionId;
      setActiveSessionId(nextActiveId);
      if (deletedActive) {
        const loadedMessages = isLoading && nextActiveId === runningSessionIdRef.current && Array.isArray(originMessagesRef.current)
          ? originMessagesRef.current
          : data.messages;
        applyLoadedSession(loadedMessages, { preserveLive: isLoading });
      }
      setMessage("세션을 삭제했습니다.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "세션을 삭제하지 못했습니다.");
    }
  }

  async function clearConversation() {
    skipNextPersistenceRef.current = true;
    setConversation([]);
    setApplyStates({});
    setSuggestion(null);
    setApplyError(null);
    setApplySuccess(null);
    setMessage("");
    if (projectChatKey) localStorage.removeItem(projectChatKey);
    try {
      const targetSessionId = activeSessionId;
      pendingHistory.current = pendingHistory.current.then(async () => {
        const response = targetSessionId
          ? await fetch(`/api/local/chat-sessions/${encodeURIComponent(targetSessionId)}/messages`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ messages: [] })
            })
          : await fetch("/api/local/chat-history", { method: "DELETE" });
        if (!response.ok) throw new Error();
        if (targetSessionId) {
          const data = await response.json().catch(() => null);
          if (Array.isArray(data?.sessions)) setSessions(data.sessions);
        }
      });
      await pendingHistory.current;
    } catch {
      setMessage("화면은 초기화했지만 채팅 로그 삭제를 완료하지 못했습니다.");
    }
  }

  useTabEffect(() => {
    if (!explorerOpen) return undefined;
    updateExplorerPosition();
    const handleMouseDown = (event) => {
      if (explorerRef.current?.contains(event.target)) return;
      if (explorerButtonRef.current?.contains(event.target)) return;
      setExplorerOpen(false);
    };
    const handleKeyDown = (event) => {
      if (event.key === "Escape") setExplorerOpen(false);
    };
    window.addEventListener("resize", updateExplorerPosition);
    window.addEventListener("scroll", updateExplorerPosition, true);
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("resize", updateExplorerPosition);
      window.removeEventListener("scroll", updateExplorerPosition, true);
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [explorerOpen]);

  async function respondApproval(approved, allowAuto = false) {
    const approval = pendingApproval;
    if (!approval) return;
    setPendingApproval(null);
    if (approved && allowAuto) setAllowPaidAuto(true);
    try {
      const response = await fetch("/api/local/agent/approval", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: approval.requestId,
          approvalId: approval.approvalId,
          approved,
          allowAuto
        })
      });
      if (!response.ok) {
        const data = await fetchJsonResponse(response).catch(() => ({}));
        setMessage(data.error || "승인 응답을 전달하지 못했습니다.");
      }
    } catch {
      setMessage("승인 응답을 전달하지 못했습니다.");
    }
  }

  async function cancelRequest() {
    setPendingApproval(null);
    const controller = requestControllerRef.current;
    const requestId = requestIdRef.current;
    if (!requestId) return controller?.abort();
    setMessage("작업을 중단하고 저장된 변경을 확인하고 있습니다.");
    try {
      const response = await fetch("/api/local/agent/cancel", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId }), signal: AbortSignal.timeout(4000)
      });
      if (!response.ok && response.status !== 409) controller?.abort();
    } catch { controller?.abort(); }
  }

  async function loadRecentFiles() {
    const unique = recentFiles.filter(path => /^(objects|scripts|rooms|shaders|sprites|sounds|fonts|paths|animcurves|particles|sequences|tilesets|timelines|extensions|notes)\/[^/]+\/[^/]+\.(gml|yy|fsh|vsh|txt)$/i.test(path)).slice(0, 5);
    const recentPaths = [];
    for (const filePath of unique) {
      const response = await fetch(`/api/local/files?path=${encodeURIComponent(filePath)}`);
      if (response.ok) recentPaths.push(filePath);
    }
    setAttachedPaths((current) => [...new Set([...current, ...recentPaths])]);
    setMessage(recentPaths.length ? `${recentPaths.length}개 최근 수정 파일을 첨부했습니다.` : "최근 수정된 .gml/.yy 파일이 없습니다.");
  }

  function togglePath(filePath) {
    setAttachedPaths((current) => current.includes(filePath) ? current.filter((item) => item !== filePath) : [...current, filePath]);
  }

  function toggleObject(resource) {
    const eventPaths = [resource.path, ...(resource.events || []).map((event) => event.path)];
    setAttachedPaths((current) => {
      const allSelected = eventPaths.length > 0 && eventPaths.every((filePath) => current.includes(filePath));
      return allSelected ? current.filter((filePath) => !eventPaths.includes(filePath)) : [...new Set([...current, ...eventPaths])];
    });
  }

  async function assist(requestOverride = null) {
    if (!sessionHydrated || isApplying) return;
    if (isLoading) {
      setMessage("에이전트가 다른 작업을 진행중입니다");
      return;
    }
    const requestText = typeof requestOverride === "string"
      ? requestOverride.trim()
      : (prompt.trim() || (attachedImages.length > 0 ? "첨부한 이미지를 확인해줘." : ""));
    const compact = requestText === "/compact";
    if (compact && (!chatHistory.length || (chatHistory.length === 1 && conversation.at(-1)?.data?.mode === "compact"))) {
      return setMessage("새로 압축할 대화가 없습니다.");
    }
    if (!requestText) return setMessage("요청 내용을 입력해주세요.");
    if (checkingLogin) return setMessage("로그인 상태를 확인하고 있습니다.");
    try { geminiCredentials(); }
    catch (error) {
      setMessage(error.message);
      return;
    }
    const files = requestOverride == null ? requestAttachments : [...new Set([
      ...attachedPaths, ...extractFollowupFilePaths(requestText, activeTurns(conversation))
    ])];
    const outgoingImages = compact ? [] : attachedImages.map(({ name, data, width, height, id }) => ({ id, name, data, width, height }));
    if (!compact && files.length > 20) return setMessage("첨부 파일은 한 번에 20개까지 선택할 수 있습니다.");
    const originSessionId = activeSessionId;
    const userId = `${Date.now()}-user`;
    const nextOriginMessages = compact
      ? [...conversation]
      : [...conversation, {
          role: "user",
          content: requestText,
          attachments: files,
          ...(outgoingImages.length ? { images: outgoingImages.map(({ id, name, data }) => ({ id, name, data })) } : {}),
          planOnly,
          id: userId
        }];
    originMessagesRef.current = nextOriginMessages;
    if (!compact) {
      setConversation(nextOriginMessages);
      setAttachedImages([]);
      setSuggestion(null);
    }
    setPrompt("");
    setMessage(compact ? "대화 압축 중..." : "프로젝트 맥락으로 AI 작업 중...");
    setLiveTokens(0);
    const controller = new AbortController();
    requestControllerRef.current = controller;
    requestIdRef.current = null;
    setSavedCount(0);
    requestStartedAtRef.current = Date.now();
    setElapsed(0);
    setRunningSessionId(originSessionId);
    setIsLoading(true);
    setLiveStatus({ phase: "thinking", message: "프로젝트 맥락을 확인하고 있습니다..." });
    setLiveStepTrace([]);
    const trace = [];
    const progressLog = [];
    let currentStepPlan = null;
    setLiveProgressLog([]);
    setLiveStepPlan([]);
    let checkpoint = {};
    let receivedError = false;
    try {
      const token = currentToken();
      const personalSoundKey = !authenticated ? (sessionStorage.getItem("gm_sound_byok") || "").trim() : "";
      const response = await geminiRequest(compact ? "/api/local/agent/compact" : "/api/local/agent/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "text/event-stream",
          ...(personalSoundKey ? { "X-GMA-ElevenLabs-Key": personalSoundKey } : {})
        },
        body: JSON.stringify({
          model,
          thinkingLevel,
          chatHistory,
          ...(!compact && {
            prompt: requestText,
            attachedPaths: files,
            ...(outgoingImages.length ? { attachedImages: outgoingImages.map(({ name, data }) => ({ name, data })) } : {}),
            planOnly,
            playtest: playtest && !planOnly,
            allowPaidAuto,
            userMessageId: userId,
            sessionId: activeSessionId
          })
        }),
        signal: controller.signal
      });
      if (!response.ok) throw new Error((await fetchJsonResponse(response)).error || "요청을 시작하지 못했습니다.");
      const result = await readSseResponse(response, (event, data) => {
        if (event === "started") requestIdRef.current = data.requestId;
        if (event === "checkpoint") {
          checkpoint = data;
          setSavedCount(data.changedPaths.length);
        }
        if (event === "approval_required") setPendingApproval(data);
        if (event === "paid_auto" && data?.enabled) setAllowPaidAuto(true);
        if (event === "step_plan" && Array.isArray(data?.steps)) {
          currentStepPlan = data.steps;
          setLiveStepPlan(data.steps);
        }
        if (event === "shader_preview_request" && data?.jobId && data?.name) {
          void (async () => {
            let previewResult;
            try {
              const detailRes = await fetch(`/local/shaders/detail?name=${encodeURIComponent(data.name)}`, { cache: "no-store" });
              const detail = await detailRes.json();
              if (!detailRes.ok) throw new Error(detail?.error || `셰이더 '${data.name}'를 찾을 수 없습니다.`);
              if (detail.shaderType != null && Number(detail.shaderType) !== 1) {
                throw new Error("WebGL 미리보기는 GLSL ES(타입 1) 셰이더만 지원합니다.");
              }
              previewResult = captureShaderPreviewPng({
                shaderName: data.name,
                vsh: detail.vsh || "",
                fsh: detail.fsh || "",
                mode: data.mode,
                passMode: data.passMode,
                baseBuffer: data.baseBuffer,
                composite: data.composite,
                width: data.width,
                height: data.height,
                elapsed: data.elapsed,
                uniforms: data.uniforms,
                camera: data.camera,
                light: data.light
              });
            } catch (err) {
              previewResult = { ok: false, error: err?.message || "셰이더 미리보기 캡처 실패" };
            }
            await fetch("/api/local/agent/shader-preview/result", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                requestId: data.requestId,
                jobId: data.jobId,
                result: previewResult
              })
            }).catch(() => {});
          })();
        }
        if (event === "status") {
          setLiveStatus(data);
          if (["plan", "step", "verify", "repair", "play", "paid"].includes(data?.phase) && data?.message) {
            if (progressLog.at(-1)?.message !== data.message) {
              progressLog.push({ phase: data.phase, message: data.message });
              if (progressLog.length > 30) progressLog.shift();
              setLiveProgressLog([...progressLog]);
            }
          }
        }
        if (event === "context") setLiveTokens(data.tokens);
        if (event === "tool") {
          trace[data.index - 1] = data;
          setLiveStepTrace([...trace]);
        }
        if (event === "error") {
          if (token && data.code === "GEMINI_LOGIN_EXPIRED") clearToken(token);
          receivedError = true;
          checkpoint = { transactionId: data.transactionId, changedPaths: data.changedPaths };
          throw new Error(data.error || "요청을 완료하지 못했습니다.");
        }
      });
      if (!result?.reply) throw new Error("응답이 비어 있습니다.");
      controller.signal.throwIfAborted();
      addReply(result);
      if (activeSessionIdRef.current === originSessionId) {
        setMessage(compact ? "다음 요청부터 요약을 사용합니다. 원래 대화와 롤백 기록은 유지됩니다."
          : planOnly ? (result.transactionId ? "기획을 저장했습니다." : "이번 답변에서 기획은 변경되지 않았습니다.")
          : result.transactionId ? "변경 사항을 저장했습니다." : "");
      } else {
        setMessage("진행 중이던 다른 세션의 작업이 완료되었습니다.");
      }
    } catch (error) {
      let reply = error.name === "AbortError" ? "요청을 취소했습니다." : error.message;
      if (!receivedError && checkpoint.transactionId) reply += " 마지막으로 확인된 저장 내역을 표시합니다.";
      if (!compact) addReply({ mode: "error", reply, model, thinkingLevel, ...checkpoint, progressLog, ...(currentStepPlan ? { stepPlan: currentStepPlan } : {}), toolTrace: trace });
      setMessage(activeSessionIdRef.current === originSessionId ? reply : "진행 중이던 다른 세션의 작업이 중단되거나 오류가 발생했습니다.");
    } finally {
      window.dispatchEvent(new Event("ai-credits-refresh"));
      if (requestControllerRef.current === controller) {
        requestControllerRef.current = null;
        requestIdRef.current = null;
        originMessagesRef.current = null;
        setRunningSessionId(null);
        setIsLoading(false);
        setLiveStatus(null);
        setLiveProgressLog([]);
        setLiveStepPlan([]);
        setPendingApproval(null);
      }
    }
    function addReply(data) {
      const elapsed = (Date.now() - requestStartedAtRef.current) / 1000;
      const replyTurn = { role: "assistant", data, elapsed, id: userId + "-reply" };
      const updated = [...(Array.isArray(originMessagesRef.current) ? originMessagesRef.current : []), replyTurn];
      originMessagesRef.current = updated;
      if (activeSessionIdRef.current === originSessionId) {
        setConversation(current => [...current, replyTurn]);
      } else if (originSessionId) {
        const windowed = chatWindow(updated);
        pendingHistory.current = pendingHistory.current.then(async () => {
          const response = await fetch(`/api/local/chat-sessions/${encodeURIComponent(originSessionId)}/messages`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ messages: windowed })
          });
          if (response.ok) {
            const saved = await response.json().catch(() => null);
            if (Array.isArray(saved?.sessions)) setSessions(saved.sessions);
          }
        }).catch(() => {});
      }
    }
  }

  async function rollback(turn) {
    setIsApplying(true);
    try {
      const response = await fetch("/api/local/agent/rollback", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transactionId: turn.data.transactionId })
      });
      const data = await fetchJsonResponse(response);
      if (!response.ok) throw new Error(data.error || "복원할 수 없습니다.");
      setConversation(current => {
        const index = current.findIndex(item => item.id === turn.id);
        // A later summary could otherwise describe the reverted changes as current.
        return current.filter((item, i) => i <= index || item.data?.mode !== "compact")
          .map(item => item.id === turn.id ? { ...item, data: { ...item.data, rolledBack: true } } : item);
      });
      setMessage("이 요청에서 변경한 파일을 모두 복원했습니다.");
    } catch (error) { setMessage(error.message); }
    finally { setIsApplying(false); }
  }

  async function fixApplyErrorWithAgent(targetSuggestion, applyError) {
    const patchSummary = targetSuggestion?.reply || targetSuggestion?.summary || "패치 요약 없음";
    const patchJson = JSON.stringify({
      changes: targetSuggestion?.changes || [],
      actions: targetSuggestion?.actions || []
    }, null, 2).slice(0, 4000);
    const errorText = [
      applyError?.error || "프로젝트 적용 실패",
      applyError?.code ? `코드: ${applyError.code}` : "",
      applyError?.targetPath ? `경로: ${applyError.targetPath}` : ""
    ].filter(Boolean).join("\n");
    await assist(`패치 적용에 실패했습니다. 실패 원인을 반영해 수정 패치를 즉시 생성해 주세요.\n\n실패 패치 요약:\n${patchSummary}\n\n실패 패치 내용:\n${patchJson}\n\n실제 에러:\n${errorText}`);
  }

  async function applyChanges(targetSuggestion = suggestion, messageId = null) {
    const duplicateActions = (targetSuggestion?.actions || []).filter((action) => action.type === "duplicate_resource");
    const resourceActions = (targetSuggestion?.actions || []).filter((action) =>
      ["create_object", "upsert_object", "upsert_object_event", "delete_object_event", "upsert_script", "upsert_font", "update_sound_properties", "upsert_sequence", "add_instance", "room_add_instance", "room_update_instance", "delete_resource"].includes(action.type)
    );
    const gmlActions = (targetSuggestion?.actions || []).filter((action) =>
      ["edit_gml", "create_gml"].includes(action.type)
    );
    if (!targetSuggestion?.changes?.length && !duplicateActions.length && !resourceActions.length && !gmlActions.length) {
      setApplyError({ code: "NO_CHANGES", error: "적용할 변경 사항이 없습니다." });
      return;
    }

    await applyWithConflict(targetSuggestion, "error", messageId);
  }

  async function applyWithConflict(targetSuggestion = suggestion, onConflict = "error", messageId = null) {
    const duplicateActions = (targetSuggestion?.actions || []).filter((action) => action.type === "duplicate_resource");
    const resourceActions = (targetSuggestion?.actions || []).filter((action) =>
      ["create_object", "upsert_object", "upsert_object_event", "delete_object_event", "upsert_script", "upsert_font", "update_sound_properties", "upsert_sequence", "add_instance", "room_add_instance", "room_update_instance", "delete_resource"].includes(action.type)
    );
    const gmlActions = (targetSuggestion?.actions || [])
      .filter((action) => ["edit_gml", "create_gml"].includes(action.type))
      .map((action) => ({ ...action, name: action.name || action.path?.split("/").slice(-2, -1)[0] }));
    setIsApplying(true);
    setApplyError(null);
    setApplySuccess(null);
    if (messageId) setApplyStates((current) => ({ ...current, [messageId]: { status: "applying" } }));
    try {
      const response = await fetch("/api/local/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          onConflict,
          messageId,
          request: [...conversation].reverse().find((turn) => turn.role === "user")?.content || prompt || "",
          summary: targetSuggestion?.reply || targetSuggestion?.summary || "",
          changes: [...(targetSuggestion.changes || []), ...duplicateActions, ...resourceActions, ...gmlActions]
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (messageId) setApplyStates((current) => ({ ...current, [messageId]: { status: "error" } }));
        setApplyError({
          messageId,
          code: data.code || "APPLY_FAILED",
          targetPath: data.targetPath,
          locations: Array.isArray(data.locations) ? data.locations : [],
          warnings: Array.isArray(data.warnings) ? data.warnings : [],
          error: data.error || "프로젝트 적용에 실패했습니다."
        });
        return;
      }
      const appliedItems = (data.applied || []).map((item) =>
        item.type === "duplicate_resource"
          ? item.skipped
            ? `건너뜀: ${item.targetPath}`
            : `${item.resourceType}/${item.targetName}`
          : item.type === "create_object"
            ? `object/${item.name}`
          : item.type === "upsert_object"
            ? `object/${item.name}`
          : item.type === "upsert_object_event"
            ? `event/${item.objectName}/${item.event}`
          : item.type === "delete_object_event"
            ? `deleted-event/${item.objectName}/${item.event}`
          : item.type === "upsert_script"
            ? `script/${item.name}`
          : item.type === "upsert_font"
            ? `font/${item.name}`
          : item.type === "update_sound_properties"
            ? `sound/${item.soundName}`
          : item.type === "upsert_sequence"
            ? `sequence/${item.name}`
          : item.type === "add_instance"
            ? `instance/${item.objectName}@${item.roomName}`
          : item.type === "room_update_instance"
            ? `instance/${item.instanceName || item.objectName}@${item.roomName}/${item.action}`
          : item.type === "delete_resource"
            ? `deleted-${item.resourceType}/${item.name}`
          : item.path
      ).filter(Boolean);
      setApplySuccess({
        messageId,
        appliedItems,
        warnings: Array.isArray(data.warnings) ? data.warnings : []
      });
      if (messageId) {
        const appliedState = {
          status: "applied",
          appliedAt: data.appliedAt || new Date().toISOString(),
          backupId: data.backupId || appliedItems.join(","),
          appliedSummary: targetSuggestion?.reply || targetSuggestion?.summary || ""
        };
        setApplyStates((current) => ({ ...current, [messageId]: appliedState }));
        setConversation((current) => current.map((turn) =>
          turn.id === messageId ? { ...turn, applyState: appliedState } : turn
        ));
      }
      setMessage(`${data.applied.length}개 항목을 프로젝트에 적용했습니다.`);
    } catch (error) {
      if (messageId) setApplyStates((current) => ({ ...current, [messageId]: { status: "error" } }));
      setApplyError({
        messageId,
        code: "APPLY_FAILED",
        error: error instanceof Error ? error.message : "프로젝트 적용에 실패했습니다."
      });
    } finally {
      setIsApplying(false);
    }
  }

  async function refreshLibraryStatus(openModal = false) {
    try {
      const response = await fetch("/api/local/libraries/status");
      const data = await response.json();
      setLibraryStatusAvailable(data.available !== false);
      setLibraries(Array.isArray(data.libraries) ? data.libraries : []);
      if (openModal) setLibraryModalOpen(true);
    } catch {
      setLibraryStatusAvailable(false);
      setLibraries([]);
    }
  }

  function toggleLibrary(name) {
    setSelectedLibraries((current) => {
      const exists = current.includes(name);
      let next = exists ? current.filter((item) => item !== name) : [...current, name];
      const selected = libraries.find((library) => library.name === name);
      if (!exists && selected) {
        for (const dependency of selected.dependencies || []) {
          if (!next.includes(dependency)) next = [...next, dependency];
        }
      }
      return next;
    });
  }

  async function installLibraries(names) {
    if (!names.length) return;
    setLibraryLoading(true);
    setLibrarySummary("");
    setBackupNotice("");
    try {
      const response = await fetch("/api/local/libraries/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ names })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "라이브러리 설치에 실패했습니다.");
      setLibraries(Array.isArray(data.libraries) ? data.libraries : []);
      setSelectedLibraries([]);
      setLibrarySummary(`${(data.installed || []).join(", ")} 적용 완료`);
      setBackupNotice(`백업 저장 위치: ${data.backupPath || ".gm_cache/backup"}`);
      const projectResponse = await fetch("/api/local/project");
      if (projectResponse.ok) {
        const projectData = await projectResponse.json();
        setProjectMap({ ...projectData.projectMap, availableLibraries: projectData.availableLibraries || [] });
        setRecentFiles(projectData.recentlyModified || []);
      }
    } catch (error) {
      setLibrarySummary(error instanceof Error ? error.message : "라이브러리 설치에 실패했습니다.");
    } finally {
      setLibraryLoading(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#1B1B1B]">
      <header className="flex h-12 shrink-0 items-center border-b border-[#141414] bg-[#222222] px-4">
        <h2 className="text-sm font-semibold text-[#DCDCDC]">Project Agent</h2>
        <button type="button" onClick={onConnectionSettings} title="Connection settings"
          className="ml-3 rounded border border-[#424242] px-2 py-1 text-xs text-[#bdbdbd] hover:text-white">
          {checkingLogin ? "…" : geminiMode(authenticated) === "server" ? "서버 요청" : "BYOK"}
        </button>
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => refreshLibraryStatus(true)}
            className="relative flex h-8 items-center gap-1.5 rounded-[3px] border border-[#3F4F45] bg-[#29352F] px-2.5 text-[11px] text-[#B8CDBF] hover:border-[#5CD68D] hover:text-[#DCDCDC]"
            title="커스텀 유틸리티 라이브러리 관리"
          >
            유틸 라이브러리
            {libraries.some((library) => library.status !== "up_to_date") && (
              <span className="h-1.5 w-1.5 rounded-full bg-[#5CD68D]" />
            )}
          </button>
          {conversation.length > 0 && (
            <>
              <button
                type="button"
                onClick={() => handleCopy("all", conversation.map(formatTurnForCopy).filter(Boolean).join("\n\n---\n\n"))}
                className="flex h-8 items-center gap-1.5 rounded-[3px] border border-[#3F3F3F] bg-[#2B2B2B] px-2 text-xs text-[#DCDCDC] hover:border-[#5CD68D] hover:text-white"
                title="전체 대화와 도구 실행 기록을 Markdown으로 복사"
              >
                {copiedKey === "all" ? <><Check size={13} className="text-[#5CD68D]" /> 복사됨</> : <><Copy size={13} /> 대화 복사</>}
              </button>
              <button type="button" disabled={viewingRunningSession || isApplying} onClick={clearConversation} className="flex h-8 items-center gap-1.5 rounded-[3px] px-2 text-xs text-[#9E9E9E] hover:bg-[#333333] hover:text-[#DCDCDC]">
                <Trash2 size={13} /> 지우기
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setSessionsOpen((open) => !open)}
            className="flex h-8 items-center gap-1 rounded-[3px] border border-[#3A3A3A] bg-[#2A2A2A] px-2 text-xs text-[#C8C8C8] hover:border-[#5CD68D] hover:text-white"
            title={sessionsOpen ? "세션 목록 접기" : "세션 목록 펼치기"}
            aria-expanded={sessionsOpen}
          >
            {sessionsOpen ? <PanelRightClose size={14} /> : <PanelRightOpen size={14} />}
            <span className="hidden sm:inline">세션</span>
          </button>
        </div>
      </header>
      <div className="flex flex-1 min-h-0 min-w-0">
      <div
        className="relative flex flex-1 min-h-0 min-w-0 flex-col"
        onDragEnter={(event) => {
          if (![...(event.dataTransfer?.types || [])].includes("Files")) return;
          event.preventDefault();
          imageDragDepthRef.current++;
          setImageDragOver(true);
        }}
        onDragOver={(event) => {
          if (![...(event.dataTransfer?.types || [])].includes("Files")) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }}
        onDragLeave={() => {
          if (imageDragDepthRef.current <= 0) return;
          imageDragDepthRef.current--;
          if (imageDragDepthRef.current === 0) setImageDragOver(false);
        }}
        onDrop={(event) => {
          if (!event.dataTransfer?.files?.length) return;
          event.preventDefault();
          imageDragDepthRef.current = 0;
          setImageDragOver(false);
          void addImageFiles(event.dataTransfer.files);
        }}
      >
      {imageDragOver && (
        <div className="pointer-events-none absolute inset-3 z-40 flex items-center justify-center rounded-xl border-2 border-dashed border-[#5CD68D]/80 bg-[#18221D]/70 backdrop-blur-md">
          <div className="rounded-lg bg-[#1F2A24]/90 px-4 py-2.5 text-sm font-medium text-[#DFF5E8] shadow-xl">
            여기에 이미지를 놓아 첨부하세요 (최대 {MAX_ATTACHED_IMAGES}장)
          </div>
        </div>
      )}
      <div className="relative flex flex-1 min-h-0 min-w-0">
      <main
        ref={chatScrollRef}
        className="flex-1 min-h-0 overflow-y-auto"
        onScroll={() => {
          if (scrollRafRef.current) return;
          scrollRafRef.current = window.requestAnimationFrame(() => {
            scrollRafRef.current = 0;
            updateActiveJumpTurn();
          });
        }}
      >
        {explorerOpen && (
          <AgentAttachmentPicker
            projectMap={projectMap}
            attachedPaths={attachedPaths}
            position={explorerPosition}
            containerRef={explorerRef}
            inputRef={searchInputRef}
            onToggleObject={toggleObject}
            onTogglePath={togglePath}
          />
        )}

        <div className="mx-auto max-w-4xl px-4 py-4">
          {conversation.length === 0 && !viewingRunningSession && (
            <div className="grid h-full place-items-center rounded-[4px] border border-dashed border-[#424242] text-xs text-[#6E6E6E]">
              리소스를 조회하거나 편집할 수 있습니다. 변경 내용은 즉시 저장되며 요청별로 전체 복원할 수 있습니다.
            </div>
          )}
          <div className="space-y-4">
            {conversation.map((turn) => turn.data?.mode === "compact" ? (
              <details key={turn.id} className="rounded border border-[#3e5749] bg-[#223029] px-3 py-2 text-xs text-[#ccc]">
                <summary className="cursor-pointer text-[#98DDB3]">
                  컨텍스트 압축 · 대화 약 {turn.data.before.toLocaleString()} → {turn.data.after.toLocaleString()} 토큰
                </summary>
                <p className="mt-2 whitespace-pre-wrap break-words">{turn.data.reply}</p>
              </details>
            ) : turn.role === "user" ? (
              <div
                key={turn.id}
                ref={(node) => {
                  if (node) userTurnRefs.current.set(turn.id, node);
                  else userTurnRefs.current.delete(turn.id);
                }}
                className={`group relative ml-auto max-w-[85%] scroll-mt-4 rounded-[4px] border px-4 py-3 pr-10 transition-all duration-300 ${
                  highlightedTurnId === turn.id
                    ? "border-[#5CD68D] bg-[#2D4336] ring-1 ring-[#5CD68D]/60"
                    : "border-[#46525E] bg-[#323A42]"
                }`}
              >
                <button
                  type="button"
                  onClick={() => handleCopy(turn.id, formatTurnForCopy(turn))}
                  className="absolute right-2 top-2 grid h-6 w-6 place-items-center rounded-[3px] text-[#9EB0C0] opacity-60 hover:bg-[#3D4752] hover:text-white hover:opacity-100"
                  title="이 메시지 복사"
                  aria-label="이 메시지 복사"
                >
                  {copiedKey === turn.id ? <Check size={12} className="text-[#5CD68D]" /> : <Copy size={12} />}
                </button>
                {turn.planOnly && <p className="mb-1 text-[11px] text-[#98ddb3]">기획만</p>}
                {turn.images?.length > 0 && (
                  <div className="mb-2 flex flex-wrap justify-end gap-2">
                    {turn.images.map((img, i) => (
                      <img
                        key={img.id || `${turn.id}-img-${i}`}
                        src={`data:image/png;base64,${img.data}`}
                        alt={img.name || "첨부 이미지"}
                        title={img.name || "첨부 이미지"}
                        className="max-h-36 max-w-[220px] rounded-lg border border-[#4E5C68]/80 object-cover shadow"
                      />
                    ))}
                  </div>
                )}
                <p className="whitespace-pre-wrap text-sm text-[#E6E6E6]">{turn.content}</p>
                {turn.attachments.length > 0 && (
                  <div className="mt-2 flex flex-wrap justify-end gap-1">
                    {turn.attachments.map((filePath) => <span key={filePath} title={filePath} className="rounded-[2px] border border-[#4A4A4A] bg-[#333333] px-2 py-1 text-[10px] text-[#DCDCDC]">{formatGmFileLabel(filePath)}</span>)}
                  </div>
                )}
              </div>
            ) : (
              <article key={turn.id} className="max-w-[94%] rounded-[4px] border border-[#3C3C3C] bg-[#242424] p-4">
                <div className="mb-3 flex items-start justify-between gap-3">
                  <ResponseMeta turn={turn} />
                  <button
                    type="button"
                    onClick={() => handleCopy(turn.id, formatTurnForCopy(turn))}
                    className="inline-flex h-6 shrink-0 items-center gap-1 rounded-[3px] border border-[#3C3C3C] bg-[#2B2B2B] px-2 text-[10px] text-[#BDBDBD] hover:border-[#5CD68D] hover:text-white"
                    title="이 응답과 도구 실행 기록 복사"
                  >
                    {copiedKey === turn.id ? <><Check size={11} className="text-[#5CD68D]" /> 복사됨</> : <><Copy size={11} /> 복사</>}
                  </button>
                </div>
                {turn.data.transactionId && <div className="mb-3 flex flex-wrap items-center gap-3 text-xs text-[#98DDB3]">
                  {turn.data.rolledBack ? "전체 복원 완료" : <>
                    {turn.data.changedPaths?.length > 0 && <details className="min-w-0">
                      <summary className="cursor-pointer">변경된 파일 {turn.data.changedPaths.length}개</summary>
                      <ul className="mt-1 max-h-36 overflow-auto break-all font-mono text-[#ccc]">
                        {turn.data.changedPaths.map(path => <li key={path}>{path}</li>)}
                      </ul>
                    </details>}
                    <button type="button" className="secondary-button" disabled={isApplying || isLoading}
                      onClick={() => rollback(turn)}>이 요청 전체 롤백</button>
                  </>}
                </div>}
                {turn.data.mode === "clarify" ? (
                  <MarkdownReply reply={
                    String(
                      turn.data.question ||
                      turn.data.text ||
                      turn.data.message ||
                      turn.data.summary ||
                      turn.data.reply ||
                      "진행할 옵션을 선택해 주세요."
                    ).trim()
                  } />
                ) : (
                  turn.data.reply && <MarkdownReply reply={turn.data.reply} />
                )}
                {turn.data.mode === "clarify" && (turn.data.options || []).length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {turn.data.options.map((option) => (
                      <button
                        key={option}
                        type="button"
                        disabled={isLoading}
                        onClick={() => assist(option === "+ 새 레이어 생성"
                          ? "새 인스턴스 레이어를 생성해서 배치해줘"
                          : turn.data.question?.includes("룸")
                            ? `${option}에 배치해줘`
                            : `${option} 레이어에 배치해줘`)}
                        className="rounded-full border border-[#4F8063] bg-[#294033] px-3 py-1.5 text-[11px] font-bold text-[#A8DAB8] hover:border-[#66B985] hover:bg-[#345744]"
                      >
                        {option}
                      </button>
                    ))}
                  </div>
                )}
                {(turn.data.actions || []).map((action, index) => {
                  if (action.type === "upsert_object_event") {
                    return (
                      <article key={`action-upsert-event-${action.objectName}-${action.event}-${index}`} className="mt-3 rounded-[3px] border border-[#424242] bg-[rgba(45,138,86,0.16)] p-3">
                        <div className="text-xs font-bold text-[#5CD68D]">이벤트 추가/수정: {action.objectName} · {action.event}</div>
                        {action.description && <p className="mt-2 text-[11px] text-[#9E9E9E]">{action.description}</p>}
                        {typeof action.code === "string" && <pre className="mt-2 max-h-64 overflow-auto rounded bg-[#242424] p-2 text-[11px] text-[#DCDCDC]">{action.code}</pre>}
                      </article>
                    );
                  }
                  if (action.type === "delete_object_event") {
                    return (
                      <article key={`action-delete-event-${action.objectName}-${action.event}-${index}`} className="mt-3 rounded-[3px] border border-[#7A4545] bg-[rgba(138,70,70,0.16)] p-3">
                        <div className="flex items-center gap-2 text-xs font-bold text-[#F0A4A4]">
                          <span className="rounded-[2px] border border-[#A85F5F] bg-[#5A3030] px-1.5 py-0.5 text-[9px]">삭제</span>
                          이벤트 삭제: {action.objectName} · {action.event}
                        </div>
                        {action.description && <p className="mt-2 text-[11px] text-[#C9A0A0]">{action.description}</p>}
                      </article>
                    );
                  }
                  if (action.type === "room_update_instance") {
                    const targetName = action.instanceName || action.objectName || "인스턴스";
                    if (action.action === "move") {
                      return (
                        <article key={`action-update-instance-move-${action.roomName}-${targetName}-${index}`} className="mt-3 rounded-[3px] border border-[#424242] bg-[rgba(45,138,86,0.16)] p-3">
                          <div className="text-xs font-bold text-[#5CD68D]">인스턴스 이동: {targetName} @ {action.roomName} → ({action.x}, {action.y})</div>
                          {action.description && <p className="mt-2 text-[11px] text-[#9E9E9E]">{action.description}</p>}
                        </article>
                      );
                    }
                    if (action.action === "delete") {
                      return (
                        <article key={`action-update-instance-delete-${action.roomName}-${targetName}-${index}`} className="mt-3 rounded-[3px] border border-[#7A4545] bg-[rgba(138,70,70,0.16)] p-3">
                          <div className="flex items-center gap-2 text-xs font-bold text-[#F0A4A4]">
                            <span className="rounded-[2px] border border-[#A85F5F] bg-[#5A3030] px-1.5 py-0.5 text-[9px]">삭제</span>
                            인스턴스 삭제: {targetName} @ {action.roomName}
                          </div>
                          {action.description && <p className="mt-2 text-[11px] text-[#C9A0A0]">{action.description}</p>}
                        </article>
                      );
                    }
                    return (
                      <article key={`action-update-instance-code-${action.roomName}-${targetName}-${index}`} className="mt-3 rounded-[3px] border border-[#424242] bg-[rgba(45,138,86,0.16)] p-3">
                        <div className="text-xs font-bold text-[#5CD68D]">인스턴스 생성 코드 설정: {targetName} @ {action.roomName}</div>
                        {action.description && <p className="mt-2 text-[11px] text-[#9E9E9E]">{action.description}</p>}
                        {typeof action.creationCode === "string" && (
                          <pre className="mt-2 max-h-64 overflow-auto rounded bg-[#242424] p-2 text-[11px] text-[#DCDCDC]">{action.creationCode || "(생성 코드 파일 제거)"}</pre>
                        )}
                      </article>
                    );
                  }
                  if (action.type === "delete_resource") {
                    const typeLabel = ({
                      object: "오브젝트",
                      script: "스크립트",
                      room: "룸",
                      shader: "셰이더",
                      animcurve: "애니메이션 커브",
                      font: "폰트",
                      sequence: "시퀀스"
                    }[action.resourceType] || action.resourceType);
                    return (
                      <article key={`action-delete-resource-${action.resourceType}-${action.name}-${index}`} className="mt-3 rounded-[3px] border border-[#A86A3A] bg-[rgba(138,94,45,0.18)] p-3">
                        <div className="text-xs font-bold text-[#F0C66B]">리소스 삭제 ({typeLabel}): {action.name}</div>
                        <div className="mt-2 rounded-[2px] border border-[#80683A] bg-[#3A3020] px-2 py-1.5 text-[10px] text-[#F0C66B]">
                          ⚠️ 파괴적 작업입니다. 적용 전 백업이 생성되며 리소스 폴더가 삭제됩니다.
                        </div>
                        {action.description && <p className="mt-2 text-[11px] text-[#C9A0A0]">{action.description}</p>}
                      </article>
                    );
                  }
                  if (action.type === "upsert_object") {
                    return (
                      <article key={`action-upsert-object-${action.name}-${index}`} className="mt-3 rounded-[3px] border border-[#424242] bg-[rgba(45,138,86,0.16)] p-3">
                        <div className="text-xs font-bold text-[#5CD68D]">오브젝트 생성/설정: {action.name}</div>
                        {action.description && <p className="mt-2 text-[11px] text-[#9E9E9E]">{action.description}</p>}
                        <pre className="mt-2 max-h-64 overflow-auto rounded bg-[#242424] p-2 text-[11px] text-[#DCDCDC]">
                          {JSON.stringify({
                            sprite: action.sprite,
                            parent: action.parent,
                            solid: action.solid,
                            visible: action.visible,
                            persistent: action.persistent
                          }, null, 2)}
                        </pre>
                        {Array.isArray(action.events) && action.events.length > 0 && (
                          <pre className="mt-2 max-h-64 overflow-auto rounded bg-[#242424] p-2 text-[11px] text-[#DCDCDC]">
                            {action.events.map((event) => typeof event === "string" ? event : `${event.event}${event.code ? `\n${event.code}` : ""}`).join("\n\n")}
                          </pre>
                        )}
                      </article>
                    );
                  }
                  if (action.type === "upsert_script") {
                    return (
                      <article key={`action-upsert-script-${action.name}-${index}`} className="mt-3 rounded-[3px] border border-[#424242] bg-[rgba(45,138,86,0.16)] p-3">
                        <div className="text-xs font-bold text-[#5CD68D]">스크립트 생성/수정: {action.name}</div>
                        {action.description && <p className="mt-2 text-[11px] text-[#9E9E9E]">{action.description}</p>}
                        {typeof action.code === "string" && <pre className="mt-2 max-h-64 overflow-auto rounded bg-[#242424] p-2 text-[11px] text-[#DCDCDC]">{action.code}</pre>}
                      </article>
                    );
                  }
                  if (action.type === "upsert_font") {
                    const presets = Array.isArray(action.rangePresets) ? action.rangePresets : [];
                    return (
                      <article key={`action-upsert-font-${action.name}-${index}`} className="mt-3 rounded-[3px] border border-[#424242] bg-[rgba(45,138,86,0.16)] p-3">
                        <div className="text-xs font-bold text-[#5CD68D]">폰트 생성/설정: {action.name}</div>
                        {action.description && <p className="mt-2 text-[11px] text-[#9E9E9E]">{action.description}</p>}
                        <div className="mt-2 flex flex-wrap gap-1 text-[10px] text-[#DCDCDC]">
                          {action.fontName && <span className="rounded border border-[#55705F] px-1.5 py-0.5">폰트명 {action.fontName}</span>}
                          {action.size !== undefined && <span className="rounded border border-[#55705F] px-1.5 py-0.5">크기 {action.size}</span>}
                          {action.bold !== undefined && <span className="rounded border border-[#55705F] px-1.5 py-0.5">{action.bold ? "굵게" : "보통"}</span>}
                          {action.italic !== undefined && <span className="rounded border border-[#55705F] px-1.5 py-0.5">{action.italic ? "기울임" : "기울임 없음"}</span>}
                          {presets.map((preset) => (
                            <span key={preset} className="rounded border border-[#55705F] px-1.5 py-0.5">범위 {preset}</span>
                          ))}
                          {Array.isArray(action.customRanges) && action.customRanges.map((range, rangeIndex) => (
                            <span key={`${range.lower}-${range.upper}-${rangeIndex}`} className="rounded border border-[#55705F] px-1.5 py-0.5">사용자 범위 {range.lower}-{range.upper}</span>
                          ))}
                        </div>
                      </article>
                    );
                  }
                  if (action.type === "update_sound_properties") {
                    const propertyEntries = [
                      ["볼륨", action.volume],
                      ["압축", action.compression],
                      ["채널", action.channelType],
                      ["샘플레이트", action.sampleRate],
                      ["비트레이트", action.bitRate],
                      ["비트심도", action.bitDepth],
                      ["프리로드", typeof action.preload === "boolean" ? String(action.preload) : undefined],
                      ["오디오 그룹", action.audioGroup]
                    ].filter(([, value]) => value !== undefined);
                    return (
                      <article key={`action-update-sound-${action.soundName}-${index}`} className="mt-3 rounded-[3px] border border-[#424242] bg-[rgba(45,138,86,0.16)] p-3">
                        <div className="text-xs font-bold text-[#5CD68D]">사운드 속성 변경: {action.soundName}</div>
                        {action.description && <p className="mt-2 text-[11px] text-[#9E9E9E]">{action.description}</p>}
                        {propertyEntries.length > 0 && (
                          <div className="mt-2 grid grid-cols-2 gap-1 text-[10px] text-[#DCDCDC]">
                            {propertyEntries.map(([key, value]) => (
                              <div key={key} className="rounded border border-[#55705F] px-1.5 py-0.5">{key}: {String(value)}</div>
                            ))}
                          </div>
                        )}
                      </article>
                    );
                  }
                  if (action.type === "upsert_sequence") {
                    const trackCount = Array.isArray(action.tracks) ? action.tracks.length : 0;
                    const playbackLabel = ({ once: "한 번", loop: "반복", pingpong: "왕복" }[action.playback] || action.playback || "한 번");
                    return (
                      <article key={`action-upsert-sequence-${action.name}-${index}`} className="mt-3 rounded-[3px] border border-[#424242] bg-[rgba(45,138,86,0.16)] p-3">
                        <div className="text-xs font-bold text-[#5CD68D]">시퀀스 생성/수정: {action.name}</div>
                        {action.description && <p className="mt-2 text-[11px] text-[#9E9E9E]">{action.description}</p>}
                        <div className="mt-2 flex flex-wrap gap-1 text-[10px] text-[#DCDCDC]">
                          <span className="rounded border border-[#55705F] px-1.5 py-0.5">프레임 {action.length ?? 60}</span>
                          <span className="rounded border border-[#55705F] px-1.5 py-0.5">FPS {action.playbackSpeed ?? 30}</span>
                          <span className="rounded border border-[#55705F] px-1.5 py-0.5">재생 {playbackLabel}</span>
                          <span className="rounded border border-[#55705F] px-1.5 py-0.5">트랙 {trackCount}</span>
                        </div>
                        {Array.isArray(action.tracks) && action.tracks.length > 0 && (
                          <div className="mt-2 space-y-1 text-[10px] text-[#DCDCDC]">
                            {action.tracks.map((track, trackIndex) => (
                              <div key={`${track.assetType}-${track.assetName}-${trackIndex}`} className="rounded border border-[#55705F] px-1.5 py-0.5">
                                {track.assetType || "asset"} / {track.assetName || "이름 없음"} · 키프레임 {Array.isArray(track.keyframes) ? track.keyframes.length : 0}개
                              </div>
                            ))}
                          </div>
                        )}
                      </article>
                    );
                  }
                  if (action.type === "create_object") {
                    return (
                      <article key={`action-object-${action.name}-${index}`} className="mt-3 rounded-[3px] border border-[#424242] bg-[rgba(45,138,86,0.16)] p-3">
                        <div className="text-xs font-bold text-[#5CD68D]">오브젝트 생성: {action.name}</div>
                        {action.description && <p className="mt-2 text-[11px] text-[#9E9E9E]">{action.description}</p>}
                        {action.createGml && <pre className="mt-2 overflow-auto rounded bg-[#242424] p-2 text-[11px] text-[#DCDCDC]">{action.createGml}</pre>}
                      </article>
                    );
                  }
                  if (action.type === "add_instance" || action.type === "room_add_instance") {
                    return (
                      <article key={`action-instance-${action.roomName}-${action.objectName}-${index}`} className="mt-3 rounded-[3px] border border-[#424242] bg-[rgba(45,138,86,0.16)] p-3">
                        <div className="text-xs font-bold text-[#5CD68D]">룸 배치: {action.objectName} → {action.roomName} ({action.x ?? 0}, {action.y ?? 0})</div>
                        {action.description && <p className="mt-2 text-[11px] text-[#9E9E9E]">{action.description}</p>}
                      </article>
                    );
                  }
                  if (action.type === "duplicate_resource") {
                    return (
                      <article key={`action-duplicate-${action.sourceName}-${action.targetName}-${index}`} className="mt-3 rounded-[3px] border border-[#424242] bg-[rgba(45,138,86,0.16)] p-3">
                        <div className="text-xs font-bold text-[#5CD68D]">
                          {({ room: "룸", object: "오브젝트", script: "스크립트", sprite: "스프라이트" }[action.resourceType] || action.resourceType)} 복제: {action.sourceName} → {action.targetName}
                        </div>
                        {action.description && <p className="mt-2 text-[11px] text-[#9E9E9E]">{action.description}</p>}
                      </article>
                    );
                  }
                  if (["edit_gml", "create_gml"].includes(action.type)) {
                    const actionPath = normalizeProjectPath(action.path);
                    const matchingChange = (turn.data.changes || []).find((change) =>
                      normalizeProjectPath(change.path) === actionPath
                    );
                    return (
                      <div key={`action-gml-${action.path}-${index}`} className="mt-3">
                        <div className="mb-2 flex items-center justify-between">
                          <span title={action.path} className="text-xs font-bold text-[#5CD68D]">{formatGmFileLabel(action.path)}</span>
                          <button type="button" onClick={() => navigator.clipboard.writeText(action.content)} className="text-[#9E9E9E] hover:text-[#DCDCDC]" title="코드 복사"><Copy size={14} /></button>
                        </div>
                        {action.description && <p className="mb-2 text-[11px] text-[#9E9E9E]">{action.description}</p>}
                        <DiffView original={action.original ?? matchingChange?.original ?? ""} proposed={action.content || ""} />
                      </div>
                    );
                  }
                  return null;
                })}
                {!(turn.data.actions || []).some((action) => ["edit_gml", "create_gml"].includes(action.type)) && (turn.data.changes || []).map((change, index) => (
                  <div key={`${change.path}-${index}`} className="mt-3">
                    <div className="mb-2 flex items-center justify-between">
                      <span title={change.path} className="text-xs font-bold text-[#5CD68D]">{formatGmFileLabel(change.path)}</span>
                      <button type="button" onClick={() => navigator.clipboard.writeText(change.content)} className="text-[#9E9E9E] hover:text-[#DCDCDC]" title="코드 복사"><Copy size={14} /></button>
                    </div>
                    {change.reason && <p className="mb-2 text-[11px] text-[#9E9E9E]">{change.reason}</p>}
                    <DiffView original={change.original} proposed={change.content} />
                  </div>
                ))}
                {((turn.data.changes || []).length > 0 || (turn.data.actions || []).length > 0) && (
                  <>
                    {(() => {
                      const state = applyStates[turn.id] || turn.applyState || { status: "idle" };
                      if (state.status === "applying") {
                        return (
                          <button type="button" disabled className="primary-button mt-3 cursor-not-allowed opacity-70">
                            <Loader2 size={15} className="animate-spin" /> 적용 중...
                          </button>
                        );
                      }
                      if (state.status === "applied") {
                        const appliedTime = state.appliedAt
                          ? new Date(state.appliedAt).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })
                          : "";
                        return (
                          <div className="mt-3 flex items-center gap-2">
                            <button type="button" disabled className="cursor-not-allowed rounded-[3px] border border-[#324D3D] bg-[#25332B] px-3 py-2 text-xs font-bold text-[#7FB895] opacity-80">
                              ✓ 프로젝트에 적용됨
                            </button>
                            <span className="text-[10px] text-[#8A8A8A]">
                              {appliedTime ? `${appliedTime} 적용됨` : "적용됨"} · {state.backupId ? `백업 ${state.backupId}` : "백업 저장"}
                            </span>
                          </div>
                        );
                      }
                      return (
                        <button type="button" disabled={isApplying} onClick={() => applyChanges(turn.data, turn.id)} className="primary-button mt-3 disabled:cursor-not-allowed disabled:opacity-70">
                          <Check size={15} /> 프로젝트에 적용
                        </button>
                      );
                    })()}
                    {applySuccess?.messageId === turn.id && (
                      <div className="mt-2 rounded-[3px] border border-[#3F7856] bg-[rgba(45,138,86,0.18)] px-3 py-2 text-xs text-[#8FE5A9]">
                        <div className="font-bold">적용 완료 · 백업 저장됨</div>
                        {applySuccess.warnings?.length > 0 && (
                          <div className="mt-2 space-y-1 font-mono text-[11px] text-[#E6C58A]">
                            {applySuccess.warnings.map((warning, index) => (
                              <div key={`warning-${index}`}>{warning}</div>
                            ))}
                          </div>
                        )}
                        {applySuccess.appliedItems.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {applySuccess.appliedItems.map((item) => <span key={item} title={item} className="rounded-[2px] border border-[#3F7856] px-2 py-1 text-[10px] text-[#C9EBD4]">{formatGmFileLabel(item)}</span>)}
                          </div>
                        )}
                      </div>
                    )}
                    {applyError?.messageId === turn.id && (
                      <div className="mt-2 rounded-[3px] border border-[#7A3535] bg-[#3A2222] px-3 py-3 text-xs text-[#F2B8B8]">
                        <div className="font-bold">{applyError.error}</div>
                        {applyError.locations?.length > 0 && (
                          <div className="mt-2 space-y-1 font-mono text-[11px]">
                            {applyError.locations.map((location, index) => (
                              <div key={`${applyError.targetPath || "gml"}-${location.line}-${index}`}>
                                {applyError.targetPath || "unknown.gml"}:{location.line} - {location.code} — {location.reason}
                              </div>
                            ))}
                          </div>
                        )}
                        {applyError.code === "ALREADY_EXISTS" && (
                          <div className="mt-2 flex flex-wrap gap-2">
                            <button type="button" disabled={isApplying} onClick={() => applyWithConflict(turn.data, "skip", turn.id)} className="rounded-[3px] border border-[#7A3535] bg-[#4A2929] px-2 py-1.5 text-[11px] text-[#F2B8B8] hover:bg-[#553030]">
                              기존 리소스 유지하고 나머지 코드만 적용
                            </button>
                            <button type="button" disabled={isApplying} onClick={() => applyWithConflict(turn.data, "overwrite", turn.id)} className="rounded-[3px] border border-[#9A4545] bg-[#553030] px-2 py-1.5 text-[11px] text-[#F8CCCC] hover:bg-[#623535]">
                              덮어쓰기 후 적용
                            </button>
                          </div>
                        )}
                        <div className="mt-2">
                          <button
                            type="button"
                            disabled={isLoading}
                            onClick={() => fixApplyErrorWithAgent(turn.data, applyError)}
                            className="rounded-[3px] border border-[#80683A] bg-[#4A3A20] px-2 py-1.5 text-[11px] font-bold text-[#F0C66B] hover:bg-[#554526]"
                          >
                            이 에러 에이전트에게 고치게 하기
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </article>
            ))}
            {viewingRunningSession && (
              <article className="max-w-[94%] rounded-[4px] border border-[#3C3C3C] bg-[#242424] p-4">
                <div className="flex items-center gap-3">
                  <Loader2 className="shrink-0 animate-spin text-[#36A364]" size={18} />
                  <div className="min-w-0 flex-1">
                    {liveStatus?.phase === "retry" ? (
                      <p className="rounded-[3px] border border-[#80683A] bg-[#3A3020] px-2 py-1.5 text-xs text-[#F0C66B]">⚠️ {liveStatus.message}</p>
                    ) : (
                      <p className="truncate text-xs font-medium text-[#DCDCDC]">{liveStatus?.message || (elapsed < 2 ? "의도 분석 및 프로젝트 컨텍스트 확인 중..." : "코드 및 변경안을 정리하고 있습니다...")}</p>
                    )}
                  </div>
                  <span className="shrink-0 font-mono text-[10px] text-[#5CD68D]">{elapsed.toFixed(1)}초</span>
                  {savedCount > 0 && <span className="shrink-0 text-[11px] text-[#98DDB3]">저장 {savedCount}</span>}
                  <button type="button" onClick={cancelRequest} title="완료된 작업을 유지하고 중단합니다" className="secondary-button min-h-[32px] px-3">취소</button>
                </div>
                <StepChecklist steps={liveStepPlan} />
                <ProgressLog log={liveProgressLog} />
                {pendingApproval && (
                  <div className="mt-3 rounded-[4px] border border-[#80683A] bg-[#2F281B] p-3 text-xs text-[#F3E2BE]">
                    <div className="font-semibold text-[#F0C66B]">
                      유료 {pendingApproval.kind === "image" ? "이미지" : "효과음"} 생성 승인 요청 · {pendingApproval.name}
                    </div>
                    <p className="mt-1 whitespace-pre-wrap break-words text-[11px] text-[#E6DAC0]">{pendingApproval.prompt}</p>
                    <p className="mt-1.5 text-[11px] text-[#C8B99B]">
                      예상 비용: {pendingApproval.estimatedCost} · 방식: {pendingApproval.authMode === "personal" ? "개인 ElevenLabs 키" : "서버 크레딧"}
                      {pendingApproval.details ? ` · ${pendingApproval.details}` : ""}
                    </p>
                    <p className="mt-1 text-[10px] text-[#D1AE72]">에셋 파일은 롤백할 수 있지만 소모된 유료 크레딧은 복구되지 않습니다.</p>
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      <button type="button" onClick={() => respondApproval(true, false)}
                        className="rounded-[3px] border border-[#4F8063] bg-[#294033] px-3 py-1.5 text-[11px] font-semibold text-[#A8DAB8] hover:border-[#66B985] hover:text-white">
                        허가
                      </button>
                      <button type="button" onClick={() => respondApproval(true, true)}
                        className="rounded-[3px] border border-[#6E6040] bg-[#3C3320] px-3 py-1.5 text-[11px] font-semibold text-[#F3D38A] hover:border-[#F0C66B] hover:text-white">
                        허가 + 자동 허가 켜기
                      </button>
                      <button type="button" onClick={() => respondApproval(false, false)}
                        className="rounded-[3px] border border-[#7A3535] bg-[#3A2222] px-3 py-1.5 text-[11px] font-semibold text-[#F2B8B8] hover:bg-[#4A2929]">
                        거절
                      </button>
                    </div>
                  </div>
                )}
                <ToolCards trace={liveStepTrace} />
              </article>
            )}
            <div ref={feedEndRef} />
          </div>
        </div>
      </main>
      <ChatJumpRail turns={userTurns} activeId={activeJumpId} onJump={jumpToUserTurn} />
      </div>
      <footer className="relative shrink-0 border-t border-[#141414] bg-[#222222] px-4 py-3">
        {attachedImages.length > 0 && (
          <div className="pointer-events-none absolute inset-x-4 bottom-full z-20 mb-2">
            <div className="pointer-events-auto mx-auto max-w-4xl rounded-xl border border-[#3E4E45]/85 bg-[#1D2320]/75 p-2.5 shadow-2xl backdrop-blur-md">
              <div className="mb-2 flex items-center justify-between px-0.5 text-[10px] text-[#A8C4B4]">
                <span>첨부 이미지 {attachedImages.length}/{MAX_ATTACHED_IMAGES} · 자동 PNG 최적화</span>
                {attachedImages.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setAttachedImages([])}
                    className="rounded px-1.5 py-0.5 text-[#C6C6C6] hover:bg-white/10 hover:text-white"
                  >
                    모두 제거
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {attachedImages.map((img) => (
                  <div key={img.id} className="group relative shrink-0">
                    <img
                      src={`data:image/png;base64,${img.data}`}
                      alt={img.name}
                      title={`${img.name} (${img.width}×${img.height})`}
                      className="h-20 w-20 rounded-lg border border-[#4B5F54]/80 bg-[#141816] object-cover shadow-md"
                    />
                    <button
                      type="button"
                      onClick={() => removeAttachedImage(img.id)}
                      aria-label={`${img.name} 제거`}
                      title="이미지 제거"
                      className="absolute -right-1.5 -top-1.5 grid h-5 w-5 place-items-center rounded-full border border-[#5A5A5A] bg-[#222222]/90 text-[#E0E0E0] shadow hover:border-[#FF8A8A] hover:bg-[#5E2828] hover:text-white"
                    >
                      <X size={11} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
        <div className="mx-auto max-w-4xl">
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            {attachedPaths.map((filePath) => (
              <span key={filePath} title={filePath} className="flex items-center gap-1 rounded-[2px] border border-[#4A4A4A] bg-[#333333] px-2 py-1 text-[10px] text-[#DCDCDC]">
                {formatGmFileLabel(filePath)}
                <button type="button" onClick={() => togglePath(filePath)} title={`첨부 해제: ${filePath}`}><X size={11} /></button>
              </span>
            ))}
            <button type="button" aria-pressed={planOnly} disabled={isLoading || isApplying}
              onClick={() => { setPlanOnly(!planOnly); setMessage(""); }}
              title="게임 파일은 수정하지 않고 기획 패널만 갱신합니다"
              className="flex h-7 items-center gap-1.5 rounded-[3px] border border-[#494949] px-2 text-[11px] text-[#bbb] hover:bg-[#333] aria-pressed:border-[#46805a] aria-pressed:bg-[#233b2d] aria-pressed:text-[#8fe2ae] disabled:opacity-60">
              <span className={planOnly ? "h-2 w-2 rounded-full bg-[#5CD68D]" : "h-2 w-2 rounded-full border border-[#888]"} />기획만
            </button>
            {!planOnly && <label className="flex h-7 items-center gap-1.5 px-1 text-[11px] text-[#bbb]"
              title="임시 복사본으로 Windows VM 컴파일과 플레이 화면·로그 검사를 수행합니다(미실행 시 자동으로 VM 컴파일 검증).">
              <input type="checkbox" className="accent-[#368856]" disabled={isLoading || isApplying} checked={playtest}
                onChange={e=>setPlaytest(e.target.checked)} />플레이 검사
            </label>}
            {!planOnly && <label className="flex h-7 items-center gap-1.5 px-1 text-[11px] text-[#e2c68a]"
              title="이미지·효과음 유료 생성 시 매번 묻지 않고 바로 실행합니다 (현재 브라우저 세션 동안 유지).">
              <input type="checkbox" className="accent-[#d8a74a]" disabled={isApplying} checked={allowPaidAuto}
                onChange={e=>setAllowPaidAuto(e.target.checked)} />유료 자동 허가
            </label>}
            <button ref={explorerButtonRef} type="button" onClick={toggleExplorer} className="flex h-7 items-center gap-1 rounded-[3px] border border-[#424242] bg-[#333333] px-2 text-[10px] text-[#B8B8B8] hover:text-[#DCDCDC]">
              <Plus size={12} /> 파일 첨부
            </button>
            <button type="button" onClick={loadRecentFiles} disabled={isLoading} className="flex h-7 items-center gap-1 rounded-[3px] border border-[#424242] px-2 text-[10px] text-[#9E9E9E] hover:bg-[#333333] hover:text-[#DCDCDC] disabled:cursor-not-allowed disabled:opacity-50">
              <FileCode2 size={12} /> 최근 수정 파일
            </button>
          </div>
          {viewingOtherBusySession && (
            <div role="status" className="mb-2 flex items-center justify-between gap-2 rounded-[4px] border border-[#80683A] bg-[#2F281B] px-3 py-1.5 text-[11px] text-[#F0C66B]">
              <span className="flex items-center gap-1.5">
                <Loader2 size={12} className="animate-spin" />
                에이전트가 다른 작업을 진행중입니다
              </span>
              {runningSessionId && (
                <button
                  type="button"
                  onClick={() => selectSession(runningSessionId)}
                  className="rounded-[3px] border border-[#8C713E] px-2 py-0.5 text-[10px] text-[#F5DFA9] hover:bg-[#3D3321]"
                >
                  작업 중인 세션으로 이동
                </button>
              )}
            </div>
          )}
          <AgentComposer playtest={playtest} planOnly={planOnly} planRevision={planRevision} prompt={prompt} setPrompt={setPrompt} history={chatHistory} paths={requestAttachments}
            liveTokens={liveTokens} onSend={assist} onSettings={onConnectionSettings} onMessage={setMessage}
            onPasteImages={addImageFiles} hasImages={attachedImages.length > 0}
            ready={sessionHydrated} busy={isLoading} busyOtherSession={viewingOtherBusySession} applying={isApplying}
            model={model} setModel={setModel} thinkingLevel={thinkingLevel} setThinkingLevel={setThinkingLevel} />
          <p role="status" className="mt-2 min-h-4 text-[11px] text-[#aaa]">{message || (planOnly ? "기획만 저장합니다. 게임을 구현하려면 ‘기획만’을 꺼 주세요." : "편집 요청은 즉시 저장됩니다. 답변에서 요청 전체를 되돌릴 수 있습니다.")}</p>
        </div>
      </footer>
      </div>
      {sessionsOpen && (
        <aside className="flex w-60 shrink-0 flex-col border-l border-[#2B2B2B] bg-[#1E1E1E]" aria-label="대화 세션 목록">
          <div className="flex h-10 shrink-0 items-center justify-between border-b border-[#2B2B2B] px-3">
            <span className="flex items-center gap-1.5 text-[11px] font-semibold text-[#C8C8C8]">
              <MessageSquare size={12} className="text-[#5CD68D]" /> 세션 ({sessions.length})
            </span>
            <button
              type="button"
              onClick={createSession}
              disabled={isApplying || !sessionHydrated}
              className="flex h-6 items-center gap-1 rounded-[3px] border border-[#3F5C4A] bg-[#24352B] px-2 text-[10px] font-medium text-[#98DDB3] hover:border-[#5CD68D] hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
              title="새 대화 세션 추가"
            >
              <Plus size={11} /> 새 세션
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {sessions.length === 0 ? (
              <p className="px-2 py-4 text-center text-[11px] text-[#777]">세션이 없습니다.</p>
            ) : sessions.map((session) => {
              const active = session.id === activeSessionId;
              const isRunning = isLoading && session.id === runningSessionId;
              const switchDisabled = isApplying;
              const deleteDisabled = isApplying || isRunning;
              return (
                <div
                  key={session.id}
                  role="button"
                  tabIndex={switchDisabled ? -1 : 0}
                  aria-current={active ? "true" : undefined}
                  title={isRunning ? "에이전트가 작업 중입니다." : session.title}
                  onClick={() => selectSession(session.id)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      selectSession(session.id);
                    }
                  }}
                  className={`group flex items-start gap-2 rounded-[3px] border px-2.5 py-2 text-left transition-all ${
                    isRunning
                      ? active
                        ? "border-[#4A8B63]/90 bg-[#23352B] text-[#EAEAEA] shadow-[0_0_12px_rgba(92,214,141,0.18)]"
                        : "border-[#3C6F51]/80 bg-[#202E26] text-[#DCDCDC] shadow-[0_0_10px_rgba(92,214,141,0.14)] hover:border-[#4E8B67] hover:bg-[#24342B]"
                      : active
                        ? "border-[#46805A] bg-[#24332A] text-[#EAEAEA]"
                        : "border-transparent bg-[#232323] text-[#BDBDBD] hover:border-[#3A3A3A] hover:bg-[#2A2A2A] hover:text-[#EAEAEA]"
                  } ${switchDisabled && !active ? "cursor-not-allowed opacity-55" : "cursor-pointer"}`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      {isRunning && <Loader2 size={11} className="shrink-0 animate-spin text-[#5CD68D]" aria-label="작업 중" />}
                      <span className="truncate text-[11px] font-medium leading-4">{session.title || "새 대화"}</span>
                    </div>
                    <div className="mt-0.5 text-[10px] text-[#888]">
                      메시지 {session.messageCount ?? 0}개{isRunning ? " · 작업 중" : ""}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={deleteDisabled}
                    onClick={(event) => deleteSession(session.id, event)}
                    className="grid h-5 w-5 shrink-0 place-items-center rounded-[2px] text-[#888] opacity-60 hover:bg-[#3A2626] hover:text-[#F2A6A6] hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-30"
                    title={isRunning ? "작업 중인 세션은 삭제할 수 없습니다." : "세션 삭제"}
                    aria-label={`${session.title || "새 대화"} 삭제`}
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              );
            })}
          </div>
          <div className="shrink-0 border-t border-[#2B2B2B] px-3 py-2 text-[10px] leading-4 text-[#7F7F7F]">
            세션별로 대화 컨텍스트가 분리 저장됩니다.
          </div>
        </aside>
      )}
      </div>
      {libraryModalOpen && createPortal(
        <div className="fixed inset-0 z-[120] grid place-items-center bg-black/60 p-4" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setLibraryModalOpen(false);
        }}>
          <section className="w-[620px] max-w-full rounded-[5px] border border-[#4A4A4A] bg-[#262626] shadow-2xl" role="dialog" aria-modal="true">
            <header className="flex items-center justify-between border-b border-[#424242] px-4 py-3">
              <div>
                <h2 className="text-sm font-bold text-[#DCDCDC]">커스텀 라이브러리 관리</h2>
                <p className="mt-1 text-[11px] text-[#9E9E9E]">
                  {libraryStatusAvailable ? "프로젝트에 필요한 GML 유틸리티를 설치하거나 최신화합니다." : "asset-server에 연결할 수 없습니다."}
                </p>
              </div>
              <button type="button" onClick={() => setLibraryModalOpen(false)} className="grid h-7 w-7 place-items-center rounded-[3px] text-[#9E9E9E] hover:bg-[#3D3D3D] hover:text-[#DCDCDC]" title="닫기">
                <X size={16} />
              </button>
            </header>
            <div className="max-h-[420px] space-y-2 overflow-y-auto p-4">
              {libraries.map((library) => {
                const selected = selectedLibraries.includes(library.name);
                const statusLabel = library.status === "up_to_date"
                  ? "최신"
                  : library.status === "outdated"
                    ? "업데이트 가능"
                    : "미설치";
                const statusClass = library.status === "up_to_date"
                  ? "border-[#365A43] bg-[#26352D] text-[#85C99E]"
                  : library.status === "outdated"
                    ? "border-[#7A6638] bg-[#3B3423] text-[#E5C878]"
                    : "border-[#5A5A5A] bg-[#343434] text-[#B8B8B8]";
                return (
                  <label key={library.name} className={`flex cursor-pointer items-start gap-3 rounded-[4px] border p-3 ${selected ? "border-[#4E8061] bg-[#29352F]" : "border-[#424242] bg-[#303030]"}`}>
                    <input
                      type="checkbox"
                      checked={selected}
                      onChange={() => toggleLibrary(library.name)}
                      className="mt-0.5 accent-[#36A364]"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-bold text-[#DCDCDC]">{library.name}</span>
                        <span className={`rounded-[2px] border px-2 py-0.5 text-[10px] ${statusClass}`}>{statusLabel}</span>
                      </div>
                      <p className="mt-1 text-[11px] text-[#AFAFAF]">{library.description}</p>
                      {library.dependencies?.length > 0 && (
                        <p className="mt-1 text-[10px] text-[#7E9C88]">의존성: {library.dependencies.join(", ")}</p>
                      )}
                    </div>
                  </label>
                );
              })}
              {!libraryStatusAvailable && (
                <div className="rounded-[3px] border border-[#5A4A35] bg-[#382F22] px-3 py-2 text-xs text-[#D7C08C]">
                  라이브러리 서버가 오프라인입니다. 서버를 켜고 다시 열어주세요.
                </div>
              )}
            </div>
            {(librarySummary || backupNotice) && (
              <div className="mx-4 mb-3 rounded-[3px] border border-[#3F674E] bg-[#26382E] px-3 py-2 text-[11px] text-[#B9D4C3]">
                {librarySummary && <div>{librarySummary}</div>}
                {backupNotice && <div className="mt-1 text-[#92A899]">{backupNotice}</div>}
              </div>
            )}
            <footer className="flex items-center justify-end gap-2 border-t border-[#424242] px-4 py-3">
              <button
                type="button"
                disabled={libraryLoading || !libraryStatusAvailable}
                onClick={() => installLibraries(libraries.filter((library) => library.status !== "up_to_date").map((library) => library.name))}
                className="secondary-button disabled:cursor-not-allowed disabled:opacity-50"
              >
                모두 최신화
              </button>
              <button
                type="button"
                disabled={libraryLoading || !selectedLibraries.length}
                onClick={() => installLibraries(selectedLibraries)}
                className="primary-button min-w-[150px] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {libraryLoading ? <><Loader2 size={14} className="animate-spin" /> 설치 중...</> : "선택 항목 설치 / 업데이트"}
              </button>
            </footer>
          </section>
        </div>,
        document.body
      )}
    </div>
  );
}
