// GameMaker GLSL compatibility helpers from the supplied _gm_client/src/utils/gmShaderPreview.ts.
export type ShaderUniformType = "float" | "int" | "vec2" | "vec3" | "vec4" | "mat4" | "sampler2D";
export type ShaderUniformCategory =
  | "custom"
  | "time"
  | "resolution"
  | "texel"
  | "mouse"
  | "timeDelta"
  | "frame"
  | "auto3d";

export type ShaderUniform = {
  name: string;
  type: ShaderUniformType;
  category: ShaderUniformCategory;
};

export type ShaderCompileError = {
  stage: "vsh" | "fsh";
  line: number | null;
  message: string;
};

export type ShaderCompileResult = {
  success: boolean;
  uniforms: ShaderUniform[];
  error: ShaderCompileError | null;
};

const TIME_NAMES = new Set(["u_time", "time", "uTime", "iTime"]);
const RESOLUTION_NAMES = new Set(["u_resolution", "resolution", "uResolution", "u_size"]);
const TEXEL_NAMES = new Set(["u_texel", "u_texelSize", "texelSize", "u_pixelSize", "pixelSize"]);
const MOUSE_NAMES = new Set(["u_mouse", "iMouse"]);
const TIME_DELTA_NAMES = new Set(["u_timeDelta", "iTimeDelta"]);
const FRAME_NAMES = new Set(["u_frame", "iFrame"]);
const AUTO_3D_NAMES = new Set([
  "u_projScale",
  "u_lightDirView",
  "u_upDirView",
  "u_viewToLightView",
  "u_lightProj",
  "u_lightViewProj",
  "u_viewMatrix",
  "u_projMatrix",
  "u_shadowTexelSize",
  "u_shadowMap",
  "s_shadowMap",
  "u_gbuffer",
  "s_gbuffer",
  "u_direction"
]);

function stripShaderComments(source: string) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

export function parseShaderUniforms(vertexSource: string, fragmentSource: string): ShaderUniform[] {
  const combined = stripShaderComments(`${vertexSource}\n${fragmentSource}`);
  const regex = /\buniform\s+(float|int|vec2|vec3|vec4|mat4|sampler2D)\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/g;
  const uniforms = new Map<string, ShaderUniform>();
  let match: RegExpExecArray | null;
  while ((match = regex.exec(combined))) {
    const [, type, name] = match;
    if (name.startsWith("gm_")) continue;
    let category: ShaderUniformCategory = "custom";
    if (TIME_NAMES.has(name)) category = "time";
    else if (RESOLUTION_NAMES.has(name)) category = "resolution";
    else if (TEXEL_NAMES.has(name)) category = "texel";
    else if (MOUSE_NAMES.has(name)) category = "mouse";
    else if (TIME_DELTA_NAMES.has(name)) category = "timeDelta";
    else if (FRAME_NAMES.has(name)) category = "frame";
    else if (type === "mat4" || type === "sampler2D" || AUTO_3D_NAMES.has(name)) category = "auto3d";
    uniforms.set(name, { name, type: type as ShaderUniformType, category });
  }
  return [...uniforms.values()];
}

export function injectVertexPreamble(source: string) {
  const lines: string[] = [];
  if (!/(^|\n)\s*#define\s+MATRIX_VIEW\b/.test(source)) lines.push("#define MATRIX_VIEW 0");
  if (!/(^|\n)\s*#define\s+MATRIX_PROJECTION\b/.test(source)) lines.push("#define MATRIX_PROJECTION 1");
  if (!/(^|\n)\s*#define\s+MATRIX_WORLD\b/.test(source)) lines.push("#define MATRIX_WORLD 2");
  if (!/(^|\n)\s*#define\s+MATRIX_WORLD_VIEW\b/.test(source)) lines.push("#define MATRIX_WORLD_VIEW 3");
  if (!/(^|\n)\s*#define\s+MATRIX_WORLD_VIEW_PROJECTION\b/.test(source)) lines.push("#define MATRIX_WORLD_VIEW_PROJECTION 4");
  if (!/\buniform\s+mat4\s+gm_Matrices\s*\[\s*5\s*\]\s*;/.test(stripShaderComments(source))) {
    lines.push("uniform mat4 gm_Matrices[5];");
  }
  if (!lines.length) return { source, injectedLines: 0 };
  return { source: `${lines.join("\n")}\n${source}`, injectedLines: lines.length };
}

export function injectFragmentPreamble(source: string) {
  const lines: string[] = [];
  if (!/\bprecision\s+(lowp|mediump|highp)\s+float\s*;/.test(stripShaderComments(source))) {
    lines.push("precision mediump float;");
  }
  if (!/\buniform\s+sampler2D\s+gm_BaseTexture\s*;/.test(stripShaderComments(source))) {
    lines.push("uniform sampler2D gm_BaseTexture;");
  }
  if (!lines.length) return { source, injectedLines: 0 };
  return { source: `${lines.join("\n")}\n${source}`, injectedLines: lines.length };
}
