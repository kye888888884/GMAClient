// Tokenizer, highlight palette and signatures adapted from _gm_client/src/components/gmGmlLanguage.ts.
import { StreamLanguage } from "@codemirror/language";
import type { StreamParser } from "@codemirror/language";
import { HighlightStyle, syntaxHighlighting, type TagStyle } from "@codemirror/language";
import { tags } from "@lezer/highlight";
type GmGmlState = {
  inBlockComment: boolean;
  inString: "'" | "\"" | null;
};



const gmBuiltinTag = tags.special(tags.variableName);
const gmFuncTag = tags.function(tags.variableName);

export const keywords = new Set([
  "function", "constructor", "var", "globalvar", "static", "if", "else", "switch", "case", "default",
  "for", "while", "do", "until", "repeat", "with", "break", "continue", "return", "exit",
  "try", "catch", "finally", "throw", "new", "delete", "enum",
  "and", "or", "xor", "not", "div", "mod"
]);

const constants = new Set([
  "true", "false", "noone", "all", "other", "self", "global", "undefined", "pointer_null", "pi"
]);

export const builtinVariables = new Set([
  "x", "y", "xprevious", "yprevious", "xstart", "ystart", "hspeed", "vspeed", "speed", "direction",
  "gravity", "friction", "image_index", "image_speed", "image_xscale", "image_yscale", "image_angle",
  "image_alpha", "image_blend", "image_number", "sprite_index", "mask_index", "depth", "visible",
  "solid", "persistent", "id", "object_index", "alarm", "room", "room_width", "room_height",
  "room_speed", "fps", "fps_real", "delta_time", "current_time", "mouse_x", "mouse_y",
  "argument", "argument_count", "studio_time", "studio_beat", "studio_frame", "studio_bpm"
]);

const builtinFunctionNames = new Set([
  "show_debug_message", "real", "int64", "bool", "typeof", "abs", "sign", "round", "floor", "ceil",
  "frac", "min", "max", "clamp", "lerp", "sin", "cos", "tan", "dsin", "dcos", "point_distance",
  "point_direction", "lengthdir_x", "lengthdir_y", "random", "random_range", "irandom",
  "irandom_range", "choose", "json_parse", "json_stringify", "asset_get_index"
]);

function isBuiltinFunction(word: string) {
  if (builtinFunctionNames.has(word)) return true;
  return /^(?:part_|gpu_|instance_|place_|position_|collision_|draw_|sprite_|shader_|surface_|audio_|keyboard_|mouse_|gamepad_|room_|layer_|ds_|array_|struct_|variable_|string_|is_|file_|buffer_|camera_|view_)/.test(word);
}

function isBuiltinConstant(word: string) {
  return /^(pt_shape_|ps_shape_|ps_distr_|bm_|spr[A-Z]|obj[A-Z]|shd[A-Z])/.test(word) || /^c_[A-Za-z0-9_]+$/.test(word) ||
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

    if (stream.match(/^#(?:macro|region|endregion)\b/i)) {
      return "meta";
    }

    if (stream.match(/^(?:0x[0-9A-Fa-f]+|\$[0-9A-Fa-f]+|#[0-9A-Fa-f]{6}\b|\d*\.\d+(?:[eE][+-]?\d+)?|\d+[eE][+-]?\d+|\d+\b)/)) {
      return "number";
    }

    if (stream.match(/^(?:\?\?=|<<=|>>=|\*\*=|\/\/=|&&|\|\||\?\?|==|!=|<=|>=|<>|<<|>>|\+\+|--|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|:=|[+\-*/%=<>!&|^~])/)) {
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
      if (builtinVariables.has(word)) return "gmBuiltin";
      if (isBuiltinFunction(word) || stream.match(/^\s*\(/, false)) return "gmFunc";
      return null;
    }

    stream.next();
    return null;
  }
};

export const gmGmlLanguage = StreamLanguage.define(parser);

const gmGmlStyles: readonly TagStyle[] = [
  { tag: tags.comment, color: "var(--ui-muted, #8596aa)", fontStyle: "italic" },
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
export const gmlFunctionSignatures: Record<string, { detail: string; info: string }> = {
  instance_create_layer: { detail: "(x, y, layer, obj, vars?) → id", info: "레이어에 인스턴스를 만듭니다." },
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
