import { useAgentResource } from "../utils/agentChanges";
import { resourceItems } from "../utils/resourceItems";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FileCode2, PictureInPicture2, RefreshCw, Save, Settings, WandSparkles, X } from "lucide-react";
import ResourceExplorerTree, { ResourceExplorerDialog, resourceNameError } from "./ResourceExplorerTree";
import { GmGmlEditor } from "./GmGmlEditor";
import GmGmlAiPanel from "./GmGmlAiPanel";
import CodeEditorSettingsPanel from "./CodeEditorSettingsPanel";
import PanelResizeHandle from "./PanelResizeHandle";
import {
  openFloatingCodeWindow,
  publishFloatingCodeSaved,
  setFloatingCodeDrag,
  subscribeFloatingCodeSaved
} from "./floatingCode/floatingCodeStore";
import { createExplorerFolder, deleteExplorerFolder, explorerRequest, moveExplorerResource, readFolderContents } from "./resourceExplorerApi";
import { useCodeEditorSettings } from "../utils/codeEditorSettings";
import { useAutoSaveResource } from "../utils/useAutoSaveResource";
import { loadProjectSymbols } from "../utils/gmlProjectSymbolsStore";

const readScriptFolderContents = (path) => readFolderContents("script", path);

function GmlBadge() {
  return <span className="mr-2 shrink-0 rounded-[2px] border border-[#4B505E] bg-[#303440] px-1.5 py-0.5 text-[9px] text-[#C3C9DC]">GML</span>;
}

const renderItemIcon = () => <FileCode2 size={16} aria-hidden="true" className="shrink-0 text-[#BFC6DF]" />;
const renderItemMeta = () => <GmlBadge />;

export default function ScriptsTab({ active }) {
  const [items, setItems] = useState([]);
  const [folders, setFolders] = useState([]);
  const [selectedName, setSelectedName] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [code, setCode] = useState("");
  const [originalCode, setOriginalCode] = useState("");
  const [saving, setSaving] = useState(false);
  const [create, setCreate] = useState(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [cursor, setCursor] = useState({ line: 1, column: 1 });
  const [lintCounts, setLintCounts] = useState({ errors: 0, warnings: 0 });
  const [lintDiagnostics, setLintDiagnostics] = useState([]);
  const [gmlSelection, setGmlSelection] = useState(null);
  const [activeFunctionCall, setActiveFunctionCall] = useState(null);
  const explorerRef = useRef(null);
  const codeEditorRef = useRef(null);
  const scriptLayoutRef = useRef(null);
  const requestRef = useRef(null);
  const noticeTimer = useRef(null);
  const [explorerWidth, setExplorerWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_script_explorer_width"));
      return Number.isFinite(saved) ? Math.min(480, Math.max(180, saved)) : 260;
    } catch {
      return 260;
    }
  });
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
  const selected = items.find((item) => item.name === selectedName);
  const dirty = selectedName !== "" && code !== originalCode;

  const showNotice = (message) => {
    window.clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 3000);
  };

  const reload = useCallback(async () => {
    requestRef.current?.abort();
    const request = new AbortController();
    requestRef.current = request;
    setLoading(true);
    setLoadError("");
    try {
      const data = await explorerRequest("/local/scripts", undefined, request.signal);
      if (request === requestRef.current) {
        setItems(resourceItems(data.items));
        setFolders(data.folders);
        setSelectedName((current) => data.items.some((item) => item.name === current) ? current : "");
      }
    } catch (error) {
      if (request === requestRef.current) setLoadError(error.message);
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) {
      reload();
      loadProjectSymbols();
    }
  }, [active, reload]);

  const agentRevision = useAgentResource("scripts", selectedName, reload,
    () => dirty || saving, showNotice);

  useEffect(() => {
    setActiveFunctionCall(null);
  }, [selectedName]);

  useEffect(() => () => {
    requestRef.current?.abort();
    requestRef.current = null;
    window.clearTimeout(noticeTimer.current);
  }, []);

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

  const switchScript = (name) => {
    if (name === selectedName) return true;
    setGmlSelection(null);
    setSelectedName(name);
    return true;
  };

  const nameError = create ? resourceNameError(create.name, items, "스크립트") : "";

  const createScriptHandler = async (event) => {
    event.preventDefault();
    if (creating || !create.name || nameError) return;
    setCreating(true);
    try {
      const { script } = await explorerRequest("/local/scripts/create", { name: create.name, folderPath: create.folderPath });
      setCreate(null);
      await reload();
      if (switchScript(script.name)) {
        explorerRef.current?.expandFolderPath(script.folderPath);
      }
      void loadProjectSymbols(true);
      showNotice(`"${script.name}" 스크립트를 생성했습니다.`);
    } catch (error) {
      showNotice(error.message);
    } finally {
      setCreating(false);
    }
  };

  const duplicateScript = async (item, newName) => {
    const { script } = await explorerRequest("/local/scripts/duplicate", { sourceName: item.name, newName });
    await reload();
    switchScript(script.name);
    void loadProjectSymbols(true);
    showNotice(`"${script.name}" 스크립트를 복제했습니다.`);
  };

  const deleteScript = async (item) => {
    await explorerRequest("/local/scripts/delete", { name: item.name });
    await reload();
    void loadProjectSymbols(true);
    showNotice(`"${item.name}" 스크립트를 삭제했습니다.`);
  };

  const createFolder = async (name, parentPath) => {
    const folder = await createExplorerFolder(name, parentPath);
    await reload();
    showNotice(`"${folder.name}" 폴더를 생성했습니다.`);
    return folder;
  };

  const deleteFolder = async (path, deleteContents) => {
    await deleteExplorerFolder("script", path, deleteContents);
    await reload();
    showNotice(`"${path}" 폴더를 삭제했습니다.`);
  };

  const move = async (item, target) => {
    const result = await moveExplorerResource(item, target);
    if (result.moved) {
      await reload();
      void loadProjectSymbols(true);
    }
    return result;
  };

  const floatCurrentScript = async () => {
    if (!selectedName) return;
    if (!await flushCode()) return;
    openFloatingCodeWindow({ kind: "script", scriptName: selectedName });
  };

  useEffect(() => subscribeFloatingCodeSaved(({ target, source }) => {
    if (source !== "floating" || target.kind !== "script" || target.scriptName !== selectedName) return;
    if (dirty) return;
    fetch(`/local/scripts/detail?name=${encodeURIComponent(selectedName)}`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && data.name === selectedName) {
          setCode(data.code || "");
          setOriginalCode(data.code || "");
        }
      })
      .catch(() => {});
  }), [selectedName, dirty]);

  const changeExplorerWidth = (width) => {
    setExplorerWidth(width);
    try { localStorage.setItem("gm_script_explorer_width", String(width)); } catch {}
  };

  const changeAiPanelWidth = (width) => {
    setAiPanelWidth(width);
    try { localStorage.setItem("gm_script_ai_panel_width", String(width)); } catch {}
  };

  const save = async ({ silent = false } = {}) => {
    if (!selectedName || detail?.name !== selectedName) return false;
    setSaving(true);
    try {
      const data = await explorerRequest("/local/scripts/save", { name: selectedName, code, expected: originalCode });
      setOriginalCode(code);
      void loadProjectSymbols("updated");
      publishFloatingCodeSaved({ kind: "script", scriptName: selectedName }, "docked");
      if (!silent) showNotice(`"${data.name}" 스크립트를 저장했습니다.`);
    } catch (error) {
      if (!silent) showNotice(error.message);
      throw error;
    } finally {
      setSaving(false);
    }
  };

  const { flush: flushCode } = useAutoSaveResource({
    enabled: codeEditorSettings.autoSave,
    intervalSec: codeEditorSettings.autoSaveIntervalSec,
    active,
    resourceKey: selectedName,
    isDirty: dirty && detail?.name === selectedName,
    revision: code,
    onError: showNotice,
    save: () => save({ silent: true }),
    keepaliveSave: () => {
      if (!selectedName) return;
      const payload = JSON.stringify({ name: selectedName, code, expected: originalCode });
      const sent = navigator.sendBeacon?.(
        "/local/scripts/save",
        new Blob([payload], { type: "application/json" })
      );
      if (!sent) {
        void fetch("/local/scripts/save", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payload,
          keepalive: true
        }).catch(() => {});
      }
    }
  });

  const resourceCompletions = useMemo(() => ({
    scripts: items.map((item) => ({ name: item.name, detail: "script" })),
    scriptName: selectedName || undefined,
    relativePath: selectedName ? `scripts/${selectedName}/${selectedName}.gml` : undefined
  }), [items, selectedName]);

  return (
    <div className="h-full min-h-0">
      <ResourceExplorerTree
        ref={explorerRef}
        storageKey="gm_script_explorer"
        resourceType="script"
        resourceLabel="스크립트"
        createActionLabel="새 스크립트"
        items={items}
        folders={folders}
        selectedName={selectedName}
        renderItemIcon={renderItemIcon}
        renderItemMeta={renderItemMeta}
        onSelect={(item) => switchScript(item.name)}
        onOpenCreateModal={(folderPath, options) => setCreate({ folderPath, options, name: "" })}
        onDuplicate={duplicateScript}
        onDelete={deleteScript}
        onCreateFolder={createFolder}
        onDeleteFolder={deleteFolder}
        onLoadFolderContents={readScriptFolderContents}
        onMove={move}
        onNotice={showNotice}
        emptyMessage={loadError || "아직 스크립트가 없습니다. '+ 새 스크립트'로 만들거나 '모든 폴더 보기'를 켜보세요."}
        loading={loading}
        toolbar={<button type="button" onClick={reload} className="secondary-button ml-auto !min-h-8 !px-2" title="새로고침"><RefreshCw size={14} /> 새로고침</button>}
        listFooter={loading && <p role="status" className="p-3 text-center text-xs text-[#9E9E9E]">스크립트 불러오는 중...</p>}
        splitPanelWidth={explorerWidth}
        splitPanelDefaultWidth={260}
        splitPanelMinWidth={180}
        splitPanelMaxWidth={480}
        splitPanelReserveWidth={aiPanelOpen ? aiPanelWidth + 6 : 0}
        splitPanelLabel="스크립트 탐색기 너비 조절"
        onSplitPanelWidthChange={changeExplorerWidth}
        onSplitPanelResizeEnd={() => window.dispatchEvent(new CustomEvent("gm-code-editor-resize"))}
      >
        <section className="flex min-h-0 flex-1 flex-col overflow-hidden border-l border-[#141414] bg-[#202020]">
          {selected ? (
            <>
              <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[#141414] px-3">
                <div
                  draggable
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
                  title="드래그하여 플로팅 창으로 띄우기"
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
                <button
                  type="button"
                  onClick={() => { void floatCurrentScript(); }}
                  className="secondary-button ml-auto !h-8 !min-h-8 !px-2 text-[10px]"
                  title="스크립트를 플로팅 창으로 띄우기"
                >
                  <PictureInPicture2 size={13} /> 플로팅
                </button>
                <button type="button" onClick={() => setSettingsOpen(true)} className="secondary-button !h-8 !min-h-8 !px-2 text-[10px]" title="코드 에디터 설정">
                  <Settings size={13} /> 에디터 설정
                </button>
                <button type="button" onClick={flushCode} disabled={saving || !dirty} className="primary-button !h-8 !min-h-8 !px-3 text-[10px]" title="Ctrl+S">
                  <Save size={13} /> {saving ? "저장 중" : "저장 (Ctrl+S)"}
                </button>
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
                      scriptName={selectedName}
                      onChange={setCode}
                      onSave={() => { void flushCode(); }}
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
      </ResourceExplorerTree>

      {create && (
        <ResourceExplorerDialog title="새 스크립트" action="생성" busy={creating} disabled={!create.name || Boolean(nameError)}
          onClose={() => setCreate(null)} onSubmit={createScriptHandler}>
          <div className="space-y-4">
            <label className="block">
              <span className="field-label mb-1.5">스크립트 이름</span>
              <input className="field h-9" data-explorer-focus placeholder="scr_" value={create.name}
                onChange={(event) => setCreate({ ...create, name: event.target.value })} />
              {nameError && <div className="mt-1 text-[10px] text-[#FF9C9C]">{nameError}</div>}
            </label>
            <label className="block">
              <span className="field-label mb-1.5">폴더</span>
              <select className="field h-9" value={create.folderPath} onChange={(event) => setCreate({ ...create, folderPath: event.target.value })}>
                {create.options.map((path) => <option key={path} value={path}>{path || "(루트)"}</option>)}
              </select>
            </label>
          </div>
        </ResourceExplorerDialog>
      )}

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
    </div>
  );
}
