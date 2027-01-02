import { EditorView } from "@codemirror/view";

export const gmCodeEditorTheme = EditorView.theme({
  "&": {
    height: "100%",
    maxHeight: "100%",
    overflow: "hidden",
    minHeight: "210px",
    backgroundColor: "var(--ui-workspace, #1D1D1D)",
    color: "var(--ui-text, #DADADA)"
  },
  ".cm-content": {
    minHeight: "100%",
    padding: "8px 0",
    fontFamily: "var(--gm-code-font-family)",
    fontSize: "var(--gm-code-font-size)",
    fontWeight: "var(--gm-code-font-weight)",
    lineHeight: "1.55"
  },
  ".cm-scroller": {
    overflow: "auto",
    height: "100%",
    fontFamily: "var(--gm-code-font-family)",
    fontSize: "var(--gm-code-font-size)",
    fontWeight: "var(--gm-code-font-weight)",
    lineHeight: "1.55"
  },
  ".cm-line": {
    margin: "0",
    padding: "0 8px",
    fontFamily: "var(--gm-code-font-family)",
    fontSize: "var(--gm-code-font-size)",
    fontWeight: "var(--gm-code-font-weight)",
    lineHeight: "1.55"
  },
  ".cm-gutters": {
    backgroundColor: "var(--ui-workspace, #1D1D1D)",
    color: "var(--ui-muted, #656565)",
    border: "none",
    borderRight: "1px solid var(--ui-border, #343434)",
    paddingTop: "0",
    paddingBottom: "0",
    fontFamily: "var(--gm-code-font-family)",
    fontSize: "var(--gm-code-font-size)",
    fontWeight: "var(--gm-code-font-weight)",
    lineHeight: "1.55"
  },
  ".cm-gutter": {
    paddingTop: "0",
    paddingBottom: "0",
    fontFamily: "var(--gm-code-font-family)",
    fontSize: "var(--gm-code-font-size)",
    fontWeight: "var(--gm-code-font-weight)",
    lineHeight: "1.55"
  },
  ".cm-lineNumbers .cm-gutterElement": {
    boxSizing: "border-box",
    overflow: "visible",
    margin: "0",
    padding: "0 8px 0 4px",
    minWidth: "48px",
    fontFamily: "var(--gm-code-font-family)",
    fontSize: "var(--gm-code-font-size)",
    fontWeight: "var(--gm-code-font-weight)",
    lineHeight: "1.55"
  },
  ".cm-activeLine": {
    backgroundColor: "var(--ui-active, #242424)",
    lineHeight: "1.55"
  },
  ".cm-activeLineGutter": {
    backgroundColor: "var(--ui-active, #242424)",
    color: "var(--ui-muted, #AFAFAF)",
    paddingTop: "0",
    paddingBottom: "0",
    overflow: "visible",
    lineHeight: "1.55"
  },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "var(--ui-selection, #3C4C63)"
  },
  ".cm-cursor": {
    borderLeftColor: "var(--ui-text, #EFEFEF)"
  },
  "&.cm-focused": {
    outline: "none"
  },
  ".cm-matchingBracket": {
    backgroundColor: "var(--ui-caution, #4A4A3A)",
    color: "var(--ui-text, #FFFFFF)",
    outline: "1px solid var(--ui-warning, #77724A)"
  },
  ".cm-lintRange-error": {
    backgroundImage: "none",
    textDecoration: "underline wavy var(--ui-error, #FF7777)",
    textDecorationThickness: "1px"
  },
  ".cm-lintRange-warning": {
    backgroundImage: "none",
    textDecoration: "underline wavy var(--ui-warning, #E7C36A)",
    textDecorationThickness: "1px"
  },
  ".cm-lint-marker-info, .cm-lint-marker-hint": {
    display: "none"
  },
  ".cm-tooltip": {
    backgroundColor: "var(--ui-panel, #1e2124)",
    border: "1px solid var(--ui-border, #353b42)",
    borderRadius: "6px",
    boxShadow: "0 8px 24px rgba(0,0,0,0.45)",
    color: "var(--ui-text, #e6edf3)",
    zIndex: "99999",
    visibility: "visible",
    opacity: "1"
  },
  ".cm-tooltip-autocomplete": {
    width: "var(--cm-ac-width, 420px)",
    height: "var(--cm-ac-height, 240px)",
    display: "flex",
    flexDirection: "column",
    backgroundColor: "var(--ui-panel, #181b1f)",
    border: "1px solid var(--ui-border, #2e343d)",
    borderRadius: "8px",
    boxShadow: "0 10px 28px rgba(0,0,0,0.55)",
    color: "var(--ui-text, #e6edf3)",
    padding: "4px",
    minWidth: "260px",
    minHeight: "120px",
    resize: "none",
    overflow: "hidden",
    fontSize: "12.5px",
    zIndex: "99999",
    visibility: "visible",
    opacity: "1",
    boxSizing: "border-box"
  },
  ".cm-tooltip-autocomplete > ul": {
    flex: "1 1 auto",
    minHeight: "0",
    maxHeight: "none",
    overflowY: "auto",
    padding: "2px",
    scrollbarWidth: "thin",
    scrollbarColor: "var(--ui-border, #3a424d) transparent"
  },
  ".cm-tooltip-autocomplete > ul::-webkit-scrollbar": {
    width: "6px",
    height: "6px"
  },
  ".cm-tooltip-autocomplete > ul::-webkit-scrollbar-button": {
    display: "none"
  },
  ".cm-tooltip-autocomplete > ul::-webkit-scrollbar-track": {
    background: "transparent"
  },
  ".cm-tooltip-autocomplete > ul::-webkit-scrollbar-thumb": {
    background: "var(--ui-scrollbar, #363e49)",
    borderRadius: "999px"
  },
  ".gm-autocomplete-resize-grip": {
    position: "absolute",
    right: "0",
    width: "14px",
    height: "14px",
    touchAction: "none",
    zIndex: "20",
    background:
      "linear-gradient(135deg, transparent 45%, rgba(140,150,165,0.75) 46%, rgba(140,150,165,0.75) 52%, transparent 53%)"
  },
  ".gm-autocomplete-resize-grip:hover": {
    background:
      "linear-gradient(135deg, transparent 40%, rgba(54,163,100,0.9) 41%, rgba(54,163,100,0.9) 54%, transparent 55%)"
  },
  ".gm-gml-hover-card": {
    width: "min(480px, calc(100vw - 32px))",
    maxHeight: "300px",
    overflowY: "auto",
    backgroundColor: "var(--ui-panel, #181b1f)",
    border: "1px solid var(--ui-border, #3a424d)",
    borderRadius: "7px",
    boxShadow: "0 12px 32px rgba(0,0,0,0.58)",
    color: "var(--ui-text, #e6edf3)",
    fontFamily:
      "Inter, Segoe UI, system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
    fontSize: "12px",
    lineHeight: "1.45",
    padding: "8px 10px"
  },
  ".gm-gml-hover-header": {
    display: "flex",
    alignItems: "baseline",
    gap: "8px",
    marginBottom: "6px"
  },
  ".gm-gml-hover-kind": {
    flexShrink: "0",
    color: "var(--ui-accent, #56d38b)",
    fontSize: "11px",
    fontWeight: "700"
  },
  ".gm-gml-hover-signature": {
    minWidth: "0",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: "var(--ui-warning, #dcdcaa)",
    fontFamily:
      "var(--gm-code-font-family, Consolas, 'Cascadia Mono', monospace)",
    fontSize: "12px"
  },
  ".gm-gml-hover-description": {
    color: "var(--ui-text, #c9d1d9)",
    whiteSpace: "pre-wrap",
    marginBottom: "6px"
  },
  ".gm-gml-hover-params": {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    marginTop: "5px"
  },
  ".gm-gml-hover-param": {
    display: "flex",
    alignItems: "baseline",
    flexWrap: "wrap",
    gap: "5px",
    color: "var(--ui-muted, #aeb7c2)"
  },
  ".gm-gml-hover-param strong": {
    color: "var(--ui-accent, #56d38b)",
    fontFamily:
      "var(--gm-code-font-family, Consolas, 'Cascadia Mono', monospace)"
  },
  ".gm-gml-hover-param-optional": {
    border: "1px solid var(--ui-border, #4b5563)",
    borderRadius: "999px",
    color: "var(--ui-muted, #9da7b3)",
    fontSize: "10px",
    padding: "0 5px"
  },
  ".gm-gml-hover-param-type": {
    color: "var(--ui-info, #9cdcfe)"
  },
  ".gm-gml-hover-param-description": {
    color: "var(--ui-text, #c9d1d9)"
  },
  ".gm-gml-hover-footer": {
    marginTop: "8px",
    paddingTop: "6px",
    borderTop: "1px solid var(--ui-border, #30363d)",
    color: "var(--ui-muted, #7d8590)",
    fontSize: "11px"
  },
  ".cm-completionLabel": {
    color: "var(--ui-text, #e6edf3)",
    fontWeight: "500",
    whiteSpace: "nowrap"
  },
  ".cm-completionMatchedText": {
    textDecoration: "none",
    color: "var(--ui-accent, #56d38b)",
    fontWeight: "600"
  },
  ".cm-completionDetail": {
    marginLeft: "auto",
    paddingLeft: "14px",
    fontStyle: "normal",
    fontSize: "11.5px",
    color: "var(--ui-muted, #7d8590)",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis"
  },
  ".cm-tooltip-autocomplete ul > li": {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    margin: "1px 0",
    padding: "5px 8px",
    borderRadius: "5px",
    color: "var(--ui-text, #e6edf3)",
    lineHeight: "1.35"
  },
  ".cm-tooltip-autocomplete ul > li[aria-selected]": {
    background: "rgba(46,160,97,0.24)",
    boxShadow: "inset 0 0 0 1px rgba(63,185,118,0.45)",
    color: "var(--ui-text, #ffffff)"
  },
  ".cm-completionIcon": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "18px",
    height: "18px",
    borderRadius: "4px",
    fontSize: "0",
    fontWeight: "700",
    opacity: "1",
    padding: "0",
    flexShrink: "0"
  },
  ".cm-completionIcon::before": {
    fontSize: "10.5px",
    lineHeight: "1"
  },
  ".cm-completionIcon-function": {
    background: "rgba(220,220,170,0.14)",
    color: "var(--ui-warning, #dcdcaa)"
  },
  ".cm-completionIcon-function::before": {
    content: "\"f\""
  },
  ".cm-completionIcon-type": {
    background: "rgba(78,201,176,0.14)",
    color: "var(--ui-accent, #4ec9b0)"
  },
  ".cm-completionIcon-type::before": {
    content: "\"T\""
  },
  ".cm-completionIcon-keyword": {
    background: "rgba(197,134,192,0.14)",
    color: "var(--ui-meta, #c586c0)"
  },
  ".cm-completionIcon-keyword::before": {
    content: "\"K\""
  },
  ".cm-completionIcon-variable, .cm-completionIcon-property": {
    background: "rgba(156,220,254,0.14)",
    color: "var(--ui-info, #9cdcfe)"
  },
  ".cm-completionIcon-variable::before, .cm-completionIcon-property::before": {
    content: "\"v\""
  },
  ".cm-completionIcon-constant": {
    background: "rgba(240,160,90,0.15)",
    color: "var(--ui-number, #f0a05a)"
  },
  ".cm-completionIcon-constant::before": {
    content: "\"G\""
  },
  ".cm-completionInfo": {
    marginLeft: "6px",
    marginRight: "6px",
    backgroundColor: "var(--ui-panel, #181b1f)",
    border: "1px solid var(--ui-border, #2e343d)",
    borderRadius: "8px",
    boxShadow: "0 10px 28px rgba(0,0,0,0.5)",
    color: "var(--ui-text, #c9d1d9)",
    padding: "8px 12px",
    maxWidth: "260px",
    fontSize: "12px",
    lineHeight: "1.5",
    whiteSpace: "normal",
    wordBreak: "keep-all"
  },
  ".cm-tooltip-lint": {
    backgroundColor: "var(--ui-panel, #181b1f)",
    border: "1px solid var(--ui-border, #2e343d)",
    borderRadius: "6px",
    boxShadow: "0 10px 28px rgba(0,0,0,0.5)",
    color: "var(--ui-text, #e6edf3)",
    padding: "4px",
    lineHeight: "1.5"
  },
  ".cm-tooltip-lint .cm-diagnostic": {
    color: "var(--ui-text, #e6edf3)",
    padding: "6px 8px",
    whiteSpace: "normal"
  },
  ".cm-scroller::-webkit-scrollbar": {
    width: "8px",
    height: "8px"
  },
  ".cm-scroller::-webkit-scrollbar-track": {
    background: "var(--ui-workspace, #1D1D1D)"
  },
  ".cm-scroller::-webkit-scrollbar-thumb": {
    background: "var(--ui-scrollbar, #4A535C)",
    borderRadius: "4px"
  }
}, { dark: true });

// Style-mod retains mounted rules for the lifetime of the document.
// The preferences extension updates the variables on each live editor.
const codeFont = {
  fontFamily: "var(--gm-code-font-family)",
  fontSize: "var(--gm-code-font-size)",
  fontWeight: "var(--gm-code-font-weight)",
  lineHeight: "1.55"
};
const codeText = {
  ...codeFont,
  fontVariantLigatures: "var(--gm-code-ligatures)",
  fontFeatureSettings: "var(--gm-code-feature-settings)"
};
const gutter = { ...codeFont, paddingTop: "0", paddingBottom: "0" };

export const gmCodeEditorSettingsTheme = EditorView.theme({
  "&": codeFont,
  ".cm-editor": codeText,
  ".cm-content": { ...codeText, padding: "8px 0" },
  ".cm-scroller": codeText,
  ".cm-line": { ...codeText, margin: "0", padding: "0 8px" },
  ".cm-gutters": { ...gutter, fontVariantLigatures: "none", fontFeatureSettings: '"liga" 0, "calt" 0' },
  ".cm-gutter": gutter,
  ".cm-gutterElement": {
    ...codeFont, boxSizing: "border-box", overflow: "visible", margin: "0", padding: "0 8px 0 4px"
  },
  ".cm-activeLine": { lineHeight: "1.55" },
  ".cm-activeLineGutter": { ...gutter, overflow: "visible" },
  ".cm-completionLabel": { fontFamily: codeFont.fontFamily, fontWeight: codeFont.fontWeight }
}, { dark: true });
