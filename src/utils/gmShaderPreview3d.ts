import {
  GmShaderPreviewEngine,
  injectFragmentPreamble,
  injectVertexPreamble,
  parseShaderUniforms,
  type ShaderCompileError,
  type ShaderCompileResult,
  type ShaderUniform
} from "./gmShaderPreview";

export type ShaderPreviewMode = "2d" | "3d";
export type Shader3DPassMode = "auto" | "mesh" | "post";
export type Shader3DBaseBuffer = "color" | "gbuffer" | "shadow";
export type Shader3DComposite = "raw" | "multiply" | "add";

export type Shader3DCameraState = {
  yaw: number;       // degrees
  pitch: number;     // degrees
  distance: number;  // world units
};

export type Shader3DLightState = {
  azimuth: number;   // degrees
  elevation: number; // degrees
};

export type Shader3DRenderOptions = {
  passMode?: Shader3DPassMode;
  baseBuffer?: Shader3DBaseBuffer;
  composite?: Shader3DComposite;
  camera?: Shader3DCameraState;
  light?: Shader3DLightState;
  depthRange?: number;
  shadowDepthRange?: number;
};

export type Shader3DDetectedSettings = {
  passMode: "mesh" | "post";
  baseBuffer: Shader3DBaseBuffer;
  composite: Shader3DComposite;
  reason: string;
};

export const DEFAULT_SHADER_3D_CAMERA: Shader3DCameraState = {
  yaw: 36,
  pitch: 28,
  distance: 180
};

export const DEFAULT_SHADER_3D_LIGHT: Shader3DLightState = {
  azimuth: 42,
  elevation: 52
};

export const DEFAULT_DEPTH_RANGE = 420;
export const DEFAULT_SHADOW_DEPTH_RANGE = 420;

const SHADOW_MAP_SIZE = 512;

export function defaultShaderUniformValue(uniform: ShaderUniform): number | number[] {
  const n = uniform.name.toLowerCase();
  if (uniform.type === "float") {
    if (n.includes("shadowdepthrange")) return DEFAULT_SHADOW_DEPTH_RANGE;
    if (n.includes("depthrange")) return DEFAULT_DEPTH_RANGE;
    if (n.includes("depththreshold")) return 18;
    if (n.includes("shadowenabled")) return 1;
    if (n.includes("shadowbias")) return 0.0025;
    if (n.includes("shadowstrength")) return 0.78;
    if (n.includes("radius")) return 20;
    if (n.includes("bias")) return 0.08;
    if (n.includes("strength") || n.includes("intensity")) return n.includes("spec") ? 0.35 : n.includes("rim") ? 0.28 : n.includes("ambient") ? 0.45 : n.includes("diffuse") ? 0.85 : 1.5;
    if (n.includes("specpower") || n.includes("shininess")) return 24;
    if (n.includes("passmode")) return 0;
    if (n.includes("alpha") || n.includes("opacity")) return 1;
    if (n.includes("amount") || n.includes("mix") || n.includes("factor")) return 0.5;
    return 0;
  }
  if (uniform.type === "int") {
    if (n.includes("enabled")) return 1;
    return 0;
  }
  if (uniform.type === "vec2") {
    if (n.includes("direction")) return [1 / 800, 0];
    return [0, 0];
  }
  if (uniform.type === "vec3") {
    if (n.includes("aotint")) return [0.22, 0.26, 0.36];
    if (n.includes("shadowtint")) return [0.56, 0.64, 0.84];
    if (n.includes("suncolor")) return [1.0, 0.96, 0.88];
    if (n.includes("skycolor")) return [0.68, 0.82, 1.0];
    if (n.includes("groundcolor")) return [0.36, 0.35, 0.42];
    if (/(col|color|tint|glow)/i.test(uniform.name)) return [1, 1, 1];
    return [0, 0, 0];
  }
  if (uniform.type === "vec4") {
    return [1, 1, 1, 1];
  }
  return 0;
}

export function shaderUniformRange(uniform: ShaderUniform): { min: number; max: number; step: number } {
  const n = uniform.name.toLowerCase();
  if (n.includes("depthrange")) return { min: 50, max: 2000, step: 1 };
  if (n.includes("depththreshold")) return { min: 1, max: 120, step: 1 };
  if (n.includes("radius")) return { min: 1, max: 100, step: 0.5 };
  if (n.includes("shadowbias")) return { min: 0, max: 0.02, step: 0.0005 };
  if (n.includes("bias")) return { min: 0, max: 0.5, step: 0.01 };
  if (n.includes("specpower") || n.includes("shininess")) return { min: 1, max: 128, step: 1 };
  if (n.includes("strength") || n.includes("intensity")) return { min: 0, max: 4, step: 0.01 };
  if (n.includes("passmode") || n.includes("enabled")) return { min: 0, max: 1, step: 1 };
  return { min: 0, max: 1, step: 0.01 };
}

export function detectShader3DSettings(shaderName: string, vsh: string, fsh: string): Shader3DDetectedSettings {
  const lowerName = (shaderName || "").toLowerCase();
  const combined = `${vsh}\n${fsh}`;
  const usesNormalAttr = /\battribute\s+vec3\s+in_Normal\b/.test(vsh);
  const usesWorldView = /MATRIX_WORLD_VIEW\b/.test(vsh) && !/MATRIX_WORLD_VIEW_PROJECTION\b/.test(vsh);
  const isGbufferWriter = /gbuffer/i.test(lowerName) && usesNormalAttr;
  const isShadowWriter = /shadow/i.test(lowerName) && /\bin_Position\b/.test(vsh) && !/u_shadowMap/.test(fsh);

  if (isGbufferWriter || isShadowWriter || usesNormalAttr || usesWorldView) {
    return { passMode: "mesh", baseBuffer: "color", composite: "raw", reason: "3D 정점/법선 속성 감지" };
  }
  const readsGbuffer = /u_gbuffer|decodeDepth|unpackDepth16|decodeNormal|getViewPos/.test(combined);
  if (readsGbuffer) {
    const isSsao = /ssao/i.test(lowerName) && !/blur/i.test(lowerName);
    const isLight = /dirlight|light|shadow/i.test(lowerName) && /u_shadowMap/.test(combined);
    if (isSsao || isLight) {
      return { passMode: "post", baseBuffer: "gbuffer", composite: "multiply", reason: "G-Buffer 기반 조명·SSAO 감지" };
    }
    return { passMode: "post", baseBuffer: "gbuffer", composite: "raw", reason: "G-Buffer 입력 감지" };
  }
  if (/u_shadowMap/.test(combined)) {
    return { passMode: "post", baseBuffer: "gbuffer", composite: "multiply", reason: "그림자 맵 샘플러 감지" };
  }
  return { passMode: "mesh", baseBuffer: "color", composite: "raw", reason: "기본 3D 메시 미리보기" };
}

// ---------- Minimal Mat4 / Vec3 math (column-major Float32Array for WebGL) ----------

type Vec3 = [number, number, number];

function vecSub(a: Vec3, b: Vec3): Vec3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function vecCross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ];
}
function vecDot(a: Vec3, b: Vec3): number { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function vecNorm(a: Vec3): Vec3 {
  const len = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / len, a[1] / len, a[2] / len];
}

function mat4Identity(): Float32Array {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

function mat4Mul(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[col * 4 + k];
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

function mat4TransformDir(m: Float32Array, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[4] * v[1] + m[8] * v[2],
    m[1] * v[0] + m[5] * v[1] + m[9] * v[2],
    m[2] * v[0] + m[6] * v[1] + m[10] * v[2]
  ];
}

function mat4InvertRigid(m: Float32Array): Float32Array {
  // Inverse of rigid transform [R t; 0 1] = [R^T  -R^T t; 0 1]
  const out = new Float32Array(16);
  out[0] = m[0]; out[1] = m[4]; out[2] = m[8];
  out[4] = m[1]; out[5] = m[5]; out[6] = m[9];
  out[8] = m[2]; out[9] = m[6]; out[10] = m[10];
  const tx = m[12], ty = m[13], tz = m[14];
  out[12] = -(out[0] * tx + out[4] * ty + out[8] * tz);
  out[13] = -(out[1] * tx + out[5] * ty + out[9] * tz);
  out[14] = -(out[2] * tx + out[6] * ty + out[10] * tz);
  out[15] = 1;
  return out;
}

// GameMaker-style LH view matrix:
// +X right, +Y down (so world up (0,-1,0) stays (0,-1,0) in view space), +Z forward into screen.
function mat4LookAtGm(eye: Vec3, target: Vec3, worldUp: Vec3 = [0, -1, 0]): Float32Array {
  const zAxis = vecNorm(vecSub(target, eye));        // forward -> +Z
  const xAxis = vecNorm(vecCross(zAxis, worldUp));   // right   -> +X
  const yAxis = vecCross(zAxis, xAxis);              // down    -> +Y (so worldUp (0,-1,0) maps to -Y)
  const m = new Float32Array(16);
  m[0] = xAxis[0]; m[4] = xAxis[1]; m[8] = xAxis[2]; m[12] = -vecDot(xAxis, eye);
  m[1] = yAxis[0]; m[5] = yAxis[1]; m[9] = yAxis[2]; m[13] = -vecDot(yAxis, eye);
  m[2] = zAxis[0]; m[6] = zAxis[1]; m[10] = zAxis[2]; m[14] = -vecDot(zAxis, eye);
  m[15] = 1;
  return m;
}

// Perspective matrix for LH view space (+Z forward, +Y down -> yFlip = -1 puts world up at WebGL top).
function mat4PerspectiveGm(fovDeg: number, aspect: number, zNear: number, zFar: number, yFlip: number): Float32Array {
  const f = 1 / Math.tan((fovDeg * Math.PI) / 360);
  const m = new Float32Array(16);
  m[0] = f / Math.max(0.01, aspect);
  m[5] = yFlip * f;
  m[10] = (zFar + zNear) / (zFar - zNear);
  m[11] = 1;
  m[14] = (-2 * zFar * zNear) / (zFar - zNear);
  return m;
}

// Orthographic matrix for LH view space (+Z forward).
function mat4OrthoGm(width: number, height: number, zNear: number, zFar: number, yFlip: number): Float32Array {
  const m = new Float32Array(16);
  m[0] = 2 / Math.max(0.01, width);
  m[5] = (yFlip * 2) / Math.max(0.01, height);
  m[10] = 2 / Math.max(0.01, zFar - zNear);
  m[14] = -(zFar + zNear) / (zFar - zNear);
  m[15] = 1;
  return m;
}

// ---------- Virtual 3D Test Scene Geometry (GameMaker Y-down: floor y=0, objects y <= 0) ----------

type SceneBuffers = {
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  uvs: Float32Array;
  vertexCount: number;
};

function buildSceneGeometry(): SceneBuffers {
  const pos: number[] = [];
  const norm: number[] = [];
  const col: number[] = [];
  const uv: number[] = [];

  const pushTri = (
    p0: Vec3, p1: Vec3, p2: Vec3,
    n0: Vec3, n1: Vec3, n2: Vec3,
    c: [number, number, number, number],
    t0: [number, number], t1: [number, number], t2: [number, number]
  ) => {
    pos.push(...p0, ...p1, ...p2);
    norm.push(...n0, ...n1, ...n2);
    col.push(...c, ...c, ...c);
    uv.push(...t0, ...t1, ...t2);
  };

  const pushQuad = (
    p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3,
    n: Vec3, c: [number, number, number, number],
    uScale = 1, vScale = 1
  ) => {
    pushTri(p0, p1, p2, n, n, n, c, [0, 0], [uScale, 0], [uScale, vScale]);
    pushTri(p0, p2, p3, n, n, n, c, [0, 0], [uScale, vScale], [0, vScale]);
  };

  const addBox = (
    cx: number, cy: number, cz: number,
    sx: number, sy: number, sz: number,
    color: [number, number, number, number],
    rotYDeg = 0
  ) => {
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    const rad = (rotYDeg * Math.PI) / 180;
    const cr = Math.cos(rad), sr = Math.sin(rad);
    const xf = (x: number, y: number, z: number): Vec3 => [cx + x * cr + z * sr, cy + y, cz - x * sr + z * cr];
    const nf = (x: number, y: number, z: number): Vec3 => [x * cr + z * sr, y, -x * sr + z * cr];
    // +Y is down, so top face is -hy (normal 0,-1,0), bottom face is +hy (normal 0,1,0)
    pushQuad(xf(-hx, -hy, -hz), xf(hx, -hy, -hz), xf(hx, -hy, hz), xf(-hx, -hy, hz), nf(0, -1, 0), color); // top
    pushQuad(xf(-hx, hy, hz), xf(hx, hy, hz), xf(hx, hy, -hz), xf(-hx, hy, -hz), nf(0, 1, 0), color);     // bottom
    pushQuad(xf(-hx, -hy, -hz), xf(-hx, hy, -hz), xf(hx, hy, -hz), xf(hx, -hy, -hz), nf(0, 0, -1), color); // front (-Z)
    pushQuad(xf(hx, -hy, hz), xf(hx, hy, hz), xf(-hx, hy, hz), xf(-hx, -hy, hz), nf(0, 0, 1), color);      // back (+Z)
    pushQuad(xf(hx, -hy, -hz), xf(hx, hy, -hz), xf(hx, hy, hz), xf(hx, -hy, hz), nf(1, 0, 0), color);      // right (+X)
    pushQuad(xf(-hx, -hy, hz), xf(-hx, hy, hz), xf(-hx, hy, -hz), xf(-hx, -hy, -hz), nf(-1, 0, 0), color); // left (-X)
  };

  const addSphere = (cx: number, cy: number, cz: number, r: number, color: [number, number, number, number], segs = 24, rings = 16) => {
    const pt = (lat: number, lon: number): [Vec3, Vec3, [number, number]] => {
      const sl = Math.sin(lat), cl = Math.cos(lat);
      const nx = cl * Math.cos(lon), ny = -sl, nz = cl * Math.sin(lon);
      return [[cx + nx * r, cy + ny * r, cz + nz * r], [nx, ny, nz], [lon / (Math.PI * 2), 0.5 - lat / Math.PI]];
    };
    for (let j = 0; j < rings; j++) {
      const lat0 = -Math.PI / 2 + (j / rings) * Math.PI;
      const lat1 = -Math.PI / 2 + ((j + 1) / rings) * Math.PI;
      for (let i = 0; i < segs; i++) {
        const lon0 = (i / segs) * Math.PI * 2;
        const lon1 = ((i + 1) / segs) * Math.PI * 2;
        const [p0, n0, t0] = pt(lat0, lon0);
        const [p1, n1, t1] = pt(lat0, lon1);
        const [p2, n2, t2] = pt(lat1, lon1);
        const [p3, n3, t3] = pt(lat1, lon0);
        pushTri(p0, p1, p2, n0, n1, n2, color, t0, t1, t2);
        pushTri(p0, p2, p3, n0, n2, n3, color, t0, t2, t3);
      }
    }
  };

  const addCylinder = (cx: number, baseY: number, cz: number, r: number, h: number, color: [number, number, number, number], segs = 20) => {
    const topY = baseY - h;
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      const x0 = Math.cos(a0), z0 = Math.sin(a0);
      const x1 = Math.cos(a1), z1 = Math.sin(a1);
      const u0 = i / segs, u1 = (i + 1) / segs;
      pushTri(
        [cx + x0 * r, baseY, cz + z0 * r],
        [cx + x1 * r, baseY, cz + z1 * r],
        [cx + x1 * r, topY, cz + z1 * r],
        [x0, 0, z0], [x1, 0, z1], [x1, 0, z1], color, [u0, 0], [u1, 0], [u1, 1]
      );
      pushTri(
        [cx + x0 * r, baseY, cz + z0 * r],
        [cx + x1 * r, topY, cz + z1 * r],
        [cx + x0 * r, topY, cz + z0 * r],
        [x0, 0, z0], [x1, 0, z1], [x0, 0, z0], color, [u0, 0], [u1, 1], [u0, 1]
      );
      // Top cap
      pushTri(
        [cx, topY, cz],
        [cx + x0 * r, topY, cz + z0 * r],
        [cx + x1 * r, topY, cz + z1 * r],
        [0, -1, 0], [0, -1, 0], [0, -1, 0], color, [0.5, 0.5], [0.5 + x0 * 0.5, 0.5 + z0 * 0.5], [0.5 + x1 * 0.5, 0.5 + z1 * 0.5]
      );
    }
  };

  // Floor & corner walls (ideal creases for SSAO and crisp shadow reception!)
  addBox(0, 6, 0, 180, 12, 180, [0.88, 0.89, 0.91, 1.0]);           // Floor (top at y=0)
  addBox(0, -40, 84, 180, 80, 12, [0.84, 0.86, 0.90, 1.0]);         // Back wall (+Z)
  addBox(-84, -40, 0, 12, 80, 180, [0.82, 0.84, 0.88, 1.0]);        // Left wall (-X)

  // Corner step plinth & hero shapes for rich normals, contact occlusion, and shadows
  addBox(-46, -12, 46, 56, 24, 56, [0.92, 0.85, 0.72, 1.0]);        // Corner plinth
  addSphere(-44, -42, 44, 18, [0.93, 0.52, 0.58, 1.0], 24, 16);     // Hero sphere on plinth
  addCylinder(42, 0, 38, 14, 58, [0.52, 0.78, 0.86, 1.0], 20);      // Tall pillar
  addBox(12, -16, -8, 32, 32, 32, [0.62, 0.86, 0.66, 1.0], 28);     // Angled cube on floor
  addBox(-16, -54, -22, 24, 24, 24, [0.96, 0.82, 0.44, 1.0], -18);  // Floating cube casting shadow
  addBox(-52, -10, -28, 30, 20, 30, [0.76, 0.70, 0.94, 1.0], 10);   // Low block near left wall

  return {
    positions: new Float32Array(pos),
    normals: new Float32Array(norm),
    colors: new Float32Array(col),
    uvs: new Float32Array(uv),
    vertexCount: pos.length / 3
  };
}

// ---------- Internal WebGL Helper Shaders ----------

const INTERNAL_ALBEDO_VSH = `
attribute vec3 in_Position;
attribute vec3 in_Normal;
attribute vec4 in_Colour;
attribute vec2 in_TextureCoord;
uniform mat4 u_mvp;
uniform mat4 u_world;
varying vec3 v_worldNormal;
varying vec4 v_color;
varying vec2 v_uv;
void main() {
  gl_Position = u_mvp * vec4(in_Position, 1.0);
  v_worldNormal = mat3(u_world) * in_Normal;
  v_color = in_Colour;
  v_uv = in_TextureCoord;
}`;

const INTERNAL_ALBEDO_FSH = `
precision mediump float;
uniform sampler2D u_tex;
uniform float u_useTex;
uniform vec3 u_lightDir;
varying vec3 v_worldNormal;
varying vec4 v_color;
varying vec2 v_uv;
void main() {
  vec3 N = normalize(v_worldNormal);
  vec3 L = normalize(u_lightDir);
  float hemi = dot(N, vec3(0.0, -1.0, 0.0)) * 0.5 + 0.5;
  float diff = clamp(dot(N, L), 0.0, 1.0);
  vec3 texCol = mix(vec3(1.0), texture2D(u_tex, v_uv).rgb, u_useTex);
  vec3 base = v_color.rgb * texCol;
  vec3 lit = base * (0.48 + 0.22 * hemi + 0.38 * diff);
  gl_FragColor = vec4(lit, 1.0);
}`;

const INTERNAL_GBUFFER_VSH = `
attribute vec3 in_Position;
attribute vec3 in_Normal;
uniform mat4 u_mvp;
uniform mat4 u_mv;
varying vec3 v_viewNormal;
varying float v_viewDepth;
void main() {
  vec4 viewPos = u_mv * vec4(in_Position, 1.0);
  v_viewDepth = viewPos.z;
  v_viewNormal = normalize(mat3(u_mv) * in_Normal);
  gl_Position = u_mvp * vec4(in_Position, 1.0);
}`;

const INTERNAL_GBUFFER_FSH = `
precision mediump float;
uniform float u_depthRange;
varying vec3 v_viewNormal;
varying float v_viewDepth;
void main() {
  float nLen = length(v_viewNormal);
  vec3 n = (nLen > 0.0001) ? (v_viewNormal / nLen) : vec3(0.0, 0.0, -1.0);
  if (n.z > 0.0) n = -n;
  float depthNorm = clamp(v_viewDepth / max(u_depthRange, 1.0), 0.0, 1.0);
  float dHigh = floor(depthNorm * 255.0) / 255.0;
  float dLow = clamp((depthNorm - dHigh) * 255.0, 0.0, 1.0);
  gl_FragColor = vec4(n.x * 0.5 + 0.5, n.y * 0.5 + 0.5, dHigh, dLow);
}`;

const INTERNAL_SHADOW_VSH = `
attribute vec3 in_Position;
uniform mat4 u_mvp;
uniform mat4 u_mv;
varying float v_depth;
void main() {
  vec4 lp = u_mv * vec4(in_Position, 1.0);
  v_depth = lp.z;
  gl_Position = u_mvp * vec4(in_Position, 1.0);
}`;

const INTERNAL_SHADOW_FSH = `
precision mediump float;
uniform float u_shadowDepthRange;
varying float v_depth;
void main() {
  float d = clamp(v_depth / max(u_shadowDepthRange, 1.0), 0.0, 1.0);
  float r = floor(d * 255.0) / 255.0;
  float g = floor((d - r) * 255.0 * 255.0) / 255.0;
  float b = clamp(((d - r) * 255.0 - g) * 255.0, 0.0, 1.0);
  gl_FragColor = vec4(r, g, b, 1.0);
}`;

const INTERNAL_BLIT_VSH = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const INTERNAL_BLIT_FSH = `
precision mediump float;
uniform sampler2D u_tex;
varying vec2 v_uv;
void main() {
  gl_FragColor = texture2D(u_tex, v_uv);
}`;

function compileRawShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("Unable to create shader");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || "Compile failed";
    gl.deleteShader(shader);
    throw new Error(log);
  }
  return shader;
}

function createRawProgram(gl: WebGLRenderingContext, vsSource: string, fsSource: string): WebGLProgram {
  const vs = compileRawShader(gl, gl.VERTEX_SHADER, vsSource);
  const fs = compileRawShader(gl, gl.FRAGMENT_SHADER, fsSource);
  const prog = gl.createProgram();
  if (!prog) throw new Error("Unable to create program");
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || "Link failed";
    gl.deleteProgram(prog);
    throw new Error(log);
  }
  return prog;
}

function parseUserCompileLog(stage: "vsh" | "fsh", log: string, injectedLines: number): ShaderCompileError {
  for (const line of log.split(/\r?\n/)) {
    const match = line.match(/(?:ERROR|WARNING):\s*\d+:(\d+):\s*(.*)$/i);
    if (match) {
      return {
        stage,
        line: Math.max(1, Number(match[1]) - injectedLines),
        message: match[2] || line
      };
    }
  }
  return { stage, line: null, message: log.trim() || "Shader compilation failed" };
}

type RenderTarget = {
  fbo: WebGLFramebuffer;
  texture: WebGLTexture;
  depthBuffer: WebGLRenderbuffer;
  width: number;
  height: number;
};

function createRenderTarget(gl: WebGLRenderingContext, width: number, height: number, nearest = false): RenderTarget {
  const texture = gl.createTexture()!;
  const filter = nearest ? gl.NEAREST : gl.LINEAR;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

  const depthBuffer = gl.createRenderbuffer()!;
  gl.bindRenderbuffer(gl.RENDERBUFFER, depthBuffer);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, width, height);

  const fbo = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthBuffer);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { fbo, texture, depthBuffer, width, height };
}

function disposeRenderTarget(gl: WebGLRenderingContext, rt: RenderTarget | null) {
  if (!rt) return;
  gl.deleteFramebuffer(rt.fbo);
  gl.deleteTexture(rt.texture);
  gl.deleteRenderbuffer(rt.depthBuffer);
}

export class GmShaderPreview3DEngine {
  readonly canvas: HTMLCanvasElement;
  readonly gl: WebGLRenderingContext;
  private userProgram: WebGLProgram | null = null;
  private uniforms: ShaderUniform[] = [];
  private albedoProgram: WebGLProgram;
  private gbufferProgram: WebGLProgram;
  private shadowProgram: WebGLProgram;
  private blitProgram: WebGLProgram;
  private scene: SceneBuffers;
  private posBuf: WebGLBuffer;
  private normBuf: WebGLBuffer;
  private colBuf: WebGLBuffer;
  private uvBuf: WebGLBuffer;
  private quadPosBuf: WebGLBuffer;
  private quadColBuf: WebGLBuffer;
  private quadUvBuf: WebGLBuffer;
  private spriteTex: WebGLTexture | null = null;
  private fallbackTex: WebGLTexture;
  private hasCustomTex = false;
  private texWidth = 1;
  private texHeight = 1;
  private filter: "nearest" | "linear" = "linear";
  private fixedWidth: number | null = null;
  private fixedHeight: number | null = null;
  private colorRT: RenderTarget | null = null;
  private gbufferRT: RenderTarget | null = null;
  private shadowRT: RenderTarget;
  private effectRT: RenderTarget | null = null;
  private destroyed = false;
  private shaderName = "";
  private vsh = "";
  private fsh = "";

  constructor(canvas: HTMLCanvasElement, preserveDrawingBuffer = false) {
    const gl = canvas.getContext("webgl", {
      alpha: true,
      antialias: true,
      preserveDrawingBuffer
    });
    if (!gl) throw new Error("This browser does not support WebGL1.");
    this.canvas = canvas;
    this.gl = gl;

    this.albedoProgram = createRawProgram(gl, INTERNAL_ALBEDO_VSH, INTERNAL_ALBEDO_FSH);
    this.gbufferProgram = createRawProgram(gl, INTERNAL_GBUFFER_VSH, INTERNAL_GBUFFER_FSH);
    this.shadowProgram = createRawProgram(gl, INTERNAL_SHADOW_VSH, INTERNAL_SHADOW_FSH);
    this.blitProgram = createRawProgram(gl, INTERNAL_BLIT_VSH, INTERNAL_BLIT_FSH);

    this.scene = buildSceneGeometry();
    this.posBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.scene.positions, gl.STATIC_DRAW);

    this.normBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.normBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.scene.normals, gl.STATIC_DRAW);

    this.colBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.scene.colors, gl.STATIC_DRAW);

    this.uvBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.uvBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.scene.uvs, gl.STATIC_DRAW);

    this.quadPosBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadPosBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
      -1, -1, 1, -1, -1, 1,
      -1, 1, 1, -1, 1, 1
    ]), gl.STATIC_DRAW);

    this.quadColBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadColBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
      1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
      1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1
    ]), gl.STATIC_DRAW);

    this.quadUvBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadUvBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
      0, 0, 1, 0, 0, 1,
      0, 1, 1, 0, 1, 1
    ]), gl.STATIC_DRAW);

    this.fallbackTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.fallbackTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));

    this.shadowRT = createRenderTarget(gl, SHADOW_MAP_SIZE, SHADOW_MAP_SIZE, true);
    this.syncCanvasSize();
  }

  setFixedRenderResolution(width: number | null, height: number | null) {
    this.fixedWidth = width && height ? Math.max(16, Math.round(width)) : null;
    this.fixedHeight = width && height ? Math.max(16, Math.round(height)) : null;
    this.syncCanvasSize();
  }

  getRenderResolution() {
    return { width: this.canvas.width, height: this.canvas.height };
  }

  syncCanvasSize() {
    let w: number;
    let h: number;
    if (this.fixedWidth && this.fixedHeight) {
      w = this.fixedWidth;
      h = this.fixedHeight;
    } else {
      const rect = this.canvas.getBoundingClientRect();
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      w = Math.max(16, Math.round(Math.max(1, rect.width || this.canvas.clientWidth || 1) * dpr));
      h = Math.max(16, Math.round(Math.max(1, rect.height || this.canvas.clientHeight || 1) * dpr));
    }
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    this.ensureScreenTargets(w, h);
  }

  private ensureScreenTargets(w: number, h: number) {
    if (!this.colorRT || this.colorRT.width !== w || this.colorRT.height !== h) {
      disposeRenderTarget(this.gl, this.colorRT);
      disposeRenderTarget(this.gl, this.gbufferRT);
      disposeRenderTarget(this.gl, this.effectRT);
      this.colorRT = createRenderTarget(this.gl, w, h, false);
      this.gbufferRT = createRenderTarget(this.gl, w, h, true);
      this.effectRT = createRenderTarget(this.gl, w, h, false);
    }
  }

  setTexture(image: TexImageSource, width: number, height: number) {
    const gl = this.gl;
    if (this.spriteTex) gl.deleteTexture(this.spriteTex);
    this.spriteTex = gl.createTexture();
    if (!this.spriteTex) return;
    this.hasCustomTex = true;
    this.texWidth = Math.max(1, width);
    this.texHeight = Math.max(1, height);
    gl.bindTexture(gl.TEXTURE_2D, this.spriteTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const f = this.filter === "nearest" ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  }

  clearTexture() {
    if (this.spriteTex) this.gl.deleteTexture(this.spriteTex);
    this.spriteTex = null;
    this.hasCustomTex = false;
    this.texWidth = 1;
    this.texHeight = 1;
  }

  setFilter(filter: "nearest" | "linear") {
    this.filter = filter;
    if (!this.spriteTex) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.spriteTex);
    const f = filter === "nearest" ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
  }

  recompile(vertexSource: string, fragmentSource: string, shaderName = ""): ShaderCompileResult {
    if (this.destroyed) {
      return { success: false, uniforms: [], error: { stage: "vsh", line: null, message: "Preview engine destroyed" } };
    }
    this.shaderName = shaderName;
    this.vsh = vertexSource;
    this.fsh = fragmentSource;
    const gl = this.gl;
    const vertex = injectVertexPreamble(vertexSource);
    const fragment = injectFragmentPreamble(fragmentSource);
    let vs: WebGLShader | null = null;
    let fs: WebGLShader | null = null;
    let prog: WebGLProgram | null = null;
    try {
      vs = gl.createShader(gl.VERTEX_SHADER);
      if (!vs) throw new Error("Unable to create vertex shader");
      gl.shaderSource(vs, vertex.source);
      gl.compileShader(vs);
      if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
        throw parseUserCompileLog("vsh", gl.getShaderInfoLog(vs) || "Vertex compile failed", vertex.injectedLines);
      }

      fs = gl.createShader(gl.FRAGMENT_SHADER);
      if (!fs) throw new Error("Unable to create fragment shader");
      gl.shaderSource(fs, fragment.source);
      gl.compileShader(fs);
      if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
        throw parseUserCompileLog("fsh", gl.getShaderInfoLog(fs) || "Fragment compile failed", fragment.injectedLines);
      }

      prog = gl.createProgram();
      if (!prog) throw new Error("Unable to create WebGL program");
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        throw { stage: "vsh", line: null, message: gl.getProgramInfoLog(prog) || "Shader link failed" } as ShaderCompileError;
      }
    } catch (error) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      if (prog) gl.deleteProgram(prog);
      const compileError = error as ShaderCompileError;
      return {
        success: false,
        uniforms: this.uniforms,
        error: compileError.stage ? compileError : { stage: "vsh", line: null, message: String(error) }
      };
    }

    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (this.userProgram) gl.deleteProgram(this.userProgram);
    this.userProgram = prog;
    this.uniforms = parseShaderUniforms(vertexSource, fragmentSource);
    return { success: true, uniforms: this.uniforms, error: null };
  }

  private bindSceneAttribs(prog: WebGLProgram) {
    const gl = this.gl;
    const bind = (name: string, buf: WebGLBuffer, size: number) => {
      const loc = gl.getAttribLocation(prog, name);
      if (loc < 0) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
    };
    bind("in_Position", this.posBuf, 3);
    bind("in_Normal", this.normBuf, 3);
    bind("in_Colour", this.colBuf, 4);
    bind("in_TextureCoord", this.uvBuf, 2);
  }

  private computeTransforms(camera: Shader3DCameraState, light: Shader3DLightState, aspect: number) {
    const target: Vec3 = [0, -24, 8];
    const yaw = (camera.yaw * Math.PI) / 180;
    const pitch = (Math.max(-5, Math.min(82, camera.pitch)) * Math.PI) / 180;
    const dist = Math.max(40, Math.min(500, camera.distance));
    const eye: Vec3 = [
      target[0] + dist * Math.cos(pitch) * Math.sin(yaw),
      target[1] - dist * Math.sin(pitch),
      target[2] - dist * Math.cos(pitch) * Math.cos(yaw)
    ];

    const world = mat4Identity();
    const view = mat4LookAtGm(eye, target);
    const projGL = mat4PerspectiveGm(50, aspect, 8, 900, -1); // WebGL upright screen
    const projScalePos: [number, number] = [projGL[0], -projGL[5]]; // matches shdSSAO/shdDirLight getViewPos
    const worldView = mat4Mul(view, world);
    const wvp = mat4Mul(projGL, worldView);

    const az = (light.azimuth * Math.PI) / 180;
    const el = (Math.max(10, Math.min(85, light.elevation)) * Math.PI) / 180;
    // Direction TO the light in world space (Y-down: above is negative Y)
    const lightDirWorld: Vec3 = vecNorm([
      Math.cos(el) * Math.sin(az),
      -Math.sin(el),
      -Math.cos(el) * Math.cos(az)
    ]);
    const lightEye: Vec3 = [
      target[0] + lightDirWorld[0] * 210,
      target[1] + lightDirWorld[1] * 210,
      target[2] + lightDirWorld[2] * 210
    ];
    const lightView = mat4LookAtGm(lightEye, target);
    // Render shadow map with yFlip=+1, pass u_lightProj with yFlip=-1 so GM shadowUv.y=0.5-ndc.y*0.5 hits exact texel.
    const lightProjGL = mat4OrthoGm(260, 260, 20, 420, 1);
    const lightProjGm = mat4OrthoGm(260, 260, 20, 420, -1);
    const lightMvp = mat4Mul(lightProjGL, lightView);
    const viewToLightView = mat4Mul(lightView, mat4InvertRigid(view));
    const lightDirView = vecNorm(mat4TransformDir(view, lightDirWorld));
    const upDirView = vecNorm(mat4TransformDir(view, [0, -1, 0]));

    return {
      world,
      view,
      projGL,
      worldView,
      wvp,
      projScalePos,
      lightDirWorld,
      lightView,
      lightMvp,
      lightProjGm,
      viewToLightView,
      lightDirView,
      upDirView
    };
  }

  render(
    values: Record<string, number | number[]>,
    elapsedSeconds: number,
    options: Shader3DRenderOptions = {}
  ) {
    if (this.destroyed) return;
    const gl = this.gl;
    this.syncCanvasSize();
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (!this.colorRT || !this.gbufferRT || !this.effectRT) return;

    const camera = options.camera || DEFAULT_SHADER_3D_CAMERA;
    const light = options.light || DEFAULT_SHADER_3D_LIGHT;
    const depthRange = Number(values.u_depthRange) > 1 ? Number(values.u_depthRange) : (options.depthRange ?? DEFAULT_DEPTH_RANGE);
    const shadowDepthRange = Number(values.u_shadowDepthRange) > 1 ? Number(values.u_shadowDepthRange) : (options.shadowDepthRange ?? DEFAULT_SHADOW_DEPTH_RANGE);

    const detected = detectShader3DSettings(this.shaderName, this.vsh, this.fsh);
    const passMode = options.passMode && options.passMode !== "auto" ? options.passMode : detected.passMode;
    const baseBuffer = options.baseBuffer ?? detected.baseBuffer;
    const composite = options.composite ?? detected.composite;

    const xf = this.computeTransforms(camera, light, w / Math.max(1, h));

    gl.disable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.disable(gl.BLEND);

    // 1. Render Albedo color scene
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.colorRT.fbo);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0.11, 0.13, 0.17, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.albedoProgram);
    this.bindSceneAttribs(this.albedoProgram);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.albedoProgram, "u_mvp"), false, xf.wvp);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.albedoProgram, "u_world"), false, xf.world);
    gl.uniform3f(gl.getUniformLocation(this.albedoProgram, "u_lightDir"), xf.lightDirWorld[0], xf.lightDirWorld[1], xf.lightDirWorld[2]);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.hasCustomTex && this.spriteTex ? this.spriteTex : this.fallbackTex);
    gl.uniform1i(gl.getUniformLocation(this.albedoProgram, "u_tex"), 0);
    gl.uniform1f(gl.getUniformLocation(this.albedoProgram, "u_useTex"), this.hasCustomTex ? 0.45 : 0.0);
    gl.drawArrays(gl.TRIANGLES, 0, this.scene.vertexCount);

    // 2. Render G-Buffer (RG = view-space normal XY facing -Z, BA = 16-bit depth)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.gbufferRT.fbo);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0.5, 0.5, 1.0, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.gbufferProgram);
    this.bindSceneAttribs(this.gbufferProgram);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.gbufferProgram, "u_mvp"), false, xf.wvp);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.gbufferProgram, "u_mv"), false, xf.worldView);
    gl.uniform1f(gl.getUniformLocation(this.gbufferProgram, "u_depthRange"), depthRange);
    gl.drawArrays(gl.TRIANGLES, 0, this.scene.vertexCount);

    // 3. Render Shadow Depth Map (24-bit packed depth from directional light)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowRT.fbo);
    gl.viewport(0, 0, SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
    gl.clearColor(1.0, 1.0, 1.0, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.shadowProgram);
    this.bindSceneAttribs(this.shadowProgram);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.shadowProgram, "u_mvp"), false, xf.lightMvp);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.shadowProgram, "u_mv"), false, xf.lightView);
    gl.uniform1f(gl.getUniformLocation(this.shadowProgram, "u_shadowDepthRange"), shadowDepthRange);
    gl.drawArrays(gl.TRIANGLES, 0, this.scene.vertexCount);

    // Fallback if user shader hasn't compiled cleanly
    if (!this.userProgram) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h);
      this.blitTexture(this.colorRT.texture);
      return;
    }

    const bindUserUniforms = (prog: WebGLProgram) => {
      const id = mat4Identity();
      const matrices: Float32Array[] = passMode === "post"
        ? [xf.view, xf.projGL, id, id, id]
        : [xf.view, xf.projGL, xf.world, xf.worldView, xf.wvp];
      const packed = new Float32Array(80);
      matrices.forEach((m, i) => packed.set(m, i * 16));
      const mArr = gl.getUniformLocation(prog, "gm_Matrices");
      if (mArr) gl.uniformMatrix4fv(mArr, false, packed);
      matrices.forEach((m, i) => {
        const loc = gl.getUniformLocation(prog, `gm_Matrices[${i}]`);
        if (loc) gl.uniformMatrix4fv(loc, false, m);
      });

      const baseTexUnit = 0;
      const gbufTexUnit = 1;
      const shadowTexUnit = 2;
      gl.activeTexture(gl.TEXTURE0 + gbufTexUnit);
      gl.bindTexture(gl.TEXTURE_2D, this.gbufferRT!.texture);
      gl.activeTexture(gl.TEXTURE0 + shadowTexUnit);
      gl.bindTexture(gl.TEXTURE_2D, this.shadowRT.texture);
      gl.activeTexture(gl.TEXTURE0 + baseTexUnit);
      if (passMode === "post") {
        const targetTex = baseBuffer === "gbuffer" ? this.gbufferRT!.texture
          : baseBuffer === "shadow" ? this.shadowRT.texture
          : this.colorRT!.texture;
        gl.bindTexture(gl.TEXTURE_2D, targetTex);
      } else {
        gl.bindTexture(gl.TEXTURE_2D, this.hasCustomTex && this.spriteTex ? this.spriteTex : this.fallbackTex);
      }
      const baseLoc = gl.getUniformLocation(prog, "gm_BaseTexture");
      if (baseLoc) gl.uniform1i(baseLoc, baseTexUnit);

      for (const uniform of this.uniforms) {
        if (uniform.name.startsWith("gm_")) continue;
        const loc = gl.getUniformLocation(prog, uniform.name);
        if (!loc) continue;
        const n = uniform.name.toLowerCase();
        if (uniform.type === "sampler2D") {
          if (n.includes("shadow")) gl.uniform1i(loc, shadowTexUnit);
          else if (n.includes("gbuf")) gl.uniform1i(loc, gbufTexUnit);
          else gl.uniform1i(loc, baseTexUnit);
          continue;
        }
        if (uniform.type === "mat4") {
          if (n === "u_viewtolightview") gl.uniformMatrix4fv(loc, false, xf.viewToLightView);
          else if (n === "u_lightproj") gl.uniformMatrix4fv(loc, false, xf.lightProjGm);
          else if (n === "u_lightviewproj") gl.uniformMatrix4fv(loc, false, mat4Mul(xf.lightProjGm, xf.lightView));
          else if (n === "u_viewmatrix") gl.uniformMatrix4fv(loc, false, xf.view);
          else if (n === "u_projmatrix") gl.uniformMatrix4fv(loc, false, xf.projGL);
          continue;
        }
        if (uniform.category === "time") { gl.uniform1f(loc, elapsedSeconds); continue; }
        if (uniform.category === "resolution") { gl.uniform2f(loc, w, h); continue; }
        if (uniform.category === "texel") {
          gl.uniform2f(loc, 1 / Math.max(1, passMode === "post" ? w : this.texWidth), 1 / Math.max(1, passMode === "post" ? h : this.texHeight));
          continue;
        }
        if (uniform.category === "timeDelta") { gl.uniform1f(loc, 1 / 60); continue; }
        if (uniform.category === "frame") { gl.uniform1f(loc, Math.floor(elapsedSeconds * 60)); continue; }
        if (n === "u_projscale") { gl.uniform2f(loc, xf.projScalePos[0], xf.projScalePos[1]); continue; }
        if (n === "u_lightdirview") { gl.uniform3f(loc, xf.lightDirView[0], xf.lightDirView[1], xf.lightDirView[2]); continue; }
        if (n === "u_updirview") { gl.uniform3f(loc, xf.upDirView[0], xf.upDirView[1], xf.upDirView[2]); continue; }
        if (n === "u_shadowtexelsize") { gl.uniform2f(loc, 1 / SHADOW_MAP_SIZE, 1 / SHADOW_MAP_SIZE); continue; }
        if (n === "u_direction") {
          const val = values[uniform.name];
          if (Array.isArray(val) && (val[0] || val[1])) gl.uniform2f(loc, val[0], val[1]);
          else gl.uniform2f(loc, 1 / Math.max(1, w), 0);
          continue;
        }
        const raw = values[uniform.name];
        const value = raw !== undefined ? raw : defaultShaderUniformValue(uniform);
        if (uniform.type === "float" && typeof value === "number") gl.uniform1f(loc, value);
        else if (uniform.type === "int" && typeof value === "number") gl.uniform1i(loc, Math.round(value));
        else if (uniform.type === "vec2" && Array.isArray(value)) gl.uniform2f(loc, value[0] ?? 0, value[1] ?? 0);
        else if (uniform.type === "vec3" && Array.isArray(value)) gl.uniform3f(loc, value[0] ?? 0, value[1] ?? 0, value[2] ?? 0);
        else if (uniform.type === "vec4" && Array.isArray(value)) gl.uniform4f(loc, value[0] ?? 0, value[1] ?? 0, value[2] ?? 0, value[3] ?? 1);
      }
    };

    if (passMode === "mesh") {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h);
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.clearColor(0.11, 0.13, 0.17, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.useProgram(this.userProgram);
      this.bindSceneAttribs(this.userProgram);
      bindUserUniforms(this.userProgram);
      gl.drawArrays(gl.TRIANGLES, 0, this.scene.vertexCount);
      return;
    }

    // Post-processing pass
    const renderPostQuad = () => {
      gl.useProgram(this.userProgram!);
      const bindQuad = (name: string, buf: WebGLBuffer, size: number) => {
        const loc = gl.getAttribLocation(this.userProgram!, name);
        if (loc < 0) return;
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
      };
      bindQuad("in_Position", this.quadPosBuf, 2);
      bindQuad("in_Colour", this.quadColBuf, 4);
      bindQuad("in_TextureCoord", this.quadUvBuf, 2);
      bindUserUniforms(this.userProgram!);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    };

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.DEPTH_TEST);
    if (composite === "raw") {
      gl.disable(gl.BLEND);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      renderPostQuad();
    } else {
      // Draw color scene first, then composite user shader output over it
      gl.disable(gl.BLEND);
      this.blitTexture(this.colorRT.texture);
      gl.enable(gl.BLEND);
      if (composite === "multiply") gl.blendFunc(gl.DST_COLOR, gl.ZERO);
      else gl.blendFunc(gl.ONE, gl.ONE);
      renderPostQuad();
      gl.disable(gl.BLEND);
    }
  }

  private blitTexture(texture: WebGLTexture) {
    const gl = this.gl;
    gl.useProgram(this.blitProgram);
    const loc = gl.getAttribLocation(this.blitProgram, "a_pos");
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadPosBuf);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(gl.getUniformLocation(this.blitProgram, "u_tex"), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    const gl = this.gl;
    if (this.userProgram) gl.deleteProgram(this.userProgram);
    gl.deleteProgram(this.albedoProgram);
    gl.deleteProgram(this.gbufferProgram);
    gl.deleteProgram(this.shadowProgram);
    gl.deleteProgram(this.blitProgram);
    gl.deleteBuffer(this.posBuf);
    gl.deleteBuffer(this.normBuf);
    gl.deleteBuffer(this.colBuf);
    gl.deleteBuffer(this.uvBuf);
    gl.deleteBuffer(this.quadPosBuf);
    gl.deleteBuffer(this.quadColBuf);
    gl.deleteBuffer(this.quadUvBuf);
    if (this.spriteTex) gl.deleteTexture(this.spriteTex);
    gl.deleteTexture(this.fallbackTex);
    disposeRenderTarget(gl, this.colorRT);
    disposeRenderTarget(gl, this.gbufferRT);
    disposeRenderTarget(gl, this.shadowRT);
    disposeRenderTarget(gl, this.effectRT);
  }
}

// ---------- Offscreen PNG Capture for Project Agent shader_preview ----------

export type ShaderPreviewCaptureRequest = {
  shaderName: string;
  vsh: string;
  fsh: string;
  mode?: "auto" | ShaderPreviewMode;
  passMode?: Shader3DPassMode;
  baseBuffer?: Shader3DBaseBuffer;
  composite?: Shader3DComposite;
  width?: number;
  height?: number;
  elapsed?: number;
  uniforms?: Record<string, number | number[]>;
  camera?: Partial<Shader3DCameraState>;
  light?: Partial<Shader3DLightState>;
};

export type ShaderPreviewCaptureResult = {
  ok: boolean;
  pngBase64?: string;
  width: number;
  height: number;
  mode: ShaderPreviewMode;
  passMode: "2d" | "mesh" | "post";
  baseBuffer?: Shader3DBaseBuffer;
  composite?: Shader3DComposite;
  compileError?: ShaderCompileError | null;
  stats?: {
    meanBrightness: number;
    stdBrightness: number;
    opaqueRatio: number;
    looksFlat: boolean;
  };
};

export function captureShaderPreviewPng(req: ShaderPreviewCaptureRequest): ShaderPreviewCaptureResult {
  const width = Math.max(64, Math.min(480, Math.round(req.width || 320)));
  const height = Math.max(64, Math.min(360, Math.round(req.height || 216)));
  const detected = detectShader3DSettings(req.shaderName, req.vsh, req.fsh);
  const mode: ShaderPreviewMode = req.mode === "2d" ? "2d"
    : req.mode === "3d" ? "3d"
    : (detected.passMode === "post" || /gbuffer|shadow|ssao|light|3d/i.test(req.shaderName) || /\bin_Normal\b/.test(req.vsh)) ? "3d" : "2d";

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;

  if (mode === "2d") {
    const engine = new GmShaderPreviewEngine(canvas, true);
    try {
      engine.setFixedRenderResolution(width, height);
      const card = document.createElement("canvas");
      card.width = 256;
      card.height = 256;
      const c2d = card.getContext("2d");
      if (c2d) {
        const g = c2d.createLinearGradient(0, 0, 256, 256);
        g.addColorStop(0, "#182033"); g.addColorStop(0.35, "#43A7A0"); g.addColorStop(0.7, "#F2C14E"); g.addColorStop(1, "#C65B87");
        c2d.fillStyle = g; c2d.fillRect(0, 0, 256, 256);
        c2d.fillStyle = "rgba(255,255,255,.9)"; c2d.fillRect(28, 28, 200, 200);
        c2d.fillStyle = "#23252B"; c2d.fillRect(48, 48, 160, 160);
        c2d.fillStyle = "#E86A92"; c2d.beginPath(); c2d.arc(128, 128, 58, 0, Math.PI * 2); c2d.fill();
        c2d.fillStyle = "#78D4FF"; c2d.fillRect(112, 112, 32, 32);
        engine.setTexture(card, 256, 256);
      }
      const compiled = engine.recompile(req.vsh, req.fsh);
      if (!compiled.success) {
        return { ok: false, width, height, mode, passMode: "2d", compileError: compiled.error };
      }
      const values: Record<string, number | number[]> = {};
      for (const u of compiled.uniforms) {
        if (u.category === "custom") values[u.name] = defaultShaderUniformValue(u);
      }
      Object.assign(values, req.uniforms || {});
      engine.render(values, Number(req.elapsed) || 0);
      return finalizeCanvasCapture(canvas, engine.gl, width, height, "2d", "2d");
    } finally {
      engine.destroy();
    }
  }

  const engine = new GmShaderPreview3DEngine(canvas, true);
  try {
    engine.setFixedRenderResolution(width, height);
    const compiled = engine.recompile(req.vsh, req.fsh, req.shaderName);
    if (!compiled.success) {
      return { ok: false, width, height, mode, passMode: detected.passMode, compileError: compiled.error };
    }
    const passMode = req.passMode && req.passMode !== "auto" ? req.passMode : detected.passMode;
    const baseBuffer = req.baseBuffer ?? detected.baseBuffer;
    const composite = req.composite ?? detected.composite;
    const values: Record<string, number | number[]> = {};
    for (const u of compiled.uniforms) {
      if (u.category === "custom") values[u.name] = defaultShaderUniformValue(u);
    }
    Object.assign(values, req.uniforms || {});
    engine.render(values, Number(req.elapsed) || 0, {
      passMode,
      baseBuffer,
      composite,
      camera: { ...DEFAULT_SHADER_3D_CAMERA, ...(req.camera || {}) },
      light: { ...DEFAULT_SHADER_3D_LIGHT, ...(req.light || {}) }
    });
    return finalizeCanvasCapture(canvas, engine.gl, width, height, "3d", passMode, baseBuffer, composite);
  } finally {
    engine.destroy();
  }
}

function finalizeCanvasCapture(
  canvas: HTMLCanvasElement,
  gl: WebGLRenderingContext,
  width: number,
  height: number,
  mode: ShaderPreviewMode,
  passMode: "2d" | "mesh" | "post",
  baseBuffer?: Shader3DBaseBuffer,
  composite?: Shader3DComposite
): ShaderPreviewCaptureResult {
  const pixels = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  const count = width * height;
  let sum = 0;
  let sumSq = 0;
  let opaque = 0;
  for (let i = 0; i < count; i++) {
    const r = pixels[i * 4];
    const g = pixels[i * 4 + 1];
    const b = pixels[i * 4 + 2];
    const a = pixels[i * 4 + 3];
    if (a > 12) opaque++;
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    sum += lum;
    sumSq += lum * lum;
  }
  const mean = sum / count;
  const variance = Math.max(0, sumSq / count - mean * mean);
  const std = Math.sqrt(variance);
  const dataUrl = canvas.toDataURL("image/png");
  const pngBase64 = dataUrl.replace(/^data:image\/png;base64,/, "");
  return {
    ok: true,
    pngBase64,
    width,
    height,
    mode,
    passMode,
    baseBuffer,
    composite,
    compileError: null,
    stats: {
      meanBrightness: Number(mean.toFixed(4)),
      stdBrightness: Number(std.toFixed(4)),
      opaqueRatio: Number((opaque / count).toFixed(4)),
      looksFlat: std < 0.015
    }
  };
}
