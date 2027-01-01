import { useAgentResource } from "../utils/agentChanges";
import { useEffect, useMemo, useRef, useState } from "react";
import { FileCode2, PictureInPicture2, Settings, WandSparkles, X } from "lucide-react";
import CodeSaveControl from "../components/CodeSaveControl";
import { GmGmlEditor } from "../components/GmGmlEditor";
import GmGmlAiPanel from "../components/GmGmlAiPanel";
import CodeEditorSettingsPanel from "../components/CodeEditorSettingsPanel";
import PanelResizeHandle from "../components/PanelResizeHandle";
import {
  openFloatingCodeWindow,
  publishFloatingCodeSaved,
  setFloatingCodeDrag,
  subscribeFloatingCodeSaved
} from "../components/floatingCode/floatingCodeStore";
import { useCodeEditorSettings } from "../utils/codeEditorSettings";
import { useAutoSaveResource } from "../utils/useAutoSaveResource";
import { checkGmlAutoSave } from "../utils/gmlAutoSave";
import { loadProjectSymbols } from "../utils/gmlProjectSymbolsStore";
import { explorerRequest } from "../components/resourceExplorerApi";
import { usePaneResources, usePaneSave } from "./usePane";

function GmlBadge() {
  return <span className="mr-2 shrink-0 rounded-[2px] border border-[#4B505E] bg-[#303440] px-1.5 py-0.5 text-[9px] text-[#C3C9DC]">GML</span>;
}

export default function ScriptEditorPane(props) {
  const { resourceName: selectedName, isActive: active, hostMode, onReserveWidth } = props;
  const { items, selected, reload, notice, showNotice } = usePaneResources("scripts", props);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [code, setCode] = useState("");
  const [originalCode, setOriginalCode] = useState("");
  const [saving, setSaving] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [cursor, setCursor] = useState({ line: 1, column: 1 });
  const [lintCounts, setLintCounts] = useState({ errors: 0, warnings: 0 });
  const [lintDiagnostics, setLintDiagnostics] = useState([]);
  const [gmlSelection, setGmlSelection] = useState(null);
  const [activeFunctionCall, setActiveFunctionCall] = useState(null);
  const codeEditorRef = useRef(null);
  const scriptLayoutRef = useRef(null);
  const [aiPanelOpen, setAiPanelOpen] = useState(false);
  const [aiPanelWidth, setAiPanelWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_script_ai_panel_width"));
      return Number.isFinite(saved) ? Math.min(560, Math.max(260, saved)) : 350;
    } catch {
      return 350;
    }
  });
  const codeEditorSettings = useCodeEditorSettings();
  const dirty = selectedName !== "" && code !== originalCode;

  useEffect(() => { onReserveWidth?.(aiPanelOpen ? aiPanelWidth + 6 : 0); }, [aiPanelOpen, aiPanelWidth, onReserveWidth]);
  useEffect(() => { if (active) void loadProjectSymbols(); }, [active]);

  const agentRevision = useAgentResource("scripts", selectedName, reload,
    () => dirty || saving, showNotice);

  useEffect(() => {
    setActiveFunctionCall(null);
  }, [selectedName]);

  useEffect(() => {
    if (!selectedName) {
      setDetail(null);
      setCode("");
      setOriginalCode("");
      setCursor({ line: 1, column: 1 });
      setLintCounts({ errors: 0, warnings: 0 });
      setLintDiagnostics([]);
      setGmlSelection(null);
      return;
    }
    const controller = new AbortController();
    setDetailLoading(true);
    setDetail(null);
    setGmlSelection(null);
    setLintCounts({ errors: 0, warnings: 0 });
    setLintDiagnostics([]);
    fetch(`/local/scripts/detail?name=${encodeURIComponent(selectedName)}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "스크립트 상세 정보를 불러오지 못했습니다.");
        if (!controller.signal.aborted) {
          setDetail(data);
          setCode(data.code || "");
          setOriginalCode(data.code || "");
          setCursor({ line: 1, column: 1 });
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setDetail(null);
          setCode("");
          setOriginalCode("");
          showNotice(error.message);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false);
      });
    return () => { controller.abort(); };
  }, [selectedName, agentRevision]);

  const floatCurrentScript = async () => {
    if (!selectedName) return;
    if (!await flushCode()) return;
    openFloatingCodeWindow({ kind: "script", scriptName: selectedName });
  };

  const selectedNameRef = useRef(selectedName);
  selectedNameRef.current = selectedName;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  useEffect(() => subscribeFloatingCodeSaved(({ target }) => {
    if (target.kind !== "script" || target.scriptName !== selectedNameRef.current) return;
    if (dirtyRef.current) return;
    const expected = target.scriptName;
    fetch(`/local/scripts/detail?name=${encodeURIComponent(expected)}`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && data.name === expected && selectedNameRef.current === expected && !dirtyRef.current) {
          setCode(data.code || "");
          setOriginalCode(data.code || "");
        }
      })
      .catch(() => {});
  }), []);

  const changeAiPanelWidth = (width) => {
    setAiPanelWidth(width);
    try { localStorage.setItem("gm_script_ai_panel_width", String(width)); } catch {}
  };

  const save = async ({ silent = false } = {}) => {
    const targetName = selectedName;
    const snapshotCode = code;
    if (!targetName || detail?.name !== targetName) return false;
    setSaving(true);
    try {
      const data = await explorerRequest("/local/scripts/save", { name: targetName, code: snapshotCode, expected: originalCode });
      if (selectedNameRef.current === targetName) {
        setOriginalCode(snapshotCode);
      }
      void loadProjectSymbols("updated");
      publishFloatingCodeSaved({ kind: "script", scriptName: targetName }, "docked");
      if (!silent) showNotice(`"${data.name}" 스크립트를 저장했습니다.`);
    } catch (error) {
      if (!silent) showNotice(error.message);
      throw error;
    } finally {
      setSaving(false);
    }
  };

  const relativePath = `scripts/${selectedName}/${selectedName}.gml`;
  const { status: codeSaveStatus, flush: flushCode, blocked } = useAutoSaveResource({
    standalone: hostMode === "floating",
    enabled: codeEditorSettings.autoSave,
    intervalSec: codeEditorSettings.autoSaveIntervalSec,
    active,
    resourceKey: selectedName,
    isDirty: dirty && detail?.name === selectedName,
    revision: code,
    checkAutoSave: signal => checkGmlAutoSave(relativePath, code, signal),
    onError: showNotice,
    save: () => save({ silent: true })
  });

  const resourceCompletions = useMemo(() => ({
    scripts: items.map((item) => ({ name: item.name, detail: "script" })),
    scriptName: selectedName || undefined,
    relativePath: selectedName ? `scripts/${selectedName}/${selectedName}.gml` : undefined
  }), [items, selectedName]);

  usePaneSave(props, dirty, codeSaveStatus, flushCode);

  return (
    <>
      <section className="flex min-h-0 flex-1 flex-col overflow-hidden border-l border-[#141414] bg-[#202020]">
        {selected ? (
          <>
            <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b border-[#141414] px-3 py-2">
              <div
                draggable={hostMode === "embedded"}
                onDragStart={(dragEvent) => {
                  dragEvent.dataTransfer.setData("text/plain", selected.name);
                  setFloatingCodeDrag({
                    target: { kind: "script", scriptName: selected.name },
                    source: "header",
                    title: selected.name,
                    subtitle: `${selected.name}.gml`
                  });
                }}
                onDragEnd={() => setFloatingCodeDrag(null)}
                className="flex min-w-0 cursor-grab items-center gap-2 rounded-[3px] px-1 py-0.5 hover:bg-[#2C2C2C] active:cursor-grabbing"
                title={hostMode === "embedded" ? "드래그하여 플로팅 창으로 띄우기" : selectedName}
              >
                <FileCode2 size={17} className="shrink-0 text-[#BFC6DF]" />
                <div className="min-w-0">
                  <div className="flex items-center gap-1">
                    <h2 className="truncate text-[13px] font-bold text-[#EFEFEF]">{selected.name}</h2>
                    {dirty && <span className="text-[13px] text-[#E7C36A]" title="저장되지 않은 변경사항">*</span>}
                  </div>
                  <p className="truncate text-[10px] text-[#9E9E9E]">
                    {selected.folderPath ? selected.folderPath : "(루트)"} / {selected.name}.gml
                  </p>
                </div>
              </div>
              <GmlBadge />
              {hostMode === "embedded" && <button type="button" className="secondary-button ml-auto !h-8 !min-h-8 !px-2 text-[10px]"
                disabled={detail?.name !== selectedName} onClick={async () => {
                  if (await flushCode()) props.onRequestOpenResource?.({ type: "script", name: selectedName });
                }}><PictureInPicture2 size={13}/> 플로팅 창으로 열기</button>}
              {hostMode === "embedded" && <button
                type="button"
                onClick={() => { void floatCurrentScript(); }}
                className="secondary-button ml-auto !h-8 !min-h-8 !px-2 text-[10px]"
                title="스크립트를 플로팅 창으로 띄우기"
              >
                <PictureInPicture2 size={13} /> 코드만
              </button>}
              <button type="button" onClick={() => setSettingsOpen(true)} className="secondary-button !h-8 !min-h-8 !px-2 text-[10px]" title="코드 에디터 설정">
                <Settings size={13} /> 에디터 설정
              </button>
              <CodeSaveControl
                autoSave={codeEditorSettings.autoSave}
                autoSaveIntervalSec={codeEditorSettings.autoSaveIntervalSec}
                dirty={dirty}
                saving={saving}
                status={codeSaveStatus}
                blocked={blocked}
                loading={detailLoading || detail?.name !== selectedName}
                onSave={() => { void flushCode("manual"); }}
              />
              <button
                type="button"
                onClick={() => setAiPanelOpen((open) => !open)}
                aria-pressed={aiPanelOpen}
                className={`h-8 shrink-0 rounded-[3px] border px-2.5 text-[10px] ${aiPanelOpen ? "border-[#36A364] bg-[#244D39] text-[#A6E3B9]" : "border-[#454545] bg-[#303030] text-[#CFCFCF] hover:border-[#56B67B] hover:text-[#A6E3B9]"}`}
              >
                <WandSparkles size={12} className="mr-1 inline" /> AI 생성
              </button>
            </header>

            <div ref={scriptLayoutRef} className="relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden border-b border-[#141414] bg-[#1D1D1D]">
              {detailLoading ? (
                <div className="grid flex-1 place-items-center text-[11px] text-[#9E9E9E]">스크립트 불러오는 중...</div>
              ) : !detail ? (
                <div className="grid flex-1 place-items-center text-[11px] text-[#FF9C9C]">스크립트 소스를 불러올 수 없습니다.</div>
              ) : null}
              <div className={detail?.name === selectedName ? "flex min-w-0 flex-1" : "hidden"} style={{ minWidth: aiPanelOpen ? 400 : undefined }}>
                  <GmGmlEditor
                    ref={codeEditorRef}
                    value={code}
                    loading={detail?.name !== selectedName}
                    fileName={`${selectedName}.gml`}
                    relativePath={relativePath}
                    scriptName={selectedName}
                    onChange={setCode}
                    onSave={() => { void flushCode("manual"); }}
                    onCursorChange={(line, column) => setCursor({ line, column })}
                    onDiagnosticsChange={setLintCounts}
                    onDiagnosticsListChange={setLintDiagnostics}
                    onSelectionChange={setGmlSelection}
                    onActiveFunctionCallChange={setActiveFunctionCall}
                    resources={resourceCompletions}
                  />
              </div>
              {aiPanelOpen && detail && (
                <PanelResizeHandle
                  width={aiPanelWidth}
                  defaultWidth={350}
                  minWidth={260}
                  maxWidth={() => {
                    const available = (scriptLayoutRef.current?.clientWidth ?? 0) - 400 - 6;
                    return Math.min(560, Math.max(260, available));
                  }}
                  direction="right"
                  label="GML AI 에이전트 패널 너비 조절"
                  onWidthChange={changeAiPanelWidth}
                  onResizeEnd={() => window.dispatchEvent(new CustomEvent("gm-code-editor-resize"))}
                />
              )}
              {aiPanelOpen && detail && (
                <GmGmlAiPanel
                  open={aiPanelOpen}
                  onClose={() => setAiPanelOpen(false)}
                  scriptName={selectedName}
                  code={code}
                  diagnostics={lintDiagnostics}
                  projectAssets={{
                    scripts: items.map((item) => item.name)
                  }}
                  width={aiPanelWidth}
                  selection={gmlSelection}
                  onClearSelection={() => codeEditorRef.current?.clearSelection()}
                  onApply={(nextCode, replace) => {
                    if (replace) {
                      codeEditorRef.current?.replaceRange(replace.replaceFrom, replace.replaceTo, nextCode);
                    } else {
                      setCode(nextCode);
                    }
                  }}
                  showNotice={showNotice}
                />
              )}
            </div>

            <footer className="flex h-7 shrink-0 items-center gap-3 border-t border-[#343434] bg-[#252525] px-3 text-[10px] text-[#B8B8B8]">
              <span>Ln {cursor.line}, Col {cursor.column}</span>
              {activeFunctionCall && (
                (() => {
                  const call = activeFunctionCall;
                  const parameterNames = call.parameters.map((parameter) =>
                    parameter.optional && !parameter.name.includes("=")
                      ? `[${parameter.name}]`
                      : parameter.name
                  );
                  const highlightedIndex = call.variadic && call.activeParamIndex >= call.parameters.length - 1
                    ? Math.max(0, call.parameters.length - 1)
                    : call.activeParamIndex < call.parameters.length
                      ? call.activeParamIndex
                      : -1;
                  const fullSignature = `${call.name}(${parameterNames.join(", ")}) -> ${call.returnType || "unknown"}${call.description ? `\n${call.description}` : ""}`;

                  return (
                    <div
                      className="min-w-0 flex-1 overflow-hidden whitespace-nowrap text-center font-mono text-[10px] text-[#CFCFCF]"
                      title={fullSignature}
                      aria-live="polite"
                    >
                      <span>{call.name}(</span>
                      {parameterNames.length === 0 ? (
                        <span />
                      ) : parameterNames.map((parameterName, index) => (
                        <span key={`${parameterName}-${index}`}>
                          {index > 0 ? ", " : ""}
                          <span
                            className={index === highlightedIndex
                              ? "rounded-[2px] bg-[#3B4A34] px-0.5 font-bold text-[#F2D27A] underline decoration-[#F2D27A]"
                              : undefined}
                          >
                            {parameterName}
                          </span>
                        </span>
                      ))}
                      <span>{`) -> ${call.returnType || "unknown"}`}</span>
                    </div>
                  );
                })()
              )}
              <button type="button" onClick={() => codeEditorRef.current?.jumpToDiagnostic("error")} className="ml-auto flex shrink-0 items-center gap-1 text-[#FF7777] hover:text-[#FFAAAA]" disabled={lintCounts.errors === 0}>
                <span aria-hidden="true">●</span> Errors: {lintCounts.errors}
              </button>
              <button type="button" onClick={() => codeEditorRef.current?.jumpToDiagnostic("warning")} className="flex items-center gap-1 text-[#E7C36A] hover:text-[#FFD98A]" disabled={lintCounts.warnings === 0}>
                <span aria-hidden="true">▲</span> Warnings: {lintCounts.warnings}
              </button>
            </footer>
          </>
        ) : (
          <div className="grid h-full place-items-center p-8 text-center">
            <div className="max-w-[420px] text-[12px] leading-6 text-[#9E9E9E]">
              <FileCode2 size={30} className="mx-auto mb-3 text-[#777777]" />
              탐색기에서 스크립트를 선택하세요.
              <br />
              GML 코드 에디터가 이 영역에 표시됩니다.
            </div>
          </div>
        )}
      </section>
      {settingsOpen && (
        <div className="fixed inset-0 z-[10080] grid place-items-center bg-black/70 p-4" role="dialog" aria-modal="true" aria-label="코드 에디터 설정">
          <div className="max-h-[calc(100vh-32px)] w-[min(760px,calc(100vw-32px))] overflow-y-auto rounded-[6px] border border-[#555] bg-[#282828] p-5 shadow-2xl">
            <header className="mb-2 flex items-center">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-[#EFEFEF]"><Settings size={16} /> 코드 에디터 설정</h2>
              <button type="button" onClick={() => setSettingsOpen(false)} className="ml-auto grid h-8 w-8 place-items-center rounded-[3px] text-[#AFAFAF] hover:bg-[#3A3A3A]" aria-label="닫기"><X size={16} /></button>
            </header>
            <CodeEditorSettingsPanel />
          </div>
        </div>
      )}
      {notice && <div role="status" className="fixed bottom-4 right-4 z-[10060] rounded-[3px] border border-[#36A364] bg-[#252525] px-3 py-2 text-[11px] text-[#DCDCDC] shadow-lg">{notice}</div>}
    </>
  );
}
