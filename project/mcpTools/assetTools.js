import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { publicAssetUrl } from "../localConfig.js";
import { appendIncludedFile } from "../models3d/routes.js";
import { identifier, project, tool } from "./registry.js";
import { projectFile, safeRelative } from "./transaction.js";
import { colour, dataOf, ensure, num, optional, ref, targets, uint, update, upsert } from "./resources.js";
import { pixelTools } from "./spritePixels.js";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason || new Error("요청이 취소되었습니다."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

async function prepareSpriteImage(ctx, { name, prompt, width, height, frameCount = 1 }) {
  const authorization = ctx.connection?.authorization;
  if (!authorization) {
    throw new Error("이미지 생성은 로그인(중앙 서버 크레딧) 상태에서 사용할 수 있습니다.");
  }
  if (typeof ctx.requestPaidApproval !== "function") {
    throw new Error("유료 호출 승인 경로가 설정되지 않았습니다.");
  }
  const existing = dataOf(ctx, "sprites", name, true);
  const targetW = width ?? existing?.width ?? 64;
  const targetH = height ?? existing?.height ?? 64;
  if (existing && (existing.width !== targetW || existing.height !== targetH)) {
    throw new Error(`기존 스프라이트 크기(${existing.width}x${existing.height})와 요청 크기(${targetW}x${targetH})가 다릅니다.`);
  }
  if (existing && Array.isArray(existing.layers) && existing.layers.length > 1) {
    throw new Error("다중 GameMaker 레이어를 가진 스프라이트는 AI 이미지로 직접 덮어쓸 수 없습니다. 새 스프라이트 이름을 지정하세요.");
  }
  const baseUrl = ctx.assetServerUrl || publicAssetUrl;
  const fetchFn = ctx.fetchImpl || fetch;
  await ctx.requestPaidApproval({
    tool: "sprite_generate_image",
    kind: "image",
    name,
    prompt,
    authMode: "server",
    estimatedCost: `${frameCount}프레임 (${targetW}×${targetH})`,
    details: existing ? "기존 스프라이트 교체" : "새 스프라이트 생성"
  });
  ctx.signal?.throwIfAborted();
  const submitRes = await fetchFn(`${baseUrl}/api/jobs`, {
    method: "POST",
    redirect: "error",
    signal: ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
    headers: { "Content-Type": "application/json", Authorization: authorization },
    body: JSON.stringify({ type: "pixel", prompt, options: { width: targetW, height: targetH, frameCount } })
  });
  const submitData = await submitRes.json().catch(() => ({}));
  if (!submitRes.ok) {
    throw new Error(submitData?.error || `이미지 생성 요청 실패 (HTTP ${submitRes.status})`);
  }
  const jobId = submitData.jobId;
  if (!jobId) throw new Error("이미지 생성 작업 ID를 받지 못했습니다.");

  const deadline = Date.now() + 120_000;
  let job = submitData;
  while (job.status !== "done") {
    if (job.status === "error") throw new Error(job.log || "이미지 생성 작업이 실패했습니다.");
    if (Date.now() > deadline) throw new Error("이미지 생성 대기 시간이 초과되었습니다 (120초).");
    await sleep(1200, ctx.signal);
    const pollRes = await fetchFn(`${baseUrl}/api/jobs/${encodeURIComponent(jobId)}`, {
      redirect: "error",
      signal: ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
      headers: { Authorization: authorization }
    });
    job = await pollRes.json().catch(() => ({}));
    if (!pollRes.ok) throw new Error(job?.error || `이미지 작업 조회 실패 (HTTP ${pollRes.status})`);
  }

  const urls = Array.isArray(job.frames) && job.frames.length
    ? job.frames
    : (job.resultUrl ? [job.resultUrl] : []);
  if (!urls.length) throw new Error("생성된 이미지 URL이 비어 있습니다.");

  const pngs = [];
  for (const rawUrl of urls) {
    const absUrl = new URL(rawUrl, `${baseUrl}/`);
    const imgRes = await fetchFn(absUrl.href, {
      redirect: "error",
      signal: ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000)
    });
    if (!imgRes.ok) throw new Error(`생성 이미지 다운로드 실패 (HTTP ${imgRes.status})`);
    const buf = Buffer.from(await imgRes.arrayBuffer());
    if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_MAGIC)) {
      throw new Error("유효한 PNG 이미지가 반환되지 않았습니다.");
    }
    pngs.push(buf);
  }
  return { targetW, targetH, pngs, enhancedPrompt: job.enhancedPrompt };
}

async function commitSpriteImage(ctx, { name, folderPath }, { targetW, targetH, pngs, enhancedPrompt }) {
  const existing = dataOf(ctx, "sprites", name, true);
  const sprite = await ensure(ctx, "sprites", { name, folderPath }, { width: targetW, height: targetH }, existing);
  const oldIds = (sprite.frames || []).map((f) => f["%Name"] ?? f.name).filter(Boolean);
  const payload = pngs.length > 1
    ? {
        width: targetW,
        height: targetH,
        baseFrameIds: oldIds,
        frames: pngs.map((buf, index) => ({
          index,
          frameId: oldIds[index] || randomUUID(),
          ...(index >= oldIds.length ? { newFrame: true } : {}),
          base64: buf.toString("base64")
        }))
      }
    : {
        frames: [{ index: 0, base64: pngs[0].toString("base64") }]
      };
  await ctx.crud("PUT /local/sprites/:name/frames", name, payload);
  return {
    name,
    saved: true,
    width: targetW,
    height: targetH,
    frames: pngs.length,
    enhancedPrompt,
    note: "에셋 파일은 롤백 가능하지만 소모된 크레딧은 복구되지 않습니다."
  };
}

async function prepareSoundSfx(ctx, { name, prompt, durationSeconds = 1, loop = false, modelId = "eleven_text_to_sound_v3", promptInfluence = 0.3 }) {
  const authorization = ctx.connection?.authorization;
  const personalKey = ctx.elevenLabsKey;
  if (!authorization && !personalKey) {
    throw new Error("효과음 생성을 위해 로그인하거나 사운드 탭/환경 변수에 개인 ElevenLabs 키를 설정하세요.");
  }
  if (typeof ctx.requestPaidApproval !== "function") {
    throw new Error("유료 호출 승인 경로가 설정되지 않았습니다.");
  }
  const authMode = authorization ? "server" : "personal";
  const clampedDuration = Math.max(0.5, Math.min(10, Number(durationSeconds)));
  const effectiveModelId = loop ? "eleven_text_to_sound_v2" : modelId;
  const estimatedCredits = Math.ceil(clampedDuration * 14);
  const baseUrl = ctx.assetServerUrl || publicAssetUrl;
  const fetchFn = ctx.fetchImpl || fetch;

  await ctx.requestPaidApproval({
    tool: "sound_generate_sfx",
    kind: "sound",
    name,
    prompt,
    authMode,
    estimatedCost: authMode === "server"
      ? `약 ${estimatedCredits}크레딧 (${clampedDuration}초)`
      : `개인 키 과금 (${clampedDuration}초)`,
    details: `${loop ? "반복(Loop) · " : ""}${effectiveModelId}`
  });
  ctx.signal?.throwIfAborted();

  let mp3Buffer;
  let usedPrompt = prompt;
  if (authMode === "server") {
    const response = await fetchFn(`${baseUrl}/api/ai/sound/generate`, {
      method: "POST",
      redirect: "error",
      signal: ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(65_000)]) : AbortSignal.timeout(65_000),
      headers: { "Content-Type": "application/json", Authorization: authorization },
      body: JSON.stringify({
        prompt,
        modelId: effectiveModelId,
        durationSeconds: clampedDuration,
        promptInfluence,
        loop,
        variations: 1
      })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data?.error || `효과음 생성 실패 (HTTP ${response.status})`);
    const candidate = Array.isArray(data.candidates) ? data.candidates[0] : null;
    if (!candidate?.base64) throw new Error("생성된 효과음 데이터가 비어 있습니다.");
    usedPrompt = typeof data.usedPrompt === "string" ? data.usedPrompt : prompt;
    mp3Buffer = Buffer.from(candidate.base64, "base64");
  } else {
    const response = await fetchFn("https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_128", {
      method: "POST",
      redirect: "error",
      signal: ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(65_000)]) : AbortSignal.timeout(65_000),
      headers: {
        "xi-api-key": personalKey,
        "Content-Type": "application/json",
        "Accept": "audio/mpeg"
      },
      body: JSON.stringify({
        text: prompt,
        model_id: effectiveModelId,
        prompt_influence: promptInfluence,
        loop,
        duration_seconds: clampedDuration
      })
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`ElevenLabs 효과음 생성 실패 (HTTP ${response.status})`);
    }
    mp3Buffer = Buffer.from(await response.arrayBuffer());
  }
  if (!mp3Buffer.length) throw new Error("빈 오디오 응답이 반환되었습니다.");
  return { mp3Buffer, clampedDuration, authMode, usedPrompt };
}

async function commitSoundSfx(ctx, { name, folderPath }, { mp3Buffer, clampedDuration, authMode, usedPrompt }) {
  const existing = dataOf(ctx, "sounds", name, true);
  await ensure(ctx, "sounds", { name, folderPath }, {}, existing);
  if (typeof ctx.saveSoundBuffer !== "function") {
    throw new Error("사운드 저장 경로가 설정되지 않았습니다.");
  }
  const saved = ctx.saveSoundBuffer(name, mp3Buffer, ".mp3", {
    duration: clampedDuration,
    sampleRate: 44100
  });
  return {
    name,
    saved: true,
    soundFile: saved.soundFile,
    durationSeconds: clampedDuration,
    authMode,
    sizeBytes: mp3Buffer.length,
    usedPrompt,
    note: "에셋 파일은 롤백 가능하지만 소모된 크레딧은 복구되지 않습니다."
  };
}

const bool = z.boolean();
const text = z.string();
const textures = ["Pixel","Disk","Square","Line","Star","Circle","Ring","Sphere","Flare","Spark","Explosion","Cloud","Smoke","Snow"];
const emitter = z.strictObject({
  name: text.min(1), texture:z.union([uint.max(13),z.enum(textures)]).optional(), spriteName:identifier.nullable().optional(),
  ...optional("mode distribution shape emitDelayUnits emitIntervalUnits emitCount spawnOnDeathCount spawnOnUpdateCount",uint),
  ...optional("editorColour startColour midColour endColour",colour),
  ...optional("additiveBlend editorDrawShape enabled locked orientationRelative spriteAnimate spriteRandom spriteStretch",bool),
  ...optional("directionIncrease directionMax directionMin directionWiggle emitDelayMax emitDelayMin emitIntervalMax emitIntervalMin gravityDirection gravityForce headPosition lifetimeMax lifetimeMin orientationIncrease orientationMax orientationMin orientationWiggle regionH regionW regionX regionY scaleX scaleY sizeIncrease sizeMax sizeMin sizeWiggle speedIncrease speedMax speedMin speedWiggle"),
  ...optional("spawnOnDeathGMPreset spawnOnUpdateGMPreset",text), ...optional("linkedEmitter GMPresetName",text.nullable())
});

async function particles(ctx, name, { emitters, replaceAll, ...patch }, previous, created) {
  if (emitters) {
    const byName = new Map(emitters.map(({spriteName,...item}) => {
      if (spriteName !== undefined) item.spriteId = ref(ctx,"sprites",spriteName);
      if (typeof item.texture === "string") item.texture = textures.indexOf(item.texture);
      return [item.name,item];
    }));
    if (byName.size !== emitters.length) throw new Error("중복된 이미터 이름입니다.");
    patch.emitters = created || replaceAll ? [...byName.values()] : (previous.emitters ?? []).map(old => {
      const item = byName.get(old.name);
      byName.delete(old.name);
      return item ?? old;
    }).concat([...byName.values()]);
  }
  await update(ctx,"particles",name,patch);
}

function included(ctx, input) {
  const { relPath, targetPath } = ctx.normalizeIncludedPath(safeRelative(input));
  projectFile(ctx, "datafiles/" + relPath);
  if (!ctx.includedTextExtensions.has(path.extname(relPath).toLowerCase()) || /^(?:gma_3d\/|.*\/?\.env(?:\.|$))/i.test(relPath)) {
    throw new Error("편집 가능한 Included Files 텍스트 경로만 지원합니다.");
  }
  return { relPath, targetPath };
}

export const assetTools = [
  ...pixelTools,
  upsert("sprites","sprite_inspect_or_update","이름만 전달하면 조회. 생성 시 width/height. separateTexturePage는 For3D.",{
    ...optional("width height",uint.min(1).max(2048)), separateTexturePage:bool.optional(),
    origin:z.strictObject({...optional("x y preset")}).optional(),
    collision:z.strictObject({...optional("bboxMode collisionKind left right top bottom tolerance")}).optional(),
    ...optional("playbackSpeed playbackSpeedType")
  },async (ctx,name,{width,height,separateTexturePage,...patch},previous) => {
    if ((width && width !== previous.width) || (height && height !== previous.height)) throw new Error("기존 스프라이트 크기는 프레임 편집기로 변경하세요.");
    if (Object.keys(patch).length) await ctx.crud("PATCH /local/sprites/:name",name,patch);
    if (separateTexturePage != null) await ctx.crud("PATCH /local/sprites/:name",name,{For3D:separateTexturePage});
  },true),
  upsert("tilesets","tileset_inspect_or_update","이름만 전달하면 조회. 스프라이트와 타일 크기, 간격, 내보내기 설정.",{
    spriteName:identifier.nullable().optional(), spriteNoExport:bool.optional(),
    ...optional("tileWidth tileHeight tilexoff tileyoff tilehsep tilevsep tilehborder tilevborder out_columns tileAnimationSpeed",uint.max(4096)),
    tileAnimationFrames:z.array(uint).optional()
  },(ctx,name,{spriteName,...patch}) => {
    if (spriteName !== undefined) patch.spriteId = ref(ctx,"sprites",spriteName);
    return update(ctx,"tilesets",name,patch);
  },true),
  upsert("extensions","extension_inspect_or_update","이름만 전달하면 조회. 확장 속성과 기존 텍스트 파일 편집.",{
    ...optional("author license description extensionVersion",text), exportToGame:bool.optional(),
    copyToTargets:text.regex(/^-?\d+$/).optional(), file:z.strictObject({filename:text.regex(/^[\w -]+\.[\w]+$/),content:text}).optional(),
    options:z.array(z.strictObject({name:text, value:text, ...optional("description displayName",text)})).optional()
  },async (ctx,name,{file,...patch},previous) => {
    if (patch.options) {
      const values = new Map((previous.options ?? []).map(o => [o.name,o]));
      for (const o of patch.options) values.set(o.name,{...values.get(o.name),...o,defaultValue:o.value});
      patch.options = [...values.values()];
    }
    if (Object.keys(patch).length) await update(ctx,"extensions",name,patch);
    if (file) {
      if (!previous.files.some(f => f.filename === file.filename)) throw new Error("등록된 확장 파일이 아닙니다.");
      await ctx.crud("PUT /local/extensions/:name/files/:filename/content",{name,filename:file.filename},{content:file.content});
    }
  },true),
  upsert("fonts","font_upsert","폰트 생성 또는 속성 변경.",{
    fontName:text.optional(), ...optional("size antiAlias sdfSpread"), ...optional("bold italic usesSDF",bool),
    sampleText:text.optional(), ranges:z.array(z.strictObject({lower:uint,upper:uint})).optional()
  }),
  upsert("sounds","sound_upsert","사운드 리소스 생성 및 메타데이터 편집. AI 효과음 생성은 sound_generate_sfx 사용.",{
    volume:num.min(0).max(1).optional(), ...optional("compression channelFormat sampleRate bitDepth bitRate",uint),
    preload:bool.optional(), audioGroupName:identifier.optional()
  },(ctx,name,patch) => ctx.crud("POST /local/sounds/:name/properties",name,patch)),
  tool("sprite_generate_image","유료 AI 이미지(픽셀아트)를 생성해 스프라이트에 저장한다. 로그인(서버 크레딧) 전용이며 자동 허가 OFF 시 사용자 승인을 기다린다.",{
    name:identifier,
    prompt:text.min(1).max(400),
    width:uint.min(16).max(512).optional(),
    height:uint.min(16).max(512).optional(),
    frameCount:uint.min(1).max(16).optional(),
    folderPath:text.optional()
  },(args,ctx) => [...targets("sprites",args.name), ...(ctx?.referencedTilesets ? ctx.referencedTilesets(args.name) : [])],commitSpriteImage,prepareSpriteImage),
  tool("sound_generate_sfx","유료 AI 효과음(ElevenLabs SFX)을 생성해 사운드에 저장한다. durationSeconds 기본값은 1초(0.5~10초 자율 설정 가능). 로그인 시 서버 크레딧, 비로그인 시 개인 ElevenLabs 키를 사용하며 자동 허가 OFF 시 사용자 승인을 기다린다.",{
    name:identifier,
    prompt:text.min(1).max(200),
    durationSeconds:num.min(0.5).max(10).optional(),
    loop:bool.optional(),
    modelId:z.enum(["eleven_text_to_sound_v3","eleven_text_to_sound_v2"]).optional(),
    promptInfluence:num.min(0).max(1).optional(),
    folderPath:text.optional()
  },args => targets("sounds",args.name),commitSoundSfx,prepareSoundSfx),
  upsert("particles","particle_system_upsert","파티클 시스템과 이름별 이미터 병합. 기본 texture는 Pixel(0)부터 Snow(13), 색상은 ABGR. replaceAll은 이미터 전체 교체.",{
    emitters:z.array(emitter).optional(),replaceAll:bool.optional(),drawOrder:uint.max(1).optional(),
    ...optional("backdropHeight backdropImageOpacity backdropWidth backdropXOffset backdropYOffset xorigin yorigin"),
    ...optional("showBackdrop showBackdropImage",bool)
  },particles),
  tool("included_file_list","datafiles 아래 폴더와 파일 목록.",{},null,async ctx => {
    if (!fs.existsSync(projectFile(ctx,"datafiles"))) return [];
    return (await ctx.crud("GET /local/included-files/tree")).root.children;
  }),
  tool("included_file_read","datafiles 기준 상대 경로로 텍스트 읽기.",{path:text,offset:uint.optional()},null,async (ctx,args) => {
    const {relPath,targetPath} = included(ctx,args.path);
    if (fs.statSync(targetPath).size > 5_000_000) throw new Error("5MB 초과 파일입니다.");
    const {content} = await ctx.crud("GET /local/included-files/content",undefined,{}, {path:relPath});
    const offset = args.offset ?? 0;
    return {path:relPath, total:content.length, content:content.slice(offset,offset+20000)};
  }),
  tool("included_file_write","datafiles 기준 상대 경로에 텍스트 전체 저장 및 프로젝트 등록. JSON은 구문 검사.",{
    path:text, content:text.max(1000000)
  },({path}) => ["datafiles/"+safeRelative(path)],async (ctx,{path:input,content}) => {
    const {relPath} = included(ctx,input);
    if (/\.json$/i.test(relPath)) JSON.parse(content);
    await ctx.crud("PUT /local/included-files/content",undefined,{path:relPath,content,create:true});
    const name = path.posix.basename(relPath), filePath = path.posix.dirname("datafiles/" + relPath);
    const yyp = ctx.requireProjectYyp();
    const includedFiles = Array.isArray(project(ctx).IncludedFiles) ? project(ctx).IncludedFiles : [];
    if (!includedFiles.some(item => (item.filePath + "/" + item.name).toLowerCase() === ("datafiles/" + relPath).toLowerCase())) {
      const next = appendIncludedFile(fs.readFileSync(yyp,"utf8"),filePath,name);
      ctx.gmCli.writeYypWithResourceGuard(next);
    }
    return { saved:relPath };
  })
];
