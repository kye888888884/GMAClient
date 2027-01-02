import { abgrUint32ToRgba } from "./particleColors";
import { getBuiltinParticleTextureSource } from "../particleSim";

const MAX_BATCH_PARTICLES = 4096;
const FLOATS_PER_VERTEX = 9; // x, y, u, v, r, g, b, a, tintMode
const VERTICES_PER_PARTICLE = 4;
const INDICES_PER_PARTICLE = 6;
const DEG_TO_RAD = Math.PI / 180;

const VERT_SRC = `
attribute vec2 a_pos;
attribute vec2 a_uv;
attribute vec4 a_color;
attribute float a_tintMode;
uniform vec2 u_resolution;
varying vec2 v_uv;
varying vec4 v_color;
varying float v_tintMode;
void main() {
  vec2 clip = (a_pos / u_resolution) * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  v_uv = a_uv;
  v_color = a_color;
  v_tintMode = a_tintMode;
}
`;

const FRAG_SRC = `
precision mediump float;
uniform sampler2D u_tex;
varying vec2 v_uv;
varying vec4 v_color;
varying float v_tintMode;
void main() {
  vec4 tex = texture2D(u_tex, v_uv);
  if (tex.a <= 0.002) discard;
  vec3 rgb = mix(v_color.rgb, tex.rgb * v_color.rgb, v_tintMode);
  gl_FragColor = vec4(rgb, tex.a * v_color.a);
}
`;

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createProgram(gl) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

function mixAbgrFast(start, end, amount, out) {
  const sr = start & 0xff;
  const sg = (start >>> 8) & 0xff;
  const sb = (start >>> 16) & 0xff;
  const sa = (start >>> 24) & 0xff;
  const er = end & 0xff;
  const eg = (end >>> 8) & 0xff;
  const eb = (end >>> 16) & 0xff;
  const ea = (end >>> 24) & 0xff;
  out[0] = (sr + (er - sr) * amount) / 255;
  out[1] = (sg + (eg - sg) * amount) / 255;
  out[2] = (sb + (eb - sb) * amount) / 255;
  out[3] = (sa + (ea - sa) * amount) / 255;
}

function mixAbgrBytes(start, end, amount, out) {
  const sr = start & 0xff;
  const sg = (start >>> 8) & 0xff;
  const sb = (start >>> 16) & 0xff;
  const sa = (start >>> 24) & 0xff;
  const er = end & 0xff;
  const eg = (end >>> 8) & 0xff;
  const eb = (end >>> 16) & 0xff;
  const ea = (end >>> 24) & 0xff;
  out[0] = Math.round(sr + (er - sr) * amount);
  out[1] = Math.round(sg + (eg - sg) * amount);
  out[2] = Math.round(sb + (eb - sb) * amount);
  out[3] = Math.round(sa + (ea - sa) * amount);
}

/**
 * High-performance batched particle renderer.
 * Uses WebGL1 offscreen quad batching (10,000+ particles in 3-5 draw calls)
 * with automatic quantized-tint Canvas2D fallback when WebGL is unavailable.
 */
export class ParticleRenderer {
  constructor() {
    this.canvas = document.createElement("canvas");
    this.gl = null;
    this.program = null;
    this.vbo = null;
    this.ibo = null;
    this.vertices = new Float32Array(MAX_BATCH_PARTICLES * VERTICES_PER_PARTICLE * FLOATS_PER_VERTEX);
    this.textures = new Map();
    this.tintCache2d = new Map();
    this.scratch2d = null;
    this.colorOut = [1, 1, 1, 1];
    this.colorBytes = [255, 255, 255, 255];
    this.locs = null;
    this.disposed = false;
    this.initWebGL();
  }

  get mode() {
    return this.gl ? "webgl" : "canvas2d";
  }

  initWebGL() {
    try {
      const gl = this.canvas.getContext("webgl", {
        alpha: true,
        premultipliedAlpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false
      });
      if (!gl) return;
      const program = createProgram(gl);
      if (!program) return;

      const vbo = gl.createBuffer();
      const ibo = gl.createBuffer();
      const indices = new Uint16Array(MAX_BATCH_PARTICLES * INDICES_PER_PARTICLE);
      for (let i = 0; i < MAX_BATCH_PARTICLES; i += 1) {
        const vi = i * 4;
        const ii = i * 6;
        indices[ii] = vi;
        indices[ii + 1] = vi + 1;
        indices[ii + 2] = vi + 2;
        indices[ii + 3] = vi;
        indices[ii + 4] = vi + 2;
        indices[ii + 5] = vi + 3;
      }

      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, this.vertices.byteLength, gl.DYNAMIC_DRAW);

      gl.useProgram(program);
      const stride = FLOATS_PER_VERTEX * 4;
      const aPos = gl.getAttribLocation(program, "a_pos");
      const aUv = gl.getAttribLocation(program, "a_uv");
      const aColor = gl.getAttribLocation(program, "a_color");
      const aTintMode = gl.getAttribLocation(program, "a_tintMode");

      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(aUv);
      gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, stride, 8);
      gl.enableVertexAttribArray(aColor);
      gl.vertexAttribPointer(aColor, 4, gl.FLOAT, false, stride, 16);
      gl.enableVertexAttribArray(aTintMode);
      gl.vertexAttribPointer(aTintMode, 1, gl.FLOAT, false, stride, 32);

      this.gl = gl;
      this.program = program;
      this.vbo = vbo;
      this.ibo = ibo;
      this.locs = {
        resolution: gl.getUniformLocation(program, "u_resolution"),
        tex: gl.getUniformLocation(program, "u_tex")
      };
      gl.uniform1i(this.locs.tex, 0);
      gl.enable(gl.BLEND);
    } catch {
      this.gl = null;
    }
  }

  getTexture(key, source) {
    const gl = this.gl;
    if (!gl || !source) return null;
    let entry = this.textures.get(key);
    const isImage = typeof HTMLImageElement !== "undefined" && source instanceof HTMLImageElement;
    if (isImage && (!source.complete || source.naturalWidth <= 0)) return null;
    if (entry && entry.source === source) return entry.tex;
    if (entry) gl.deleteTexture(entry.tex);

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    entry = { tex, source };
    this.textures.set(key, entry);
    return tex;
  }

  render(ctx2d, width, height, dpr, liveParticles, draft, spriteIndex, getSpriteImage, originScreenX, originScreenY, zoom) {
    const len = liveParticles.length;
    if (len === 0) return;

    if (this.gl && !this.gl.isContextLost()) {
      const ok = this.renderWebGL(width, height, dpr, liveParticles, draft, spriteIndex, getSpriteImage, originScreenX, originScreenY, zoom);
      if (ok) {
        ctx2d.drawImage(this.canvas, 0, 0, width, height);
        return;
      }
    }
    this.render2DFast(ctx2d, liveParticles, draft, spriteIndex, getSpriteImage, originScreenX, originScreenY, zoom);
  }

  renderWebGL(width, height, dpr, liveParticles, draft, spriteIndex, getSpriteImage, originScreenX, originScreenY, zoom) {
    const gl = this.gl;
    const pixelW = Math.max(1, Math.round(width * dpr));
    const pixelH = Math.max(1, Math.round(height * dpr));
    if (this.canvas.width !== pixelW || this.canvas.height !== pixelH) {
      this.canvas.width = pixelW;
      this.canvas.height = pixelH;
    }

    gl.viewport(0, 0, pixelW, pixelH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);
    gl.uniform2f(this.locs.resolution, width, height);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);

    const emitters = draft?.emitters;
    const sqrtZoom = Math.sqrt(Math.max(0.01, zoom));
    const newestFirst = draft?.drawOrder === 1;
    const startIdx = newestFirst ? liveParticles.length - 1 : 0;
    const endIdx = newestFirst ? -1 : liveParticles.length;
    const step = newestFirst ? -1 : 1;

    const verts = this.vertices;
    const color = this.colorOut;
    let currentTex = null;
    let currentAdditive = null;
    let batchCount = 0;

    const flush = () => {
      if (batchCount === 0 || !currentTex) return;
      gl.blendFunc(gl.SRC_ALPHA, currentAdditive ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
      gl.bindTexture(gl.TEXTURE_2D, currentTex);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, verts.subarray(0, batchCount * VERTICES_PER_PARTICLE * FLOATS_PER_VERTEX));
      gl.drawElements(gl.TRIANGLES, batchCount * INDICES_PER_PARTICLE, gl.UNSIGNED_SHORT, 0);
      batchCount = 0;
    };

    for (let i = startIdx; i !== endIdx; i += step) {
      const p = liveParticles[i];
      const emitter = emitters?.[p.emitterIndex];
      if (!emitter || emitter.enabled === false) continue;

      const ratio = p.ageSteps / p.lifetimeSteps;
      const clampedRatio = ratio <= 0 ? 0 : ratio >= 1 ? 1 : ratio;
      if (clampedRatio <= 0.5) mixAbgrFast(p.startColour, p.midColour, clampedRatio * 2, color);
      else mixAbgrFast(p.midColour, p.endColour, (clampedRatio - 0.5) * 2, color);
      if (color[3] <= 0.002) continue;

      let tex = null;
      let tintMode = 0.0;
      const baseSize = (p.size > 0.5 ? p.size : 0.5) * sqrtZoom;
      let halfW = baseSize * p.scaleX;
      let halfH = baseSize * p.scaleY;

      if (p.spriteName) {
        const spriteItem = spriteIndex.get(p.spriteName);
        const frameCount = Math.max(1, Number(spriteItem?.frameCount || 1));
        const frameIndex = emitter.spriteAnimate
          ? Math.floor(clampedRatio * frameCount) % frameCount
          : p.spriteFrame % frameCount;
        const image = getSpriteImage(p.spriteName, frameIndex);
        if (!image || !image.complete || image.naturalWidth <= 0) continue;
        tex = this.getTexture(`spr:${p.spriteName}:${frameIndex}`, image);
        if (!tex) continue;
        tintMode = 1.0;
        if (!emitter.spriteStretch) {
          const aspect = image.naturalHeight ? image.naturalWidth / image.naturalHeight : 1;
          halfW *= aspect;
        }
      } else {
        const source = getBuiltinParticleTextureSource(p.texture);
        const isImg = typeof HTMLImageElement !== "undefined" && source instanceof HTMLImageElement;
        const key = isImg ? `bi_img:${p.texture}` : `bi_cv:${p.texture}`;
        tex = this.getTexture(key, source);
        if (!tex) continue;
        tintMode = 0.0;
        halfW += 4;
        halfH += 4;
      }

      const additive = p.additiveBlend === true;
      if (batchCount >= MAX_BATCH_PARTICLES || (batchCount > 0 && (tex !== currentTex || additive !== currentAdditive))) {
        flush();
      }
      currentTex = tex;
      currentAdditive = additive;

      const px = originScreenX + p.x * zoom;
      const py = originScreenY + p.y * zoom;
      const angleRad = ((p.orientationRelative ? p.angle : 0) + p.orientation) * DEG_TO_RAD;
      const cos = angleRad !== 0 ? Math.cos(angleRad) : 1;
      const sin = angleRad !== 0 ? Math.sin(angleRad) : 0;

      const wx = cos * halfW;
      const wy = sin * halfW;
      const hx = -sin * halfH;
      const hy = cos * halfH;

      const r = color[0];
      const g = color[1];
      const b = color[2];
      const a = color[3];
      let offset = batchCount * VERTICES_PER_PARTICLE * FLOATS_PER_VERTEX;

      // Top-left
      verts[offset] = px - wx - hx; verts[offset + 1] = py - wy - hy;
      verts[offset + 2] = 0; verts[offset + 3] = 0;
      verts[offset + 4] = r; verts[offset + 5] = g; verts[offset + 6] = b; verts[offset + 7] = a;
      verts[offset + 8] = tintMode;
      // Top-right
      verts[offset + 9] = px + wx - hx; verts[offset + 10] = py + wy - hy;
      verts[offset + 11] = 1; verts[offset + 12] = 0;
      verts[offset + 13] = r; verts[offset + 14] = g; verts[offset + 15] = b; verts[offset + 16] = a;
      verts[offset + 17] = tintMode;
      // Bottom-right
      verts[offset + 18] = px + wx + hx; verts[offset + 19] = py + wy + hy;
      verts[offset + 20] = 1; verts[offset + 21] = 1;
      verts[offset + 22] = r; verts[offset + 23] = g; verts[offset + 24] = b; verts[offset + 25] = a;
      verts[offset + 26] = tintMode;
      // Bottom-left
      verts[offset + 27] = px - wx + hx; verts[offset + 28] = py - wy + hy;
      verts[offset + 29] = 0; verts[offset + 30] = 1;
      verts[offset + 31] = r; verts[offset + 32] = g; verts[offset + 33] = b; verts[offset + 34] = a;
      verts[offset + 35] = tintMode;

      batchCount += 1;
    }

    flush();
    return true;
  }

  getTinted2D(key, source, r, g, b, isSprite) {
    // Quantize RGB to 32-step buckets (8 levels per channel) so 10,000 particles share cached tinted canvases.
    const qr = r & 0xe0;
    const qg = g & 0xe0;
    const qb = b & 0xe0;
    const isWhite = r >= 250 && g >= 250 && b >= 250;
    if (isSprite && isWhite) return source;
    const cacheKey = isWhite ? `${key}:w` : `${key}:${qr},${qg},${qb}`;
    const cached = this.tintCache2d.get(cacheKey);
    if (cached) return cached;

    if (this.tintCache2d.size > 256) {
      const oldest = this.tintCache2d.keys().next().value;
      this.tintCache2d.delete(oldest);
    }

    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (!ctx) return source;
    ctx.drawImage(source, 0, 0, 64, 64);
    if (isSprite) {
      if (!isWhite) {
        ctx.globalCompositeOperation = "multiply";
        ctx.fillStyle = `rgb(${qr}, ${qg}, ${qb})`;
        ctx.fillRect(0, 0, 64, 64);
        ctx.globalCompositeOperation = "destination-in";
        ctx.drawImage(source, 0, 0, 64, 64);
      }
    } else {
      ctx.globalCompositeOperation = "source-in";
      ctx.fillStyle = `rgb(${qr}, ${qg}, ${qb})`;
      ctx.fillRect(0, 0, 64, 64);
    }
    this.tintCache2d.set(cacheKey, canvas);
    return canvas;
  }

  render2DFast(ctx, liveParticles, draft, spriteIndex, getSpriteImage, originScreenX, originScreenY, zoom) {
    const emitters = draft?.emitters;
    const sqrtZoom = Math.sqrt(Math.max(0.01, zoom));
    const newestFirst = draft?.drawOrder === 1;
    const startIdx = newestFirst ? liveParticles.length - 1 : 0;
    const endIdx = newestFirst ? -1 : liveParticles.length;
    const step = newestFirst ? -1 : 1;
    const baseTransform = ctx.getTransform();
    const bytes = this.colorBytes;
    let lastAdditive = false;

    for (let i = startIdx; i !== endIdx; i += step) {
      const p = liveParticles[i];
      const emitter = emitters?.[p.emitterIndex];
      if (!emitter || emitter.enabled === false) continue;

      const ratio = p.ageSteps / p.lifetimeSteps;
      const clampedRatio = ratio <= 0 ? 0 : ratio >= 1 ? 1 : ratio;
      if (clampedRatio <= 0.5) mixAbgrBytes(p.startColour, p.midColour, clampedRatio * 2, bytes);
      else mixAbgrBytes(p.midColour, p.endColour, (clampedRatio - 0.5) * 2, bytes);
      if (bytes[3] === 0) continue;

      const additive = p.additiveBlend === true;
      if (additive !== lastAdditive) {
        ctx.globalCompositeOperation = additive ? "lighter" : "source-over";
        lastAdditive = additive;
      }
      ctx.globalAlpha = bytes[3] / 255;

      const px = originScreenX + p.x * zoom;
      const py = originScreenY + p.y * zoom;
      const baseSize = (p.size > 0.5 ? p.size : 0.5) * sqrtZoom;
      const widthSize = baseSize * p.scaleX;
      const heightSize = baseSize * p.scaleY;
      const angleRad = ((p.orientationRelative ? p.angle : 0) + p.orientation) * DEG_TO_RAD;

      if (angleRad !== 0) {
        const cos = Math.cos(angleRad);
        const sin = Math.sin(angleRad);
        ctx.setTransform(
          baseTransform.a * cos, baseTransform.a * sin,
          -baseTransform.d * sin, baseTransform.d * cos,
          baseTransform.e + px * baseTransform.a, baseTransform.f + py * baseTransform.d
        );
      } else {
        ctx.setTransform(
          baseTransform.a, 0, 0, baseTransform.d,
          baseTransform.e + px * baseTransform.a, baseTransform.f + py * baseTransform.d
        );
      }

      if (p.spriteName) {
        const spriteItem = spriteIndex.get(p.spriteName);
        const frameCount = Math.max(1, Number(spriteItem?.frameCount || 1));
        const frameIndex = emitter.spriteAnimate
          ? Math.floor(clampedRatio * frameCount) % frameCount
          : p.spriteFrame % frameCount;
        const image = getSpriteImage(p.spriteName, frameIndex);
        if (!image || !image.complete || image.naturalWidth <= 0) continue;
        const src = this.getTinted2D(`spr:${p.spriteName}:${frameIndex}`, image, bytes[0], bytes[1], bytes[2], true);
        if (emitter.spriteStretch) {
          ctx.drawImage(src, -widthSize, -heightSize, widthSize * 2, heightSize * 2);
        } else {
          const aspect = image.naturalHeight ? image.naturalWidth / image.naturalHeight : 1;
          ctx.drawImage(src, -widthSize * aspect, -heightSize, widthSize * 2 * aspect, heightSize * 2);
        }
      } else {
        const texture = getBuiltinParticleTextureSource(p.texture);
        const src = this.getTinted2D(`bi:${p.texture}`, texture, bytes[0], bytes[1], bytes[2], false);
        const dw = widthSize * 2 + 8;
        const dh = heightSize * 2 + 8;
        ctx.drawImage(src, -dw / 2, -dh / 2, dw, dh);
      }
    }

    ctx.setTransform(baseTransform);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    if (gl) {
      for (const entry of this.textures.values()) gl.deleteTexture(entry.tex);
      if (this.vbo) gl.deleteBuffer(this.vbo);
      if (this.ibo) gl.deleteBuffer(this.ibo);
      if (this.program) gl.deleteProgram(this.program);
      try { gl.getExtension("WEBGL_lose_context")?.loseContext(); } catch {}
    }
    this.textures.clear();
    this.tintCache2d.clear();
    this.gl = null;
  }
}

export { abgrUint32ToRgba };
