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

function parseCompileLog(stage: "vsh" | "fsh", log: string, injectedLines: number): ShaderCompileError {
  const lines = log.split(/\r?\n/);
  for (const line of lines) {
    const match = line.match(/(?:ERROR|WARNING):\s*\d+:(\d+):\s*(.*)$/i);
    if (match) {
      const reported = Number(match[1]);
      return {
        stage,
        line: Math.max(1, reported - injectedLines),
        message: match[2] || line
      };
    }
  }
  return { stage, line: null, message: log.trim() || "Shader compilation failed" };
}

function compileShader(gl: WebGLRenderingContext, type: number, stage: "vsh" | "fsh", source: string, injectedLines: number) {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("Unable to create WebGL shader");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || "Shader compilation failed";
    gl.deleteShader(shader);
    throw parseCompileLog(stage, log, injectedLines);
  }
  return shader;
}

export class GmShaderPreviewEngine {
  readonly canvas: HTMLCanvasElement;
  readonly gl: WebGLRenderingContext;
  private program: WebGLProgram | null = null;
  private vertexBuffer: WebGLBuffer | null = null;
  private colourBuffer: WebGLBuffer | null = null;
  private texcoordBuffer: WebGLBuffer | null = null;
  private texture: WebGLTexture | null = null;
  private fallbackTexture: WebGLTexture | null = null;
  private textureWidth = 1;
  private textureHeight = 1;
  private filter: "nearest" | "linear" = "nearest";
  private uniforms: ShaderUniform[] = [];
  private mouse = [0, 0, 0, 0];
  private destroyed = false;
  private fixedRenderWidth: number | null = null;
  private fixedRenderHeight: number | null = null;

  constructor(canvas: HTMLCanvasElement, preserveDrawingBuffer = false) {
    const gl = canvas.getContext("webgl", {
      alpha: true,
      antialias: false,
      preserveDrawingBuffer
    });
    if (!gl) throw new Error("This browser does not support WebGL1.");
    this.canvas = canvas;
    this.gl = gl;
    this.ensureBuffers();
    this.ensureFallbackTexture();
  }

  syncCanvasSize() {
    if (this.fixedRenderWidth && this.fixedRenderHeight) {
      if (this.canvas.width !== this.fixedRenderWidth) this.canvas.width = this.fixedRenderWidth;
      if (this.canvas.height !== this.fixedRenderHeight) this.canvas.height = this.fixedRenderHeight;
      this.gl.viewport(0, 0, this.fixedRenderWidth, this.fixedRenderHeight);
      return;
    }
    const rect = this.canvas.getBoundingClientRect();
    const cssWidth = Math.max(1, rect.width || this.canvas.clientWidth || 1);
    const cssHeight = Math.max(1, rect.height || this.canvas.clientHeight || 1);
    const pixelRatio = Math.max(1, window.devicePixelRatio || 1);
    const pixelWidth = Math.max(1, Math.round(cssWidth * pixelRatio));
    const pixelHeight = Math.max(1, Math.round(cssHeight * pixelRatio));
    if (this.canvas.width !== pixelWidth) this.canvas.width = pixelWidth;
    if (this.canvas.height !== pixelHeight) this.canvas.height = pixelHeight;
    this.gl.viewport(0, 0, pixelWidth, pixelHeight);
  }

  setFixedRenderResolution(width: number | null, height: number | null) {
    this.fixedRenderWidth = width && height ? Math.max(1, Math.round(width)) : null;
    this.fixedRenderHeight = width && height ? Math.max(1, Math.round(height)) : null;
    this.syncCanvasSize();
  }

  getRenderResolution() {
    return { width: this.canvas.width, height: this.canvas.height };
  }

  recompile(vertexSource: string, fragmentSource: string): ShaderCompileResult {
    if (this.destroyed) return { success: false, uniforms: [], error: { stage: "vsh", line: null, message: "Preview engine is destroyed" } };
    const gl = this.gl;
    const vertex = injectVertexPreamble(vertexSource);
    const fragment = injectFragmentPreamble(fragmentSource);
    let vertexShader: WebGLShader | null = null;
    let fragmentShader: WebGLShader | null = null;
    let nextProgram: WebGLProgram | null = null;
    try {
      vertexShader = compileShader(gl, gl.VERTEX_SHADER, "vsh", vertex.source, vertex.injectedLines);
      fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, "fsh", fragment.source, fragment.injectedLines);
      nextProgram = gl.createProgram();
      if (!nextProgram) throw new Error("Unable to create WebGL program");
      gl.attachShader(nextProgram, vertexShader);
      gl.attachShader(nextProgram, fragmentShader);
      gl.linkProgram(nextProgram);
      if (!gl.getProgramParameter(nextProgram, gl.LINK_STATUS)) {
        throw { stage: "vsh", line: null, message: gl.getProgramInfoLog(nextProgram) || "Shader linking failed" } as ShaderCompileError;
      }
    } catch (error) {
      if (vertexShader) gl.deleteShader(vertexShader);
      if (fragmentShader) gl.deleteShader(fragmentShader);
      if (nextProgram) gl.deleteProgram(nextProgram);
      const compileError = error as ShaderCompileError;
      return {
        success: false,
        uniforms: this.uniforms,
        error: compileError.stage ? compileError : { stage: "vsh", line: null, message: String(error) }
      };
    }

    if (vertexShader) gl.deleteShader(vertexShader);
    if (fragmentShader) gl.deleteShader(fragmentShader);
    if (this.program) gl.deleteProgram(this.program);
    this.program = nextProgram;
    this.uniforms = parseShaderUniforms(vertexSource, fragmentSource);
    this.ensureBuffers();
    return { success: true, uniforms: this.uniforms, error: null };
  }

  private ensureBuffers() {
    const gl = this.gl;
    if (!this.vertexBuffer) this.vertexBuffer = gl.createBuffer();
    if (!this.colourBuffer) this.colourBuffer = gl.createBuffer();
    if (!this.texcoordBuffer) this.texcoordBuffer = gl.createBuffer();
  }

  private ensureFallbackTexture() {
    const gl = this.gl;
    if (this.fallbackTexture) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.fallbackTexture);
      return;
    }
    const texture = gl.createTexture();
    if (!texture) return;
    this.fallbackTexture = texture;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
  }

  setTexture(image: TexImageSource, width: number, height: number) {
    const gl = this.gl;
    if (this.texture) gl.deleteTexture(this.texture);
    const texture = gl.createTexture();
    if (!texture) return;
    this.texture = texture;
    this.textureWidth = Math.max(1, width);
    this.textureHeight = Math.max(1, height);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.applyFilter();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  }

  setFilter(filter: "nearest" | "linear") {
    this.filter = filter;
    this.applyFilter();
  }

  setMouse(mouse: [number, number, number, number]) {
    this.mouse = mouse;
  }

  private applyFilter() {
    if (!this.texture) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    const filter = this.filter === "nearest" ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  }

  clearTexture() {
    if (this.texture) this.gl.deleteTexture(this.texture);
    this.texture = null;
    this.textureWidth = 1;
    this.textureHeight = 1;
    this.ensureFallbackTexture();
  }

  render(values: Record<string, number | number[]>, elapsedSeconds: number) {
    if (this.destroyed || !this.program) return;
    const gl = this.gl;
    this.syncCanvasSize();
    const pixelWidth = this.canvas.width;
    const pixelHeight = this.canvas.height;
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
      -1, -1, 0, 1, -1, 0, -1, 1, 0,
      -1, 1, 0, 1, -1, 0, 1, 1, 0
    ]), gl.DYNAMIC_DRAW);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.colourBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
      1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
      1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1
    ]), gl.DYNAMIC_DRAW);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.texcoordBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
      0, 0, 1, 0, 0, 1,
      0, 1, 1, 0, 1, 1
    ]), gl.DYNAMIC_DRAW);

    const bindAttribute = (name: string, buffer: WebGLBuffer | null, size: number) => {
      const location = gl.getAttribLocation(this.program as WebGLProgram, name);
      if (location < 0) return;
      if (!buffer) {
        gl.disableVertexAttribArray(location);
        return;
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, 0, 0);
    };
    bindAttribute("in_Position", this.vertexBuffer, 3);
    const colourLocation = gl.getAttribLocation(this.program as WebGLProgram, "in_Colour");
    if (colourLocation >= 0 && this.colourBuffer) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.colourBuffer);
      gl.enableVertexAttribArray(colourLocation);
      gl.vertexAttribPointer(colourLocation, 4, gl.FLOAT, false, 0, 0);
    } else if (colourLocation >= 0) {
      gl.disableVertexAttribArray(colourLocation);
      gl.vertexAttrib4f(colourLocation, 1, 1, 1, 1);
    }
    bindAttribute("in_TextureCoord", this.texcoordBuffer, 2);

    const identity = new Float32Array([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1
    ]);
    const matricesIdentity = new Float32Array(80);
    for (let index = 0; index < 5; index++) matricesIdentity.set(identity, index * 16);
    const matrices = gl.getUniformLocation(this.program, "gm_Matrices");
    if (matrices) gl.uniformMatrix4fv(matrices, false, matricesIdentity);
    for (let index = 0; index < 5; index++) {
      const matrix = gl.getUniformLocation(this.program, `gm_Matrices[${index}]`);
      if (matrix) gl.uniformMatrix4fv(matrix, false, identity);
    }

    this.ensureFallbackTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture || this.fallbackTexture);
    const baseTexture = gl.getUniformLocation(this.program, "gm_BaseTexture");
    if (baseTexture) gl.uniform1i(baseTexture, 0);

    for (const uniform of this.uniforms) {
      if (uniform.name.startsWith("gm_")) continue;
      const location = gl.getUniformLocation(this.program, uniform.name);
      if (!location) continue;
      if (uniform.category === "time") {
        gl.uniform1f(location, elapsedSeconds);
        continue;
      }
      if (uniform.category === "resolution") {
        gl.uniform2f(location, pixelWidth, pixelHeight);
        continue;
      }
      if (uniform.category === "texel") {
        gl.uniform2f(location, 1 / this.textureWidth, 1 / this.textureHeight);
        continue;
      }
      if (uniform.category === "mouse") {
        gl.uniform4f(location, this.mouse[0], this.mouse[1], this.mouse[2], this.mouse[3]);
        continue;
      }
      if (uniform.category === "timeDelta") {
        gl.uniform1f(location, 1 / 60);
        continue;
      }
      if (uniform.category === "frame") {
        gl.uniform1f(location, Math.floor(elapsedSeconds * 60));
        continue;
      }
      const value = values[uniform.name];
      if (uniform.type === "float" && typeof value === "number") gl.uniform1f(location, value);
      else if (uniform.type === "int" && typeof value === "number") gl.uniform1i(location, Math.round(value));
      else if (uniform.type === "vec2" && Array.isArray(value)) gl.uniform2f(location, value[0] ?? 0, value[1] ?? 0);
      else if (uniform.type === "vec3" && Array.isArray(value)) gl.uniform3f(location, value[0] ?? 0, value[1] ?? 0, value[2] ?? 0);
      else if (uniform.type === "vec4" && Array.isArray(value)) gl.uniform4f(location, value[0] ?? 0, value[1] ?? 0, value[2] ?? 0, value[3] ?? 1);
    }

    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.program) this.gl.deleteProgram(this.program);
    if (this.vertexBuffer) this.gl.deleteBuffer(this.vertexBuffer);
    if (this.colourBuffer) this.gl.deleteBuffer(this.colourBuffer);
    if (this.texcoordBuffer) this.gl.deleteBuffer(this.texcoordBuffer);
    if (this.texture) this.gl.deleteTexture(this.texture);
    if (this.fallbackTexture) this.gl.deleteTexture(this.fallbackTexture);
    try { this.gl.getExtension("WEBGL_lose_context")?.loseContext(); } catch {}
  }
}

export function shaderSaveIssue(result: ShaderCompileResult) {
  if (result.success) return null;
  const error = result.error;
  return error ? `.${error.stage} ${error.line ?? ""} · ${error.message}` : "셰이더 컴파일 실패";
}

export function createBuiltInTestTexture(gl: WebGLRenderingContext) {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const context = canvas.getContext("2d");
  if (!context) return null;
  const gradient = context.createLinearGradient(0, 0, 256, 256);
  gradient.addColorStop(0, "#182033");
  gradient.addColorStop(0.35, "#43A7A0");
  gradient.addColorStop(0.7, "#F2C14E");
  gradient.addColorStop(1, "#C65B87");
  context.fillStyle = gradient;
  context.fillRect(0, 0, 256, 256);
  context.fillStyle = "rgba(255,255,255,.9)";
  context.fillRect(28, 28, 200, 200);
  context.fillStyle = "#23252B";
  context.fillRect(48, 48, 160, 160);
  context.fillStyle = "#E86A92";
  context.beginPath();
  context.arc(128, 128, 58, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = "#78D4FF";
  context.fillRect(112, 112, 32, 32);

  const texture = gl.createTexture();
  if (!texture) return null;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
  return texture;
}
