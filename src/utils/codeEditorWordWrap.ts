import { Compartment } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";
import {
  CODE_EDITOR_SETTINGS_EVENT, CODE_EDITOR_SETTINGS_STORAGE_KEY,
  loadCodeEditorSettings, saveCodeEditorSettings, type CodeEditorSettings
} from "./codeEditorSettings";

const wrapping = new Compartment();

const syncWordWrap = ViewPlugin.define(view => {
  function apply(enabled: boolean) {
    if ((wrapping.get(view.state) === EditorView.lineWrapping) === enabled) return;
    view.dispatch({
      effects: wrapping.reconfigure(enabled ? EditorView.lineWrapping : []),
      scrollIntoView: view.hasFocus
    });
  }
  function onSettings(event: Event) {
    apply((event as CustomEvent<CodeEditorSettings>).detail.wordWrap);
  }
  function onStorage(event: StorageEvent) {
    if (event.key === CODE_EDITOR_SETTINGS_STORAGE_KEY || event.key === null) {
      apply(loadCodeEditorSettings().wordWrap);
    }
  }
  // A restored file or suspended tab can hold an older EditorState.
  let active = true;
  queueMicrotask(() => {
    if (active) apply(loadCodeEditorSettings().wordWrap);
  });
  window.addEventListener(CODE_EDITOR_SETTINGS_EVENT, onSettings);
  window.addEventListener("storage", onStorage);
  return {
    destroy() {
      active = false;
      window.removeEventListener(CODE_EDITOR_SETTINGS_EVENT, onSettings);
      window.removeEventListener("storage", onStorage);
    }
  };
}, {
  eventHandlers: {
    keydown(event, view) {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing
        || (event.code !== "KeyZ" && event.key.toLowerCase() !== "z")) return false;
      event.stopPropagation();
      if (!event.repeat) {
        const wordWrap = wrapping.get(view.state) !== EditorView.lineWrapping;
        saveCodeEditorSettings({ ...loadCodeEditorSettings(), wordWrap });
      }
      return true;
    }
  }
});

export function createCodeEditorWordWrap() {
  return [wrapping.of(loadCodeEditorSettings().wordWrap ? EditorView.lineWrapping : []), syncWordWrap];
}
