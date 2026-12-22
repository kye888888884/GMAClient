import { geminiRequest } from "../auth/gemini";
import { Annotation, StateEffect, StateField, type Extension } from "@codemirror/state";
import { keymap, Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet } from "@codemirror/view";
import { Prec } from "@codemirror/state";
import { forEachDiagnostic, type Diagnostic } from "@codemirror/lint";

export type InlineSuggestState = {
  mode?: "complete" | "fix";
  pos: number;
  text: string;
  loading: boolean;
  from?: number;
  to?: number;
  replacement?: string;
  hasDiagnostics?: boolean;
};

type InlineSuggestOptions = {
  language: "gml" | "glsl";
  fileName?: string | (() => string);
  objectAiContext?: () => {
    objectName: string;
    eventFileName: string;
    eventLabel: string;
    eventType: number;
    eventNum: number;
    collisionObjectName?: string;
  } | null;
  onStateChange?: (state: InlineSuggestState | null) => void;
};

function readInlineThinkingLevel(): "low" | "medium" | "high" {
  const saved = typeof window !== "undefined"
    ? window.localStorage.getItem("gm_ai_thinking_level")
    : null;
  return saved === "low" || saved === "high" ? saved : "medium";
}

const setInlineSuggestState = StateEffect.define<InlineSuggestState | null>();
const partialAcceptAnnotation = Annotation.define<boolean>();
const inlineSuggestStateField = StateField.define<InlineSuggestState | null>({
  create: () => null,
  update(value, transaction) {
    let next = value;
    for (const effect of transaction.effects) {
      if (effect.is(setInlineSuggestState)) next = effect.value;
    }
    if (
      next
      && (transaction.docChanged || transaction.selection)
      && !transaction.effects.some((effect) => effect.is(setInlineSuggestState))
      && transaction.annotation(partialAcceptAnnotation) !== true
    ) {
      next = null;
    }
    return next;
  }
});
const inlineAbortControllers = new WeakMap<EditorView, AbortController>();
const inlineStateCallbacks = new WeakMap<EditorView, (state: InlineSuggestState | null) => void>();

export function cancelInlineSuggestion(view: EditorView): boolean {
  const state = view.state.field(inlineSuggestStateField, false);
  inlineAbortControllers.get(view)?.abort();
  inlineAbortControllers.delete(view);
  if (!state) return false;
  view.dispatch({ effects: setInlineSuggestState.of(null) });
  inlineStateCallbacks.get(view)?.(null);
  return true;
}

export function acceptInlineSuggestion(view: EditorView): boolean {
  const state = view.state.field(inlineSuggestStateField, false);
  if (!state || state.loading) return false;

  if (state.mode === "fix") {
    if (typeof state.replacement !== "string" || !state.replacement) return false;
    const from = Math.max(0, Math.min(view.state.doc.length, state.from ?? 0));
    const to = Math.max(from, Math.min(view.state.doc.length, state.to ?? from));
    inlineAbortControllers.get(view)?.abort();
    inlineAbortControllers.delete(view);
    view.dispatch({
      annotations: partialAcceptAnnotation.of(true),
      changes: { from, to, insert: state.replacement },
      selection: { anchor: from + state.replacement.length },
      effects: setInlineSuggestState.of(null)
    });
    inlineStateCallbacks.get(view)?.(null);
    return true;
  }

  if (state.text) {
    inlineAbortControllers.get(view)?.abort();
    inlineAbortControllers.delete(view);
    view.dispatch({
      annotations: partialAcceptAnnotation.of(true),
      changes: { from: state.pos, insert: state.text },
      selection: { anchor: state.pos + state.text.length },
      effects: setInlineSuggestState.of(null)
    });
    inlineStateCallbacks.get(view)?.(null);
    return true;
  }

  return false;
}

class InlineLoadingWidget extends WidgetType {
  constructor(private readonly label = " AI 제안 중...") {
    super();
  }

  eq(other: WidgetType) {
    return other instanceof InlineLoadingWidget && other.label === this.label;
  }

  toDOM() {
    const element = document.createElement("span");
    element.className = "cm-inline-ai-loading";
    element.textContent = this.label;
    return element;
  }

  ignoreEvent() {
    return true;
  }
}

class InlineGhostWidget extends WidgetType {
  constructor(private readonly text: string) {
    super();
  }

  eq(other: WidgetType) {
    return other instanceof InlineGhostWidget && other.text === this.text;
  }

  toDOM() {
    const element = document.createElement("span");
    element.className = "cm-inline-ai-ghost";
    element.textContent = this.text;
    return element;
  }

  ignoreEvent() {
    return true;
  }
}

class InlineFixWidget extends WidgetType {
  constructor(
    private readonly replacement: string,
    private readonly accept: () => void,
    private readonly cancel: () => void
  ) {
    super();
  }

  eq(other: WidgetType) {
    return other instanceof InlineFixWidget
      && other.replacement === this.replacement;
  }

  toDOM() {
    const element = document.createElement("span");
    element.className = "cm-inline-ai-diff-add";
    element.textContent = this.replacement;

    const actions = document.createElement("span");
    actions.className = "cm-inline-ai-diff-actions";

    const accept = document.createElement("button");
    accept.type = "button";
    accept.className = "cm-inline-ai-diff-action";
    accept.textContent = "Tab 적용";
    accept.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.accept();
    });

    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "cm-inline-ai-diff-action";
    cancel.textContent = "Esc 취소";
    cancel.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.cancel();
    });

    actions.append(accept, document.createTextNode(" "), cancel);
    element.appendChild(actions);
    return element;
  }

  ignoreEvent() {
    return true;
  }
}

function slicePrefixForInline(view: EditorView) {
  const head = view.state.selection.main.head;
  const allLines = view.state.doc.toString().split(/\r\n|\r|\n/);
  const line = view.state.doc.lineAt(head);
  const prefixBeforeLine = allLines.slice(0, Math.max(0, line.number - 1));
  prefixBeforeLine.push(line.text.slice(0, head - line.from));
  return prefixBeforeLine.slice(-150).join("\n");
}

function sliceSuffixForInline(view: EditorView) {
  const head = view.state.selection.main.head;
  const line = view.state.doc.lineAt(head);
  const suffixLines = [line.text.slice(head - line.from)];
  for (let lineNumber = line.number + 1; lineNumber <= view.state.doc.lines && suffixLines.length < 60; lineNumber += 1) {
    suffixLines.push(view.state.doc.line(lineNumber).text);
  }
  return suffixLines.join("\n");
}

function sliceFixContext(view: EditorView, from: number, to: number) {
  const startLine = view.state.doc.lineAt(from);
  const endLine = view.state.doc.lineAt(to);
  const prefixLines: string[] = [];
  for (let lineNumber = startLine.number - 1; lineNumber >= 1 && prefixLines.length < 120; lineNumber -= 1) {
    prefixLines.unshift(view.state.doc.line(lineNumber).text);
  }

  const suffixLines: string[] = [];
  for (let lineNumber = endLine.number + 1; lineNumber <= view.state.doc.lines && suffixLines.length < 60; lineNumber += 1) {
    suffixLines.push(view.state.doc.line(lineNumber).text);
  }

  return {
    startLine,
    endLine,
    prefix: prefixLines.join("\n"),
    suffix: suffixLines.join("\n")
  };
}

export function extractNextWordChunk(text: string): string {
  if (!text) return "";
  if (text[0] === "\n" || text[0] === "\r") {
    const match = text.match(/^\r?\n[ \t]*(?:[A-Za-z_$][A-Za-z0-9_$]*|0x[0-9A-Fa-f]+|\$[0-9A-Fa-f]+|\d+(?:\.\d*)?|[^\s])/);
    if (match) return match[0];
  }

  let index = 0;
  const leadingWhitespace = text.match(/^[ \t]+/);
  if (leadingWhitespace) index = leadingWhitespace[0].length;

  const rest = text.slice(index);
  if (!rest) return text;

  let token = "";
  const word = rest.match(/^[A-Za-z_$][A-Za-z0-9_$]*/);
  const number = rest.match(/^(?:0x[0-9A-Fa-f]+|\$[0-9A-Fa-f]+|\d+(?:\.\d*)?|\.\d+)/);
  if (word) token = word[0];
  else if (number) token = number[0];
  else {
    const operators = ["??=", "===", "!==", "==", "!=", "<=", ">=", "&&", "||", "??", "+=", "-=", "*=", "/=", "++", "--", "<<", ">>", "=>"];
    const operator = operators.find((candidate) => rest.startsWith(candidate));
    token = operator || rest[0];
  }

  if (leadingWhitespace) {
    const trailingWhitespace = rest.slice(token.length).match(/^[ \t]+/);
    if (trailingWhitespace && /^[()[\]{},;.=:+\-*/<>!&|?%]/.test(rest[0])) {
      return text.slice(0, index + token.length + trailingWhitespace[0].length);
    }
  }

  return text.slice(0, index + token.length);
}

export function createInlineSuggestExtension(options: InlineSuggestOptions): Extension {
  let abortController: AbortController | null = null;
  let partialAccept = false;

  const cancel = (view: EditorView) => {
    cancelInlineSuggestion(view);
    abortController = null;
  };

  const requestSuggestion = async (view: EditorView) => {
    abortController?.abort();
    abortController = new AbortController();
    const controller = abortController;
    inlineAbortControllers.set(view, controller);
    inlineStateCallbacks.set(view, (state) => options.onStateChange?.(state));
    const pos = view.state.selection.main.head;
    const prefix = slicePrefixForInline(view);
    const suffix = sliceSuffixForInline(view);

    view.dispatch({
      effects: setInlineSuggestState.of({ mode: "complete", pos, text: "", loading: true })
    });
    options.onStateChange?.({ mode: "complete", pos, text: "", loading: true });

    try {
      const response = await geminiRequest("/local/code/inline-suggest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          language: options.language,
          fileName: typeof options.fileName === "function" ? options.fileName() : options.fileName,
          prefix,
          suffix,
          thinkingLevel: readInlineThinkingLevel(),
          objectContext: options.objectAiContext?.() || undefined
        })
      });
      if (!response.ok) {
        await response.text();
        throw new Error("Inline suggestion request failed");
      }
      const data = await response.json();
      if (controller !== abortController) return;
      if (view.state.selection.main.head !== pos) {
        cancel(view);
        return;
      }
      const suggestion = typeof data?.suggestion === "string" ? data.suggestion : "";
      if (!suggestion) {
        cancel(view);
        return;
      }
      const state = { mode: "complete" as const, pos, text: suggestion, loading: false };
      view.dispatch({ effects: setInlineSuggestState.of(state) });
      options.onStateChange?.(state);
    } catch (error) {
      if (controller === abortController && !(error instanceof DOMException && error.name === "AbortError")) {
        cancel(view);
      }
    }
  };

  const requestFix = async (view: EditorView) => {
    const { from, to } = view.state.selection.main;
    const selectedCode = view.state.doc.sliceString(from, to);
    if (!selectedCode) return;

    abortController?.abort();
    abortController = new AbortController();
    const controller = abortController;
    inlineAbortControllers.set(view, controller);
    inlineStateCallbacks.set(view, (state) => options.onStateChange?.(state));
    const context = sliceFixContext(view, from, to);
    const diagnostics: Array<{
      severity: "error" | "warning" | "info";
      message: string;
      lineOffset: number;
    }> = [];

    forEachDiagnostic(view.state, (diagnostic: Diagnostic, diagnosticFrom: number, diagnosticTo: number) => {
      if (diagnosticTo < context.startLine.from || diagnosticFrom > context.endLine.to) return;
      const diagnosticLine = view.state.doc.lineAt(
        Math.max(context.startLine.from, Math.min(view.state.doc.length, diagnosticFrom))
      ).number;
      const lineOffset = diagnosticLine - context.startLine.number;
      diagnostics.push({
        severity: diagnostic.severity === "warning"
          ? "warning"
          : diagnostic.severity === "error"
            ? "error"
            : "info",
        message: diagnostic.message,
        lineOffset
      });
    });

    const state: InlineSuggestState = {
      mode: "fix",
      pos: to,
      text: "",
      loading: true,
      from,
      to,
      replacement: "",
      hasDiagnostics: diagnostics.some((item) => item.severity === "error" || item.severity === "warning")
    };
    view.dispatch({ effects: setInlineSuggestState.of(state) });
    options.onStateChange?.(state);

    try {
      const response = await geminiRequest("/local/code/inline-fix", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          language: options.language,
          fileName: typeof options.fileName === "function" ? options.fileName() : options.fileName,
          prefix: context.prefix,
          selectedCode,
          suffix: context.suffix,
          diagnostics,
          thinkingLevel: readInlineThinkingLevel(),
          objectContext: options.objectAiContext?.() || undefined
        })
      });
      if (!response.ok) {
        await response.text();
        throw new Error("Inline fix request failed");
      }
      const data = await response.json();
      if (controller !== abortController) return;
      if (view.state.selection.main.from !== from || view.state.selection.main.to !== to) {
        cancel(view);
        return;
      }
      const replacement = typeof data?.replacement === "string" ? data.replacement : "";
      if (!replacement || replacement === selectedCode) {
        cancel(view);
        return;
      }
      const nextState: InlineSuggestState = {
        mode: "fix",
        pos: to,
        text: "",
        loading: false,
        from,
        to,
        replacement,
        hasDiagnostics: state.hasDiagnostics
      };
      view.dispatch({ effects: setInlineSuggestState.of(nextState) });
      options.onStateChange?.(nextState);
    } catch (error) {
      if (controller === abortController && !(error instanceof DOMException && error.name === "AbortError")) {
        cancel(view);
      }
    }
  };

  const decorations = EditorView.decorations.of((view) => {
    const state = view.state.field(inlineSuggestStateField, false);
    if (!state) return Decoration.none;
    if (state.mode === "fix") {
      const from = Math.max(0, Math.min(view.state.doc.length, state.from ?? 0));
      const to = Math.max(from, Math.min(view.state.doc.length, state.to ?? from));
      const items = [];
      if (to > from) {
        items.push(Decoration.mark({
          class: state.loading ? "cm-ai-diff-loading" : "cm-ai-diff-remove"
        }).range(from, to));
      }
      if (state.loading) {
        items.push(Decoration.widget({
          widget: new InlineLoadingWidget(
            state.hasDiagnostics ? " AI 에러 수정 중..." : " AI 수정 분석 중..."
          ),
          side: 1
        }).range(to));
      } else if (typeof state.replacement === "string" && state.replacement) {
        items.push(Decoration.widget({
          widget: new InlineFixWidget(
            state.replacement,
            () => acceptInlineSuggestion(view),
            () => cancel(view)
          ),
          side: 1
        }).range(to));
      }
      return Decoration.set(items);
    }
    if (state.loading) {
      return Decoration.set([
        Decoration.widget({ widget: new InlineLoadingWidget(), side: 1 }).range(
          Math.min(state.pos, view.state.doc.length)
        )
      ]);
    }
    if (!state.text) return Decoration.none;
    return Decoration.set([
      Decoration.widget({ widget: new InlineGhostWidget(state.text), side: 1 }).range(
        Math.min(state.pos, view.state.doc.length)
      )
    ]);
  });

  const updateListener = EditorView.updateListener.of((update) => {
    if (!update.docChanged && !update.selectionSet) return;
    const isPartialAccept = update.transactions.some((transaction) =>
      transaction.annotation(partialAcceptAnnotation) === true
    );
    if (isPartialAccept) return;
    abortController?.abort();
    abortController = null;
    inlineAbortControllers.get(update.view)?.abort();
    inlineAbortControllers.delete(update.view);
    options.onStateChange?.(null);
  });

  const viewPlugin = ViewPlugin.define((view) => {
    inlineStateCallbacks.set(view, (state) => options.onStateChange?.(state));
    return {
      destroy() {
        abortController?.abort();
        abortController = null;
        inlineAbortControllers.delete(view);
        inlineStateCallbacks.delete(view);
      }
    };
  });

  const ghostKeymap = Prec.highest(keymap.of([
    {
      key: "Mod-Shift-Space",
      run: (view) => {
        const { from, to, empty } = view.state.selection.main;
        if (!empty && from !== to) {
          void requestFix(view);
        } else {
          void requestSuggestion(view);
        }
        return true;
      }
    },
    {
      key: "Ctrl-ArrowRight",
      run: (view) => {
        const state = view.state.field(inlineSuggestStateField, false);
        if (state?.mode === "fix") return false;
        if (!state?.text) return false;
        const chunk = extractNextWordChunk(state.text);
        if (!chunk) return false;
        const rest = state.text.slice(chunk.length);
        const nextPos = state.pos + chunk.length;
        partialAccept = true;
        view.dispatch({
          annotations: partialAcceptAnnotation.of(true),
          changes: { from: state.pos, insert: chunk },
          selection: { anchor: nextPos },
          effects: rest
            ? setInlineSuggestState.of({ mode: "complete", pos: nextPos, text: rest, loading: false })
            : setInlineSuggestState.of(null)
        });
        queueMicrotask(() => { partialAccept = false; });
        options.onStateChange?.(
          rest ? { mode: "complete", pos: nextPos, text: rest, loading: false } : null
        );
        return true;
      }
    },
    {
      key: "Escape",
      run: (view) => {
        const state = view.state.field(inlineSuggestStateField, false);
        if (!state) return false;
        cancel(view);
        return true;
      }
    }
  ]));

  const theme = EditorView.theme({
    ".cm-ai-diff-loading": {
      background: "rgba(246, 246, 246, 0.08)"
    },
    ".cm-ai-diff-remove": {
      background: "rgba(248, 81, 73, 0.18)",
      textDecoration: "line-through",
      opacity: "0.7"
    },
    ".cm-inline-ai-diff-add": {
      display: "inline",
      whiteSpace: "pre",
      lineHeight: "var(--gm-code-line-height)",
      background: "rgba(46, 160, 97, 0.22)",
      borderLeft: "2px solid #3fb950",
      pointerEvents: "auto",
      userSelect: "none",
      fontFamily: "var(--gm-code-font-family)",
      fontSize: "var(--gm-code-font-size)",
      fontWeight: "var(--gm-code-font-weight)"
    },
    ".cm-inline-ai-diff-actions": {
      display: "inline",
      marginLeft: "6px"
    },
    ".cm-inline-ai-diff-action": {
      border: "1px solid #5b8d63",
      borderRadius: "3px",
      background: "#26372b",
      color: "#b8dfc0",
      padding: "1px 4px",
      marginLeft: "3px",
      fontFamily: "var(--gm-code-font-family)",
      fontSize: "10px",
      cursor: "pointer"
    },
    ".cm-inline-ai-loading": {
      opacity: "0.55",
      fontStyle: "italic",
      pointerEvents: "none",
      userSelect: "none"
    },
    ".cm-inline-ai-ghost": {
      display: "inline",
      whiteSpace: "pre",
      lineHeight: "var(--gm-code-line-height)",
      overflowWrap: "normal",
      verticalAlign: "baseline",
      opacity: "0.45",
      pointerEvents: "none",
      userSelect: "none",
      fontFamily: "var(--gm-code-font-family)",
      fontSize: "var(--gm-code-font-size)",
      fontWeight: "var(--gm-code-font-weight)"
    }
  });

  return [inlineSuggestStateField, decorations, updateListener, viewPlugin, ghostKeymap, theme];
}
