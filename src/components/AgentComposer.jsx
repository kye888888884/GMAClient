import { useLayoutEffect, useRef, useState } from "react";
import { Bot, Loader2 } from "lucide-react";
import { useTabEffect } from "../utils/tabActivity";
import { CONTEXT_TOKENS } from "../../project/agentConfig";
import { estimateTokens } from "../../project/agentContext";
import { GmAiModelSelect } from "./GmAiThinkingLevelControl";

const commands = [
  ["/compact", "대화를 요약해 다음 요청에 사용합니다. Gemini 사용량이 발생합니다."],
  ["/context", "현재 컨텍스트 사용량을 확인합니다."],
  ["/settings", "Gemini 연결 설정을 엽니다."]
];
const number = n => n.toLocaleString("ko-KR");

function ContextMeter({ playtest, planOnly, planRevision, history, paths, prompt, busy, liveTokens, open, setOpen }) {
  const [estimate, setEstimate] = useState(null);
  const files = JSON.stringify(paths);
  useTabEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch("/api/local/agent/context", {
          method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ playtest, planOnly, prompt, chatHistory: history, attachedPaths: JSON.parse(files) })
        });
        const data = await response.json();
        if (!controller.signal.aborted) setEstimate(response.ok ? data : { failed: true });
      } catch { if (!controller.signal.aborted) setEstimate({ failed: true }); }
    }, 350);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [history, files, busy, playtest, planOnly, planRevision, prompt]);

  const draft = busy || prompt.startsWith("/") ? 0 : estimateTokens(prompt.trim());
  const actual = busy && liveTokens > 0;
  const used = actual ? liveTokens : estimate?.base != null ? estimate.base + draft : null;
  const percent = 100 * (used || 0) / CONTEXT_TOKENS;
  const label = used == null ? (estimate?.failed ? "컨텍스트 용량을 확인할 수 없습니다." : "컨텍스트 확인 중") : (actual ? "최근 입력 " : "예상 입력 ") +
    number(used) + " / " + number(CONTEXT_TOKENS) + " 토큰";
  return <div className="relative">
    <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} title={label}
      aria-label={"컨텍스트 · " + label}
      className="flex items-center gap-1.5 rounded px-1.5 py-2 text-[11px] tabular-nums text-[#bcbcbc] hover:bg-[#333]">
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="6" fill="none" stroke="#555" strokeWidth="2.5"/>
        <circle cx="8" cy="8" r="6" fill="none" stroke={percent >= 50 ? "#F0C66B" : "#5CD68D"} strokeWidth="2.5"
          pathLength="100" strokeDasharray={Math.min(percent, 100) + " 100"} transform="rotate(-90 8 8)"/>
      </svg>
      {used == null ? "컨텍스트" : `${actual ? "" : "≈"}${number(used)} / 1M · ${percent.toFixed(1)}%`}
    </button>
    {open && <div role="status" className="absolute bottom-full left-1/2 z-20 mb-2 w-[min(260px,58vw)] -translate-x-1/2 rounded border border-[#505050] bg-[#242424] p-3 text-xs leading-5 text-[#ccc] shadow-xl">
      <strong className="text-[#eee]">컨텍스트</strong>
      <p>{label}</p>
      {actual ? <p>도구 결과를 포함한 최근 모델 호출 기준입니다.</p> : used != null && <>
        <p>대화 {number(estimate.history)} · 첨부 {number(estimate.attachments)} · 입력 {number(draft)}</p>
        <p>시스템 지침과 도구 명세도 포함한 추정치입니다.</p>
      </>}
      <p className={percent >= 50 ? "text-[#F0C66B]" : "text-[#98DDB3]"}>
        {percent >= 50 ? "50% 이상 사용 중 · /compact로 대화를 요약하는 것을 권장합니다." : "/compact 명령으로 대화를 요약할 수 있습니다."}
      </p>
    </div>}
  </div>;
}

export default function AgentComposer({ playtest, planOnly, planRevision, prompt, setPrompt, history, paths, liveTokens, onSend, onSettings,
  onMessage, onPasteImages, hasImages = false, ready, busy, busyOtherSession = false, applying, model, setModel, thinkingLevel, setThinkingLevel }) {
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [index, setIndex] = useState(0);
  const input = useRef(null);
  useTabEffect(() => {
    if (planOnly && ready && !busy) input.current?.focus();
  }, [planOnly, ready]);
  useLayoutEffect(() => {
    const node = input.current;
    node.style.height = "auto";
    node.style.height = Math.min(160, node.scrollHeight) + "px";
  }, [prompt]);
  const query = prompt.trim().startsWith("/") ? prompt.trim().toLowerCase() : "";
  const matches = !busy && !hidden && /^\/[a-z]*$/.test(query)
    ? commands.filter(([name]) => name.startsWith(query)) : [];
  const selected = index % (matches.length || 1);
  function submit(value) {
    if (busy || applying || !ready) return;
    setOpen(false);
    if (!value.startsWith("/")) return onSend();
    if (value === "/compact") return onSend("/compact");
    if (value !== "/context" && value !== "/settings") {
      onMessage("알 수 없는 명령입니다. / 를 입력해 사용 가능한 명령을 확인하세요.");
      return;
    }
    setPrompt("");
    onMessage("");
    if (value === "/context") setOpen(true);
    else onSettings?.();
  }
  function onKeyDown(event) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && (matches.length || open)) {
      event.preventDefault(); event.stopPropagation(); setHidden(true); setOpen(false);
    } else if (matches.length && ["ArrowUp", "ArrowDown"].includes(event.key)) {
      event.preventDefault();
      setIndex((selected + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
    } else if (matches.length && event.key === "Tab" && !event.shiftKey) {
      event.preventDefault(); setPrompt(matches[selected][0]); setIndex(0);
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault(); submit(matches[selected]?.[0] || query);
    }
  }
  return <>
    <div className="relative" onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setHidden(true);
    }}>
      {matches.length > 0 && <div id="agent-commands" role="listbox" aria-label="사용 가능한 명령"
        className="absolute inset-x-0 bottom-full z-20 mb-1 max-h-[35vh] overflow-y-auto rounded border border-[#505050] bg-[#242424] p-1 shadow-xl">
        {matches.map(([name, description], i) =>
          <button key={name} id={"agent-cmd-" + i} type="button" role="option" aria-selected={i === selected}
            className={`flex w-full items-center gap-3 rounded px-3 py-2 text-left text-xs text-[#ccc] hover:bg-[#393939] ${i === selected ? "bg-[#30473b]" : ""}`}
            onMouseDown={e => e.preventDefault()} onClick={() => submit(name)}>
            <code className="w-20 shrink-0 text-[#98DDB3]">{name}</code>{description}
          </button>)}
      </div>}
      <textarea ref={input} value={prompt} rows={2} disabled={!ready || busy}
        onFocus={() => setHidden(false)}
        onPaste={event => {
          const files = [...(event.clipboardData?.items || [])]
            .filter(item => item.kind === "file" && item.type.startsWith("image/"))
            .map(item => item.getAsFile())
            .filter(Boolean);
          if (!files.length) return;
          if (!event.clipboardData?.getData("text/plain")) event.preventDefault();
          onPasteImages?.(files);
        }}
        aria-label="Project Agent 요청" aria-autocomplete="list" aria-controls={matches.length ? "agent-commands" : undefined}
        aria-activedescendant={matches.length ? "agent-cmd-" + selected : undefined}
        className="min-h-[44px] max-h-[160px] w-full resize-none overflow-y-auto rounded-[4px] border border-[#424242] bg-[#2B2B2B] px-3 py-2.5 text-sm text-[#DCDCDC] outline-none focus:border-[#5A8A70]"
        onChange={event => { setPrompt(event.target.value); setIndex(0); setHidden(false); setOpen(false); }}
        onKeyDown={onKeyDown} placeholder={hasImages ? "이미지에 대해 물어볼 내용을 입력하세요 (Enter로 바로 전송)" : planOnly ? "어떤 게임을 만들고 싶나요? 예) 방향키로 공을 굴려 결승점에 도달하는 3D 게임" : "예: objPlayer의 이동 속도를 5로 바꿔줘 · 이미지 붙여넣기/드롭 · / 명령어"} />
    </div>
    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-1">
        <GmAiModelSelect value={model} onChange={setModel} disabled={busy} placement="top" variant="text" className="mr-1" />
        {["LOW", "MEDIUM", "HIGH"].map(level =>
          <button key={level} type="button" disabled={busy} onClick={() => setThinkingLevel(level)}
            className={`rounded-[3px] px-2 py-1 text-[11px] disabled:opacity-50 ${thinkingLevel === level ? "border-b-2 border-[#36A364] bg-[#333333] text-[#DCDCDC]" : "text-[#9E9E9E] hover:bg-[#333333] hover:text-[#DCDCDC]"}`}>
            {level[0] + level.slice(1).toLowerCase()}
          </button>)}
      </div>
      <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
        <ContextMeter playtest={playtest} planOnly={planOnly} planRevision={planRevision} history={history} paths={paths} prompt={prompt} busy={busy} liveTokens={liveTokens} open={open} setOpen={setOpen}/>
        <button type="button" onClick={() => submit(matches[selected]?.[0] || query)} disabled={!ready || busy || applying}
          className="primary-button disabled:cursor-not-allowed disabled:opacity-70">
          {busyOtherSession ? <><Loader2 size={16} className="animate-spin" /> 에이전트가 다른 작업을 진행중입니다</>
            : busy ? <><Loader2 size={16} className="animate-spin" /> 응답 생성 중...</>
            : <><Bot size={16} /> 요청 보내기 <span className="ml-1 text-[10px] opacity-60">Enter</span></>}
        </button>
      </div>
    </div>
  </>;
}
