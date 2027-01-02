import vm from "node:vm";
import { z } from "zod";
import { tool } from "./registry.js";

const MAX_CODE_CHARS = 12_000;
const MAX_OUTPUT_CHARS = 4_000;
const MAX_LOGS = 40;
const MAX_LOG_CHARS = 300;
const TIMEOUT_MS = 1_000;

// Executed purely inside the isolated VM realm so zero host objects leak in.
const VM_PRELUDE = `
"use strict";
const __safeJson = (value, maxLen) => {
  const seen = new WeakSet();
  let text;
  try {
    text = JSON.stringify(value, (_k, v) => {
      if (typeof v === "number") {
        if (Number.isNaN(v)) return "NaN";
        if (v === Infinity) return "Infinity";
        if (v === -Infinity) return "-Infinity";
        return Math.abs(v) < 1e-12 ? 0 : Number(v.toFixed(6));
      }
      if (typeof v === "bigint") return v.toString();
      if (typeof v === "function") return "[Function]";
      if (v && typeof v === "object") {
        if (seen.has(v)) return "[Circular]";
        seen.add(v);
      }
      return v;
    });
  } catch (e) {
    text = String(value);
  }
  if (text === undefined) return "undefined";
  return text.length > maxLen ? text.slice(0, maxLen) + "…" : text;
};

const __logs = [];
let __truncated = false;
const log = (...args) => {
  if (__logs.length >= ${MAX_LOGS}) {
    __truncated = true;
    return;
  }
  const text = args.map(a => (typeof a === "string" ? a : __safeJson(a, ${MAX_LOG_CHARS}))).join(" ");
  if (text.length > ${MAX_LOG_CHARS}) {
    __logs.push(text.slice(0, ${MAX_LOG_CHARS}) + "…");
    __truncated = true;
  } else {
    __logs.push(text);
  }
};
const console = { log, warn: log, error: log };

const degToRad = d => d * Math.PI / 180;
const radToDeg = r => r * 180 / Math.PI;
const dsin = d => Math.sin(degToRad(d));
const dcos = d => Math.cos(degToRad(d));
const dtan = d => Math.tan(degToRad(d));
const darctan2 = (y, x) => radToDeg(Math.atan2(y, x));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;

const vec3 = (x = 0, y = 0, z = 0) => [x, y, z];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
];
const len = a => Math.hypot(a[0], a[1], a[2]);
const norm = a => {
  const l = len(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};

const __toVec3 = (args, offset = 0, name = "vec") => {
  const v = args[offset];
  if (Array.isArray(v)) {
    if (v.length < 3 || !Number.isFinite(v[0]) || !Number.isFinite(v[1]) || !Number.isFinite(v[2])) {
      throw new TypeError(name + ": [x,y,z] 숫자 배열이 필요합니다.");
    }
    return [v[0], v[1], v[2]];
  }
  const x = args[offset], y = args[offset + 1], z = args[offset + 2];
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new TypeError(name + ": 숫자 3개 또는 [x,y,z] 배열이 필요합니다.");
  }
  return [x, y, z];
};

// GameMaker row-vector / left-handed 16-element matrix helpers (translation at [12, 13, 14]).
// Supports both scalar args and [x,y,z] arrays.
const gmLookat = (...args) => {
  let eye, target, up;
  if (args.length === 3 && Array.isArray(args[0]) && Array.isArray(args[1]) && Array.isArray(args[2])) {
    eye = __toVec3(args, 0, "gmLookat(eye)");
    target = __toVec3(args, 1, "gmLookat(target)");
    up = __toVec3(args, 2, "gmLookat(up)");
  } else if (args.length === 9) {
    eye = __toVec3(args, 0, "gmLookat(eye)");
    target = __toVec3(args, 3, "gmLookat(target)");
    up = __toVec3(args, 6, "gmLookat(up)");
  } else {
    throw new TypeError("gmLookat: (xf,yf,zf, xt,yt,zt, xu,yu,zu) 또는 (eye, target, up) 형식으로 호출하세요.");
  }
  const z = norm(sub(target, eye));
  const x = norm(cross(up, z));
  const y = cross(z, x);
  return [
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1
  ];
};

const gmProjPerspectiveFov = (fovDeg, aspect, znear, zfar) => {
  const ys = 1 / Math.tan(degToRad(fovDeg) * 0.5);
  const xs = ys / aspect;
  const dz = zfar - znear;
  return [
    xs, 0, 0, 0,
    0, ys, 0, 0,
    0, 0, zfar / dz, 1,
    0, 0, (-znear * zfar) / dz, 0
  ];
};

const gmProjOrtho = (w, h, znear, zfar) => {
  const dz = zfar - znear;
  return [
    2 / w, 0, 0, 0,
    0, 2 / h, 0, 0,
    0, 0, 1 / dz, 0,
    0, 0, -znear / dz, 1
  ];
};

const gmMatMul = (a, b) => {
  const r = new Array(16).fill(0);
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[row * 4 + k] * b[k * 4 + col];
      r[row * 4 + col] = s;
    }
  }
  return r;
};

const gmMatTransform = (m, xOrVec, y, z, w = 1) => {
  if (!Array.isArray(m) || m.length < 16) {
    throw new TypeError("gmMatTransform: 16개 원소 4x4 행렬 배열이 필요합니다.");
  }
  let vx, vy, vz, vw;
  if (Array.isArray(xOrVec)) {
    vx = xOrVec[0];
    vy = xOrVec[1];
    vz = xOrVec[2];
    vw = xOrVec.length > 3 && Number.isFinite(xOrVec[3]) ? xOrVec[3] : 1;
  } else if (xOrVec && typeof xOrVec === "object") {
    vx = xOrVec.x;
    vy = xOrVec.y;
    vz = xOrVec.z;
    vw = Number.isFinite(xOrVec.w) ? xOrVec.w : 1;
  } else {
    vx = xOrVec;
    vy = y;
    vz = z;
    vw = Number.isFinite(w) ? w : 1;
  }
  if (!Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)) {
    throw new TypeError("gmMatTransform: (m, x, y, z, w=1) 또는 (m, [x,y,z,w]) 형식으로 호출하세요.");
  }
  return {
    x: vx * m[0] + vy * m[4] + vz * m[8] + vw * m[12],
    y: vx * m[1] + vy * m[5] + vz * m[9] + vw * m[13],
    z: vx * m[2] + vy * m[6] + vz * m[10] + vw * m[14],
    w: vx * m[3] + vy * m[7] + vz * m[11] + vw * m[15]
  };
};

const gmMatInverse = (m) => {
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
  const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];

  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;

  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-12) return null;
  const inv = 1 / det;
  return [
    (a11 * b11 - a12 * b10 + a13 * b09) * inv,
    (a02 * b10 - a01 * b11 - a03 * b09) * inv,
    (a31 * b05 - a32 * b04 + a33 * b03) * inv,
    (a22 * b04 - a21 * b05 - a23 * b03) * inv,
    (a12 * b08 - a10 * b11 - a13 * b07) * inv,
    (a00 * b11 - a02 * b08 + a03 * b07) * inv,
    (a32 * b02 - a30 * b05 - a33 * b01) * inv,
    (a20 * b05 - a22 * b02 + a23 * b01) * inv,
    (a10 * b10 - a11 * b08 + a13 * b06) * inv,
    (a01 * b08 - a00 * b10 - a03 * b06) * inv,
    (a30 * b04 - a31 * b02 + a33 * b00) * inv,
    (a21 * b02 - a20 * b04 - a23 * b00) * inv,
    (a11 * b07 - a10 * b09 - a12 * b06) * inv,
    (a00 * b09 - a01 * b07 + a02 * b06) * inv,
    (a31 * b01 - a30 * b03 - a32 * b00) * inv,
    (a20 * b03 - a21 * b01 + a22 * b00) * inv
  ];
};
`;

export function runMathEval(code) {
  // Empty null-prototype sandbox: zero host functions or objects ever enter the VM realm.
  const context = vm.createContext(Object.create(null), {
    codeGeneration: { strings: false, wasm: false }
  });
  const scriptSource = `${VM_PRELUDE}\nconst __value = (() => {\n${code}\n})();\nJSON.stringify({ r: __safeJson(__value, ${MAX_OUTPUT_CHARS + 1}), l: __logs, t: __truncated });`;
  const rawEnvelope = vm.runInContext(scriptSource, context, {
    timeout: TIMEOUT_MS,
    filename: "math_eval.js"
  });
  const envelope = typeof rawEnvelope === "string" ? JSON.parse(rawEnvelope) : { r: "undefined", l: [], t: false };
  const logs = Array.isArray(envelope.l) ? envelope.l.slice(0, MAX_LOGS).map((item) => String(item ?? "")) : [];
  let truncated = envelope.t === true;
  let resultText = typeof envelope.r === "string" ? envelope.r : String(envelope.r);
  if (resultText.length > MAX_OUTPUT_CHARS) {
    resultText = resultText.slice(0, MAX_OUTPUT_CHARS) + "…";
    truncated = true;
  }
  let result;
  try {
    result = resultText === "undefined" ? null : JSON.parse(resultText);
  } catch {
    result = resultText;
  }
  return { ok: true, result, logs, ...(truncated ? { truncated: true } : {}) };
}

export const mathEvalTool = tool(
  "math_eval",
  "격리된 JS 샌드박스(파일/네트워크/process 없음, 1초 제한)에서 수학·행렬·좌표 변환을 수치 검증한다. " +
  "vec3/add/sub/scale/dot/cross/len/norm/dsin/dcos/dtan/darctan2/clamp/lerp 및 " +
  "GML 규약 행 벡터(이동=[12,13,14]) 4x4 행렬 헬퍼(gmLookat(eye,target,up) 또는 9숫자, gmProjPerspectiveFov, gmProjOrtho, gmMatMul, gmMatInverse, gmMatTransform(m,vec또는x,y,z,w=1)→{x,y,z,w})와 log() 제공. " +
  "return 값과 log() 결과를 반환한다. 투영 Y 부호(m[5])·shadowUv Y 방향 등 가설을 직접 대조할 때 사용한다.",
  {
    code: z.string().trim().min(1).max(MAX_CODE_CHARS)
  },
  null,
  (_ctx, { code }) => {
    try {
      return runMathEval(code);
    } catch (error) {
      const msg = error?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT"
        ? `실행 시간 초과 (${TIMEOUT_MS}ms)`
        : String(error?.message || error).slice(0, 400);
      return { ok: false, error: msg };
    }
  }
);
