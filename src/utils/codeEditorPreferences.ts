import { Compartment, EditorState } from "@codemirror/state";
import { indentUnit } from "@codemirror/language";
import { EditorView, ViewPlugin } from "@codemirror/view";
import { gmCodeEditorSettingsTheme } from "./codeEditorTheme";
import {
  bindCodeFontZoom, codeFontStyle, CODE_EDITOR_FONT_READY_EVENT, ensureUserCodeFontCss,
  CODE_EDITOR_SETTINGS_EVENT, CODE_EDITOR_SETTINGS_STORAGE_KEY,
  loadCodeEditorSettings, saveCodeEditorSettings, type CodeEditorSettings
} from "./codeEditorSettings";

const wrapping = new Compartment();
const indentation = new Compartment();
const indent = (size: number) => [indentUnit.of(" ".repeat(size)), EditorState.tabSize.of(size)];

// The same extension runs in GML, GLSL and Studio's cached inline documents.
// Only reconfigure the facets that changed, preserving history and selection.
const syncPreferences = ViewPlugin.define(view => {
  let previous: CodeEditorSettings | undefined;
  function apply(settings: CodeEditorSettings) {
    const { fontFamily, fontSize, fontWeight, ligatures, wordWrap, indentSize } = settings;
    if (previous?.fontFamily !== fontFamily) ensureUserCodeFontCss(fontFamily);
    if (previous?.fontFamily !== fontFamily || previous.fontSize !== fontSize ||
        previous.fontWeight !== fontWeight || previous.ligatures !== ligatures) {
      const style = view.dom.style;
      const font = codeFontStyle(settings);
      style.setProperty("--gm-code-font-family", font.fontFamily);
      style.setProperty("--gm-code-font-size", font.fontSize);
      style.setProperty("--gm-code-font-weight", String(font.fontWeight));
      style.setProperty("--gm-code-ligatures", font.fontVariantLigatures);
      style.setProperty("--gm-code-feature-settings", font.fontFeatureSettings);
      view.requestMeasure();
    }
    previous = settings;
    const effects = [];
    const wrapChanged = (wrapping.get(view.state) === EditorView.lineWrapping) !== wordWrap;
    if (wrapChanged) effects.push(wrapping.reconfigure(wordWrap ? EditorView.lineWrapping : []));
    if (view.state.tabSize !== indentSize) effects.push(indentation.reconfigure(indent(indentSize)));
    if (effects.length) view.dispatch({ effects, scrollIntoView: wrapChanged && view.hasFocus });
  }
  const measure = () => view.requestMeasure();
  function onSettings(event: Event) {
    const change = (event as CustomEvent<Partial<CodeEditorSettings>>).detail;
    apply({ ...(previous ?? loadCodeEditorSettings()), ...change });
  }
  function onStorage(event: StorageEvent) {
    if (event.key === CODE_EDITOR_SETTINGS_STORAGE_KEY || event.key === null) {
      apply(loadCodeEditorSettings());
    }
  }
  // A restored file or suspended tab can hold an older EditorState.
  let active = true;
  queueMicrotask(() => {
    if (active) apply(loadCodeEditorSettings());
  });
  const unbindZoom = bindCodeFontZoom(view.dom);
  window.addEventListener(CODE_EDITOR_FONT_READY_EVENT, measure);
  window.addEventListener(CODE_EDITOR_SETTINGS_EVENT, onSettings);
  window.addEventListener("storage", onStorage);
  return {
    destroy() {
      active = false;
      unbindZoom();
      window.removeEventListener(CODE_EDITOR_FONT_READY_EVENT, measure);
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

export function createCodeEditorPreferences() {
  const settings = loadCodeEditorSettings();
  return [
    indentation.of(indent(settings.indentSize)),
    wrapping.of(settings.wordWrap ? EditorView.lineWrapping : []),
    gmCodeEditorSettingsTheme,
    syncPreferences
  ];
}
