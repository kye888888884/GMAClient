import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { appendIncludedFile } from "../models3d/routes.js";
import { identifier, project, tool } from "./registry.js";
import { projectFile, safeRelative } from "./transaction.js";
import { colour, num, optional, ref, uint, update, upsert } from "./resources.js";
import { pixelTools } from "./spritePixels.js";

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
  upsert("sounds","sound_upsert","사운드 리소스 생성 및 메타데이터 편집. 오디오 생성은 지원하지 않음.",{
    volume:num.min(0).max(1).optional(), ...optional("compression channelFormat sampleRate bitDepth bitRate",uint),
    preload:bool.optional(), audioGroupName:identifier.optional()
  },(ctx,name,patch) => ctx.crud("POST /local/sounds/:name/properties",name,patch)),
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
    if (!project(ctx).IncludedFiles.some(item => (item.filePath + "/" + item.name).toLowerCase() === ("datafiles/" + relPath).toLowerCase())) {
      const next = appendIncludedFile(fs.readFileSync(yyp,"utf8"),filePath,name);
      ctx.gmCli.writeYypWithResourceGuard(next);
    }
    return { saved:relPath };
  })
];
