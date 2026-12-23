import { acceptCompletion } from "@codemirror/autocomplete";
import { indentLess, indentMore, redo } from "@codemirror/commands";
import { getIndentUnit } from "@codemirror/language";
import { EditorSelection, Prec, type ChangeSpec, type Extension } from "@codemirror/state";
import { EditorView, keymap, type EditorView as EditorViewType } from "@codemirror/view";
import { acceptInlineSuggestion } from "./codeEditorInlineSuggest";
import { stepCodeEditorFontSize } from "./codeEditorSettings";

export function toggleLineComments(view: EditorViewType): boolean {
  const { doc, selection } = view.state;
  const lineNumbers = new Set<number>();
  for (const range of selection.ranges) {
    const startLine = doc.lineAt(range.from).number;
    let endPos = range.to;
    if (!range.empty && endPos > range.from && doc.lineAt(endPos).from === endPos) {
      endPos -= 1;
    }
    const endLine = doc.lineAt(endPos).number;
    for (let n = startLine; n <= endLine; n++) lineNumbers.add(n);
  }
  if (!lineNumbers.size) return false;

  const lines = [...lineNumbers].sort((a, b) => a - b).map((n) => doc.line(n));
  const nonEmptyLines = lines.filter((line) => line.text.trim().length > 0);
  const targets = nonEmptyLines.length > 0 ? nonEmptyLines : lines;
  const allCommented = targets.every((line) => /^\s*\/\//.test(line.text));

  const changes: ChangeSpec[] = [];
  if (allCommented) {
    for (const line of targets) {
      const match = line.text.match(/^(\s*)(\/\/ ?)/);
      if (!match) continue;
      const from = line.from + match[1].length;
      changes.push({ from, to: from + match[2].length, insert: "" });
    }
  } else {
    let minIndent = Infinity;
    for (const line of targets) {
      const indent = line.text.match(/^\s*/)?.[0].length ?? 0;
      if (indent < minIndent) minIndent = indent;
    }
    if (!Number.isFinite(minIndent)) minIndent = 0;
    for (const line of targets) {
      const col = Math.min(minIndent, line.text.length);
      changes.push({ from: line.from + col, insert: "// " });
    }
  }

  if (!changes.length) return false;
  const changeSet = view.state.changes(changes);
  const nextSelection = selection.map(changeSet, 1);
  view.dispatch({
    changes: changeSet,
    selection: nextSelection,
    scrollIntoView: true
  });
  return true;
}

function insertIndentAtCursor(view: EditorViewType) {
  const indent = " ".repeat(getIndentUnit(view.state));
  const transaction = view.state.changeByRange((range) => ({
    changes: {
      from: range.from,
      to: range.to,
      insert: indent
    },
    range: EditorSelection.cursor(range.from + indent.length)
  }));
  view.dispatch(transaction);
  return true;
}

export function createCodeEditorTabKeymap(): Extension {
  return Prec.highest(keymap.of([
    {
      key: "Tab",
      run: (view) => {
        if (acceptInlineSuggestion(view)) return true;
        if (acceptCompletion(view)) return true;
        const range = view.state.selection.main;
        const lineAtFrom = view.state.doc.lineAt(range.from);
        const lineAtTo = view.state.doc.lineAt(range.to);
        if (!range.empty && lineAtFrom.number === lineAtTo.number) {
          const indent = " ".repeat(getIndentUnit(view.state));
          view.dispatch({
            changes: { from: range.from, insert: indent },
            selection: EditorSelection.range(
              range.from + indent.length,
              range.to + indent.length
            )
          });
          return true;
        }
        const hasMultiLineSelection = view.state.selection.ranges.some((range) =>
          view.state.doc.lineAt(range.from).number !== view.state.doc.lineAt(range.to).number
        );
        if (hasMultiLineSelection) return indentMore(view);
        return insertIndentAtCursor(view);
      }
    },
    {
      key: "Shift-Tab",
      run: (view) => indentLess(view)
    },
    {
      key: "Mod-/",
      run: (view) => toggleLineComments(view)
    },
    {
      key: "Mod-y",
      run: (view) => redo(view)
    },
    {
      key: "Mod-Shift-z",
      run: (view) => redo(view)
    },
    {
      key: "Mod-Shift-Z",
      run: (view) => redo(view)
    }
  ]));
}

export function createCodeEditorFontKeymap(): Extension {
  const keyHandler = Prec.highest(keymap.of([
    {
      key: "F7",
      run: (view) => {
        stepCodeEditorFontSize(-1);
        window.requestAnimationFrame(() => view.requestMeasure());
        return true;
      }
    },
    {
      key: "F8",
      run: (view) => {
        stepCodeEditorFontSize(1);
        window.requestAnimationFrame(() => view.requestMeasure());
        return true;
      }
    }
  ]));

  return [
    keyHandler,
    EditorView.domEventHandlers({
      keydown(event) {
        if (event.key !== "F7" && event.key !== "F8") return false;
        event.preventDefault();
        event.stopPropagation();
        return false;
      }
    })
  ];
}
