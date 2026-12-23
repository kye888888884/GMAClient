import { useTabEffect } from "../utils/tabActivity";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef
} from "react";
import { Compartment, EditorState } from "@codemirror/state";
import {
  bracketMatching,
  indentOnInput,
  indentUnit
} from "@codemirror/language";
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  tooltips
} from "@codemirror/view";
import {
  autocompletion,
  completionKeymap,
  startCompletion
} from "@codemirror/autocomplete";
import type { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import {
  defaultKeymap,
  history,
  historyKeymap
} from "@codemirror/commands";
import {
  lintGutter,
  lintKeymap,
  linter,
  setDiagnostics
} from "@codemirror/lint";
import type { Diagnostic } from "@codemirror/lint";
import { gmGlslHighlightExtension, gmGlslLanguageForStage } from "./gmGlslLanguage";
import {
  buildCodeFontFamily,
  CODE_EDITOR_FONT_READY_EVENT,
  ensureUserCodeFontCss,
  useCodeEditorSettings
} from "../utils/codeEditorSettings";
import { createCodeEditorSettingsTheme, gmCodeEditorTheme } from "../utils/codeEditorTheme";
import { createCodeEditorFontKeymap, createCodeEditorTabKeymap } from "../utils/codeEditorKeymap";
import {
  createInlineSuggestExtension,
  type InlineSuggestState
} from "../utils/codeEditorInlineSuggest";
import { createAutocompleteResizeExtension } from "../utils/codeEditorAutocompleteResize";

export type GmGlslCompileError = {
  stage: "vsh" | "fsh";
  line: number | null;
  message: string;
};

export type GmGlslEditorHandle = {
  jumpToLine: (line: number) => void;
};

type GmGlslEditorProps = {
  value: string;
  stage: "vsh" | "fsh";
  fileName?: string;
  onChange: (value: string) => void;
  onSave: () => void;
  compileError?: GmGlslCompileError | null;
  onInlineSuggestStateChange?: (state: InlineSuggestState | null) => void;
};

type GmBuiltinCompletion = {
  label: string;
  detail: string;
  info: string;
  type: "variable" | "constant" | "property";
};

const shaderBuiltins: Record<"vsh" | "fsh", GmBuiltinCompletion[]> = {
  vsh: [
    { label: "gm_Matrices", detail: "mat4[5] · GM 변환 행렬", info: "GameMaker 변환 행렬 배열", type: "variable" },
    { label: "MATRIX_VIEW", detail: "int · 뷰 행렬", info: "gm_Matrices 인덱스 상수", type: "constant" },
    { label: "MATRIX_PROJECTION", detail: "int · 투영 행렬", info: "gm_Matrices 인덱스 상수", type: "constant" },
    { label: "MATRIX_WORLD", detail: "int · 월드 행렬", info: "gm_Matrices 인덱스 상수", type: "constant" },
    { label: "MATRIX_WORLD_VIEW", detail: "int · 월드/뷰 행렬", info: "gm_Matrices 인덱스 상수", type: "constant" },
    { label: "MATRIX_WORLD_VIEW_PROJECTION", detail: "int · 월드/뷰/투영 행렬", info: "gm_Matrices 인덱스 상수", type: "constant" },
    { label: "in_Position", detail: "vec3 · 버텍스 위치", info: "클립 공간 사각형 버텍스 위치", type: "variable" },
    { label: "in_Normal", detail: "vec3 · 버텍스 법선", info: "GameMaker 버텍스 법선", type: "variable" },
    { label: "in_Colour", detail: "vec4 · 버텍스 색상", info: "GameMaker 버텍스 색상", type: "variable" },
    { label: "in_TextureCoord", detail: "vec2 · 텍스처 좌표", info: "GameMaker 버텍스 텍스처 UV", type: "variable" },
    { label: "v_vTexcoord", detail: "varying vec2 · 텍스처 좌표", info: "Fragment Shader로 전달할 UV", type: "variable" },
    { label: "v_vColour", detail: "varying vec4 · 버텍스 색상", info: "Fragment Shader로 전달할 색상", type: "variable" },
    { label: "gl_Position", detail: "vec4 · 클립 위치", info: "버텍스 최종 클립 위치", type: "variable" }
  ],
  fsh: [
    { label: "gm_BaseTexture", detail: "sampler2D · 기본 스프라이트 텍스처", info: "현재 스프라이트의 기본 텍스처", type: "variable" },
    { label: "gm_AlphaTestEnabled", detail: "bool · 알파 테스트", info: "GameMaker 알파 테스트 상태", type: "variable" },
    { label: "gm_AlphaRefValue", detail: "float · 알파 기준값", info: "알파 테스트 기준값", type: "variable" },
    { label: "gm_FogStart", detail: "float · 포그 시작", info: "GameMaker 포그 시작 거리", type: "variable" },
    { label: "gm_RcpFogRange", detail: "float · 포그 범위 역수", info: "GameMaker 포그 범위 계산값", type: "variable" },
    { label: "gm_PS_FogEnabled", detail: "bool · 포그 활성화", info: "Fragment Shader 포그 활성화 상태", type: "variable" },
    { label: "gm_FogColour", detail: "vec4 · 포그 색상", info: "GameMaker 포그 색상", type: "variable" },
    { label: "v_vTexcoord", detail: "varying vec2 · 텍스처 좌표", info: "Vertex Shader에서 전달된 UV", type: "variable" },
    { label: "v_vColour", detail: "varying vec4 · 버텍스 색상", info: "Vertex Shader에서 전달된 색상", type: "variable" },
    { label: "gl_FragColor", detail: "vec4 · 최종 픽셀 색상", info: "GLSL ES 1.00 최종 Fragment 출력", type: "variable" },
    { label: "gl_FragCoord", detail: "vec4 · 픽셀 좌표", info: "현재 Fragment의 창 좌표", type: "variable" }
  ]
};

const supportedGlslFunctionNames = [
  "radians", "degrees", "sin", "cos", "tan", "asin", "acos", "atan",
  "pow", "exp", "log", "exp2", "log2", "sqrt", "inversesqrt",
  "abs", "sign", "floor", "ceil", "fract", "mod", "min", "max",
  "clamp", "mix", "step", "smoothstep",
  "length", "distance", "dot", "cross", "normalize", "faceforward", "reflect", "refract",
  "matrixCompMult",
  "lessThan", "lessThanEqual", "greaterThan", "greaterThanEqual", "equal", "notEqual",
  "any", "all", "not",
  "texture2D", "texture2DProj", "textureCube",
  "DoAlphaTest", "DoFog", "DoDirLight", "DoPointLight", "DoLighting"
] as const;

const vertexOnlyGlslFunctionNames = ["texture2DLod", "texture2DProjLod", "textureCubeLod"] as const;

function getGlslFunctionCompletions(stage: "vsh" | "fsh"): Completion[] {
  const names = stage === "vsh"
    ? [...supportedGlslFunctionNames, ...vertexOnlyGlslFunctionNames]
    : [...supportedGlslFunctionNames];
  return names.map((name): Completion => {
    let detail = "(x) -> genType";
    if (name === "texture2D") detail = "(sampler2D, vec2) -> vec4";
    else if (name === "texture2DProj") detail = "(sampler2D, vec3/vec4) -> vec4";
    else if (name === "textureCube") detail = "(samplerCube, vec3) -> vec4";
    else if (name === "mix" || name === "clamp" || name === "step" || name === "smoothstep") detail = "(x, y, a) -> genType";
    else if (name === "dot") detail = "(x, y) -> float";
    else if (name === "cross") detail = "(vec3, vec3) -> vec3";
    else if (name === "matrixCompMult") detail = "(mat, mat) -> mat";
    else if (name === "lessThan" || name === "lessThanEqual" || name === "greaterThan" || name === "greaterThanEqual" || name === "equal" || name === "notEqual") detail = "(x, y) -> bvec";
    else if (name === "any" || name === "all") detail = "(bvec) -> bool";
    else if (name === "not") detail = "(bvec) -> bvec";
    else if (name.startsWith("texture") || name.startsWith("Do")) detail = "(GameMaker GLSL ES 1.00) -> 지원 타입";
    return {
      label: name,
      detail,
      info: "GameMaker GLSL ES 1.00 공식 지원 함수",
      type: "function"
    };
  });
}

const glslKeywordCompletions: Completion[] = [
  { label: "float", detail: "GLSL type", type: "type" },
  { label: "vec2", detail: "GLSL type", type: "type" },
  { label: "vec3", detail: "GLSL type", type: "type" },
  { label: "vec4", detail: "GLSL type", type: "type" },
  { label: "mat4", detail: "GLSL type", type: "type" },
  { label: "sampler2D", detail: "GLSL type", type: "type" },
  { label: "uniform", detail: "GLSL qualifier", type: "keyword" },
  { label: "varying", detail: "GLSL qualifier", type: "keyword" },
  { label: "attribute", detail: "GLSL qualifier", type: "keyword" },
  { label: "discard", detail: "Fragment control", type: "keyword" },
  { label: "precision mediump float;", detail: "GLSL ES precision", type: "keyword" }
];

function applyFunctionCompletion(view: EditorView, completion: Completion, from: number, to: number) {
  const label = completion.label;
  view.dispatch({
    changes: { from, to, insert: `${label}()` },
    selection: { anchor: from + label.length + 1 },
    annotations: []
  });
}

function stripCommentsAndStrings(source: string) {
  const chars = source.split("");
  let blockComment = false;
  let stringQuote = "";
  for (let index = 0; index < chars.length - 1; index++) {
    if (blockComment) {
      if (chars[index] === "*" && chars[index + 1] === "/") {
        chars[index] = " ";
        chars[index + 1] = " ";
        blockComment = false;
      } else if (chars[index] !== "\n") {
        chars[index] = " ";
      }
      continue;
    }
    if (stringQuote) {
      if (chars[index] === "\\" && index + 1 < chars.length) {
        if (chars[index] !== "\n") chars[index] = " ";
        if (chars[index + 1] !== "\n") chars[index + 1] = " ";
        index++;
      } else if (chars[index] === stringQuote) {
        chars[index] = " ";
        stringQuote = "";
      } else if (chars[index] !== "\n") {
        chars[index] = " ";
      }
      continue;
    }
    if (chars[index] === "/" && chars[index + 1] === "*") {
      chars[index] = " ";
      chars[index + 1] = " ";
      blockComment = true;
    } else if (chars[index] === "/" && chars[index + 1] === "/") {
      while (index < chars.length && chars[index] !== "\n") chars[index++] = " ";
    } else if (chars[index] === "\"" || chars[index] === "'") {
      stringQuote = chars[index];
      chars[index] = " ";
    }
  }
  return chars.join("");
}

function lineCodeRange(state: EditorState, lineNumber: number, keyword?: string) {
  const line = state.doc.line(Math.min(state.doc.lines, Math.max(1, lineNumber)));
  const text = state.doc.sliceString(line.from, line.to);
  const start = text.search(/\S/);
  const end = text.search(/\s*$/);
  let from = line.from + Math.max(0, start);
  let to = line.from + Math.max(from - line.from, end);
  if (keyword) {
    const matchIndex = text.indexOf(keyword);
    if (matchIndex >= 0) {
      from = line.from + matchIndex;
      to = line.from + matchIndex + keyword.length;
    }
  }
  if (to <= from) to = Math.min(state.doc.length, from + 1);
  return { from, to };
}

function buildDiagnostics(view: EditorView, stage: "vsh" | "fsh", compileError: GmGlslCompileError | null) {
  const state = view.state;
  const source = state.doc.toString();
  const lintSource = stripCommentsAndStrings(source);
  const diagnostics: Diagnostic[] = [];

  if (compileError && compileError.stage === stage && compileError.line) {
    const range = lineCodeRange(state, compileError.line);
    diagnostics.push({
      from: range.from,
      to: range.to,
      severity: "error",
      source: "WebGL compiler",
      message: compileError.message
    });
  }

  const lines = lintSource.split(/\r?\n/);
  const addMatchWarnings = (lineIndex: number, regex: RegExp, message: string) => {
    const line = lines[lineIndex];
    for (const match of line.matchAll(regex)) {
      if (match.index == null) continue;
      const lineInfo = state.doc.line(lineIndex + 1);
      diagnostics.push({
        from: lineInfo.from + match.index,
        to: lineInfo.from + match.index + match[0].length,
        severity: "warning",
        source: "GM GLSL ES 1.00",
        message
      });
    }
  };

  lines.forEach((line, lineIndex) => {
    addMatchWarnings(
      lineIndex,
      /\b(?:texture|textureProj|textureGrad|textureOffset|textureSize|texelFetch|texelFetchOffset|textureGather|texture1D|texture3D|shadow2D)\s*\(/g,
      "GameMaker GLSL ES 1.00에서 지원하지 않는 텍스처 함수입니다. (texture2D / textureCube 사용)"
    );
    if (stage === "fsh") {
      addMatchWarnings(
        lineIndex,
        /\b(?:texture2DLod|texture2DProjLod|textureCubeLod)\s*\(/g,
        "GLSL ES 1.00에서 *Lod 텍스처 함수는 Vertex Shader(.vsh)에서만 사용할 수 있습니다."
      );
    }
    addMatchWarnings(
      lineIndex,
      /\b(?:round|roundEven|trunc|isnan|isinf|fma|sinh|cosh|tanh|asinh|acosh|atanh|transpose|inverse|determinant|outerProduct|floatBitsToInt|floatBitsToUint|intBitsToFloat|uintBitsToFloat|packHalf2x16|unpackHalf2x16|packUnorm2x16|unpackUnorm2x16|packSnorm2x16|unpackSnorm2x16|bitfieldExtract|bitfieldInsert|bitfieldReverse|bitCount|findLSB|findMSB)\s*\(/g,
      "GameMaker GLSL ES 1.00에서 지원하지 않는 GLSL 3.00+ 함수입니다."
    );
    addMatchWarnings(
      lineIndex,
      /\b(?:dFdx|dFdy|fwidth)\s*\(/g,
      "기본 GLSL ES 1.00에서 지원되지 않습니다. (#extension GL_OES_standard_derivatives 필요)"
    );
    if (stage === "fsh") {
      addMatchWarnings(lineIndex, /\battribute\b/g, "Fragment Shader(.fsh)에서는 사용할 수 없는 Vertex 전용 키워드입니다.");
      addMatchWarnings(lineIndex, /\bgl_Position\b/g, "Fragment Shader(.fsh)에서는 사용할 수 없는 Vertex 전용 키워드입니다.");
    } else {
      addMatchWarnings(lineIndex, /\bgl_FragColor\b/g, "Vertex Shader(.vsh)에서는 사용할 수 없는 Fragment 전용 키워드입니다.");
      addMatchWarnings(lineIndex, /\bdiscard\b/g, "Vertex Shader(.vsh)에서는 사용할 수 없는 Fragment 전용 키워드입니다.");
    }
  });

  return diagnostics;
}

export function gmGlslCompletionSource(context: CompletionContext, stageHint?: "vsh" | "fsh"): CompletionResult | null {
  const word = context.matchBefore(/[A-Za-z_][A-Za-z0-9_]*/);
  if (!word && !context.explicit) return null;
  const from = word ? word.from : context.pos;
  const source = context.state.doc.toString();
  const clean = stripCommentsAndStrings(source);
  const dynamic = new Map<string, Completion>();

  for (const match of clean.matchAll(/\b(uniform|varying|attribute)\s+(?:(?:lowp|mediump|highp)\s+)?([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:\[[^\]]*\])?\s*;/g)) {
    const qualifier = match[1];
    const type = match[2];
    const name = match[3];
    dynamic.set(name, { label: name, detail: `${qualifier} ${type}`, type: "variable", section: "문서 심볼" });
  }
  for (const match of clean.matchAll(/^\s*#define\s+([A-Za-z_][A-Za-z0-9_]*)/gm)) {
    dynamic.set(match[1], { label: match[1], detail: "매크로 · #define", type: "constant", section: "문서 심볼" });
  }
  for (const match of clean.matchAll(/(?:^|\n)\s*(?:void|bool|int|float|vec[234]|bvec[234]|ivec[234]|mat[234]|sampler2D|samplerCube)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
    const name = match[1];
    dynamic.set(name, {
      label: name,
      detail: "사용자 정의 함수",
      type: "function",
      section: "문서 심볼",
      apply: (view, completion, fromPos, toPos) => applyFunctionCompletion(view, completion, fromPos, toPos)
    });
  }

  const stage = stageHint ?? (source.includes("gl_FragColor") ? "fsh" : "vsh");
  const builtinCompletions = shaderBuiltins[stage].map((item): Completion => ({
    label: item.label,
    detail: item.detail,
    info: item.info,
    type: item.type,
    section: "GameMaker 내장"
  }));

  const functionCompletions = getGlslFunctionCompletions(stage).map((item): Completion => ({
    ...item,
    section: "GLSL ES 함수",
    apply: (view, completion, fromPos, toPos) => applyFunctionCompletion(view, completion, fromPos, toPos)
  }));

  const keywordCompletions = glslKeywordCompletions.map((item) => ({ ...item, section: "GLSL 키워드" }));
  const options = [
    ...[...dynamic.values()].map((item) => ({ ...item, boost: 30 })),
    ...builtinCompletions.map((item) => ({ ...item, boost: 20 })),
    ...functionCompletions.map((item) => ({ ...item, boost: 10 })),
    ...keywordCompletions
  ];

  return { from, options, validFor: /^[A-Za-z_][A-Za-z0-9_]*$/ };
}

const gmGlslTheme = EditorView.theme({
  "&": {
    height: "100%",
    maxHeight: "100%",
    overflow: "hidden",
    minHeight: "210px",
    backgroundColor: "#1D1D1D",
    color: "#DADADA"
  },
  ".cm-content": {
    minHeight: "210px",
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
    backgroundColor: "#1D1D1D",
    color: "#656565",
    border: "none",
    borderRight: "1px solid #343434",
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
    backgroundColor: "#242424",
    lineHeight: "1.55"
  },
  ".cm-activeLineGutter": {
    backgroundColor: "#242424",
    color: "#AFAFAF",
    paddingTop: "0",
    paddingBottom: "0",
    overflow: "visible",
    lineHeight: "1.55"
  },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "#3C4C63"
  },
  ".cm-cursor": {
    borderLeftColor: "#EFEFEF"
  },
  "&.cm-focused": {
    outline: "none"
  },
  ".cm-matchingBracket": {
    backgroundColor: "#4A4A3A",
    color: "#FFFFFF",
    outline: "1px solid #77724A"
  },
  ".cm-lintRange-error": {
    backgroundImage: "none",
    textDecoration: "underline wavy #FF7777",
    textDecorationThickness: "1px"
  },
  ".cm-lintRange-warning": {
    backgroundImage: "none",
    textDecoration: "underline wavy #E7C36A",
    textDecorationThickness: "1px"
  },
  ".cm-tooltip": {
    backgroundColor: "#1e2124",
    border: "1px solid #353b42",
    borderRadius: "6px",
    boxShadow: "0 8px 24px rgba(0,0,0,0.45)",
    color: "#e6edf3",
    zIndex: "99999",
    visibility: "visible",
    opacity: "1"
  },
  ".cm-tooltip-autocomplete": {
    width: "var(--cm-ac-width, 420px)",
    height: "var(--cm-ac-height, 240px)",
    display: "flex",
    flexDirection: "column",
    backgroundColor: "#181b1f",
    border: "1px solid #2e343d",
    borderRadius: "8px",
    boxShadow: "0 10px 28px rgba(0,0,0,0.55)",
    color: "#e6edf3",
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
    scrollbarColor: "#3a424d transparent"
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
    background: "#363e49",
    borderRadius: "999px"
  },
  ".cm-tooltip-autocomplete > ul::-webkit-scrollbar-thumb:hover": {
    background: "#4c5766"
  },
  ".cm-tooltip-autocomplete .completion-section": {
    background: "transparent",
    color: "#6e7681",
    borderBottom: "none",
    padding: "6px 8px 3px",
    fontSize: "10.5px",
    fontWeight: "600",
    letterSpacing: "0.04em",
    textTransform: "none"
  },
  ".cm-tooltip-autocomplete .completion-section:not(:first-child)": {
    marginTop: "4px",
    borderTop: "1px solid #262c34"
  },
  ".cm-tooltip-autocomplete ul > li": {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    margin: "1px 0",
    padding: "5px 8px",
    borderRadius: "5px",
    color: "#e6edf3",
    lineHeight: "1.35"
  },
  ".cm-tooltip-autocomplete ul > li:hover": {
    background: "rgba(255,255,255,0.05)"
  },
  ".cm-completionLabel": {
    color: "#e6edf3",
    fontWeight: "500",
    whiteSpace: "nowrap"
  },
  ".cm-completionMatchedText": {
    textDecoration: "none",
    color: "#56d38b",
    fontWeight: "600"
  },
  ".cm-completionDetail": {
    marginLeft: "auto",
    paddingLeft: "14px",
    fontStyle: "normal",
    fontSize: "11.5px",
    color: "#7d8590",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis"
  },
  ".cm-tooltip-autocomplete ul > li[aria-selected]": {
    background: "rgba(46,160,97,0.24)",
    boxShadow: "inset 0 0 0 1px rgba(63,185,118,0.45)",
    color: "#ffffff"
  },
  ".cm-tooltip-autocomplete ul > li[aria-selected] .cm-completionLabel": {
    color: "#ffffff"
  },
  ".cm-tooltip-autocomplete ul > li[aria-selected] .cm-completionDetail": {
    color: "#b7e4ca"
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
    color: "#dcdcaa"
  },
  ".cm-completionIcon-function::before": {
    content: "\"f\""
  },
  ".cm-completionIcon-type": {
    background: "rgba(78,201,176,0.14)",
    color: "#4ec9b0"
  },
  ".cm-completionIcon-type::before": {
    content: "\"T\""
  },
  ".cm-completionIcon-keyword": {
    background: "rgba(197,134,192,0.14)",
    color: "#c586c0"
  },
  ".cm-completionIcon-keyword::before": {
    content: "\"K\""
  },
  ".cm-completionIcon-variable, .cm-completionIcon-property": {
    background: "rgba(156,220,254,0.14)",
    color: "#9cdcfe"
  },
  ".cm-completionIcon-variable::before, .cm-completionIcon-property::before": {
    content: "\"v\""
  },
  ".cm-completionIcon-constant": {
    background: "rgba(240,160,90,0.15)",
    color: "#f0a05a"
  },
  ".cm-completionIcon-constant::before": {
    content: "\"G\""
  },
  ".cm-completionInfo": {
    marginLeft: "6px",
    marginRight: "6px",
    backgroundColor: "#181b1f",
    border: "1px solid #2e343d",
    borderRadius: "8px",
    boxShadow: "0 10px 28px rgba(0,0,0,0.5)",
    color: "#c9d1d9",
    padding: "8px 12px",
    maxWidth: "260px",
    fontSize: "12px",
    lineHeight: "1.5",
    whiteSpace: "normal",
    wordBreak: "keep-all"
  },
  ".cm-tooltip-lint": {
    backgroundColor: "#181b1f",
    border: "1px solid #2e343d",
    borderRadius: "6px",
    boxShadow: "0 10px 28px rgba(0,0,0,0.5)",
    color: "#e6edf3",
    padding: "4px",
    lineHeight: "1.5"
  },
  ".cm-tooltip-lint .cm-diagnostic": {
    color: "#e6edf3",
    padding: "6px 8px",
    whiteSpace: "normal"
  },
  ".cm-scroller::-webkit-scrollbar": {
    width: "8px",
    height: "8px"
  },
  ".cm-scroller::-webkit-scrollbar-track": {
    background: "#1D1D1D"
  },
  ".cm-scroller::-webkit-scrollbar-thumb": {
    background: "#4A535C",
    borderRadius: "4px"
  }
}, { dark: true });

export const GmGlslEditor = forwardRef<GmGlslEditorHandle, GmGlslEditorProps>(function GmGlslEditor(props, ref) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  // Keep immutable history and selection while the hidden tab has no DOM plugins.
  const suspended = useRef<{ state: EditorState; top: number; left: number } | null>(null);
  const languageCompartmentRef = useRef(new Compartment());
  const settingsCompartmentRef = useRef(new Compartment());
  const indentCompartmentRef = useRef(new Compartment());
  const codeEditorSettings = useCodeEditorSettings();
  const valueRef = useRef(props.value);
  const stageRef = useRef(props.stage);
  const compileErrorRef = useRef(props.compileError ?? null);
  const onChangeRef = useRef(props.onChange);
  const onSaveRef = useRef(props.onSave);
  const onInlineSuggestStateChangeRef = useRef(props.onInlineSuggestStateChange);
  const fileNameRef = useRef(props.fileName);

  useEffect(() => {
    valueRef.current = props.value;
  }, [props.value]);
  useEffect(() => {
    stageRef.current = props.stage;
  }, [props.stage]);
  useEffect(() => {
    compileErrorRef.current = props.compileError ?? null;
  }, [props.compileError]);
  useEffect(() => {
    onChangeRef.current = props.onChange;
  }, [props.onChange]);
  useEffect(() => {
    onSaveRef.current = props.onSave;
  }, [props.onSave]);
  useEffect(() => {
    onInlineSuggestStateChangeRef.current = props.onInlineSuggestStateChange;
  }, [props.onInlineSuggestStateChange]);
  useEffect(() => {
    fileNameRef.current = props.fileName;
  }, [props.fileName]);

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
    if (!hostRef.current) return;
    const lintExtension = linter((view) => buildDiagnostics(view, stageRef.current, compileErrorRef.current), { delay: 200 });
    const state = suspended.current?.state ?? EditorState.create({
      doc: valueRef.current,
      extensions: [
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
          indentUnit.of(" ".repeat(codeEditorSettings.indentSize)),
          EditorState.tabSize.of(codeEditorSettings.indentSize)
        ]),
        history(),
        languageCompartmentRef.current.of(gmGlslLanguageForStage(stageRef.current)),
        gmGlslHighlightExtension,
        autocompletion({ override: [(context) => gmGlslCompletionSource(context, stageRef.current)] }),
        createAutocompleteResizeExtension(),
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
          language: "glsl",
          fileName: () => `${fileNameRef.current || "shader"}_${stageRef.current}.${stageRef.current}`,
          onStateChange: (state) => onInlineSuggestStateChangeRef.current?.(state)
        }),
        gmCodeEditorTheme,
        settingsCompartmentRef.current.of(createCodeEditorSettingsTheme(codeEditorSettings)),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) onChangeRef.current(update.state.doc.toString());
        })
      ]
    });
    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    if (suspended.current) {
      view.scrollDOM.scrollTop = suspended.current.top;
      view.scrollDOM.scrollLeft = suspended.current.left;
      suspended.current = null;
    }
    view.requestMeasure();
    return () => {
      suspended.current = { state: view.state, top: view.scrollDOM.scrollTop, left: view.scrollDOM.scrollLeft };
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useTabEffect(() => {
    const view = viewRef.current;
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
    if (!view) return;
    view.dispatch({
      effects: settingsCompartmentRef.current.reconfigure(createCodeEditorSettingsTheme(codeEditorSettings))
    });
    view.requestMeasure();
  }, [codeEditorSettings.fontFamily, codeEditorSettings.fontSize, codeEditorSettings.fontWeight, codeEditorSettings.ligatures]);

  useTabEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const size = codeEditorSettings.indentSize;
    view.dispatch({
      effects: indentCompartmentRef.current.reconfigure([
        indentUnit.of(" ".repeat(size)),
        EditorState.tabSize.of(size)
      ])
    });
    view.requestMeasure();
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

  useTabEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== props.value) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: props.value }
      });
    }
  }, [props.value]);

  useTabEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: languageCompartmentRef.current.reconfigure(gmGlslLanguageForStage(props.stage)) });
    view.requestMeasure();
  }, [props.stage]);

  useTabEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const diagnostics = buildDiagnostics(view, props.stage, props.compileError ?? null);
    view.dispatch(setDiagnostics(view.state, diagnostics));
  }, [props.stage, props.compileError]);

  return <div ref={hostRef} className="relative h-full min-h-[210px] min-w-0 flex-1 overflow-hidden bg-[#1D1D1D]" />;
});
