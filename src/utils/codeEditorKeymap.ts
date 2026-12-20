import { acceptCompletion } from "@codemirror/autocomplete";
import { indentLess, indentMore, redo } from "@codemirror/commands";
import { getIndentUnit } from "@codemirror/language";
import { EditorSelection, Prec, type Extension } from "@codemirror/state";
import { EditorView, keymap, type EditorView as EditorViewType } from "@codemirror/view";
import { acceptInlineSuggestion } from "./codeEditorInlineSuggest";
import { stepCodeEditorFontSize } from "./codeEditorSettings";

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
