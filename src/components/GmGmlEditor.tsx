import { createCodeEditorWordWrap } from "../utils/codeEditorWordWrap";
import { useTabEffect } from "../utils/tabActivity";
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { Compartment, EditorState } from "@codemirror/state";
import { bracketMatching, indentOnInput, indentUnit } from "@codemirror/language";
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, tooltips } from "@codemirror/view";
import { autocompletion, completionKeymap, startCompletion } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { forceLinting, lintGutter, lintKeymap, linter } from "@codemirror/lint";
import type { Diagnostic } from "@codemirror/lint";
import {
  buildGmlDiagnostics,
  gmGmlCompletionSource,
  gmGmlHighlightExtension,
  gmGmlLanguage,
  getActiveFunctionCall,
  type GmlActiveFunctionCall,
  type GmlCompletionResources
} from "./gmGmlLanguage";
import {
  buildCodeFontFamily,
  CODE_EDITOR_FONT_READY_EVENT,
  ensureUserCodeFontCss,
  useCodeEditorSettings
} from "../utils/codeEditorSettings";
import { createCodeEditorSettingsTheme, gmCodeEditorTheme } from "../utils/codeEditorTheme";
import { loadGmlSpec, subscribeGmlSpec } from "../utils/gmlSpecStore";
import { loadProjectSymbols, subscribeGmlProjectSymbols } from "../utils/gmlProjectSymbolsStore";
import { createCodeEditorFontKeymap, createCodeEditorTabKeymap } from "../utils/codeEditorKeymap";
import {
  createInlineSuggestExtension,
  cancelInlineSuggestion,
  type InlineSuggestState
} from "../utils/codeEditorInlineSuggest";
import { createAutocompleteResizeExtension } from "../utils/codeEditorAutocompleteResize";
import { createGmlHoverExtension } from "./gmGmlHover";

export type GmGmlEditorHandle = {
  jumpToLine: (line: number) => void;
  jumpToDiagnostic: (severity: "error" | "warning") => void;
  replaceRange: (from: number, to: number, text: string) => void;
  clearSelection: () => void;
};

export type GmGmlSelection = {
  from: number;
  to: number;
  empty: boolean;
  startLine: number;
  endLine: number;
  startColumn: number;
  endColumn: number;
  selectedText: string;
  lineCount: number;
};

type GmGmlEditorProps = {
  value: string;
  fileName?: string;
  relativePath?: string;
  scriptName?: string;
  objectAiContext?: {
    objectName: string;
    eventFileName: string;
    eventLabel: string;
    eventType: number;
    eventNum: number;
    collisionObjectName?: string;
  } | null;
  onChange: (value: string) => void;
  onSave: () => void;
  onCursorChange?: (line: number, column: number) => void;
  onDiagnosticsChange?: (counts: { errors: number; warnings: number }) => void;
  onDiagnosticsListChange?: (diagnostics: Array<{
    line?: number;
    column?: number;
    severity: "error" | "warning" | "info";
    message: string;
  }>) => void;
  onLintEngineChange?: (engine: "bscotch-gml-parser" | "fallback") => void;
  onInlineSuggestStateChange?: (state: InlineSuggestState | null) => void;
  onSelectionChange?: (selection: GmGmlSelection | null) => void;
  onActiveFunctionCallChange?: (call: GmlActiveFunctionCall | null) => void;
  resources?: GmlCompletionResources;
  lintRefreshKey?: number;
  loading?: boolean;
  minHeightClassName?: string;
  externalDiagnostics?: Array<{
    line?: number;
    column?: number;
    severity: "error" | "warning" | "info";
    message: string;
  }>;
};

function readGmlSelection(view: EditorView): GmGmlSelection | null {
  const main = view.state.selection.main;
  if (main.empty) return null;
  const from = Math.max(0, Math.min(view.state.doc.length, main.from));
  const to = Math.max(from, Math.min(view.state.doc.length, main.to));
  if (to <= from) return null;
  const selectedText = view.state.doc.sliceString(from, to);
  if (!selectedText) return null;

  const startLine = view.state.doc.lineAt(from);
  const endBoundary = to > from ? Math.max(from, to - 1) : from;
  const endLine = view.state.doc.lineAt(endBoundary);
  return {
    from,
    to,
    empty: false,
    startLine: startLine.number,
    endLine: endLine.number,
    startColumn: from - startLine.from + 1,
    endColumn: endBoundary - endLine.from + 1,
    selectedText,
    lineCount: endLine.number - startLine.number + 1
  };
}

export const GmGmlEditor = forwardRef<GmGmlEditorHandle, GmGmlEditorProps>(function GmGmlEditor(props, ref) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  // Keep immutable history and selection while the hidden tab has no DOM plugins.
  const suspended = useRef<{ state: EditorState; top: number; left: number } | null>(null);
  const languageCompartmentRef = useRef(new Compartment());
  const settingsCompartmentRef = useRef(new Compartment());
  const indentCompartmentRef = useRef(new Compartment());
  const codeEditorSettings = useCodeEditorSettings();
  const documentId = props.relativePath || props.fileName || props.scriptName;
  const currentDocument = useRef(props.loading ? undefined : documentId);
  const resetDocument = useRef<((value: string) => void) | null>(null);
  const settingsRef = useRef(codeEditorSettings);
  const loadingRef = useRef(props.loading);
  const diagnosticsController = useRef<AbortController | null>(null);
  const signatureTimer = useRef<number | undefined>(undefined);
  const valueRef = useRef(props.value);
  const onChangeRef = useRef(props.onChange);
  const onSaveRef = useRef(props.onSave);
  const onCursorChangeRef = useRef(props.onCursorChange);
  const onDiagnosticsChangeRef = useRef(props.onDiagnosticsChange);
  const onDiagnosticsListChangeRef = useRef(props.onDiagnosticsListChange);
  const onLintEngineChangeRef = useRef(props.onLintEngineChange);
  const onInlineSuggestStateChangeRef = useRef(props.onInlineSuggestStateChange);
  const onSelectionChangeRef = useRef(props.onSelectionChange);
  const onActiveFunctionCallChangeRef = useRef(props.onActiveFunctionCallChange);
  const fileNameRef = useRef(props.fileName);
  const relativePathRef = useRef(props.relativePath);
  const scriptNameRef = useRef(props.scriptName);
  const objectAiContextRef = useRef(props.objectAiContext ?? null);
  const externalDiagnosticsRef = useRef(props.externalDiagnostics ?? []);
  const diagnosticsRef = useRef<Diagnostic[]>([]);
  const resourcesRef = useRef(props.resources ?? {});

  useEffect(() => { settingsRef.current = codeEditorSettings; }, [codeEditorSettings]);
  useEffect(() => { loadingRef.current = props.loading; }, [props.loading]);
  useEffect(() => { onChangeRef.current = props.onChange; }, [props.onChange]);
  useEffect(() => { onSaveRef.current = props.onSave; }, [props.onSave]);
  useEffect(() => { onCursorChangeRef.current = props.onCursorChange; }, [props.onCursorChange]);
  useEffect(() => { onDiagnosticsChangeRef.current = props.onDiagnosticsChange; }, [props.onDiagnosticsChange]);
  useEffect(() => { onDiagnosticsListChangeRef.current = props.onDiagnosticsListChange; }, [props.onDiagnosticsListChange]);
  useEffect(() => { onLintEngineChangeRef.current = props.onLintEngineChange; }, [props.onLintEngineChange]);
  useEffect(() => { onInlineSuggestStateChangeRef.current = props.onInlineSuggestStateChange; }, [props.onInlineSuggestStateChange]);
  useEffect(() => { onSelectionChangeRef.current = props.onSelectionChange; }, [props.onSelectionChange]);
  useEffect(() => { onActiveFunctionCallChangeRef.current = props.onActiveFunctionCallChange; }, [props.onActiveFunctionCallChange]);
  useEffect(() => { fileNameRef.current = props.fileName; }, [props.fileName]);
  useEffect(() => { relativePathRef.current = props.relativePath; }, [props.relativePath]);
  useEffect(() => { scriptNameRef.current = props.scriptName; }, [props.scriptName]);
  useEffect(() => {
    objectAiContextRef.current = props.objectAiContext ?? null;
    const view = viewRef.current;
    if (view) {
      cancelInlineSuggestion(view);
      onInlineSuggestStateChangeRef.current?.(null);
    }
  }, [
    props.objectAiContext?.objectName,
    props.objectAiContext?.eventFileName,
    props.objectAiContext?.eventType,
    props.objectAiContext?.eventNum,
    props.objectAiContext?.collisionObjectName
  ]);
  useEffect(() => { resourcesRef.current = props.resources ?? {}; }, [props.resources]);
  useEffect(() => { externalDiagnosticsRef.current = props.externalDiagnostics ?? []; }, [props.externalDiagnostics]);

  useImperativeHandle(ref, () => ({
    jumpToLine(line) {
      const view = viewRef.current;
      if (!view) return;
      const safeLine = Math.min(view.state.doc.lines, Math.max(1, line));
      const lineInfo = view.state.doc.line(safeLine);
      view.dispatch({
        selection: { anchor: lineInfo.from },
        effects: EditorView.scrollIntoView(lineInfo.from, { y: "center" })
      });
      view.focus();
    },
    jumpToDiagnostic(severity) {
      const view = viewRef.current;
      if (!view) return;
      const diagnostic = diagnosticsRef.current.find((item) => item.severity === severity);
      if (!diagnostic) return;
      view.dispatch({
        selection: { anchor: diagnostic.from },
        effects: EditorView.scrollIntoView(diagnostic.from, { y: "center" })
      });
      view.focus();
    },
    replaceRange(from, to, text) {
      const view = viewRef.current;
      if (!view) return;
      const safeFrom = Math.max(0, Math.min(view.state.doc.length, from));
      const safeTo = Math.max(safeFrom, Math.min(view.state.doc.length, to));
      view.dispatch({
        changes: { from: safeFrom, to: safeTo, insert: text },
        selection: { anchor: safeFrom + text.length }
      });
      view.focus();
    },
    clearSelection() {
      const view = viewRef.current;
      if (!view) return;
      const main = view.state.selection.main;
      view.dispatch({
        selection: { anchor: main.from }
      });
      view.focus();
    }
  }), []);

  useTabEffect(() => {
    if (!hostRef.current) return;
    let resizeTimer: number | undefined;
    let measureFrame: number | undefined;
    const scheduleMeasure = () => {
      if (resizeTimer !== undefined) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        if (measureFrame !== undefined) window.cancelAnimationFrame(measureFrame);
        measureFrame = window.requestAnimationFrame(() => {
          viewRef.current?.requestMeasure();
        });
      }, 80);
    };
    const handleEditorResize = () => {
      scheduleMeasure();
    };
    window.addEventListener("resize", handleEditorResize);
    window.addEventListener("gm-code-editor-resize", handleEditorResize);
    const resizeObserver = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(scheduleMeasure)
      : null;
    resizeObserver?.observe(hostRef.current);
    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener("resize", handleEditorResize);
      window.removeEventListener("gm-code-editor-resize", handleEditorResize);
      if (resizeTimer !== undefined) window.clearTimeout(resizeTimer);
      if (measureFrame !== undefined) window.cancelAnimationFrame(measureFrame);
    };
  }, []);

  useTabEffect(() => {
    const unsubscribe = subscribeGmlSpec((_spec, loaded) => {
      if (!loaded) return;
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: languageCompartmentRef.current.reconfigure(gmGmlLanguage)
      });
      view.requestMeasure();
    });
    const unsubscribeProjectSymbols = subscribeGmlProjectSymbols((_symbols, loaded) => {
      if (!loaded) return;
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: languageCompartmentRef.current.reconfigure(gmGmlLanguage)
      });
      const head = view.state.selection.main.head;
      onActiveFunctionCallChangeRef.current?.(getActiveFunctionCall(view.state.doc, head));
      view.requestMeasure();
    });
    loadGmlSpec();
    loadProjectSymbols();
    return () => {
      unsubscribe();
      unsubscribeProjectSymbols();
    };
  }, []);

  useTabEffect(() => {
    if (!hostRef.current) return;
    const lintExtension = linter(async (view) => {
      if (loadingRef.current) return [];
      const document = view.state.doc;
      diagnosticsController.current?.abort();
      diagnosticsController.current = new AbortController();
      const controller = diagnosticsController.current;
      const code = view.state.doc.toString();
      const scriptName = scriptNameRef.current
        || fileNameRef.current?.replace(/\.gml$/i, "")
        || undefined;
      const relativePath = relativePathRef.current || undefined;
      const buildExternalDiagnostics = (): Diagnostic[] => externalDiagnosticsRef.current
        .map((item) => {
          const lineNumber = Number.isInteger(item.line) ? Math.max(1, Math.min(view.state.doc.lines, Number(item.line))) : 1;
          const lineInfo = view.state.doc.line(lineNumber);
          const column = Number.isInteger(item.column) ? Math.max(1, Number(item.column)) : 1;
          const from = Math.min(view.state.doc.length, lineInfo.from + Math.max(0, column - 1));
          const to = Math.min(view.state.doc.length, Math.max(from + 1, lineInfo.to));
          return {
            from,
            to,
            severity: item.severity,
            source: "Timeline",
            message: item.message
          };
        });

      try {
        const response = await fetch("/local/gml/diagnostics", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({ scriptName, relativePath, code })
        });
        if (controller.signal.aborted) return [];
        const data = await response.json();
        if (controller.signal.aborted || view.state.doc !== document || loadingRef.current) return [];
        if (data?.ok === true && Array.isArray(data.diagnostics)) {
          const diagnostics: Diagnostic[] = data.diagnostics.map((item: {
            from?: number;
            to?: number;
            line?: number;
            column?: number;
            severity?: "error" | "warning" | "info";
            message?: string;
          }) => {
            const rawFrom = Number.isFinite(item.from) ? Number(item.from) : 0;
            const rawTo = Number.isFinite(item.to) ? Number(item.to) : rawFrom;
            let from = Math.max(0, Math.min(view.state.doc.length, rawFrom));
            let to = Math.max(from, Math.min(view.state.doc.length, rawTo));
            if (to === from && view.state.doc.length > 0) {
              to = Math.min(view.state.doc.length, from + 1);
            }
            return {
              from,
              to,
              severity: item.severity === "info" ? "info" : item.severity === "warning" ? "warning" : "error",
              source: "GML",
              message: item.message || "GML diagnostic"
            };
          });
          for (const externalDiagnostic of buildExternalDiagnostics()) diagnostics.push(externalDiagnostic);
          onDiagnosticsListChangeRef.current?.([
            ...data.diagnostics.map((item: {
              line?: number;
              column?: number;
              severity?: "error" | "warning" | "info";
              message?: string;
            }) => ({
              line: Number.isFinite(item.line) ? Number(item.line) : undefined,
              column: Number.isFinite(item.column) ? Number(item.column) : undefined,
              severity: item.severity === "warning" ? "warning" : item.severity === "info" ? "info" : "error",
              message: item.message || "GML diagnostic"
            })),
            ...externalDiagnosticsRef.current.map((item) => ({
              line: item.line,
              column: item.column,
              severity: item.severity,
              message: item.message
            }))
          ]);
          diagnosticsRef.current = diagnostics;
          onLintEngineChangeRef.current?.("bscotch-gml-parser");
          const counts = {
            errors: diagnostics.filter((item) => item.severity === "error").length,
            warnings: diagnostics.filter((item) => item.severity === "warning").length
          };
          onDiagnosticsChangeRef.current?.(counts);
          return diagnostics;
        }
      } catch (error) {
        if (controller.signal.aborted) return [];
      }

      if (view.state.doc !== document || loadingRef.current) return [];
      const diagnostics = buildGmlDiagnostics(view);
      for (const externalDiagnostic of buildExternalDiagnostics()) diagnostics.push(externalDiagnostic);
      diagnosticsRef.current = diagnostics;
      const fallbackList: Array<{
        line?: number;
        column?: number;
        severity: "error" | "warning" | "info";
        message: string;
      }> = diagnostics.map((item) => {
        const line = item.from <= view.state.doc.length ? view.state.doc.lineAt(item.from).number : undefined;
        const column = item.from <= view.state.doc.length
          ? item.from - view.state.doc.lineAt(item.from).from + 1
          : undefined;
        return {
          line,
          column,
          severity: item.severity === "warning"
            ? "warning"
            : item.severity === "error"
              ? "error"
              : "info",
          message: item.message
        };
      });
      onDiagnosticsListChangeRef.current?.(fallbackList);
      onLintEngineChangeRef.current?.("fallback");
      const counts = {
        errors: diagnostics.filter((item) => item.severity === "error").length,
        warnings: diagnostics.filter((item) => item.severity === "warning").length
      };
      onDiagnosticsChangeRef.current?.(counts);
      return diagnostics;
    }, { delay: 300 });

    const createState = (doc: string) => EditorState.create({
      doc,
      extensions: [
        createCodeEditorWordWrap(),
        tooltips({
          position: "fixed",
          parent: document.body
        }),
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        bracketMatching(),
        indentOnInput(),
        indentCompartmentRef.current.of([
          indentUnit.of(" ".repeat(settingsRef.current.indentSize)),
          EditorState.tabSize.of(settingsRef.current.indentSize)
        ]),
        history(),
        languageCompartmentRef.current.of(gmGmlLanguage),
        gmGmlHighlightExtension,
        autocompletion({
          activateOnTyping: true,
          override: [(context) => gmGmlCompletionSource(context, resourcesRef.current)]
        }),
        createAutocompleteResizeExtension(),
        createGmlHoverExtension(),
        lintGutter({
          markerFilter: (diagnostics) =>
            diagnostics.filter((diagnostic) =>
              diagnostic.severity === "error" || diagnostic.severity === "warning"
            )
        }),
        lintExtension,
        keymap.of([
          { key: "Mod-s", run: () => { onSaveRef.current(); return true; } },
          { key: "Mod-Space", run: startCompletion },
          ...completionKeymap,
          ...lintKeymap,
          ...historyKeymap,
          ...defaultKeymap
        ]),
        createCodeEditorTabKeymap(),
        createCodeEditorFontKeymap(),
        createInlineSuggestExtension({
          language: "gml",
          fileName: () => relativePathRef.current || fileNameRef.current || "untitled.gml",
          objectAiContext: () => objectAiContextRef.current,
          onStateChange: (state) => onInlineSuggestStateChangeRef.current?.(state)
        }),
        gmCodeEditorTheme,
        settingsCompartmentRef.current.of(createCodeEditorSettingsTheme(settingsRef.current)),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            diagnosticsController.current?.abort();
            valueRef.current = update.state.doc.toString();
            onChangeRef.current(valueRef.current);
          }
          if (update.selectionSet || update.docChanged) {
            const head = update.state.selection.main.head;
            const line = update.state.doc.lineAt(head);
            onCursorChangeRef.current?.(line.number, head - line.from + 1);
            onSelectionChangeRef.current?.(readGmlSelection(update.view));
            window.clearTimeout(signatureTimer.current);
            if (onActiveFunctionCallChangeRef.current) {
              const doc = update.state.doc;
              signatureTimer.current = window.setTimeout(() => {
                onActiveFunctionCallChangeRef.current?.(getActiveFunctionCall(doc, head));
              }, 65);
            }
          }
        })
      ]
    });
    const state = suspended.current?.state ?? createState(valueRef.current);
    const view = new EditorView({ state, parent: hostRef.current });
    const onScrollMouseDown = (event: MouseEvent) => {
      if (event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (!target || target.closest(".cm-gutters, .cm-tooltip, .cm-panels")) return;
      const scrollRect = view.scrollDOM.getBoundingClientRect();
      // Ignore native scrollbar track clicks.
      if (event.clientX >= scrollRect.left + view.scrollDOM.clientWidth) return;
      if (event.clientY >= scrollRect.top + view.scrollDOM.clientHeight) return;
      const lastLineBottom = view.documentTop + view.lineBlockAt(view.state.doc.length).bottom;
      if (event.clientY > lastLineBottom) {
        event.preventDefault();
        view.focus();
        view.dispatch({
          selection: { anchor: view.state.doc.length },
          scrollIntoView: true
        });
      }
    };
    view.scrollDOM.addEventListener("mousedown", onScrollMouseDown);
    // Keep the DOM and observers, isolate undo history, selections and diagnostics.
    resetDocument.current = (value) => {
      window.clearTimeout(signatureTimer.current);
      diagnosticsController.current?.abort();
      diagnosticsRef.current = [];
      valueRef.current = value;
      view.setState(createState(value));
      view.scrollDOM.scrollTop = view.scrollDOM.scrollLeft = 0;
      onCursorChangeRef.current?.(1, 1);
      onSelectionChangeRef.current?.(null);
      onActiveFunctionCallChangeRef.current?.(null);
      view.requestMeasure();
    };
    viewRef.current = view;
    if (suspended.current) {
      view.scrollDOM.scrollTop = suspended.current.top;
      view.scrollDOM.scrollLeft = suspended.current.left;
      suspended.current = null;
    }
    const initialHead = view.state.selection.main.head;
    const initialLine = view.state.doc.lineAt(initialHead);
    onCursorChangeRef.current?.(initialLine.number, initialHead - initialLine.from + 1);
    onSelectionChangeRef.current?.(readGmlSelection(view));
    onActiveFunctionCallChangeRef.current?.(getActiveFunctionCall(view.state.doc, initialHead));
    view.requestMeasure();
    return () => {
      resetDocument.current = null;
      window.clearTimeout(signatureTimer.current);
      diagnosticsController.current?.abort();
      suspended.current = { state: view.state, top: view.scrollDOM.scrollTop, left: view.scrollDOM.scrollLeft };
      view.scrollDOM.removeEventListener("mousedown", onScrollMouseDown);
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useTabEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (props.loading) {
      currentDocument.current = undefined;
      return;
    }
    if (currentDocument.current !== documentId) {
      currentDocument.current = documentId;
      resetDocument.current?.(props.value);
    } else if (valueRef.current !== props.value) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: props.value }
      });
    }
  }, [documentId, props.loading, props.value]);

  useTabEffect(() => {
    if (!props.lintRefreshKey) return;
    const view = viewRef.current;
    if (!view) return;
    const frame = window.requestAnimationFrame(() => {
      if (viewRef.current === view) forceLinting(view);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [props.lintRefreshKey]);

  useTabEffect(() => {
    const fontFamily = buildCodeFontFamily(codeEditorSettings.fontFamily);
    const ligatures = codeEditorSettings.ligatures ? "normal" : "none";
    const featureSettings = codeEditorSettings.ligatures
      ? '"liga" 1, "calt" 1'
      : '"liga" 0, "calt" 0';
    if (hostRef.current) {
      hostRef.current.style.setProperty("--gm-code-font-family", fontFamily);
      hostRef.current.style.setProperty("--gm-code-font-size", `${codeEditorSettings.fontSize}px`);
      hostRef.current.style.setProperty("--gm-code-font-weight", String(codeEditorSettings.fontWeight));
      hostRef.current.style.setProperty("--gm-code-ligatures", ligatures);
      hostRef.current.style.setProperty("--gm-code-feature-settings", featureSettings);
    }
    ensureUserCodeFontCss(codeEditorSettings.fontFamily).finally(() => {
      document.fonts.ready.then(() => {
        viewRef.current?.requestMeasure();
      });
    });
    if (!viewRef.current) return;
    viewRef.current.dispatch({
      effects: settingsCompartmentRef.current.reconfigure(createCodeEditorSettingsTheme(codeEditorSettings))
    });
    viewRef.current?.requestMeasure();
  }, [codeEditorSettings.fontFamily, codeEditorSettings.fontSize, codeEditorSettings.fontWeight, codeEditorSettings.ligatures]);

  useTabEffect(() => {
    if (!viewRef.current) return;
    const size = codeEditorSettings.indentSize;
    viewRef.current.dispatch({
      effects: indentCompartmentRef.current.reconfigure([
        indentUnit.of(" ".repeat(size)),
        EditorState.tabSize.of(size)
      ])
    });
    viewRef.current.requestMeasure();
  }, [codeEditorSettings.indentSize]);

  useTabEffect(() => {
    const handleFontReady = () => {
      document.fonts.ready.then(() => {
        viewRef.current?.requestMeasure();
      });
    };
    window.addEventListener(CODE_EDITOR_FONT_READY_EVENT, handleFontReady);
    return () => window.removeEventListener(CODE_EDITOR_FONT_READY_EVENT, handleFontReady);
  }, []);

  return <div ref={hostRef} inert={props.loading} style={{ visibility: props.loading ? "hidden" : undefined }} className={`relative h-full ${props.minHeightClassName ?? "min-h-[210px]"} min-w-0 flex-1 overflow-hidden bg-[#1D1D1D]`} />;
});
