import { z } from "zod";
import { tool } from "./registry.js";
import { scanDependencies } from "./dependencyGraph.js";
import { textureIssue } from "./spritePixels.js";

function stripGlslComments(source) {
  return String(source ?? "").replace(/\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)/g, token => token.replace(/[^\r\n]/g, " "));
}

function stripPreprocessor(source) {
  return source.replace(/^[ \t]*#[^\r\n]*/gm, line => line.replace(/[^\r\n]/g, " "));
}

function lineAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function checkBalancedDelimiters(clean, file, push) {
  const stack = [];
  const pairs = { ")": "(", "]": "[", "}": "{" };
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === "(" || ch === "[" || ch === "{") {
      stack.push({ ch, line: lineAt(clean, i) });
    } else if (pairs[ch]) {
      const top = stack.pop();
      if (!top || top.ch !== pairs[ch]) {
        push(file, "error", lineAt(clean, i), 1, `괄호 짝이 맞지 않습니다: '${ch}'`);
        return;
      }
    }
  }
  if (stack.length) {
    const unclosed = stack.at(-1);
    push(file, "error", unclosed.line, 1, `닫히지 않은 괄호가 있습니다: '${unclosed.ch}'`);
  }
}

function parseGlslDeclarations(clean, keyword) {
  const names = new Map();
  const re = new RegExp(`\\b${keyword}\\s+(?:(?:lowp|mediump|highp)\\s+)?([A-Za-z_]\\w*)\\s+([^;]+);`, "g");
  for (const m of clean.matchAll(re)) {
    const type = m[1];
    const list = m[2];
    for (const part of list.split(",")) {
      const nameMatch = /^\s*([A-Za-z_]\w*)/.exec(part);
      if (nameMatch) names.set(nameMatch[1], { type, line: lineAt(clean, m.index) });
    }
  }
  return names;
}

function checkGlslStage(file, raw, stage, isGlslEs, push) {
  const noComments = stripGlslComments(raw);
  const clean = stripPreprocessor(noComments);
  checkBalancedDelimiters(clean, file, push);
  if (!/\bvoid\s+main\s*\(/.test(clean)) {
    push(file, "error", 1, 1, `${stage === "vsh" ? "Vertex" : "Fragment"} shader에 void main() 함수가 없습니다.`);
  }
  if (stage === "vsh" && !/\bgl_Position\b/.test(clean)) {
    push(file, "error", 1, 1, "Vertex shader에 gl_Position 출력이 없습니다.");
  }
  if (stage === "fsh" && !/\b(?:gl_FragColor|gl_FragData)\b/.test(clean)) {
    push(file, "error", 1, 1, "Fragment shader에 gl_FragColor 출력이 없습니다.");
  }
  if (stage === "vsh" && /\bdiscard\s*;/.test(clean)) {
    push(file, "error", lineAt(clean, clean.search(/\bdiscard\s*;/)), 1, "Vertex shader에서는 discard를 사용할 수 없습니다.");
  }
  if (isGlslEs) {
    if (/^[ \t]*#version\b/m.test(noComments)) {
      push(file, "warning", lineAt(noComments, noComments.search(/^[ \t]*#version\b/m)), 1,
        "GLSL ES 1.00 셰이더에서는 #version 지시자를 직접 쓰지 않는 것이 안전합니다.");
    }
    for (const m of clean.matchAll(/\btexture\s*\(/g)) {
      push(file, "error", lineAt(clean, m.index), 1,
        "GLSL ES 1.00에서는 texture() 대신 texture2D()/textureCube()를 사용하세요.");
    }
    // Check top-level (depth 0) in/out qualifiers while ignoring function parameter qualifiers.
    let depth = 0;
    let lineStart = 0;
    for (const line of clean.split(/\r?\n/)) {
      if (depth === 0) {
        const ioMatch = /^\s*(?:(?:flat|smooth|centroid|invariant)\s+)*(in|out)\s+[A-Za-z_]\w*\s+[A-Za-z_]\w*/.exec(line);
        if (ioMatch) {
          push(file, "error", lineAt(clean, lineStart), 1,
            `GLSL ES 1.00에서는 '${ioMatch[1]}' 대신 attribute/varying을 사용하세요.`);
        }
      }
      for (const ch of line) {
        if (ch === "{" || ch === "(") depth++;
        else if ((ch === "}" || ch === ")") && depth > 0) depth--;
      }
      lineStart += line.length + 1;
    }
    for (const m of clean.matchAll(/\b[A-Za-z_]\w*\s*\[\s*\d*\s*\]\s*=\s*(?:\{|[A-Za-z_]\w*\s*\[\s*\d*\s*\]\s*\()/g)) {
      push(file, "error", lineAt(clean, m.index), 1,
        "GLSL ES 1.00에서는 배열 리터럴 초기화를 지원하지 않습니다.");
    }
  }
  return {
    varyings: parseGlslDeclarations(clean, "varying"),
    uniforms: parseGlslDeclarations(clean, "uniform")
  };
}

function validateShaders(shaders, sources, requestedFiles, push) {
  if (!shaders?.size) return 0;
  const targetNames = new Set();
  if (requestedFiles) {
    for (const file of requestedFiles) {
      const m = /^shaders\/([^/]+)\/[^/]+\.(?:vsh|fsh)$/i.exec(file);
      if (m && shaders.has(m[1])) targetNames.add(m[1]);
      const src = sources.get(file);
      if (src) {
        for (const call of src.clean.matchAll(/\bshader_get_(?:uniform|sampler_index)\s*\(\s*([A-Za-z_]\w*)\s*,/g)) {
          if (shaders.has(call[1])) targetNames.add(call[1]);
        }
      }
    }
  } else {
    for (const name of shaders.keys()) targetNames.add(name);
  }
  const metas = new Map();
  let shadersChecked = 0;
  for (const name of [...targetNames].slice(0, 30)) {
    const sh = shaders.get(name);
    if (!sh) continue;
    // GameMaker shader type 1 is GLSL ES 1.00; only run ES-specific syntax rules on type 1.
    const isGlslEs = sh.type === 1;
    const isGlsl = isGlslEs || sh.type === 0 || sh.type === 3 || sh.type === undefined;
    if (!isGlsl) continue;
    shadersChecked++;
    const vshMeta = sh.vsh != null ? checkGlslStage(sh.vshPath, sh.vsh, "vsh", isGlslEs, push) : null;
    const fshMeta = sh.fsh != null ? checkGlslStage(sh.fshPath, sh.fsh, "fsh", isGlslEs, push) : null;
    if (vshMeta && fshMeta) {
      for (const [vName, info] of fshMeta.varyings) {
        if (!vshMeta.varyings.has(vName)) {
          push(sh.fshPath, "error", info.line, 1,
            `fragment shader의 varying '${vName}'가 vertex shader에 선언되지 않았습니다.`);
        }
      }
    }
    const uniformNames = new Set();
    const samplerNames = new Set();
    for (const meta of [vshMeta, fshMeta]) {
      if (!meta) continue;
      for (const [uName, info] of meta.uniforms) {
        if (/^sampler/i.test(info.type)) samplerNames.add(uName);
        else uniformNames.add(uName);
      }
    }
    metas.set(name, { uniformNames, samplerNames });
  }
  // Cross-check literal shader_get_uniform / shader_get_sampler_index calls in GML.
  if (metas.size) {
    const filesToScan = requestedFiles
      ? [...new Set(requestedFiles.filter(f => sources.has(f)).concat(
          [...sources.keys()].filter(f => {
            const clean = sources.get(f).clean;
            return /\bshader_get_(?:uniform|sampler_index)\s*\(/.test(clean);
          })
        ))]
      : [...sources.keys()];
    for (const file of filesToScan) {
      const src = sources.get(file);
      if (!src) continue;
      for (const m of src.code.matchAll(/\b(shader_get_uniform|shader_get_sampler_index)\s*\(\s*([A-Za-z_]\w*)\s*,\s*["']([^"']+)["']\s*\)/g)) {
        const [, fn, shName, uName] = m;
        const meta = metas.get(shName);
        if (!meta || uName.startsWith("gm_")) continue;
        // Skip hits inside comments.
        if (src.clean.slice(m.index, m.index + fn.length).trim() !== fn) continue;
        const line = lineAt(src.code, m.index);
        if (fn === "shader_get_uniform") {
          if (meta.samplerNames.has(uName)) {
            push(file, "error", line, 1,
              `셰이더 '${shName}'의 '${uName}'는 sampler이므로 shader_get_sampler_index를 사용하세요.`);
          } else if (!meta.uniformNames.has(uName)) {
            push(file, "error", line, 1,
              `셰이더 '${shName}'에 uniform '${uName}' 선언이 없습니다.`);
          }
        } else if (meta.uniformNames.has(uName)) {
          push(file, "error", line, 1,
            `셰이더 '${shName}'의 '${uName}'는 sampler가 아니므로 shader_get_uniform을 사용하세요.`);
        } else if (!meta.samplerNames.has(uName)) {
          push(file, "error", line, 1,
            `셰이더 '${shName}'에 sampler uniform '${uName}' 선언이 없습니다.`);
        }
      }
    }
  }
  return shadersChecked;
}

function collectCallArgs(clean, fnName) {
  const re = new RegExp(`\\b${fnName}\\s*\\(`, "g");
  const calls = [];
  for (const m of clean.matchAll(re)) {
    const start = m.index + m[0].length;
    let depth = 1;
    let end = start;
    while (end < clean.length && depth > 0) {
      const ch = clean[end];
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      end++;
    }
    if (depth === 0) {
      const raw = clean.slice(start, end - 1);
      // Split top-level comma arguments.
      const args = [];
      let segStart = 0;
      let d = 0;
      for (let i = 0; i < raw.length; i++) {
        if (raw[i] === "(" || raw[i] === "[") d++;
        else if (raw[i] === ")" || raw[i] === "]") d--;
        else if (raw[i] === "," && d === 0) {
          args.push(raw.slice(segStart, i).trim());
          segStart = i + 1;
        }
      }
      args.push(raw.slice(segStart).trim());
      calls.push({ line: lineAt(clean, m.index), args });
    }
  }
  return calls;
}

function validateRenderStates(gmlFiles, sources, push) {
  const isLiteral = (expr) => /^(?:true|false|\d+(?:\.\d+)?|cull_\w+|bm_\w+)$/i.test(expr || "");
  for (const file of gmlFiles) {
    if (!/^objects\/[^/]+\/Draw_\d+\.gml$/i.test(file)) continue;
    const src = sources.get(file);
    if (!src) continue;
    const clean = src.clean;
    const targetSets = [
      ...collectCallArgs(clean, "surface_set_target"),
      ...collectCallArgs(clean, "surface_set_target_ext")
    ];
    if (targetSets.length && !/\bsurface_reset_target\s*\(/.test(clean)) {
      push(file, "warning", targetSets[0].line, 1,
        "surface_set_target 호출에 대응하는 surface_reset_target()이 없습니다.");
    }
    const shaderSets = collectCallArgs(clean, "shader_set");
    if (shaderSets.length && !/\bshader_reset\s*\(/.test(clean)) {
      push(file, "warning", shaderSets[0].line, 1,
        "shader_set 호출에 대응하는 shader_reset()이 없습니다.");
    }
    const blendExtCalls = collectCallArgs(clean, "gpu_set_blendmode_ext");
    const blendCalls = collectCallArgs(clean, "gpu_set_blendmode");
    const hasNormalBlendRestore = blendCalls.some(c => /^bm_normal$/i.test(c.args[0]) || !isLiteral(c.args[0]));
    if (blendExtCalls.length === 1 && !hasNormalBlendRestore) {
      push(file, "warning", blendExtCalls[0].line, 1,
        "gpu_set_blendmode_ext 호출 후 bm_normal 등으로 블렌드 모드를 복원하지 않았습니다.");
    } else if (blendCalls.length && !hasNormalBlendRestore) {
      const nonNormal = blendCalls.find(c => isLiteral(c.args[0]) && !/^bm_normal$/i.test(c.args[0]));
      if (nonNormal) {
        push(file, "warning", nonNormal.line, 1,
          "gpu_set_blendmode 변경 후 bm_normal 등으로 복원하지 않았습니다.");
      }
    }
    // Single-argument GPU state toggles: warn only when all calls use one constant literal.
    for (const fn of ["gpu_set_cullmode", "gpu_set_ztestenable", "gpu_set_zwriteenable", "gpu_set_blendenable", "gpu_set_tex_filter", "gpu_set_tex_repeat"]) {
      const calls = collectCallArgs(clean, fn);
      if (!calls.length) continue;
      if (calls.some(c => !isLiteral(c.args[0]))) continue;
      const values = new Set(calls.map(c => c.args[0].toLowerCase()));
      if (values.size === 1) {
        push(file, "warning", calls[0].line, 1,
          `${fn}(${calls[0].args[0]}) 호출 후 이전 상태를 복원하는 코드가 보이지 않습니다.`);
      }
    }
    // Extended sampler-stage setters: warn when all calls pass the same literal value.
    for (const fn of ["gpu_set_tex_filter_ext", "gpu_set_tex_repeat_ext"]) {
      const calls = collectCallArgs(clean, fn);
      if (!calls.length) continue;
      if (calls.some(c => c.args.length < 2 || !isLiteral(c.args[1]))) continue;
      const values = new Set(calls.map(c => c.args[1].toLowerCase()));
      if (values.size === 1) {
        push(file, "warning", calls[0].line, 1,
          `${fn} 보조 스테이지 상태(${calls[0].args[1]})가 복원되지 않습니다.`);
      }
    }
  }
}

export async function validateProject(ctx, files, compile = false) {
  const { sources, shaders, issues, incomplete, nodes, edges, textures } = await scanDependencies(ctx);
  const requested = files ? [...new Set(files)] : [...sources.keys()];
  const gmlRequested = requested.filter(f => f.endsWith(".gml"));
  const diagnostics = [];
  let checked = 0, errors = 0, warnings = 0, skipped = 0;
  const pushDiag = (file, severity, line, column, message) => {
    if (severity === "error") errors++;
    else if (severity === "warning") warnings++;
    else return;
    if (diagnostics.length < 20 || (severity === "error" && errors <= 20)) {
      diagnostics.push({ file, severity, line, column, message: String(message).slice(0, 300) });
    }
  };
  for (const file of gmlRequested.slice(0,30)) {
    ctx.signal?.throwIfAborted();
    const source = sources.get(file);
    if (!source) { skipped++; continue; }
    try {
      const rows = await ctx.diagnose({relativePath:file,code:source.code},()=>ctx.signal?.aborted);
      checked++;
      for (const {severity,line,column,message} of rows) {
        pushDiag(file, severity, line, column, message);
      }
    } catch { skipped++; }
  }
  skipped += Math.max(0,gmlRequested.length-30);
  validateRenderStates(gmlRequested.slice(0,30), sources, pushDiag);
  const shadersChecked = validateShaders(shaders, sources, files ? requested : undefined, pushDiag);
  for (const {to,file} of edges) {
    const model = nodes.get(to);
    if (model?.type === "model" && (!model.registered || model.state!=="built") && issues.length<100) issues.push({file,reason:"모델 빌드 필요 · "+to});
  }
  const edited = new Set(ctx.tx?.paths ?? []);
  const seen = new Set();
  const affected = t => edited.has(t.file) || edited.has(nodes.get(t.name)?.file) ||
    edited.has("datafiles/gma_3d/"+t.file.split("/").pop().replace(/\.json$/,".gmvb"));
  let pixels = 0, partial = false;
  for (const t of textures.sort((a,b)=>Number(affected(b))-Number(affected(a)))) {
    ctx.signal?.throwIfAborted();
    const key = t.name+"["+t.index+"]";
    if (seen.has(key) || nodes.get(t.name)?.type !== "sprites") continue;
    if (seen.size >= 128 || issues.length >= 100) { partial = true; break; }
    seen.add(key);
    const sprite = nodes.get(t.name).bitmap;
    if (!sprite) { partial = true; continue; }
    pixels += sprite.width * sprite.height;
    if (pixels > 32*1024*1024) { partial = true; break; }
    const code = textureIssue(ctx,sprite,t.index);
    if (code) issues.push({file:t.file, sprite:t.name, subimg:t.index, code, reason:key+(code === "FULLY_TRANSPARENT_TEXTURE" ? " · 완전히 투명한 텍스처" : " · 프레임 확인 실패")});
  }
  issues.sort((a,b)=>Number(edited.has(b.file))-Number(edited.has(a.file)));
  const result = { checked, shadersChecked, errors, warnings, skipped, incomplete:incomplete || partial || issues.length>20, issues:issues.slice(0,20),
    diagnostics:diagnostics.sort((a,b)=>Number(b.severity==="error")-Number(a.severity==="error")).slice(0,20) };
  if (compile) result.build = errors ? {status:"skipped",reason:"GML/셰이더 오류"} : await ctx.compileVm(ctx);
  return result;
}

export const validateTool = tool("project_validate",
  "프로젝트 참조, 스프라이트 시퀀스, 모델 텍스처, 저장된 GML과 셰이더(.vsh/.fsh GLSL ES 1.00·varying·uniform/sampler 매칭)를 진단한다. files는 상대 경로 배열. 생략 시 최대 30개. skipped·incomplete는 미검사, 컴파일·게임 실행은 하지 않는다.",
  {files:z.array(z.string().max(320)).min(1).max(30).optional()}, null,
  (ctx,{files})=>validateProject(ctx,files));

export function validationText(v) {
  const parts = ["GML "+v.checked+"개 검사"];
  if (v.shadersChecked > 0) parts.push("셰이더 "+v.shadersChecked+"개 검사");
  parts.push("오류 "+v.errors+"개", "경고 "+v.warnings+"개");
  if (v.skipped) parts.push("미검사 "+v.skipped+"개");
  if (v.issues.length) parts.push("리소스 확인 필요 "+v.issues.length+"건");
  if (v.incomplete) parts.push("일부 파일 확인 불가");
  if (v.build) parts.push("VM 컴파일 "+({passed:"성공",failed:"실패",skipped:"미확인"})[v.build.status]+(v.build.source === "playtest" ? " (플레이 검사 포함)" : ""));
  const details = [v.build?.reason,...(v.build?.errors ?? []),
    ...v.diagnostics.map(d=>d.file+" ("+d.line+", "+d.column+") "+d.message),
    ...v.issues.map(i=>i.file+" · "+i.reason)].filter(Boolean).slice(0,5);
  return "\n\n---\n브리지 검증 · "+parts.join(" · ")+(details.length ? "\n\n    "+details.join("\n    ") : "");
}
