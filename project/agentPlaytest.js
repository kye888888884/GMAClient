import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { z } from "zod";
import { PNG } from "pngjs";
import { parseGmJson, writeGmYy } from "./gmYySchema.js";
import { project, resourceTypes, identifier, tool } from "./mcpTools/registry.js";
import { safeRelative } from "./mcpTools/transaction.js";
import { findCli } from "./agentCompile.js";
import { imageResult, previewImage } from "./agentVisual.js";

const DEFAULT_WIDTH = 320, DEFAULT_HEIGHT = 180;
const GRID_WIDTH = 256, GRID_HEIGHT = 144;
const LEGACY_WIDTH = 128, LEGACY_HEIGHT = 72;
const DEFAULT_CAPTURES = [{ frame: 15, label: "15f" }, { frame: 75, label: "75f" }];
const MAX_LOGS_CHARS = 4000;
const directories=new Set([...Object.keys(resourceTypes),"options","datafiles","extensions","configs","folders","includedfiles"]);

const NAMED_KEYS = new Map([
  ["up", "vk_up"], ["arrowup", "vk_up"], ["vk_up", "vk_up"],
  ["down", "vk_down"], ["arrowdown", "vk_down"], ["vk_down", "vk_down"],
  ["left", "vk_left"], ["arrowleft", "vk_left"], ["vk_left", "vk_left"],
  ["right", "vk_right"], ["arrowright", "vk_right"], ["vk_right", "vk_right"],
  ["space", "vk_space"], ["vk_space", "vk_space"],
  ["enter", "vk_enter"], ["return", "vk_enter"], ["vk_enter", "vk_enter"],
  ["escape", "vk_escape"], ["esc", "vk_escape"], ["vk_escape", "vk_escape"],
  ["shift", "vk_shift"], ["vk_shift", "vk_shift"],
  ["ctrl", "vk_control"], ["control", "vk_control"], ["vk_control", "vk_control"],
  ["alt", "vk_alt"], ["vk_alt", "vk_alt"],
  ["tab", "vk_tab"], ["vk_tab", "vk_tab"],
  ["backspace", "vk_backspace"], ["vk_backspace", "vk_backspace"],
  ...Array.from({ length: 12 }, (_, i) => [[`f${i + 1}`, `vk_f${i + 1}`], [`vk_f${i + 1}`, `vk_f${i + 1}`]]).flat()
]);

function preLaunchError(message) {
  return Object.assign(new Error(message), { preLaunch: true });
}

export function resolvePlaytestKeyGml(rawKey) {
  const cleaned = String(rawKey ?? "").trim();
  if (/^[A-Za-z0-9]$/.test(cleaned)) {
    return `ord("${cleaned.toUpperCase()}")`;
  }
  const named = NAMED_KEYS.get(cleaned.toLowerCase());
  if (named) return named;
  throw preLaunchError(`지원하지 않는 플레이 검사 키입니다 · ${cleaned}`);
}

export function normalizeCaptures(rawCaptures) {
  if (!rawCaptures || !rawCaptures.length) return DEFAULT_CAPTURES;
  const sorted = rawCaptures.map((c) => {
    const keys = Array.isArray(c.keys) && c.keys.length
      ? c.keys.map((entry) => {
          const rawKey = typeof entry === "string" ? entry : entry?.key;
          const holdFrames = typeof entry === "object" && Number.isInteger(entry?.holdFrames) ? entry.holdFrames : 2;
          return {
            key: String(rawKey).trim(),
            gmlKey: resolvePlaytestKeyGml(rawKey),
            holdFrames
          };
        })
      : [];
    return {
      frame: c.frame,
      label: (c.label || `${c.frame}f`).trim().slice(0, 40),
      gml: typeof c.gml === "string" && c.gml.trim() ? c.gml.trim() : "",
      keys
    };
  }).sort((a, b) => a.frame - b.frame);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].frame === sorted[i - 1].frame) {
      throw preLaunchError(`캡처 프레임이 중복됩니다 · ${sorted[i].frame}`);
    }
    if (sorted[i].gml && sorted[i].frame - sorted[i - 1].frame < 3) {
      throw preLaunchError(`gml이 있는 캡처는 직전 캡처보다 최소 3프레임 뒤여야 합니다 · ${sorted[i - 1].frame} -> ${sorted[i].frame}`);
    }
    if (sorted[i].keys.length && sorted[i].frame - sorted[i - 1].frame < 2) {
      throw preLaunchError(`keys가 있는 캡처는 직전 캡처보다 최소 2프레임 뒤여야 합니다 · ${sorted[i - 1].frame} -> ${sorted[i].frame}`);
    }
  }
  return sorted;
}

// Only application_surface samples cross the process boundary. Never
// capture a desktop, enumerate windows or accept a path from runner output.
function harness(tag, width = DEFAULT_WIDTH, height = DEFAULT_HEIGHT, captures = DEFAULT_CAPTURES) {
  const frameBytes = width * height * 4;
  const blocks = [];
  for (let i = 0; i < captures.length; i++) {
    const cap = captures[i];
    const minStartFrame = i === 0 ? 0 : captures[i - 1].frame + 1;
    if (cap.keys?.length) {
      for (const k of cap.keys) {
        const pressFrame = Math.max(minStartFrame, cap.frame - k.holdFrames);
        const pressLine = `keyboard_key_press(${k.gmlKey});`;
        if (pressFrame <= 0) {
          blocks.push(pressLine);
        } else {
          blocks.push(`call_later(${pressFrame}, time_source_units_frames, function() { ${pressLine} });`);
        }
      }
    }
    if (cap.gml) {
      const applyFrame = i === 0 ? Math.max(0, cap.frame - 2) : Math.max(captures[i - 1].frame + 1, cap.frame - 2);
      const snippet = [
        "try {",
        cap.gml,
        "} catch (_gma_step_err) {",
        `  show_debug_message("GMA_STEP_ERR_${i}(" + string(${cap.frame}) + "f): " + string(_gma_step_err));`,
        "}"
      ].join("\n");
      if (applyFrame <= 0) {
        blocks.push(snippet);
      } else {
        blocks.push(`call_later(${applyFrame}, time_source_units_frames, function() {\n${snippet}\n});`);
      }
    }
    const releaseLines = cap.keys?.length
      ? cap.keys.map((k) => `  keyboard_key_release(${k.gmlKey});`)
      : [];
    blocks.push([
      `call_later(${cap.frame}, time_source_units_frames, function() {`,
      `  show_debug_message("GMA_CAPTURE_${i} frame=${cap.frame}");`,
      "  if (surface_exists(application_surface)) {",
      "    var _w = surface_get_width(application_surface), _h = surface_get_height(application_surface);",
      "    if (_w * _h <= 16777216) {",
      "      var _raw = buffer_create(_w*_h*4, buffer_fixed, 1);",
      `      var _small = buffer_create(${frameBytes}, buffer_fixed, 1);`,
      "      buffer_get_surface(_raw, application_surface, 0);",
      `      for (var _j=0; _j<${height}; ++_j) for (var _i=0; _i<${width}; ++_i) {`,
      `        var _at = floor((_j+0.5)*_h/${height})*_w + floor((_i+0.5)*_w/${width});`,
      "        buffer_write(_small,buffer_u32,buffer_peek(_raw,_at*4,buffer_u32));",
      "      }",
      `      var _b64 = buffer_base64_encode(_small,0,${frameBytes});`,
      `      repeat (2) for (var _k=1; _k<=string_length(_b64); _k+=768) show_debug_message("${tag}${i}:"+string(_k)+":"+string_copy(_b64,_k,768)+"!");`,
      "      buffer_delete(_small); buffer_delete(_raw);",
      "    }",
      "  }",
      ...releaseLines,
      i === captures.length - 1 ? "  game_end();" : "",
      "});"
    ].join("\n"));
  }
  return blocks.join("\n");
}

export function extractPlaytestLogs(rawOutput, tag, maxChars = MAX_LOGS_CHARS) {
  if (!rawOutput) return { text: "", lineCount: 0, truncated: false };
  const chunkPattern = tag ? new RegExp(tag + "\\d+:\\d+:[A-Za-z0-9+/]+!?", "g") : null;
  const lines = [];
  for (const rawLine of String(rawOutput).split(/\r?\n/)) {
    const cleaned = (chunkPattern ? rawLine.replace(chunkPattern, "") : rawLine).trim();
    if (cleaned) lines.push(cleaned);
  }
  if (!lines.length) return { text: "", lineCount: 0, truncated: false };
  const joined = lines.join("\n");
  if (joined.length <= maxChars) return { text: joined, lineCount: lines.length, truncated: false };

  const errorPattern = /\b(error|fatal|exception|unhandled|assert|undefined|stack|fail(?:ed)?|warn(?:ing)?|shader|compile)\b|오류|예외|실패/i;
  const errorLines = [];
  const usedIdx = new Set();
  let errorLen = 0;
  const errorBudget = Math.floor(maxChars * 0.5);
  for (let i = 0; i < lines.length; i++) {
    if (!errorPattern.test(lines[i])) continue;
    const nextLen = errorLen + lines[i].length + 1;
    if (nextLen > errorBudget) break;
    errorLines.push(lines[i]);
    usedIdx.add(i);
    errorLen = nextLen;
  }
  const tailLines = [];
  let tailLen = 0;
  const tailBudget = maxChars - errorLen - 32;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (usedIdx.has(i)) continue;
    const nextLen = tailLen + lines[i].length + 1;
    if (nextLen > tailBudget) break;
    tailLines.push(lines[i]);
    tailLen = nextLen;
  }
  tailLines.reverse();
  const sections = [];
  if (errorLines.length) sections.push(errorLines.join("\n"));
  if (tailLines.length) sections.push("… (중간 생략)\n" + tailLines.join("\n"));
  const text = sections.join("\n").slice(0, maxChars);
  return { text, lineCount: lines.length, truncated: true };
}

async function stage(ctx, temp, tag, options = {}) {
  const proj = project(ctx);
  let target = proj.RoomOrderNodes?.[0]?.roomId;
  if (options.room) {
    const entry = proj.resources?.find(r => r?.id?.name === options.room && r?.id?.path === "rooms/" + options.room + "/" + options.room + ".yy");
    if (!entry) throw Error("지정한 룸을 찾을 수 없습니다 · " + options.room);
    target = entry.id;
  }
  if (!target || !/^[A-Za-z_]\w*$/.test(target.name) || target.path!=="rooms/"+target.name+"/"+target.name+".yy") throw Error("실행할 룸을 확인하세요.");
  const yyp=path.basename(ctx.requireProjectYyp());
  let total=0, count=0;
  async function copy(relative) {
    ctx.signal.throwIfAborted();
    const source=ctx.assertSafeProjectPath(path.join(ctx.projectRoot,safeRelative(relative)));
    const stat=await fs.lstat(source);
    if (stat.isSymbolicLink() || ++count>25000) throw Error("플레이 검사 복사 범위를 확인하세요.");
    const dest=path.join(temp,relative);
    if (stat.isDirectory()) {
      await fs.mkdir(dest);
      for (const file of await fs.readdir(source)) if (!file.startsWith(".")) await copy(relative+"/"+file);
    } else {
      if (!stat.isFile() || stat.nlink!==1 || (total+=stat.size)>512*1024*1024) throw Error("플레이 검사 복사 한도(512MB) 또는 링크 파일을 확인하세요.");
      await fs.copyFile(source,dest);
    }
  }
  for (const f of await fs.readdir(ctx.projectRoot)) {
    if (directories.has(f) || f===yyp || f===path.basename(yyp,".yyp")+".resource_order") await copy(f);
  }
  const stagedYypPath = path.join(temp, yyp);
  if (options.room && proj.RoomOrderNodes?.[0]?.roomId?.name !== target.name) {
    const stagedYyp = parseGmJson(await fs.readFile(stagedYypPath, "utf8"));
    const rest = (stagedYyp.RoomOrderNodes || []).filter(n => n?.roomId?.name !== target.name);
    stagedYyp.RoomOrderNodes = [{ roomId: { name: target.name, path: target.path } }, ...rest];
    writeGmYy(stagedYypPath, stagedYyp);
  }
  const roomFile=path.join(temp,target.path);
  const room=parseGmJson(await fs.readFile(roomFile,"utf8"));
  const codeFile="rooms/"+target.name+"/RoomCreationCode.gml";
  if (room.creationCodeFile && room.creationCodeFile!==codeFile) throw Error("표준 룸 생성 코드 경로가 필요합니다.");
  const original=room.creationCodeFile ? await fs.readFile(path.join(temp,codeFile),"utf8") : "";
  room.creationCodeFile=codeFile;
  writeGmYy(roomFile,room);
  const captures = normalizeCaptures(options.captures);
  const useGrid = captures.length > 2;
  const width = options.width ?? (useGrid ? GRID_WIDTH : DEFAULT_WIDTH);
  const height = options.height ?? (useGrid ? GRID_HEIGHT : DEFAULT_HEIGHT);
  await fs.writeFile(path.join(temp,codeFile),harness(tag, width, height, captures)+"\n"+original);
  return { file: stagedYypPath, roomName: target.name, width, height, captures };
}

import { killProcessTree } from "./processKill.js";

function execute(ctx, cli, file) {
  return new Promise((resolve, reject) => {
    const env = ctx.gmCli.getGmCliEnv();
    for (const key of Object.keys(env)) if (/API_KEY|TOKEN|SECRET|PASSWORD|NODE_OPTIONS/i.test(key)) delete env[key];
    const child = spawn(process.execPath, [cli, "run", "--verbose", "--target", "windows", "--runtime", "vm", file],
      { env, cwd: os.tmpdir(), windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let data = "", stopped = false;
    const stop = () => {
      if (stopped || !child.pid || child.exitCode !== null) return;
      stopped = true;
      void killProcessTree(child);
    };
    const unregisterPlaytest = ctx.registerPlaytestStop?.(stop);
    const timer = setTimeout(stop, 90000);
    const receive = chunk => { if (!stopped) data += chunk; if (data.length > 8000000) stop(); };
    child.stdout.on("data", receive);
    child.stderr.on("data", receive);
    child.once("error", (err) => {
      clearTimeout(timer);
      ctx.signal.removeEventListener("abort", stop);
      unregisterPlaytest?.();
      reject(err);
    });
    child.once("close", code => {
      clearTimeout(timer);
      ctx.signal.removeEventListener("abort", stop);
      unregisterPlaytest?.();
      if (stopped) reject(Error("플레이 검사가 취소되었거나 시간·출력 한도를 넘었습니다."));
      else resolve({ code, data });
    });
    ctx.signal.addEventListener("abort", stop, { once: true });
    if (ctx.signal.aborted) stop();
  });
}

function downscalePngHalf(src) {
  const nw = Math.max(1, Math.floor(src.width / 2));
  const nh = Math.max(1, Math.floor(src.height / 2));
  const dst = new PNG({ width: nw, height: nh });
  for (let y = 0; y < nh; y++) {
    for (let x = 0; x < nw; x++) {
      const si = 4 * ((y * 2) * src.width + (x * 2));
      const di = 4 * (y * nw + x);
      dst.data[di] = src.data[si];
      dst.data[di + 1] = src.data[si + 1];
      dst.data[di + 2] = src.data[si + 2];
      dst.data[di + 3] = 255;
    }
  }
  return dst;
}

export function compareFrames(samples, options = {}) {
  const captures = options.captures ?? DEFAULT_CAPTURES;
  const inferredLegacy = !options.width && !options.height && samples[0]?.length === LEGACY_WIDTH * LEGACY_HEIGHT * 4;
  const width = options.width ?? (inferredLegacy ? LEGACY_WIDTH : (samples.length > 2 ? GRID_WIDTH : DEFAULT_WIDTH));
  const height = options.height ?? (inferredLegacy ? LEGACY_HEIGHT : (samples.length > 2 ? GRID_HEIGHT : DEFAULT_HEIGHT));
  const frameBytes = width * height * 4;
  const cols = samples.length === 1 ? 1 : 2;
  const rows = Math.ceil(samples.length / cols);
  const png = new PNG({ width: width * cols, height: height * rows });
  for (let p = 0; p < png.data.length; p += 4) png.data.set([22, 24, 28, 255], p);
  let changed = 0;
  const stats = samples.map((bytes, n) => {
    if (bytes.length !== frameBytes) throw Error("게임 프레임이 불완전합니다.");
    const ox = (n % cols) * width;
    const oy = Math.floor(n / cols) * height;
    const colors = new Map();
    let changedFromPrev = 0;
    for (let i = 0; i < bytes.length; i += 4) {
      const x = (i / 4) % width, y = Math.floor(i / 4 / width);
      const [r, g, b] = [bytes[i], bytes[i + 1], bytes[i + 2]];
      if (n) {
        if (Math.abs(r - samples[0][i]) + Math.abs(g - samples[0][i + 1]) + Math.abs(b - samples[0][i + 2]) > 45) changed++;
        if (Math.abs(r - samples[n - 1][i]) + Math.abs(g - samples[n - 1][i + 1]) + Math.abs(b - samples[n - 1][i + 2]) > 45) changedFromPrev++;
      }
      png.data.set([r, g, b, 255], 4 * ((oy + y) * png.width + ox + x));
      const key = bytes.toString("hex", i, i + 3);
      const c = colors.get(key) ?? { rgb: "#" + key, pixels: 0, x: 0, y: 0 };
      c.pixels++; c.x += x; c.y += y; colors.set(key, c);
    }
    const cap = captures[n] ?? { frame: n, label: `${n}` };
    return {
      frame: cap.frame,
      label: cap.label,
      ...(n ? { changedFromPrev } : {}),
      distinct: colors.size,
      dominant: [...colors.values()].sort((a, b) => b.pixels - a.pixels).slice(0, 5)
        .map(c => ({ rgb: c.rgb, pixels: c.pixels, center: [Math.round(c.x / c.pixels), Math.round(c.y / c.pixels)] }))
    };
  });
  const roomLabel = options.roomName ? ` · ${options.roomName}` : "";
  const capSummary = stats.map(s => `${s.label}(${s.frame}f)`).join(" / ");
  const hasInput = captures.some(c => c.gml || (c.keys && c.keys.length));
  const label = `게임 화면${roomLabel} · ${capSummary} (${width}×${height}${hasInput ? "" : ", 입력 없음"})`;
  const payload = { status: "captured", width, height, stats, changedPixels: changed };
  if (options.roomName) payload.room = options.roomName;
  if (options.logs) {
    payload.logs = options.logs.text;
    payload.logLineCount = options.logs.lineCount;
    if (options.logs.truncated) payload.logsTruncated = true;
  }
  const result = imageResult(payload, png, label);
  // Fall back to half resolution only if the PNG exceeds the inline preview budget.
  if (!result[previewImage] && width > LEGACY_WIDTH) {
    imageResult(result, downscalePngHalf(png), `${label} · 축소`);
  }
  return result;
}

export async function playtest(ctx, options = {}) {
  if (process.platform !== "win32") throw preLaunchError("플레이 검사는 Windows에서만 지원합니다.");
  const runBody = async () => {
    if (ctx.gameBusy?.()) {
      if (typeof ctx.stopGame === "function") await ctx.stopGame();
      if (ctx.gameBusy?.()) throw preLaunchError("실행 중인 게임을 종료하지 못했습니다. 게임 창을 닫고 다시 시도하세요.");
    }
    const cli = await findCli().catch(() => null);
    if (!cli) throw preLaunchError("로컬 gm-cli가 필요합니다.");
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), "gma-play-"));
    const tag = "GMA" + randomUUID().replaceAll("-", "");
    try {
      const { file, roomName, width, height, captures } = await stage(ctx, temp, tag, options);
      const frameBytes = width * height * 4;
      ctx.signal.throwIfAborted();
      if (ctx.gameBusy?.()) {
        if (typeof ctx.stopGame === "function") await ctx.stopGame();
        if (ctx.gameBusy?.()) throw preLaunchError("게임이 이미 실행 중입니다.");
      }
      const { code, data } = await execute(ctx, cli, file);
      ctx.signal.throwIfAborted();
      const samples = captures.map((_, i) => {
        // The CLI can interleave log records. Accept only exact chunks in order.
        const chunks = new Map();
        for (const match of data.replace(/\s+/g, "").matchAll(new RegExp(tag + i + ":(\\d+):([A-Za-z0-9+/]{768})!", "g"))) {
          chunks.set(Number(match[1]), match[2]);
        }
        const encoded = Array.from({ length: frameBytes / 576 }, (_, k) => chunks.get(1 + k * 768)).join("");
        return Buffer.from(encoded, "base64");
      });
      const logs = extractPlaytestLogs(data, tag);
      if (code !== 0 || samples.some(b => b.length !== frameBytes)) {
        const captured = samples.filter(b => b.length === frameBytes).length;
        const errLogs = logs.text ? "\n[실행 로그]\n" + logs.text.slice(0, 2000) : "";
        throw Error("게임 화면 확인 실패 · " + roomName + " · 종료 코드 " + code + " · 정상 프레임 " + captured + "/" + captures.length + ". 첫 룸 실행과 application_surface를 확인하세요." + errLogs);
      }
      return compareFrames(samples, { width, height, roomName, logs, captures });
    } finally {
      if (path.dirname(temp) === path.resolve(os.tmpdir()) && path.basename(temp).startsWith("gma-play-")) {
        await fs.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      }
    }
  };
  if (typeof ctx.withPlaytestLock === "function") {
    return await ctx.withPlaytestLock(runBody);
  }
  return await runBody();
}

export const playTool={
  ...tool("game_playtest",
    "신뢰한 프로젝트 복사본에서 Windows VM 게임을 실행하고 프레임 캡처(1~2장은 320×180, 3~4장은 256×144 2×2)와 실행 로그·오류를 반환한다. " +
    "실행 중인 게임이 있으면 먼저 자동 종료한다. room으로 시작 룸을 고를 수 있고, " +
    "captures([{frame,label,keys,gml}])로 한 번의 실행에서 키 입력(keys: [\"B\"] 또는 [{key:\"W\",holdFrames:30}], 영숫자·vk_*/up/down/left/right/space/enter/f1..f12)과 " +
    "디버그 변수 변경(gml: 캡처 2프레임 전 실행, 직전 캡처보다 최소 3프레임 뒤)을 순서대로 캡처한다.",
    {
      room: identifier.optional(),
      captures: z.array(z.strictObject({
        frame: z.number().int().min(1).max(600),
        label: z.string().trim().min(1).max(40).optional(),
        keys: z.array(z.union([
          z.string().trim().min(1).max(20),
          z.strictObject({
            key: z.string().trim().min(1).max(20),
            holdFrames: z.number().int().min(1).max(120).optional()
          })
        ])).min(1).max(6).optional(),
        gml: z.string().max(2000).optional()
      })).min(1).max(4).optional()
    },null,(ctx, args)=>{
      if (!ctx.playtestAuthorized) throw preLaunchError("이번 요청에서 플레이 검사를 선택하세요.");
      return playtest(ctx, args);
    }),
  readOnly:false, annotations:{readOnlyHint:false}
};
