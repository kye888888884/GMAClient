import { useEffect, useState } from "react";

export type CodeEditorSettings = {
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  ligatures: boolean;
  wordWrap: boolean;
  indentSize: 2 | 4;
  autoSave: boolean;
  autoSaveIntervalSec: number;
};

export const CODE_EDITOR_SETTINGS_STORAGE_KEY = "gm_code_editor_settings";
export const CODE_EDITOR_SETTINGS_EVENT = "gm-code-editor-settings-change";
export const CODE_EDITOR_FONT_READY_EVENT = "gm-code-editor-font-ready";
export const GM_USER_CODE_FONT_FAMILY = "GMUserCodeFont";

export const DEFAULT_CODE_EDITOR_SETTINGS: CodeEditorSettings = {
  fontFamily: "",
  fontSize: 13,
  fontWeight: 400,
  ligatures: true,
  wordWrap: false,
  indentSize: 4,
  autoSave: true,
  autoSaveIntervalSec: 0.7
};

export const CODE_EDITOR_MIN_FONT_SIZE = 10;
export const CODE_EDITOR_MAX_FONT_SIZE = 24;

function normalizeSettings(value: Partial<CodeEditorSettings> | null): CodeEditorSettings {
  const fontSize = typeof value?.fontSize === "number"
    ? Math.min(CODE_EDITOR_MAX_FONT_SIZE, Math.max(CODE_EDITOR_MIN_FONT_SIZE, Math.round(value.fontSize)))
    : DEFAULT_CODE_EDITOR_SETTINGS.fontSize;
  const fontWeight = typeof value?.fontWeight === "number"
    ? Math.min(900, Math.max(100, Math.round(value.fontWeight)))
    : DEFAULT_CODE_EDITOR_SETTINGS.fontWeight;
  const autoSaveIntervalSec = typeof value?.autoSaveIntervalSec === "number"
    ? Math.min(60, Math.max(0.7, Math.round(value.autoSaveIntervalSec * 10) / 10))
    : DEFAULT_CODE_EDITOR_SETTINGS.autoSaveIntervalSec;
  return {
    fontFamily: typeof value?.fontFamily === "string"
      ? value.fontFamily
      : DEFAULT_CODE_EDITOR_SETTINGS.fontFamily,
    fontSize,
    fontWeight,
    ligatures: typeof value?.ligatures === "boolean"
      ? value.ligatures
      : DEFAULT_CODE_EDITOR_SETTINGS.ligatures,
    wordWrap: typeof value?.wordWrap === "boolean" ? value.wordWrap : DEFAULT_CODE_EDITOR_SETTINGS.wordWrap,
    indentSize: value?.indentSize === 2 ? 2 : 4,
    autoSave: typeof value?.autoSave === "boolean"
      ? value.autoSave
      : DEFAULT_CODE_EDITOR_SETTINGS.autoSave,
    autoSaveIntervalSec
  };
}

export function loadCodeEditorSettings(): CodeEditorSettings {
  if (typeof window === "undefined") return { ...DEFAULT_CODE_EDITOR_SETTINGS };
  try {
    const saved = window.localStorage.getItem(CODE_EDITOR_SETTINGS_STORAGE_KEY);
    return normalizeSettings(saved ? JSON.parse(saved) : null);
  } catch {
    return { ...DEFAULT_CODE_EDITOR_SETTINGS };
  }
}

export function saveCodeEditorSettings(settings: Partial<CodeEditorSettings>): CodeEditorSettings {
  const next = normalizeSettings(settings);
  if (typeof window !== "undefined") {
    try { window.localStorage.setItem(CODE_EDITOR_SETTINGS_STORAGE_KEY, JSON.stringify(next)); } catch {}
    window.dispatchEvent(new CustomEvent<CodeEditorSettings>(CODE_EDITOR_SETTINGS_EVENT, { detail: next }));
    ensureUserCodeFontCss(next.fontFamily);
  }
  return next;
}

export function resetCodeEditorSettings(): CodeEditorSettings {
  return saveCodeEditorSettings({ ...DEFAULT_CODE_EDITOR_SETTINGS });
}

export function stepCodeEditorFontSize(delta: number): number {
  if (!Number.isFinite(delta)) return loadCodeEditorSettings().fontSize;
  const current = loadCodeEditorSettings();
  const next = Math.min(
    CODE_EDITOR_MAX_FONT_SIZE,
    Math.max(CODE_EDITOR_MIN_FONT_SIZE, Math.round(current.fontSize + delta))
  );
  if (next !== current.fontSize) saveCodeEditorSettings({ ...current, fontSize: next });
  return next;
}

// Bind to the editor (including its gutters), never the workspace or timeline.
export function bindCodeFontZoom(element: HTMLElement) {
  function onWheel(event: WheelEvent) {
    if (!event.ctrlKey || event.deltaY === 0 || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    stepCodeEditorFontSize(event.deltaY < 0 ? 1 : -1);
  }
  element.addEventListener("wheel", onWheel, { capture: true, passive: false });
  return () => element.removeEventListener("wheel", onWheel, true);
}

export function useCodeEditorSettings(): CodeEditorSettings {
  const [settings, setSettings] = useState<CodeEditorSettings>(() => loadCodeEditorSettings());

  useEffect(() => {
    ensureUserCodeFontCss(settings.fontFamily);
    const handleCustomEvent = (event: Event) => {
      const customEvent = event as CustomEvent<CodeEditorSettings>;
      if (customEvent.detail) {
        setSettings(normalizeSettings(customEvent.detail));
        ensureUserCodeFontCss(customEvent.detail.fontFamily);
      }
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key === CODE_EDITOR_SETTINGS_STORAGE_KEY || event.key === null) {
        const next = loadCodeEditorSettings();
        setSettings(next);
        ensureUserCodeFontCss(next.fontFamily);
      }
    };

    window.addEventListener(CODE_EDITOR_SETTINGS_EVENT, handleCustomEvent);
    window.addEventListener("storage", handleStorage);
    return () => {
      window.removeEventListener(CODE_EDITOR_SETTINGS_EVENT, handleCustomEvent);
      window.removeEventListener("storage", handleStorage);
    };
  }, []);

  return settings;
}

export function escapeCssFontFamily(fontFamily: string): string {
  return fontFamily.replace(/\\/g, "\\\\").replace(/"/g, "\\\"");
}

export function buildCodeFontFamily(fontFamily: string): string {
  const fallback = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
  const trimmed = typeof fontFamily === "string" ? fontFamily.trim() : "";
  if (!trimmed) return fallback;
  return `"${GM_USER_CODE_FONT_FAMILY}", "${escapeCssFontFamily(trimmed)}", ${fallback}`;
}

export function codeFontStyle(settings: CodeEditorSettings) {
  return {
    fontFamily: buildCodeFontFamily(settings.fontFamily),
    fontSize: settings.fontSize + "px",
    fontWeight: settings.fontWeight,
    lineHeight: 1.55,
    tabSize: settings.indentSize,
    fontVariantLigatures: settings.ligatures ? "normal" : "none",
    fontFeatureSettings: settings.ligatures ? '"liga" 1, "calt" 1' : '"liga" 0, "calt" 0'
  };
}

export function ensureUserCodeFontCss(fontFamily: string): Promise<void> {
  if (typeof window === "undefined" || typeof document === "undefined") return Promise.resolve();
  const trimmed = typeof fontFamily === "string" ? fontFamily.trim() : "";
  const existing = document.getElementById("gm-user-code-font-css") as HTMLLinkElement | null;
  if (!trimmed) {
    existing?.remove();
    return Promise.resolve();
  }

  const href = `/local/system-fonts/css?family=${encodeURIComponent(trimmed)}`;
  let link = existing;
  if (!link) {
    link = document.createElement("link");
    link.id = "gm-user-code-font-css";
    link.rel = "stylesheet";
    link.type = "text/css";
    document.head.appendChild(link);
  }
  if (link.getAttribute("href") === href) {
    // Other mounted panes share this stylesheet. A size change already
    // requests a measure and must not broadcast another font-load event.
    return document.fonts.ready.then(() => undefined);
  }

  link.href = href;
  return new Promise((resolve) => {
    const finish = () => {
      document.fonts.ready.then(() => {
        window.dispatchEvent(new CustomEvent(CODE_EDITOR_FONT_READY_EVENT, { detail: { fontFamily: trimmed } }));
        resolve();
      });
    };
    link?.addEventListener("load", finish, { once: true });
    link?.addEventListener("error", finish, { once: true });
  });
}
