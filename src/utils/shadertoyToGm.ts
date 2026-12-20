export type ShadertoyToGmOptions = {
  flipY?: boolean;
  multiplyVertexColor?: boolean;
  forceOpaqueAlpha?: boolean;
};

export type ShadertoyToGmResult = {
  fsh: string;
  uniforms: string[];
  warnings: string[];
};

function stripComments(source: string) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function findMainImage(source: string) {
  const signature = /\bvoid\s+mainImage\s*\(\s*(?:out\s+vec4\s+fragColor\s*,\s*in\s+vec2\s+fragCoord|in\s+vec2\s+fragCoord\s*,\s*out\s+vec4\s+fragColor)\s*\)/g;
  const match = signature.exec(source);
  if (!match) return null;
  let brace = source.indexOf("{", match.index + match[0].length);
  if (brace < 0) return null;
  let depth = 0;
  let end = -1;
  for (let index = brace; index < source.length; index++) {
    if (source[index] === "{") depth++;
    else if (source[index] === "}") {
      depth--;
      if (depth === 0) {
        end = index;
        break;
      }
    }
  }
  if (end < 0) return null;
  return {
    start: match.index,
    end: end + 1,
    body: source.slice(brace + 1, end)
  };
}

export function convertShadertoyToGm(source: string, options: ShadertoyToGmOptions = {}): ShadertoyToGmResult {
  const code = source || "";
  const detection = stripComments(code);
  const hasChannel0 = /\biChannel0\b/.test(detection);
  const resolvedFlipY = options.flipY ?? !hasChannel0;
  const multiplyVertexColor = options.multiplyVertexColor ?? true;
  const forceOpaqueAlpha = options.forceOpaqueAlpha ?? false;
  const warnings: string[] = [];
  const uniforms = new Set<string>(["u_resolution"]);

  let transformed = code
    .replace(/^\s*#version\s+\d+[^\n]*\n?/gm, "")
    .replace(/^\s*precision\s+(lowp|mediump|highp)\s+float\s*;/gm, "")
    .replace(/^\s*out\s+vec4\s+\w+\s*;\s*$/gm, "")
    .replace(/^\s*layout\s*\([^;]*\)\s*in\s+/gm, "");

  if (/\btextureLod\s*\(/.test(detection)) {
    transformed = transformed.replace(/\btextureLod\s*\(\s*([^,]+)\s*,\s*([^,]+)\s*,[^)]*\)/g, "texture2D($1, $2)");
    warnings.push("textureLod는 GLSL ES 1.00에서 지원되지 않아 texture2D 두 인자 방식으로 폴백 변환했습니다.");
  }

  transformed = transformed.replace(/\btexture\s*\(/g, "texture2D(");

  if (/\bround\s*\(/.test(detection)) {
    warnings.push("round()는 호환 헬퍼 gm_round로 변환되었습니다.");
  }
  transformed = transformed.replace(/\bround\s*\(/g, "gm_round(");

  for (const name of ["tanh", "sinh", "cosh"] as const) {
    if (new RegExp(`\\b${name}\\s*\\(`).test(detection)) {
      transformed = transformed.replace(new RegExp(`\\b${name}\\s*\\(`, "g"), `gm_${name}(`);
      warnings.push(`${name}()는 GLSL ES 1.00 호환 exp() 기반 gm_${name}() 헬퍼로 변환되었습니다.`);
    }
  }

  const declarations: string[] = [];
  declarations.push("varying vec2 v_vTexcoord;");
  declarations.push("varying vec4 v_vColour;");
  if (!/\buniform\s+vec2\s+u_resolution\s*;/.test(detection)) declarations.push("uniform vec2 u_resolution;");

  if (/\biTime\b/.test(detection)) {
    if (!/\buniform\s+float\s+u_time\s*;/.test(detection)) declarations.push("uniform float u_time;");
    declarations.push("#define iTime u_time");
    uniforms.add("u_time");
  }
  if (/\biResolution\b/.test(detection)) {
    declarations.push("#define iResolution vec3(u_resolution, 1.0)");
  }
  if (/\biMouse\b/.test(detection)) {
    if (!/\buniform\s+vec4\s+u_mouse\s*;/.test(detection)) declarations.push("uniform vec4 u_mouse;");
    declarations.push("#define iMouse u_mouse");
    uniforms.add("u_mouse");
  }
  if (/\biTimeDelta\b/.test(detection)) {
    declarations.push("uniform float u_timeDelta;");
    declarations.push("#define iTimeDelta u_timeDelta");
    uniforms.add("u_timeDelta");
  }
  if (/\biFrame\b/.test(detection)) {
    declarations.push("uniform float u_frame;");
    declarations.push("#define iFrame u_frame");
    uniforms.add("u_frame");
  }
  if (hasChannel0) {
    declarations.push("#define iChannel0 gm_BaseTexture");
    uniforms.add("gm_BaseTexture");
  }

  for (const channel of ["iChannel1", "iChannel2", "iChannel3"]) {
    if (new RegExp(`\\b${channel}\\b`).test(detection)) {
      warnings.push(`${channel}는 GameMaker 기본 1텍스처 프리뷰에 직접 매핑되지 않습니다. 별도 sampler2D 유니폼과 바인딩이 필요합니다.`);
    }
  }
  if (/\btexelFetch\s*\(/.test(detection)) {
    warnings.push("texelFetch는 GLSL ES 1.00에서 제한됩니다. texture2D를 사용하도록 픽셀 좌표와 텍셀 크기를 수정해야 합니다.");
  }
  if (/\biChannelResolution\b/.test(detection)) {
    warnings.push("iChannelResolution은 자동 매핑되지 않습니다. 채널별 텍스처 크기를 vec3 uniform으로 직접 선언하세요.");
  }
  if (/\bconst\s+\w+\s+\w+\s*\[\s*\]\s*=\s*[^;]*float\s*\[\s*\]/.test(detection) ||
      /\bconst\s+[\w]+\s+\w+\s*\[\s*\]\s*=/.test(detection) && /\bfloat\s*\[\s*\]/.test(detection)) {
    warnings.push("GLSL 3.00의 const 배열 문법(float[])은 GLSL ES 1.00에서 수동 수정이 필요할 수 있습니다.");
  }

  const helperBlocks: string[] = [];
  if (/\bround\s*\(/.test(detection)) {
    helperBlocks.push(`float gm_round(float x) { return floor(x + 0.5); }
vec2 gm_round(vec2 x) { return floor(x + vec2(0.5)); }
vec3 gm_round(vec3 x) { return floor(x + vec3(0.5)); }
vec4 gm_round(vec4 x) { return floor(x + vec4(0.5)); }`);
  }

  if (/\btanh\s*\(/.test(detection) || /\bsinh\s*\(/.test(detection) || /\bcosh\s*\(/.test(detection)) {
    const helpers: string[] = [];
    if (/\btanh\s*\(/.test(detection)) {
      helpers.push(`float gm_tanh(float x) { float e = exp(2.0 * x); return (e - 1.0) / (e + 1.0); }
vec2 gm_tanh(vec2 x) { return vec2(gm_tanh(x.x), gm_tanh(x.y)); }
vec3 gm_tanh(vec3 x) { return vec3(gm_tanh(x.x), gm_tanh(x.y), gm_tanh(x.z)); }
vec4 gm_tanh(vec4 x) { return vec4(gm_tanh(x.x), gm_tanh(x.y), gm_tanh(x.z), gm_tanh(x.w)); }`);
    }
    if (/\bsinh\s*\(/.test(detection)) {
      helpers.push(`float gm_sinh(float x) { return (exp(x) - exp(-x)) * 0.5; }
vec2 gm_sinh(vec2 x) { return vec2(gm_sinh(x.x), gm_sinh(x.y)); }
vec3 gm_sinh(vec3 x) { return vec3(gm_sinh(x.x), gm_sinh(x.y), gm_sinh(x.z)); }
vec4 gm_sinh(vec4 x) { return vec4(gm_sinh(x.x), gm_sinh(x.y), gm_sinh(x.z), gm_sinh(x.w)); }`);
    }
    if (/\bcosh\s*\(/.test(detection)) {
      helpers.push(`float gm_cosh(float x) { return (exp(x) + exp(-x)) * 0.5; }
vec2 gm_cosh(vec2 x) { return vec2(gm_cosh(x.x), gm_cosh(x.y)); }
vec3 gm_cosh(vec3 x) { return vec3(gm_cosh(x.x), gm_cosh(x.y), gm_cosh(x.z)); }
vec4 gm_cosh(vec4 x) { return vec4(gm_cosh(x.x), gm_cosh(x.y), gm_cosh(x.z), gm_cosh(x.w)); }`);
    }
    helperBlocks.push(helpers.join("\n"));
  }

  const mainImage = findMainImage(transformed);
  let remainder = transformed;
  let mainImageBody = "";
  if (mainImage) {
    mainImageBody = mainImage.body;
    remainder = `${transformed.slice(0, mainImage.start)}${transformed.slice(mainImage.end)}`.trim();
  } else {
    warnings.push("void mainImage(out vec4 fragColor, in vec2 fragCoord) 함수를 찾지 못했습니다. Shadertoy 텍스트를 수동으로 확인해야 할 수 있습니다.");
  }

  const mainImageFunction = mainImage
    ? `void mainImage(out vec4 fragColor, in vec2 fragCoord)\n{\n${mainImageBody}\n}`
    : "";
  const yExpression = resolvedFlipY ? "(1.0 - v_vTexcoord.y)" : "v_vTexcoord.y";
  const opaqueLine = forceOpaqueAlpha ? "    fragColor.a = 1.0;\n" : "";
  const finalColor = multiplyVertexColor ? "v_vColour * fragColor" : "fragColor";
  const wrapper = `void main()
{
    vec2 fragCoord = vec2(v_vTexcoord.x, ${yExpression}) * u_resolution;
    vec4 fragColor = vec4(0.0);
    mainImage(fragColor, fragCoord);
${opaqueLine}    gl_FragColor = ${finalColor};
}`;

  const fsh = [
    declarations.join("\n"),
    "",
    helperBlocks.join("\n\n"),
    helperBlocks.length ? "" : "",
    remainder,
    "",
    mainImageFunction,
    "",
    wrapper
  ].filter((section, index, sections) => section.length > 0 || (index > 0 && sections[index - 1].length > 0)).join("\n");

  return {
    fsh,
    uniforms: [...uniforms],
    warnings
  };
}
