import { StreamLanguage } from "@codemirror/language";
import type { StreamParser, StringStream } from "@codemirror/language";
import { HighlightStyle, syntaxHighlighting, type TagStyle } from "@codemirror/language";
import { tags } from "@lezer/highlight";

type GmGlslState = {
  inBlockComment: boolean;
};

export type GmGlslStage = "vsh" | "fsh";
const gmBuiltinTag = tags.special(tags.variableName);
const gmFuncTag = tags.function(tags.variableName);

const preprocessor = new Set([
  "define", "undef", "if", "ifdef", "ifndef", "else", "elif", "endif",
  "pragma", "extension", "version"
]);
const modifiersAndControl = new Set([
  "attribute", "varying", "uniform", "const", "in", "out", "inout",
  "precision", "lowp", "mediump", "highp", "if", "else", "for", "while",
  "do", "return", "break", "continue", "discard", "struct", "true", "false"
]);
const types = new Set([
  "void", "bool", "int", "float", "vec2", "vec3", "vec4",
  "bvec2", "bvec3", "bvec4", "ivec2", "ivec3", "ivec4",
  "mat2", "mat3", "mat4", "sampler2D", "samplerCube"
]);
const commonSupportedFunctions = new Set([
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
]);
const vertexOnlySupportedFunctions = new Set([
  "texture2DLod", "texture2DProjLod", "textureCubeLod"
]);
const gmSymbols = new Set([
  "gm_BaseTexture", "gm_Matrices", "MATRIX_VIEW", "MATRIX_PROJECTION",
  "MATRIX_WORLD", "MATRIX_WORLD_VIEW", "MATRIX_WORLD_VIEW_PROJECTION",
  "gm_AlphaTestEnabled", "gm_AlphaRefValue", "gm_FogStart", "gm_RcpFogRange",
  "gm_PS_FogEnabled", "gm_FogColour", "in_Position", "in_Normal", "in_Colour",
  "in_TextureCoord", "v_vTexcoord", "v_vColour", "gl_Position", "gl_FragColor",
  "gl_FragCoord", "gl_PointSize", "gl_PointCoord"
]);

function createWordToken(stage: GmGlslStage) {
  return (stream: StringStream): string | null => {
  if (!stream.match(/^[A-Za-z_][A-Za-z0-9_]*/)) return null;
  const word = stream.current();
  if (preprocessor.has(word)) return "meta";
  if (modifiersAndControl.has(word)) return "keyword";
  if (types.has(word)) return "typeName";
  if (commonSupportedFunctions.has(word) || (stage === "vsh" && vertexOnlySupportedFunctions.has(word))) return "gmFunc";
  if (gmSymbols.has(word)) return "gmBuiltin";
  return null;
  };
}

function createGmGlslParser(stage: GmGlslStage): StreamParser<GmGlslState> {
  const wordToken = createWordToken(stage);
  return {
    name: `GameMaker GLSL ES 1.00 (${stage})`,
    startState: () => ({ inBlockComment: false }),
    copyState: (state) => ({ inBlockComment: state.inBlockComment }),
    tokenTable: {
      comment: tags.comment,
      meta: tags.meta,
      keyword: tags.keyword,
      typeName: tags.typeName,
      gmFunc: gmFuncTag,
      gmBuiltin: gmBuiltinTag,
      number: tags.number,
      operator: tags.operator,
      swizzle: tags.propertyName,
      string: tags.string
    },
    token(stream, state) {
    if (state.inBlockComment) {
      while (!stream.eol()) {
        if (stream.match("*/")) {
          state.inBlockComment = false;
          return "comment";
        }
        stream.next();
      }
      return "comment";
    }

    if (stream.eatSpace()) return null;

    if (stream.match("//")) {
      stream.skipToEnd();
      return "comment";
    }
    if (stream.match("/*")) {
      state.inBlockComment = true;
      while (!stream.eol()) {
        if (stream.match("*/")) {
          state.inBlockComment = false;
          return "comment";
        }
        stream.next();
      }
      return "comment";
    }

    if (stream.sol() && stream.peek() === "#") {
      stream.next();
      if (stream.eatWhile(/[A-Za-z_]/)) return "meta";
    }
    if (stream.peek() === "#") {
      stream.next();
      if (stream.eatWhile(/[A-Za-z_]/)) return "meta";
    }

    if (stream.match(/^0x[0-9A-Fa-f]+\b/) ||
        stream.match(/^(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?/) ||
        stream.match(/^\d+\b/)) {
      return "number";
    }

    if (stream.match(/^\.[xyzwrgba]{1,4}\b/)) return "swizzle";
    if (stream.match(/^(?:<<|>>|\^\^|&&|\|\||==|!=|<=|>=|\+\+|--|\+=|-=|\*=|\/=|%=|[\+\-*/%=<>!&|^~])/)) {
      return "operator";
    }

    const token = wordToken(stream);
    if (token) return token;
    if (stream.next()) return null;
    return null;
    }
  };
}

export function gmGlslLanguageForStage(stage: GmGlslStage) {
  return StreamLanguage.define(createGmGlslParser(stage));
}

export const gmGlslLanguage = gmGlslLanguageForStage("fsh");
const gmGlslStyles: readonly TagStyle[] = [
  { tag: tags.comment, color: "var(--ui-muted, #777F8A)", fontStyle: "italic" },
  { tag: tags.meta, color: "var(--ui-meta, #C792EA)" },
  { tag: tags.keyword, color: "var(--ui-keyword, #82AAFF)" },
  { tag: tags.typeName, color: "var(--ui-accent, #64D8CB)" },
  { tag: gmFuncTag, color: "var(--ui-warning, #DCDCAA)" },
  { tag: gmBuiltinTag, color: "var(--ui-accent, #4EC9B0)" },
  { tag: tags.number, color: "var(--ui-number, #F0A878)" },
  { tag: tags.operator, color: "var(--ui-text, #CFCFCF)" },
  { tag: tags.propertyName, color: "var(--ui-number, #F78C6C)" },
  { tag: tags.string, color: "var(--ui-string, #C3E88D)" }
];

export const gmGlslHighlightStyle = HighlightStyle.define(gmGlslStyles);
export const gmGlslHighlightExtension = syntaxHighlighting(gmGlslHighlightStyle);
