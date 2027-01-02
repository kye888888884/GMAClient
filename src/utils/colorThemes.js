// Default uses the original CSS and CodeMirror literals, including in shared
// panes mounted outside GMA. Only the new themes provide overrides.
export const defaultTheme = {
  id: "default", name: "기본 다크", mode: "dark",
  workspace: "#1b1b1b", panel: "#282828", accent: "#5cd68d", text: "#dcdcdc"
};

function palette(id, name, mode, workspace, panel, text, muted, accent, button, keyword, string, number) {
  const light = mode === "light";
  const mix = (a, b, percent) => `color-mix(in srgb, ${a} ${percent}%, ${b})`;
  const error = light ? "#b12339" : "#ff989d";
  const warning = light ? "#855000" : "#ffd17e";
  const info = light ? "#135da6" : "#8bcbff";
  const meta = light ? "#893e96" : "#e4a0ec";
  const tokens = {
    workspace, panel, text, muted, accent, button, keyword, string, number, error, warning, info, meta,
    toolbar: mix(panel, workspace, 52),
    control: mix(text, panel, light ? 5 : 7),
    hover: mix(text, panel, 13),
    border: mix(text, panel, 22),
    divider: mix(text, workspace, light ? 18 : 4),
    disabled: mix(text, panel, 55),
    selected: mix(accent, panel, light ? 14 : 22),
    selection: mix(accent, workspace, light ? 25 : 35),
    focus: mix(accent, panel, 72),
    "button-text": "#fff",
    backdrop: light ? "rgb(15 23 42 / 35%)" : "rgb(0 0 0 / 55%)",
    active: mix(text, workspace, 6),
    pressed: mix(button, "#000", 86),
    danger: mix(error, panel, 12),
    caution: mix(warning, panel, 12),
    hint: mix(info, panel, 12),
    scrollbar: mix(text, panel, 32),
    scheme: mode
  };
  return { id, name, mode, workspace, panel, accent, text, tokens };
}

export const themes = [
  defaultTheme,
  // Workspace, panel, text, muted, accent, button, keyword, string, number.
  palette("paper", "페이퍼", "light", "#ffffff", "#f3f4f6", "#20242b", "#555f6b", "#175ca8", "#1764ad", "#1749ad", "#146b40", "#a23814"),
  palette("sky", "스카이", "light", "#f5fbff", "#e3f1fd", "#102e49", "#435e74", "#005e87", "#036993", "#294eb0", "#006654", "#923e18"),
  palette("mint", "민트", "light", "#f6fffb", "#e2f3eb", "#17362e", "#425f58", "#00634e", "#006e58", "#5746a7", "#17612e", "#a34123"),
  palette("sand", "샌드", "light", "#fffaf0", "#f5ebd8", "#382d22", "#685742", "#894015", "#974615", "#714190", "#42621d", "#a33224"),
  palette("lilac", "라일락", "light", "#fcfaff", "#efe9fa", "#302345", "#615271", "#6338a2", "#6d43ae", "#7c2999", "#086455", "#a43251"),
  palette("midnight", "미드나이트", "dark", "#0c1424", "#15233a", "#e1ecff", "#a1b3d0", "#7abaff", "#235fb0", "#bd9aff", "#9ae0af", "#ffb57c"),
  palette("forest", "포레스트", "dark", "#101d1c", "#1b302b", "#e1f4e9", "#a0bdb2", "#62dfb1", "#106b54", "#8dcff3", "#c8e883", "#ffc583"),
  palette("plum", "플럼", "dark", "#20182e", "#30243f", "#f1e7ff", "#c0adcf", "#cf9aff", "#7946ad", "#ff92c7", "#9ee1be", "#ffc17b"),
  palette("ember", "엠버", "dark", "#241c19", "#362924", "#f8ebdb", "#c8afa0", "#ffb76f", "#a4491e", "#ff9a81", "#bcd98e", "#85deda"),
  palette("graphite", "그래파이트", "dark", "#101113", "#202124", "#f5f6f8", "#b4bac4", "#bfd1eb", "#485d79", "#9ac7ff", "#b7dfa5", "#ffc499")
];

export function findTheme(id) {
  return themes.find(theme => theme.id === id) ?? defaultTheme;
}

// Studio's original navy colors don't match the GMA default. Supply the
// equivalent dark tokens there while leaving GMA's own CSS fallbacks intact.
export const darkTokens = {
  ...palette("default", "기본 다크", "dark", defaultTheme.workspace, defaultTheme.panel, defaultTheme.text,
    "#9e9e9e", defaultTheme.accent, "#2d8a56", "#82aaff", "#c3e88d", "#f0a878").tokens,
  toolbar: "#222222", control: "#333333", hover: "#3d3d3d", border: "#424242",
  divider: "#141414", disabled: "#6e6e6e", selected: "#303d36", selection: "#3c4c63",
  focus: "#36a364", pressed: "#36a364", active: "#242424"
};

export function createThemeSettings(storageKey, defaults = {}) {
  let saved, applied;
  const listeners = new Set();
  function savedTheme() {
    if (!saved) {
      try { saved = findTheme(localStorage.getItem(storageKey)); }
      catch { saved = defaultTheme; }
    }
    return saved;
  }
  function previewTheme(theme) {
    if (theme === applied) return;
    const root = document.documentElement;
    root.dataset.theme = theme.id;
    const tokens = theme.tokens ?? defaults;
    for (const key of Object.keys(applied?.tokens ?? defaults)) {
      if (!(key in tokens)) root.style.removeProperty("--ui-" + key);
    }
    for (const [key, value] of Object.entries(tokens)) {
      root.style.setProperty("--ui-" + key, value);
    }
    applied = theme;
    for (const notify of listeners) notify();
  }
  function saveTheme(id) {
    saved = findTheme(id);
    previewTheme(saved);
    try { localStorage.setItem(storageKey, saved.id); }
    catch { /* Keep the selection for this tab when storage is unavailable. */ }
  }
  return {
    savedTheme, previewTheme, saveTheme,
    tokens: () => applied?.tokens ?? defaults,
    subscribe(notify) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    }
  };
}

export const gmaThemes = createThemeSettings("gm.colorTheme.v1");
export const { savedTheme, previewTheme, saveTheme } = gmaThemes;
