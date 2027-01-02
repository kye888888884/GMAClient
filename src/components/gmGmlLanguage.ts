import { StreamLanguage } from "@codemirror/language";
import type { StreamParser, StringStream } from "@codemirror/language";
import { HighlightStyle, syntaxHighlighting, type TagStyle } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import type { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import type { EditorView } from "@codemirror/view";
import type { EditorState, Text } from "@codemirror/state";
import type { Diagnostic } from "@codemirror/lint";
import {
  constantSet,
  functionMap,
  variableMap
} from "../utils/gmlSpecStore";
import {
  functionMap as projectFunctionMap,
  memberMap as projectMemberMap,
  objects as projectObjectMap,
  builtinInstanceMembers as builtinProjectInstanceMap,
  builtinStructMembers as builtinProjectStructMap,
  macroMap,
  enumMap,
  assetMap,
  type ProjectMemberSymbol,
  type ProjectFunctionParam
} from "../utils/gmlProjectSymbolsStore";

type GmGmlState = {
  inBlockComment: boolean;
  inString: "'" | "\"" | null;
};



const gmBuiltinTag = tags.special(tags.variableName);
const gmFuncTag = tags.function(tags.variableName);

const keywords = new Set([
  "function", "constructor", "var", "globalvar", "static", "if", "else", "switch", "case", "default",
  "for", "while", "do", "until", "repeat", "with", "break", "continue", "return", "exit",
  "try", "catch", "finally", "throw", "new", "delete", "enum",
  "and", "or", "xor", "not", "div", "mod"
]);

const constants = new Set([
  "true", "false", "noone", "all", "other", "self", "global", "undefined", "pointer_null", "pi"
]);

const builtinVariables = new Set([
  "x", "y", "xprevious", "yprevious", "xstart", "ystart", "hspeed", "vspeed", "speed", "direction",
  "gravity", "friction", "image_index", "image_speed", "image_xscale", "image_yscale", "image_angle",
  "image_alpha", "image_blend", "image_number", "sprite_index", "mask_index", "depth", "visible",
  "solid", "persistent", "id", "object_index", "alarm", "room", "room_width", "room_height",
  "room_speed", "fps", "fps_real", "delta_time", "current_time", "mouse_x", "mouse_y",
  "argument", "argument_count"
]);

const builtinFunctionNames = new Set([
  "show_debug_message", "real", "int64", "bool", "typeof", "abs", "sign", "round", "floor", "ceil",
  "frac", "min", "max", "clamp", "lerp", "sin", "cos", "tan", "dsin", "dcos", "point_distance",
  "point_direction", "lengthdir_x", "lengthdir_y", "random", "random_range", "irandom",
  "irandom_range", "choose", "json_parse", "json_stringify", "asset_get_index"
]);

function isBuiltinFunction(word: string) {
  if (builtinFunctionNames.has(word)) return true;
  if (functionMap.has(word)) return true;
  if (projectFunctionMap.has(word)) return true;
  return /^(?:instance_|place_|position_|collision_|draw_|sprite_|shader_|surface_|audio_|keyboard_|mouse_|gamepad_|room_|layer_|ds_|array_|struct_|variable_|string_|is_|file_|buffer_|camera_|view_)/.test(word);
}

function isBuiltinConstant(word: string) {
  if (constantSet.has(word)) return true;
  if (assetMap.has(word)) return true;
  return /^c_[A-Za-z0-9_]+$/.test(word) ||
    /^vk_[A-Za-z0-9_]+$/.test(word) ||
    /^mb_[A-Za-z0-9_]+$/.test(word) ||
    /^fa_[A-Za-z0-9_]+$/.test(word);
}

const parser: StreamParser<GmGmlState> = {
  name: "GameMaker Language",
  startState: () => ({ inBlockComment: false, inString: null }),
  copyState: (state) => ({ inBlockComment: state.inBlockComment, inString: state.inString }),
  tokenTable: {
    comment: tags.comment,
    jsdoc: tags.docComment,
    jsdocTag: tags.docComment,
    meta: tags.meta,
    keyword: tags.keyword,
    gmBuiltin: gmBuiltinTag,
    gmFunc: gmFuncTag,
    number: tags.number,
    operator: tags.operator,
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

    if (state.inString) {
      const quote = state.inString;
      while (!stream.eol()) {
        if (stream.peek() === "\\") {
          stream.next();
          if (!stream.eol()) stream.next();
        } else if (stream.next() === quote) {
          state.inString = null;
        }
      }
      return "string";
    }

    if (stream.eatSpace()) return null;

    if (stream.match("///")) {
      const rest = stream.pos < stream.string.length ? stream.string.slice(stream.pos) : "";
      stream.skipToEnd();
      if (/(^|\s)@(description|param|return)\b/i.test(rest)) return "jsdocTag";
      return "jsdoc";
    }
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

    if (stream.match(/^(?:\#(?:macro|region|endregion)\b)/i) ||
        stream.match(/^\#(?:macro|region|endregion)\b/i)) {
      return "meta";
    }

    if (stream.match(/^(?:0x[0-9A-Fa-f]+|\$[0-9A-Fa-f]+|#[0-9A-Fa-f]{6}\b|\d*\.\d+(?:[eE][+-]?\d+)?|\d+[eE][+-]?\d+|\d+\b)/)) {
      return "number";
    }

    if (stream.match(/^(?:\?\?=|<<=|>>=|\*\*=|\/\/=|&&|\|\||\?\?|==|!=|<=|>=|<>|<<|>>|\+\+|--|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|:=|[+\-*\/%=<>!&|^~])/)) {
      return "operator";
    }

    if (stream.match(/^@"/) || stream.match(/^@'/) || stream.match(/^\$"/) || stream.match(/^\$'/)) {
      const prefix = stream.current();
      const quote = prefix.endsWith("'") ? "'" : "\"";
      state.inString = quote;
      while (!stream.eol()) {
        if (stream.peek() === "\\") {
          stream.next();
          if (!stream.eol()) stream.next();
        } else if (stream.next() === quote) {
          state.inString = null;
          break;
        }
      }
      return "string";
    }

    if (stream.peek() === "\"" || stream.peek() === "'") {
      const quote = stream.next();
      state.inString = quote as "'" | "\"";
      while (!stream.eol()) {
        if (stream.peek() === "\\") {
          stream.next();
          if (!stream.eol()) stream.next();
        } else if (stream.next() === quote) {
          state.inString = null;
          break;
        }
      }
      return "string";
    }

    if (stream.match(/^[A-Za-z_][A-Za-z0-9_]*/)) {
      const word = stream.current();
      if (keywords.has(word)) return "keyword";
      if (constants.has(word) || isBuiltinConstant(word)) return "gmBuiltin";
      if (builtinVariables.has(word) || variableMap.has(word)) return "gmBuiltin";
      if (isBuiltinFunction(word)) return "gmFunc";
      return null;
    }

    stream.next();
    return null;
  }
};

export const gmGmlLanguage = StreamLanguage.define(parser);

const gmGmlStyles: readonly TagStyle[] = [
  { tag: tags.comment, color: "var(--ui-muted, #777F8A)", fontStyle: "italic" },
  { tag: tags.docComment, color: "var(--ui-muted, #95A9C8)", fontStyle: "italic" },
  { tag: tags.meta, color: "var(--ui-meta, #C586C0)" },
  { tag: tags.keyword, color: "var(--ui-keyword, #82AAFF)" },
  { tag: gmFuncTag, color: "var(--ui-warning, #DCDCAA)" },
  { tag: gmBuiltinTag, color: "var(--ui-accent, #4EC9B0)" },
  { tag: tags.number, color: "var(--ui-number, #F0A878)" },
  { tag: tags.operator, color: "var(--ui-text, #CFCFCF)" },
  { tag: tags.string, color: "var(--ui-string, #C3E88D)" }
];

export const gmGmlHighlightStyle = HighlightStyle.define(gmGmlStyles);
export const gmGmlHighlightExtension = syntaxHighlighting(gmGmlHighlightStyle);

export type GmlResourceSymbol = {
  name: string;
  detail?: string;
};

export type GmlCompletionResources = {
  scripts?: GmlResourceSymbol[];
  sprites?: GmlResourceSymbol[];
  shaders?: GmlResourceSymbol[];
  assets?: Array<{ name: string; kind: string; detail: string; folder?: string }>;
  scriptName?: string;
  relativePath?: string;
};

export type GmlSignatureParameter = {
  name: string;
  optional: boolean;
  variadic: boolean;
};

export type GmlActiveFunctionCall = {
  name: string;
  openParen: number;
  activeParamIndex: number;
  parameters: GmlSignatureParameter[];
  returnType: string;
  description: string;
  variadic: boolean;
};

const gmlFunctionSignatures: Record<string, { detail: string; info: string }> = {
  show_debug_message: { detail: "(value) -> void", info: "디버그 콘솔에 값을 출력합니다." },
  instance_create_depth: { detail: "(x, y, depth, obj) -> id", info: "지정 위치에 인스턴스를 생성합니다." },
  instance_destroy: { detail: "(id, perform_event?) -> void", info: "인스턴스를 제거합니다." },
  instance_exists: { detail: "(obj) -> bool", info: "지정 오브젝트 또는 인스턴스의 존재 여부를 확인합니다." },
  place_meeting: { detail: "(x, y, obj) -> bool", info: "충돌 위치에 오브젝트가 있는지 확인합니다." },
  position_meeting: { detail: "(x, y, obj) -> bool", info: "특정 좌표의 충돌을 확인합니다." },
  collision_point: { detail: "(x, y, obj, prec, notme) -> id", info: "좌표에서 충돌하는 인스턴스를 찾습니다." },
  collision_circle: { detail: "(x, y, radius, obj, prec, notme) -> id", info: "원형 영역의 충돌을 확인합니다." },
  draw_sprite: { detail: "(sprite, subimg, x, y) -> void", info: "스프라이트를 화면에 그립니다." },
  draw_text: { detail: "(x, y, string) -> void", info: "텍스트를 화면에 그립니다." },
  sprite_get_width: { detail: "(sprite) -> real", info: "스프라이트의 가로 크기를 반환합니다." },
  sprite_get_height: { detail: "(sprite) -> real", info: "스프라이트의 세로 크기를 반환합니다." },
  shader_set: { detail: "(shader) -> void", info: "현재 셰이더를 활성화합니다." },
  surface_create: { detail: "(width, height) -> id", info: "표면을 생성합니다." },
  audio_play_sound: { detail: "(sound, priority, loop) -> id", info: "사운드를 재생합니다." },
  keyboard_check: { detail: "(key) -> bool", info: "키가 눌려 있는지 확인합니다." },
  mouse_check_button: { detail: "(button) -> bool", info: "마우스 버튼이 눌려 있는지 확인합니다." },
  room_goto: { detail: "(room) -> void", info: "다른 룸으로 이동합니다." },
  ds_list_create: { detail: "() -> id", info: "DS 리스트를 생성합니다." },
  array_length: { detail: "(array) -> real", info: "배열의 길이를 반환합니다." },
  struct_exists: { detail: "(struct, name) -> bool", info: "구조체 멤버 존재 여부를 확인합니다." },
  variable_instance_exists: { detail: "(instance, name) -> bool", info: "인스턴스 변수 존재 여부를 확인합니다." },
  string: { detail: "(value) -> string", info: "값을 문자열로 변환합니다." },
  string_length: { detail: "(string) -> real", info: "문자열의 길이를 반환합니다." },
  real: { detail: "(value) -> real", info: "값을 실수로 변환합니다." },
  int64: { detail: "(value) -> int64", info: "값을 64비트 정수로 변환합니다." },
  bool: { detail: "(value) -> bool", info: "값을 불리언으로 변환합니다." },
  typeof: { detail: "(value) -> string", info: "값의 자료형 이름을 반환합니다." },
  abs: { detail: "(value) -> real", info: "절대값을 반환합니다." },
  sign: { detail: "(value) -> real", info: "값의 부호를 반환합니다." },
  round: { detail: "(value) -> real", info: "가장 가까운 정수로 반올림합니다." },
  floor: { detail: "(value) -> real", info: "내림합니다." },
  ceil: { detail: "(value) -> real", info: "올림합니다." },
  frac: { detail: "(value) -> real", info: "소수 부분을 반환합니다." },
  min: { detail: "(...) -> real", info: "최솟값을 반환합니다." },
  max: { detail: "(...) -> real", info: "최댓값을 반환합니다." },
  clamp: { detail: "(value, min, max) -> real", info: "값을 범위 안으로 제한합니다." },
  lerp: { detail: "(a, b, amount) -> real", info: "두 값 사이를 보간합니다." },
  sin: { detail: "(radians) -> real", info: "사인 값을 반환합니다." },
  cos: { detail: "(radians) -> real", info: "코사인 값을 반환합니다." },
  tan: { detail: "(radians) -> real", info: "탄젠트 값을 반환합니다." },
  dsin: { detail: "(degrees) -> real", info: "도 단위 사인 값을 반환합니다." },
  dcos: { detail: "(degrees) -> real", info: "도 단위 코사인 값을 반환합니다." },
  point_distance: { detail: "(x1, y1, x2, y2) -> real", info: "두 점 사이의 거리를 반환합니다." },
  point_direction: { detail: "(x1, y1, x2, y2) -> real", info: "두 점 사이의 방향을 반환합니다." },
  lengthdir_x: { detail: "(length, direction) -> real", info: "방향 벡터의 x 성분을 반환합니다." },
  lengthdir_y: { detail: "(length, direction) -> real", info: "방향 벡터의 y 성분을 반환합니다." },
  random: { detail: "(range) -> real", info: "0 이상 범위 미만의 실수를 반환합니다." },
  random_range: { detail: "(low, high) -> real", info: "범위 사이의 실수를 반환합니다." },
  irandom: { detail: "(range) -> real", info: "범위 안의 정수를 반환합니다." },
  irandom_range: { detail: "(low, high) -> real", info: "범위 사이의 정수를 반환합니다." },
  choose: { detail: "(...) -> value", info: "인자 중 하나를 무작위로 선택합니다." },
  json_parse: { detail: "(json) -> struct/array", info: "JSON 문자열을 구조체 또는 배열로 변환합니다." },
  json_stringify: { detail: "(value) -> string", info: "값을 JSON 문자열로 변환합니다." },
  asset_get_index: { detail: "(name) -> asset", info: "이름으로 애셋 인덱스를 찾습니다." }
};

function applyFunctionCompletion(view: EditorView, completion: Completion, from: number, to: number) {
  const label = completion.label;
  view.dispatch({
    changes: { from, to, insert: `${label}()` },
    selection: { anchor: from + label.length + 1 },
    annotations: []
  });
}

function maskCommentsAndStrings(source: string) {
  const chars = source.split("");
  let blockComment = false;
  let quote: "'" | "\"" | null = null;
  for (let index = 0; index < chars.length; index++) {
    if (blockComment) {
      if (chars[index] === "*" && chars[index + 1] === "/") {
        chars[index] = " ";
        chars[index + 1] = " ";
        blockComment = false;
        index++;
      } else if (chars[index] !== "\n") chars[index] = " ";
      continue;
    }
    if (quote) {
      if (chars[index] === "\\" && index + 1 < chars.length) {
        if (chars[index] !== "\n") chars[index] = " ";
        if (chars[index + 1] !== "\n") chars[index + 1] = " ";
        index++;
      } else if (chars[index] === quote) {
        chars[index] = " ";
        quote = null;
      } else if (chars[index] !== "\n") chars[index] = " ";
      continue;
    }
    if (chars[index] === "/" && chars[index + 1] === "*") {
      chars[index] = " ";
      chars[index + 1] = " ";
      blockComment = true;
      index++;
    } else if (chars[index] === "/" && chars[index + 1] === "/") {
      while (index < chars.length && chars[index] !== "\n") chars[index++] = " ";
      index--;
    } else if (chars[index] === "\"" || chars[index] === "'") {
      quote = chars[index] as "'" | "\"";
      chars[index] = " ";
    } else if (chars[index] === "@" && (chars[index + 1] === "\"" || chars[index + 1] === "'")) {
      chars[index] = " ";
      quote = chars[index + 1] as "'" | "\"";
      chars[index + 1] = " ";
      index++;
    } else if (chars[index] === "$" && (chars[index + 1] === "\"" || chars[index + 1] === "'")) {
      chars[index] = " ";
      quote = chars[index + 1] as "'" | "\"";
      chars[index + 1] = " ";
      index++;
    }
  }
  return chars.join("");
}

function parseSignatureParameters(rawSignature: string): GmlSignatureParameter[] {
  const trimmed = rawSignature.trim();
  if (!trimmed || trimmed === "()") return [];
  const inner = trimmed.startsWith("(") && trimmed.endsWith(")")
    ? trimmed.slice(1, -1).trim()
    : trimmed;
  if (!inner) return [];

  return splitTopLevelParameters(inner).map((rawParameter) => {
    let name = rawParameter.trim();
    const variadic = name.includes("...");
    if (name.startsWith("[") && name.endsWith("]")) {
      name = name.slice(1, -1).trim();
    }
    if (/^var\s+/i.test(name)) {
      name = name.replace(/^var\s+/i, "").trim();
    }
    const optional = /^\[/.test(rawParameter.trim())
      || rawParameter.includes("=")
      || /\boptional\b/i.test(rawParameter);
    const equalsIndex = name.indexOf("=");
    if (equalsIndex >= 0) name = name.slice(0, equalsIndex).trim();
    return { name: name || "...", optional, variadic };
  });
}

function findUserFunctionParameters(source: string, name: string): GmlSignatureParameter[] | null {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const declaration = source.match(new RegExp(`\\bfunction\\s+${escapedName}\\s*\\(([^)]*)\\)`, "g"));
  if (declaration?.length) {
    const paramsMatch = declaration[0].match(/\(([^)]*)\)/);
    return paramsMatch ? parseSignatureParameters(`(${paramsMatch[1]})`) : [];
  }

  const staticDeclaration = source.match(
    new RegExp(`\\bstatic\\s+${escapedName}\\s*=\\s*function\\s*(?:\\([^)]*\\))?`, "g")
  );
  if (staticDeclaration?.length) {
    const paramsMatch = staticDeclaration[0].match(/\(([^)]*)\)/);
    return paramsMatch ? parseSignatureParameters(`(${paramsMatch[1]})`) : [];
  }
  return null;
}

function escapeRegexText(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function splitTopLevelCallArguments(raw: string): string[] {
  const args: string[] = [];
  let start = 0;
  const stack: string[] = [];
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index];
    if (char === "(" || char === "[" || char === "{") stack.push(char);
    else if (char === ")" || char === "]" || char === "}") stack.pop();
    else if (char === "," && stack.length === 0) {
      args.push(raw.slice(start, index).trim());
      start = index + 1;
    }
  }
  args.push(raw.slice(start).trim());
  return args;
}

function inferLocalMembers(source: string, targetName: string, pos = source.length): ProjectMemberSymbol[] {
  const prefix = source.slice(0, Math.max(0, pos));
  const escaped = escapeRegexText(targetName);

  if (targetName === "global") return projectMemberMap.get("global") || [];
  if (projectObjectMap.has(targetName)) return projectObjectMap.get(targetName) || [];
  if (projectMemberMap.has(targetName)) return projectMemberMap.get(targetName) || [];
  if (builtinProjectStructMap.has(targetName)) return builtinProjectStructMap.get(targetName) || [];
  if (builtinProjectStructMap.has(`Struct.${targetName}`)) return builtinProjectStructMap.get(`Struct.${targetName}`) || [];

  let lastMatch: RegExpMatchArray | null = null;
  const assignmentRegex = new RegExp(`(?:\\bvar\\s+)?${escaped}\\s*=\\s*`, "g");
  for (const match of prefix.matchAll(assignmentRegex)) lastMatch = match;
  if (lastMatch) {
    const rest = prefix.slice((lastMatch.index || 0) + lastMatch[0].length).trimStart();

    const newMatch = rest.match(/^new\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
    if (newMatch?.[1]) return projectMemberMap.get(newMatch[1]) || [];

    const literalMatch = rest.match(/^(\{[\s\S]*?\})/);
    if (literalMatch?.[1]) {
      const literalMembers: ProjectMemberSymbol[] = [];
      const body = literalMatch[1].slice(1, -1);
      for (const match of body.matchAll(/(?:^|[,{]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(function\s*\(([^)]*)\)|[^,}]+)/g)) {
        const name = match[1];
        if (!name) continue;
        if (typeof match[2] === "string") {
          const params = parseSignatureParameters(`(${match[2]})`);
          literalMembers.push({
            name,
            kind: "method",
            params: params.map((param) => ({ name: param.name, optional: param.optional })),
            signature: `(${params.map((param) => param.optional ? `[${param.name}]` : param.name).join(", ")})`,
            isMethod: true
          });
        } else {
          literalMembers.push({ name, kind: "property" });
        }
      }
      if (literalMembers.length) return literalMembers;
    }

    const callMatch = rest.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]*?)\)/);
    if (callMatch?.[1]) {
      const callName = callMatch[1];
      const args = splitTopLevelCallArguments(callMatch[2]);

      const objectCreationFunctions = new Set([
        "instance_create_depth",
        "instance_create_layer"
      ]);
      if (objectCreationFunctions.has(callName) && args[3]) {
        const objectName = args[3].trim();
        return combineInstanceMembers(projectObjectMap.get(objectName) || [], builtinProjectInstanceMap);
      }

      const objectLookupFunctions = new Set([
        "instance_nearest",
        "instance_furthest",
        "instance_place",
        "instance_position",
        "instance_find",
        "collision_point"
      ]);
      if (objectLookupFunctions.has(callName)) {
        const objectIndex = callName === "instance_find" ? 0 : callName === "collision_point" ? 2 : 2;
        const objectName = (args[objectIndex] || "").trim();
        return combineInstanceMembers(projectObjectMap.get(objectName) || [], builtinProjectInstanceMap);
      }

      const projectFunction = projectFunctionMap.get(callName);
      if (projectFunction?.returnType) {
        return inferMembersForReturnType(projectFunction.returnType);
      }
      const builtinFunction = functionMap.get(callName);
      if (builtinFunction?.returnType) {
        return inferMembersForReturnType(builtinFunction.returnType);
      }
    }
  }

  const catchRegex = new RegExp(`catch\\s*\\(\\s*${escaped}\\s*\\)`, "m");
  if (catchRegex.test(prefix)) {
    return builtinProjectStructMap.get("Exception")
      || builtinProjectStructMap.get("Struct.Exception")
      || [];
  }

  return [];
}

function isContainerMemberType(member: ProjectMemberSymbol): boolean {
  const typeText = `${member.type || ""} ${member.detail || ""}`.trim();
  if (!typeText) return false;
  return /(?:^|\s)(?:Struct(?:\.|[A-Za-z0-9_]|$)|Id\.Instance(?:\.|[A-Za-z0-9_]|$)|Enum(?:\.|[A-Za-z0-9_]|$)|ObjectType|InstanceType|Constructor|Global)\b/i.test(typeText);
}

function isPrimitiveMemberType(member: ProjectMemberSymbol): boolean {
  const typeText = `${member.type || ""} ${member.detail || ""}`.trim();
  if (!typeText) return true;
  if (isContainerMemberType(member)) return false;
  return /(?:^|\s|\|)(Real|String|Bool|Boolean|Undefined|Pointer|Any|Unknown|Never|Mixed|Array|Asset(?:\.|[A-Za-z0-9_]|$)|Id\.(?!Instance)[A-Za-z0-9_]+)/i.test(typeText);
}

function primitiveMemberBlocksChain(source: string, chain: string, pos: number): boolean {
  const segments = chain.split(".");
  if (segments.length < 2) return false;
  const rootMatch = segments[0].match(/^([A-Za-z_][A-Za-z0-9_]*)/);
  if (!rootMatch) return false;
  const members = inferLocalMembers(source, rootMatch[1], pos);
  if (members.length === 0) return false;

  for (let index = 1; index < segments.length; index++) {
    const segment = segments[index].replace(/\([^)]*\).*$/, "");
    if (!segment) continue;
    const member = members.find((candidate) => candidate.name === segment);
    if (member && index === segments.length - 1) {
      return isPrimitiveMemberType(member);
    }
  }
  return false;
}

function isDotMemberContext(source: string, pos: number): boolean {
  const prefix = source.slice(Math.max(0, pos - 512), Math.max(0, pos));
  if (/\b\d+\.$/.test(prefix)) return false;
  const lastDot = prefix.lastIndexOf(".");
  if (lastDot < 0) return false;
  const partial = prefix.slice(lastDot + 1);
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(partial) && partial !== "") return false;
  const beforeDot = prefix.slice(0, lastDot).trimEnd();
  return /[A-Za-z0-9_)\]]$/.test(beforeDot);
}

function combineInstanceMembers(objectMembers: ProjectMemberSymbol[], builtinMembers: Map<string, ProjectMemberSymbol>) {
  const merged = new Map<string, ProjectMemberSymbol>();
  for (const member of objectMembers) {
    merged.set(member.name, { ...member, origin: member.origin || "object" });
  }
  for (const member of builtinMembers.values()) {
    if (!merged.has(member.name)) merged.set(member.name, { ...member, origin: "builtin" });
  }
  return [...merged.values()];
}

function inferMembersForReturnType(returnType: string): ProjectMemberSymbol[] {
  const normalized = returnType.replace(/\s+/g, "");
  const structMatch = normalized.match(/^Struct(?:\.([A-Za-z_][A-Za-z0-9_]*))?/);
  if (structMatch?.[1]) {
    return projectMemberMap.get(structMatch[1])
      || builtinProjectStructMap.get(structMatch[1])
      || builtinProjectStructMap.get(`Struct.${structMatch[1]}`)
      || [];
  }
  const instanceMatch = normalized.match(/^Id\.Instance(?:\.([A-Za-z_][A-Za-z0-9_]*))?/);
  if (instanceMatch?.[1]) {
    return combineInstanceMembers(projectObjectMap.get(instanceMatch[1]) || [], builtinProjectInstanceMap);
  }
  return builtinProjectStructMap.get(normalized)
    || builtinProjectStructMap.get(normalized.replace(/^Struct\./, ""))
    || [];
}

function projectMemberFor(source: string, targetName: string, memberName: string): ProjectMemberSymbol | null {
  const members = inferLocalMembers(source, targetName);
  return members.find((member) => member.name === memberName) || null;
}

// CodeMirror Text is immutable. Share one masked version across cursor moves
// and completion queries, without retaining previous documents.
const maskedDocuments = new WeakMap<Text, string>();
function maskedDocument(doc: Text, source: string) {
  let masked = maskedDocuments.get(doc);
  if (masked === undefined) {
    masked = maskCommentsAndStrings(source);
    maskedDocuments.set(doc, masked);
  }
  return masked;
}

export function getActiveFunctionCall(doc: Text, pos: number): GmlActiveFunctionCall | null {
  const safePos = Math.max(0, Math.min(doc.length, pos));
  if (!safePos) return null;
  const source = doc.toString();
  const masked = maskedDocument(doc, source);

  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let openParen = -1;

  for (let index = safePos - 1; index >= 0; index--) {
    const char = masked[index];
    if (char === ")") parenDepth++;
    else if (char === "]") bracketDepth++;
    else if (char === "}") braceDepth++;
    else if (char === "(") {
      if (parenDepth > 0) parenDepth--;
      else if (bracketDepth === 0 && braceDepth === 0) {
        openParen = index;
        break;
      }
    } else if (char === "[") {
      if (bracketDepth > 0) bracketDepth--;
    } else if (char === "{") {
      if (braceDepth > 0) braceDepth--;
    }
  }

  if (openParen < 0) return null;

  let identifierStart = openParen - 1;
  while (identifierStart >= 0 && /\s/.test(masked[identifierStart])) identifierStart--;
  let identifierEnd = identifierStart + 1;
  while (identifierStart >= 0 && /[A-Za-z0-9_]/.test(masked[identifierStart])) identifierStart--;
  const name = masked.slice(identifierStart + 1, identifierEnd);
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return null;
  if (["if", "while", "for", "switch", "with", "repeat", "until", "catch", "function"].includes(name)) {
    return null;
  }

  let activeParamIndex = 0;
  let nestedParen = 0;
  let nestedBracket = 0;
  let nestedBrace = 0;
  for (let index = openParen + 1; index < safePos; index++) {
    const char = masked[index];
    if (char === "(") nestedParen++;
    else if (char === ")") nestedParen = Math.max(0, nestedParen - 1);
    else if (char === "[") nestedBracket++;
    else if (char === "]") nestedBracket = Math.max(0, nestedBracket - 1);
    else if (char === "{") nestedBrace++;
    else if (char === "}") nestedBrace = Math.max(0, nestedBrace - 1);
    else if (
      char === ","
      && nestedParen === 0
      && nestedBracket === 0
      && nestedBrace === 0
    ) {
      activeParamIndex++;
    }
  }

  const dotPrefix = masked.slice(Math.max(0, openParen - 128), openParen).match(/([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)\s*$/);
  if (dotPrefix) {
    const targetName = dotPrefix[1];
    const memberName = dotPrefix[2];
    const member = projectMemberFor(source, targetName, memberName);
    if (member) {
      const params = (member.params || []).map((param) => ({
        name: param.name,
        optional: param.optional,
        variadic: param.name === "..."
      }));
      if (params.length === 0 && member.signature) {
        params.push(...parseSignatureParameters(member.signature));
      }
      const variadic = params.some((parameter) => parameter.variadic);
      return {
        name: memberName,
        openParen,
        activeParamIndex,
        parameters: params,
        returnType: member.type || "unknown",
        description: member.description || member.detail || "",
        variadic
      };
    }
  }

  const userParameters = findUserFunctionParameters(source, name);
  if (userParameters) {
    const variadic = userParameters.some((parameter) => parameter.variadic);
    return {
      name,
      openParen,
      activeParamIndex,
      parameters: userParameters,
      returnType: "unknown",
      description: "",
      variadic
    };
  }

  const projectFunction = projectFunctionMap.get(name);
  if (projectFunction) {
    const parameters = projectFunction.params.map((param) => ({
      name: param.name,
      optional: param.optional,
      variadic: param.name === "..."
    }));
    const variadic = parameters.some((parameter) => parameter.variadic);
    return {
      name,
      openParen,
      activeParamIndex,
      parameters,
      returnType: projectFunction.returnType || (projectFunction.isConstructor ? `Struct.${name}` : ""),
      description: projectFunction.description || "",
      variadic
    };
  }

  const builtin = functionMap.get(name);
  if (!builtin) return null;
  const parameters = parseSignatureParameters(builtin.signature);
  const variadic = builtin.variadic || parameters.some((parameter) => parameter.variadic);
  return {
    name,
    openParen,
    activeParamIndex,
    parameters,
    returnType: builtin.returnType || "",
    description: builtin.description || "",
    variadic
  };
}

function rangeForMatch(state: EditorState, lineNumber: number, match: RegExpMatchArray) {
  const line = state.doc.line(Math.min(state.doc.lines, Math.max(1, lineNumber)));
  const from = line.from + (match.index ?? 0);
  const length = match[0]?.length || 1;
  return { from, to: Math.min(line.to, from + length) };
}

type GmlUserFunctionSpec = {
  name: string;
  minArgs: number;
  maxArgs: number | null;
  variadic: boolean;
  signature: string;
};

function findMatchingDelimiter(source: string, openIndex: number, openChar: string, closeChar: string) {
  const pairs: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  const stack: string[] = [openChar];
  for (let index = openIndex + 1; index < source.length; index++) {
    const char = source[index];
    if (char === "(" || char === "[" || char === "{") {
      stack.push(char);
    } else if (char === ")" || char === "]" || char === "}") {
      const expected = pairs[stack.at(-1) || ""];
      if (char !== expected) return null;
      stack.pop();
      if (!stack.length) return index;
    }
  }
  return null;
}

function countTopLevelArguments(source: string, openIndex: number, closeIndex: number) {
  const content = source.slice(openIndex + 1, closeIndex);
  if (!content.trim()) return 0;
  let count = 1;
  const stack: string[] = [];
  const pairs: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
  for (let index = 0; index < content.length; index++) {
    const char = content[index];
    if (char === "(" || char === "[" || char === "{") stack.push(char);
    else if (char === ")" || char === "]" || char === "}") {
      if (stack.at(-1) === pairs[char]) stack.pop();
    } else if (char === "," && stack.length === 0) {
      count++;
    }
  }
  return count;
}

function splitTopLevelParameters(raw: string) {
  if (!raw.trim()) return [];
  const parameters: string[] = [];
  let start = 0;
  const stack: string[] = [];
  const pairs: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index];
    if (char === "(" || char === "[" || char === "{") stack.push(char);
    else if (char === ")" || char === "]" || char === "}") {
      if (stack.at(-1) === pairs[char]) stack.pop();
    } else if (char === "," && stack.length === 0) {
      parameters.push(raw.slice(start, index).trim());
      start = index + 1;
    }
  }
  parameters.push(raw.slice(start).trim());
  return parameters.filter(Boolean);
}

function findUserFunctionSpecs(clean: string) {
  const specs = new Map<string, GmlUserFunctionSpec>();
  for (const match of clean.matchAll(/\bfunction\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*\{/g)) {
    const name = match[1];
    const rawParameters = match[2];
    const parameters = splitTopLevelParameters(rawParameters);
    const variadic = parameters.some((parameter) => parameter.includes("..."));
    const minArgs = parameters.filter((parameter) =>
      !parameter.includes("...") && !parameter.includes("=")
    ).length;
    const maxArgs = variadic ? null : parameters.length;
    const openBrace = clean.indexOf("{", match.index + match[0].length - 1);
    const closeBrace = openBrace >= 0 ? findMatchingDelimiter(clean, openBrace, "{", "}") : null;
    const body = closeBrace !== null ? clean.slice(openBrace + 1, closeBrace) : "";
    const usesArgumentArray = /\b(?:argument_count|argument)\b/.test(body);
    const signatureParams = parameters.map((parameter) => {
      if (parameter.includes("...")) return "...";
      const equalsIndex = parameter.indexOf("=");
      return equalsIndex >= 0
        ? `[${parameter.slice(0, equalsIndex).trim()}]`
        : parameter.trim();
    });
    specs.set(name, {
      name,
      minArgs,
      maxArgs: usesArgumentArray || variadic ? null : maxArgs,
      variadic: usesArgumentArray || variadic,
      signature: `(${signatureParams.join(", ")})`
    });
  }
  return specs;
}

function addArgumentCountDiagnostics(source: string, clean: string, diagnostics: Diagnostic[]) {
  const userFunctions = findUserFunctionSpecs(clean);
  const controlKeywords = new Set(["if", "while", "for", "switch", "with", "repeat", "until", "catch"]);
  for (const match of clean.matchAll(/[A-Za-z_][A-Za-z0-9_]*\s*\(/g)) {
    const identifierMatch = match[0].match(/^([A-Za-z_][A-Za-z0-9_]*)/);
    if (!identifierMatch) continue;
    const name = identifierMatch[1];
    const matchIndex = match.index ?? 0;
    const openIndex = matchIndex + match[0].length - 1;
    const before = openIndex > 0 ? clean.slice(0, openIndex) : "";
    const previousChar = openIndex > 0 ? clean[openIndex - 1] : "";
    if (previousChar === ".") continue;
    if (controlKeywords.has(name)) continue;
    const identifierPrefix = clean.slice(Math.max(0, matchIndex - 32), matchIndex);
    if (/\bfunction\s*$/.test(identifierPrefix)) continue;
    const openPrefix = clean.slice(Math.max(0, openIndex - 32), openIndex);
    if (/\bfunction\s*$/.test(openPrefix)) continue;
    if (/^\s*function\s+$/.test(before.slice(Math.max(0, before.lastIndexOf("\n")), openIndex))) continue;
    if (/\bfunction\s+[A-Za-z_][A-Za-z0-9_]*\s*$/.test(before.slice(Math.max(0, before.length - 80)))) continue;

    const closeIndex = findMatchingDelimiter(clean, openIndex, "(", ")");
    if (closeIndex === null) continue;
    const argCount = countTopLevelArguments(clean, openIndex, closeIndex);

    const spec = userFunctions.get(name) ?? functionMap.get(name);
    if (!spec) continue;
    const signature = spec.signature || "(...)";
    if (argCount < spec.minArgs) {
      diagnostics.push({
        from: openIndex,
        to: Math.min(source.length, closeIndex + 1),
        severity: "warning",
        source: "GML argument count",
        message: `${name}()은(는) 최소 ${spec.minArgs}개의 인수가 필요합니다. (현재 ${argCount}개) · ${name}${signature}`
      });
    }
    if (!spec.variadic && spec.maxArgs !== null && argCount > spec.maxArgs) {
      diagnostics.push({
        from: openIndex,
        to: Math.min(source.length, closeIndex + 1),
        severity: "warning",
        source: "GML argument count",
        message: `${name}()은(는) 최대 ${spec.maxArgs}개의 인수만 받습니다. (현재 ${argCount}개) · ${name}${signature}`
      });
    }
  }
}

export function buildGmlDiagnostics(view: EditorView): Diagnostic[] {
  const state = view.state;
  const source = state.doc.toString();
  const clean = maskCommentsAndStrings(source);
  const diagnostics: Diagnostic[] = [];
  const stack: Array<{ char: string; index: number }> = [];
  const pairs: Record<string, string> = { ")": "(", "}": "{", "]": "[" };

  for (let index = 0; index < clean.length; index++) {
    const char = clean[index];
    if (char === "(" || char === "{" || char === "[") stack.push({ char, index });
    else if (char === ")" || char === "}" || char === "]") {
      const open = stack.at(-1);
      if (!open || open.char !== pairs[char]) {
        const line = state.doc.lineAt(index);
        diagnostics.push({
          from: index,
          to: Math.min(state.doc.length, index + 1),
          severity: "error",
          source: "GML",
          message: `짝이 맞지 않는 닫는 괄호 '${char}'입니다.`
        });
      } else stack.pop();
    }
  }
  for (const open of stack) {
    const line = state.doc.lineAt(open.index);
    diagnostics.push({
      from: open.index,
      to: Math.min(state.doc.length, open.index + 1),
      severity: "error",
      source: "GML",
      message: `닫히지 않은 괄호 '${open.char}'입니다.`
    });
  }

  let blockComment = false;
  let quote: "'" | "\"" | null = null;
  for (let index = 0; index < source.length; index++) {
    if (blockComment) {
      if (source[index] === "*" && source[index + 1] === "/") {
        blockComment = false;
        index++;
      }
      continue;
    }
    if (quote) {
      if (source[index] === "\\") index++;
      else if (source[index] === quote) quote = null;
      continue;
    }
    if (source[index] === "/" && source[index + 1] === "*") {
      blockComment = true;
      index++;
    } else if (source[index] === "/" && source[index + 1] === "/") {
      while (index < source.length && source[index] !== "\n") index++;
    } else if (source[index] === "\"" || source[index] === "'") {
      quote = source[index] as "'" | "\"";
    } else if (source[index] === "@" && (source[index + 1] === "\"" || source[index + 1] === "'")) {
      quote = source[index + 1] as "'" | "\"";
      index++;
    } else if (source[index] === "$" && (source[index + 1] === "\"" || source[index + 1] === "'")) {
      quote = source[index + 1] as "'" | "\"";
      index++;
    }
  }
  if (quote) {
    const line = state.doc.lineAt(source.lastIndexOf("\n") >= 0 ? source.length - 1 : 0);
    diagnostics.push({
      from: line.from,
      to: line.to,
      severity: "error",
      source: "GML",
      message: "닫히지 않은 문자열 리터럴입니다."
    });
  }
  if (blockComment) {
    const start = source.lastIndexOf("/*");
    const line = state.doc.lineAt(start >= 0 ? start : 0);
    diagnostics.push({
      from: line.from,
      to: line.to,
      severity: "error",
      source: "GML",
      message: "닫히지 않은 블록 주석(/* */)입니다."
    });
  }

  clean.split(/\r?\n/).forEach((lineText, lineIndex) => {
    const lineNumber = lineIndex + 1;
    const lineInfo = state.doc.line(lineNumber);
    const addRegex = (regex: RegExp, severity: "error" | "warning", message: string) => {
      for (const match of lineText.matchAll(regex)) {
        const range = rangeForMatch(state, lineNumber, match);
        diagnostics.push({ ...range, severity, source: "GML", message });
      }
    };
    addRegex(/\b(?:===|!==)\b/g, "error", "GML에서는 === 또는 !== 대신 == 또는 !=를 사용하세요.");
    addRegex(/=>/g, "error", "GML에서 화살표 함수 문법(=>)은 사용할 수 없습니다.");
    addRegex(/\b(?:let|const)\s+[A-Za-z_][A-Za-z0-9_]*/g, "error", "GML에서는 let 또는 const 대신 var를 사용하세요.");
    addRegex(/^\s*#macro(?:\s*(?:\/\/.*)?$)/g, "error", "#macro 뒤에 매크로 이름이 필요합니다.");
    addRegex(/\bnull\b/g, "warning", "GML에서는 null 대신 undefined 또는 noone을 사용하세요.");
    addRegex(/<>/g, "warning", "구식 비교 연산자입니다. GML에서는 <> 대신 !=를 사용하세요.");
  });

  addArgumentCountDiagnostics(source, clean, diagnostics);

  return diagnostics;
}

export function gmGmlCompletionSource(
  context: CompletionContext,
  resources: GmlCompletionResources = {}
): CompletionResult | Promise<CompletionResult | null> | null {
  const source = context.state.doc.toString();
  const dotContext = isDotMemberContext(source, context.pos);
  if (dotContext) {
    const dotMatch = context.matchBefore(/([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)?$/);
    if (dotMatch) {
      const identifier = dotMatch.text.match(/^([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)?$/);
      const dotMatchStart = context.pos - dotMatch.text.length;
      const dotMatchLineStart = source.lastIndexOf("\n", Math.max(0, dotMatchStart - 1)) + 1;
      const beforeDotMatch = source.slice(dotMatchLineStart, dotMatchStart);
      const isSimpleDotTarget = !beforeDotMatch.includes(".")
        && !beforeDotMatch.trimEnd().endsWith(")");
      if (identifier && isSimpleDotTarget) {
        const targetName = identifier[1];
        const partial = (identifier[2] || "").toLocaleLowerCase();
        const members = inferLocalMembers(source, targetName, context.pos);
        if (members.length === 0) return null;
        const dotFrom = context.pos - (identifier[2]?.length || 0);
        const options = members
          .filter((member) => !partial || member.name.toLocaleLowerCase().includes(partial))
          .sort((a, b) => {
            const originBoost = Number(b.origin !== "builtin") - Number(a.origin !== "builtin");
            const aStarts = a.name.toLocaleLowerCase().startsWith(partial);
            const bStarts = b.name.toLocaleLowerCase().startsWith(partial);
            return originBoost || Number(bStarts) - Number(aStarts) || a.name.localeCompare(b.name);
          })
          .slice(0, 100)
          .map((member) => ({
            label: member.name,
            detail: member.signature
              ? `${member.signature}${member.type ? ` -> ${member.type}` : ""}`
              : member.detail || (member.kind === "enumMember" ? "enum member" : "프로젝트 멤버"),
            info: member.description,
            type: member.kind === "method" || member.isMethod ? "method" : member.kind === "enumMember" ? "constant" : "property",
            section: targetName === "global" ? "Global 멤버" : `${targetName} 멤버`,
            apply: member.kind === "method" || member.isMethod
              ? (view: EditorView, completion: Completion, fromPos: number, toPos: number) => {
                  applyFunctionCompletion(view, completion, fromPos, toPos);
                }
              : undefined
          }));
        return {
          from: dotFrom,
          options,
          validFor: /^[A-Za-z_][A-Za-z0-9_]*/
        };
      }
    }

    const dotSuffixMatch = context.state.doc
      .sliceString(Math.max(0, context.pos - 512), context.pos)
      .match(/(?:^|[^\w])(?![}\]])([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*|\([^;\n]*\))*)\.([A-Za-z_][A-Za-z0-9_]*)?$/);
    if (!dotSuffixMatch) return null;

    const chain = dotSuffixMatch[1] || "";
    if (primitiveMemberBlocksChain(source, chain, context.pos)) return null;

    const partial = (dotSuffixMatch[2] || "").toLocaleLowerCase();
    const controller = new AbortController();
    context.addEventListener("abort", () => controller.abort(), { onDocChange: true });
    const from = context.pos - (dotSuffixMatch[2]?.length || 0);
    return fetch("/local/gml/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        scriptName: resources.scriptName,
        relativePath: resources.relativePath,
        code: source,
        offset: context.pos
      })
    }).then(async (response) => {
      if (controller.signal.aborted) return null;
      const data = await response.json();
      if (!data?.ok || !Array.isArray(data.items) || data.items.length === 0) return null;
      const options: Completion[] = data.items
        .filter((item: { name?: string }) => item.name && (!partial || item.name.toLocaleLowerCase().includes(partial)))
        .sort((a: { name: string }, b: { name: string }) => {
          const aStarts = a.name.toLocaleLowerCase().startsWith(partial);
          const bStarts = b.name.toLocaleLowerCase().startsWith(partial);
          return Number(bStarts) - Number(aStarts) || a.name.localeCompare(b.name);
        })
        .slice(0, 100)
        .map((item: { name: string; kind?: string; detail?: string; params?: ProjectFunctionParam[]; signature?: string }) => ({
          label: item.name,
          detail: item.signature
            ? `${item.signature}${item.detail ? ` · ${item.detail}` : ""}`
            : item.detail || "멤버",
          type: item.kind === "method" ? "method" : item.kind === "enumMember" ? "constant" : "property",
          section: "GML 타입 멤버",
          apply: item.kind === "method"
            ? (view: EditorView, completion: Completion, fromPos: number, toPos: number) => {
                applyFunctionCompletion(view, completion, fromPos, toPos);
              }
            : undefined
        }));
      return { from, options, validFor: /^[A-Za-z_][A-Za-z0-9_]*/ };
    }).catch(() => null);
  }

  const word = context.matchBefore(/[A-Za-z_][A-Za-z0-9_]*/);
  if (!word && !context.explicit) return null;
  const from = word ? word.from : context.pos;
  const clean = maskedDocument(context.state.doc, source);
  const dynamic = new Map<string, Completion>();

  for (const match of clean.matchAll(/\bfunction\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/g)) {
    dynamic.set(match[1], {
      label: match[1],
      detail: `(${match[2].trim()}) -> function`,
      type: "function",
      section: "문서 심볼",
      apply: (view, completion, fromPos, toPos) => applyFunctionCompletion(view, completion, fromPos, toPos)
    });
  }
  for (const match of clean.matchAll(/\bvar\s+([A-Za-z_][A-Za-z0-9_]*)/g)) {
    dynamic.set(match[1], { label: match[1], detail: "var · 지역 변수", type: "variable", section: "문서 심볼" });
  }
  for (const match of clean.matchAll(/\bstatic\s+([A-Za-z_][A-Za-z0-9_]*)/g)) {
    dynamic.set(match[1], { label: match[1], detail: "static · 정적 변수", type: "variable", section: "문서 심볼" });
  }
  for (const match of clean.matchAll(/\benum\s+([A-Za-z_][A-Za-z0-9_]*)/g)) {
    dynamic.set(match[1], { label: match[1], detail: "enum", type: "type", section: "문서 심볼" });
  }
  for (const match of clean.matchAll(/^\s*#macro\s+([A-Za-z_][A-Za-z0-9_]*)/gm)) {
    dynamic.set(match[1], { label: match[1], detail: "매크로 · #macro", type: "constant", section: "문서 심볼" });
  }

  const query = (word?.text || "").toLocaleLowerCase();
  const compactQuery = query.replace(/[^a-z0-9]/g, "");
  function fuzzySubsequenceScore(name: string) {
    if (!compactQuery) return 0;
    const compactName = name.toLocaleLowerCase().replace(/[^a-z0-9]/g, "");
    let nameIndex = 0;
    for (const char of compactQuery) {
      const found = compactName.indexOf(char, nameIndex);
      if (found < 0) return 0;
      nameIndex = found + 1;
    }
    return 220;
  }
  const scoreName = (name: string) => {
    if (!query) return 1000;
    const lower = name.toLocaleLowerCase();
    if (lower.startsWith(query)) return 1000;
    if (lower.includes(query)) return 800;

    const nameSegments = lower.split("_").filter(Boolean);
    const querySegments = query.split("_").filter(Boolean);
    if (querySegments.length > 1) {
      let previousIndex = -1;
      let segmentScore = 650;
      for (const querySegment of querySegments) {
        const foundIndex = nameSegments.findIndex((segment, index) =>
          index > previousIndex && segment.startsWith(querySegment)
        );
        if (foundIndex < 0) return fuzzySubsequenceScore(name);
        segmentScore += 40;
        previousIndex = foundIndex;
      }
      return segmentScore;
    }

    if (querySegments.length === 1) {
      const exactSegment = nameSegments.findIndex((segment) => segment.startsWith(querySegments[0]));
      if (exactSegment >= 0) return 600 - exactSegment;
    }
    return fuzzySubsequenceScore(name);
  };
  const matchesQuery = (name: string) => {
    if (!query) return true;
    return scoreName(name) > 0;
  };

  const projectCompletions: Completion[] = [];
  for (const symbol of projectFunctionMap.values()) {
    if (!matchesQuery(symbol.name)) continue;
    const detail = symbol.isConstructor
      ? `constructor ${symbol.signature}`
      : `${symbol.signature}${symbol.returnType ? ` · ${symbol.returnType}` : ""}${symbol.sourceScript ? ` · ${symbol.sourceScript}` : ""}`;
    projectCompletions.push({
      label: symbol.name,
      detail,
      info: symbol.description,
      type: "function",
      section: "프로젝트 함수",
      boost: 60,
      apply: (view, completion, fromPos, toPos) => applyFunctionCompletion(view, completion, fromPos, toPos)
    });
  }
  for (const symbol of enumMap.values()) {
    if (!matchesQuery(symbol.name)) continue;
    projectCompletions.push({
      label: symbol.name,
      detail: "enum",
      type: "type",
      section: "프로젝트 enum",
      boost: 55
    });
  }
  for (const symbol of macroMap.values()) {
    if (!matchesQuery(symbol.name)) continue;
    projectCompletions.push({
      label: symbol.name,
      detail: "macro",
      info: symbol.detail,
      type: "constant",
      section: "프로젝트 매크로",
      boost: 50
    });
  }

  const resourceCompletions: Completion[] = [];
  const assetLabels = new Map<string, string>([
    ["sprite", "Sprite"], ["object", "Object"], ["sound", "Sound"], ["room", "Room"],
    ["shader", "Shader"], ["font", "Font"], ["path", "Path"], ["tileset", "TileSet"],
    ["timeline", "Timeline"], ["sequence", "Sequence"], ["animcurve", "AnimCurve"],
    ["particlesystem", "ParticleSystem"], ["script", "Script"], ["extension", "Extension"]
  ]);
  const resourceKindType = (kind: string) => {
    if (kind === "object") return "class";
    if (kind === "script") return "function";
    if (kind === "enum") return "type";
    return "constant";
  };
  const resourceDisplayDetail = (item: { kind: string; detail: string }) => {
    const label = assetLabels.get(item.kind) || item.kind;
    return `${label} · ${item.detail || `Asset.GM${label}`}`;
  };
  const assetItems = new Map<string, { name: string; kind: string; detail: string; folder?: string }>();
  for (const item of assetMap.values()) assetItems.set(item.name, item);
  for (const item of resources.assets ?? []) {
    if (item.name) assetItems.set(item.name, item);
  }
  const matchesAsset = (item: { name: string; kind: string; detail: string }) => {
    if (!query) return true;
    if (matchesQuery(item.name)) return true;
    const kind = item.kind.toLocaleLowerCase();
    const label = (assetLabels.get(item.kind) || item.kind).toLocaleLowerCase();
    return kind.includes(query) || label.includes(query) ||
      item.detail.toLocaleLowerCase().includes(query);
  };
  const assetSortScore = (item: { name: string; kind: string }) => {
    const nameScore = scoreName(item.name);
    const kind = item.kind.toLocaleLowerCase();
    const kindScore = query && kind === query ? 950 : query && kind.includes(query) ? 700 : 0;
    return nameScore >= kindScore ? nameScore : kindScore;
  };
  const sortedAssetItems = [...assetItems.values()].sort((a, b) =>
    assetSortScore(b) - assetSortScore(a) ||
    a.name.localeCompare(b.name)
  );
  for (const item of sortedAssetItems) {
    if (!matchesAsset(item)) continue;
    if (projectFunctionMap.has(item.name)) continue;
    const completion: Completion = {
      label: item.name,
      detail: resourceDisplayDetail(item),
      type: resourceKindType(item.kind),
      section: `프로젝트 ${assetLabels.get(item.kind) || "리소스"}`,
      boost: 99
    };
    if (item.kind === "script") {
      completion.apply = (view, completionItem, fromPos, toPos) =>
        applyFunctionCompletion(view, completionItem, fromPos, toPos);
    }
    resourceCompletions.push(completion);
  }

  const mergedFunctionNames = new Set([
    ...builtinFunctionNames,
    ...Object.keys(gmlFunctionSignatures),
    ...functionMap.keys()
  ]);
  const functionCompletions: Completion[] = [...mergedFunctionNames]
    .filter(matchesQuery)
    .sort((a, b) => {
      return scoreName(b) - scoreName(a) || a.localeCompare(b);
    })
    .slice(0, 100)
    .map((name) => {
      const spec = functionMap.get(name);
      const manual = gmlFunctionSignatures[name];
      const detail = spec
        ? `${spec.signature || "(...)"}${spec.returnType ? ` -> ${spec.returnType}` : ""}`
        : manual?.detail || "(...) -> 내장 함수";
      return {
        label: name,
        detail,
        info: spec?.description || manual?.info || "GameMaker 내장 함수",
        type: "function",
        section: "GML 내장 함수",
        apply: (view, completion, fromPos, toPos) => applyFunctionCompletion(view, completion, fromPos, toPos)
      };
    });

  const mergedVariableNames = new Set([...builtinVariables, ...variableMap.keys()]);
  const variableCompletions: Completion[] = [...mergedVariableNames]
    .filter(matchesQuery)
    .sort((a, b) => scoreName(b) - scoreName(a) || a.localeCompare(b))
    .slice(0, 100)
    .map((name) => {
      const spec = variableMap.get(name);
      return {
        label: name,
        detail: spec?.type ? `내장 변수 · ${spec.type}` : "내장 변수",
        info: spec?.description || "GameMaker 내장 변수",
        type: "variable",
        section: "GML 내장 변수"
      };
    });
  const mergedConstantNames = new Set([...constants, ...constantSet]);
  const constantCompletions: Completion[] = [...mergedConstantNames]
    .filter(matchesQuery)
    .sort((a, b) => scoreName(b) - scoreName(a) || a.localeCompare(b))
    .slice(0, 100)
    .map((name) => ({
      label: name,
      detail: "내장 상수",
      type: "constant",
      section: "GML 상수"
    }));
  const keywordCompletions: Completion[] = [...keywords].filter(matchesQuery).sort().map((name) => ({
    label: name, detail: "GML 키워드", type: "keyword", section: "GML 키워드"
  }));

  const options: Completion[] = [];
  const appendOptions = (items: Completion[], limit: number) => {
    for (const item of items) {
      if (options.length >= limit) break;
      options.push(item);
    }
  };

  appendOptions(resourceCompletions.slice(0, 100), 100);
  appendOptions(
    [
      ...[...dynamic.values()].map((item) => ({ ...item, boost: 60 })),
      ...projectCompletions
    ],
    100
  );
  appendOptions(functionCompletions.map((item) => ({ ...item, boost: 20 })), 100);
  appendOptions(variableCompletions.map((item) => ({ ...item, boost: 10 })), 100);
  appendOptions(constantCompletions.map((item) => ({ ...item, boost: 10 })), 100);
  appendOptions(keywordCompletions.map((item) => ({ ...item, boost: 0 })), 100);
  return { from, options, validFor: /^[A-Za-z_][A-Za-z0-9_]*$/ };
}
