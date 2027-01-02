import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../src/", import.meta.url)).replaceAll("\\", "/");
const studioPaths = ["../avoidance/", "../studio/src/"].map(path =>
  fileURLToPath(new URL(path, import.meta.url)).replaceAll("\\", "/"));

// Adapt legacy hard-coded CSS and Tailwind utilities once at build time.
// Never inspect the DOM, project assets, canvas commands or inline user colors.
// New UI should consume the semantic properties in style.css directly.
const primary = new Set(["2d8a56", "287d4f", "257945", "2d6c4b", "3c6f55", "356a4a", "4b7c5a", "4fae74"]);
const pressed = new Set(["36a364", "348158", "2d9056"]);
const destructive = new Set(["a84343", "be4141", "a63e3e", "c14e4e"]);

function role(hex, prop) {
  const [r, g, b] = hex.match(/../g).map(channel => parseInt(channel, 16));
  const high = Math.max(r, g, b);
  const neutral = high - Math.min(r, g, b) < 21;
  const tone = neutral ? null : g === high ? "accent" : b === high
    ? (r > g + 15 ? "meta" : "info") : g > b + 20 ? "warning" : "error";

  if (prop === "color" || prop === "--muted") {
    if (high < 50) return null; // Dark ink on a bright badge.
    if (tone) return tone;
    return high < 125 ? "disabled" : high < 190 ? "muted" : "text";
  }
  if (prop === "accent-color") return "button";
  if (prop === "scrollbar-color") return "scrollbar";
  if (prop.startsWith("border") || prop.startsWith("outline") || prop === "--border" || prop === "--tw-ring-color") {
    if (tone && high > 85) return tone === "accent" ? "focus" : tone;
    return high < 32 ? "divider" : "border";
  }
  if (primary.has(hex)) return "button";
  if (pressed.has(hex)) return "pressed";
  if (destructive.has(hex)) return null;
  if (hex === "303d36" || hex === "2d4035" || hex === "4b5866") return "selected";
  if (tone) {
    if (high > 145) return tone;
    return { error: "danger", warning: "caution", info: "hint", meta: "hint", accent: "selected" }[tone];
  }
  if (high >= 120 || high === 0) return null;
  if (high <= 22) return "divider";
  if (high <= 31) return "workspace";
  if (high <= 37) return "toolbar";
  if (high <= 46) return "panel";
  if (high <= 55) return "control";
  return high < 74 ? "hover" : "scrollbar";
}

// Studio uses navy for neutral surfaces and teal for active controls.
// Interpret these separately from the mostly grayscale GMA stylesheet.
const studioVariables = {
  "--gm-bg": "panel", "--gm-dark": "workspace", "--gm-line": "border",
  "--gm-accent": "accent", "--gm-muted": "muted", "--gm-text": "text",
  "--gm-panel": "panel", "--gm-toolbar": "toolbar", "--gm-control": "control",
  "--gm-workspace": "workspace", "--gm-control-hover": "hover", "--gm-green": "button",
  "--gm-green-text": "accent", "--gm-border": "border"
};

function studioRole(hex, prop, selector) {
  if (studioVariables[prop]) return studioVariables[prop];
  const [r, g, b] = hex.match(/../g).map(channel => parseInt(channel, 16));
  const teal = g > r + 12 && g >= b - 6;
  const danger = r > g + 18 && r > b + 10;
  const warning = danger && g > b + 18;
  if (prop === "color") {
    if (g < 95 && teal || hex === "101723") return "button-text";
    if (danger) return warning ? "warning" : "error";
    if (teal) return "accent";
    if (b > r + 65) return r > g ? "meta" : "info";
    return r < 185 ? "muted" : "text";
  }
  if (prop === "scrollbar-color") return "scrollbar";
  if (prop === "accent-color") return "button";
  if (prop.startsWith("border") || prop.startsWith("outline")) {
    if (selector.includes("checkbox") && selector.includes("::after")) return "button-text";
    return teal ? "focus" : danger ? "error" : "border";
  }
  if (hex === "000000" || selector.includes("::backdrop")) return null;
  if (danger) return r > 150 ? (warning ? "warning" : "error") : "danger";
  if (teal) {
    if (g < 110) return "selected";
    return /play-button|marker-pin|gm-button|checkbox|brand-icon|submit|primary/.test(selector) ? "button" : "accent";
  }
  if (r < 21) return "workspace";
  if (r < 25) return "toolbar";
  if (r < 32) return "panel";
  return r < 41 ? "control" : "hover";
}

function themedColor(color, prop, studioSelector) {
  const raw = color.slice(1).toLowerCase();
  const full = raw.length <= 4 ? raw.replace(/./g, "$&$&") : raw;
  const name = studioSelector === undefined ? role(full.slice(0, 6), prop)
    : studioRole(full.slice(0, 6), prop, studioSelector);
  if (!name) return color;
  const value = `var(--ui-${name}, ${color})`;
  if (full.length !== 8) return value;
  const opacity = (parseInt(full.slice(6), 16) / 255 * 100).toFixed(2);
  return `color-mix(in srgb, var(--ui-${name}, #${full.slice(0, 6)}) ${opacity}%, transparent)`;
}

export const themeColors = {
  postcssPlugin: "gma-theme-colors",
  Once(root, { result }) {
    const file = result.opts.from?.replaceAll("\\", "/") ?? "";
    const studio = studioPaths.some(path => file.startsWith(path));
    if ((!studio && !file.startsWith(src)) || file.endsWith("/live/screen.css")) return;
    root.walkDecls(decl => {
      const { prop, value } = decl;
      const selector = decl.parent.selector ?? "";
      if (studio) {
        if (!studioVariables[prop] && !/^(color|background(-color)?|border(-[a-z-]+)?|outline(-color)?|accent-color|scrollbar-color)$/.test(prop)) return;
        if (/var\(|url\(/.test(value) || selector.includes("::backdrop")) return;
        decl.value = value.replace(/#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})\b/gi,
          color => themedColor(color, prop, selector));
        if (prop === "color" && value === "white") decl.value = "var(--ui-text, white)";
        return;
      }
      if (prop === "color-scheme" && value === "dark") decl.value = "var(--ui-scheme, dark)";
      if (!/^(color|background(-color)?|border(-[a-z-]+)?|outline(-color)?|accent-color|scrollbar-color|--(border|muted|surface|tw-ring-color))$/.test(prop)) return;
      if (/preview-grid|sprite-preview-wrapper|sprite-card-wrapper/.test(selector)) return;
      if (prop === "color" && /hub-action|m3-primary|primary-button/.test(selector) && /^(white|#fff)$/.test(value)) return;
      if (prop === "color" && /^#(0e1e15|102016)$/i.test(value)) {
        decl.value = `var(--ui-button-text, ${value})`;
        return;
      }
      if (prop === "color" && (value === "var(--color-white)" || value === "white")) {
        decl.value = `var(--ui-on-fill, var(--ui-text, ${value}))`;
        return;
      }
      if (prop === "color" && /var\(--color-(amber|red)-300\)/.test(value)) {
        decl.value = `var(--ui-${value.includes("amber") ? "warning" : "error"}, ${value})`;
        return;
      }
      // Tailwind resolves alpha utilities to oklab in production and keeps
      // color-mix in dev. Use the original utility for both representations.
      if (prop === "background-color") {
        const utility = selector.replaceAll("\\", "");
        const alpha = utility.match(/bg-\[(#[a-f\d]{6})\]\/(\d+)$/i);
        if (utility.endsWith("bg-black/70")) decl.cloneAfter({ prop: "--ui-on-fill", value: "white" });
        if (alpha) {
          const [, color, opacity] = alpha;
          if (!["#000000", "#080808", "#101010", "#141414"].includes(color)) {
            decl.value = `color-mix(in srgb, ${themedColor(color, prop)} ${opacity}%, transparent)`;
          }
          return;
        }
      }
      if (!value.includes("#") || /var\(|url\(|gradient\(/.test(value)) return;
      if (prop.startsWith("background") && value.startsWith("#")) {
        const hex = value.slice(1).toLowerCase();
        if (primary.has(hex) || pressed.has(hex) || destructive.has(hex)) {
          decl.cloneAfter({ prop: "--ui-on-fill", value: "white" });
        }
      }
      decl.value = value.replace(/#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})\b/gi, color => themedColor(color, prop));
    });
  }
};
