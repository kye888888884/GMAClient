import { z } from "zod";
import { buildAssetTrack } from "../sequenceTracks.js";
import { colourChannel, colourKeyframe, realChannel, realKeyframe, unpackColour } from "../sequenceKeyframes.js";
import { makeAudio, makeGroup } from "../../src/utils/sequenceTracks.js";
import { toCurve } from "../../src/utils/sequenceCurves.js";
import { identifier } from "./registry.js";
import { colour, num, optional, ref, uint, update, upsert } from "./resources.js";

const props = { position:["x","y"], rotation:["rotation"], scale:["scaleX","scaleY"], origin:["originX","originY"],
  image_index:["imageIndex"], image_speed:["imageSpeed"], blend_multiply:["colour"] };
const track = z.strictObject({
  type:z.enum(["GMGroupTrack","GMGraphicTrack","GMInstanceTrack","GMAudioTrack"]),
  name:identifier.describe("그룹 이름 또는 실제 sprite/object/sound 이름"),
  group:z.string().optional().describe("먼저 생성한 상위 그룹 이름"),
  start:num.nonnegative().optional(), duration:num.positive().optional(),
  keys:z.array(z.strictObject({frame:num.nonnegative(), colour:colour.optional().describe("ABGR"),
    ...optional("x y rotation scaleX scaleY originX originY imageIndex imageSpeed")
  })).optional(),
  curves:z.array(z.enum(Object.keys(props).filter(key => key !== "blend_multiply"))).optional()
    .describe("해당 GMRealTrack의 키를 양 축 EmbeddedAnimCurve로 변환")
});

function one(list, name, type) {
  const found = list.filter(t => t.resourceType === type && t.name === name);
  if (found.length > 1) throw new Error("동일 이름의 트랙이 여러 개입니다. " + name);
  return found[0];
}

function editKey(child, edit, fields) {
  const keys = child.keyframes.Keyframes;
  if (keys.some(k => Object.values(k.Channels).some(c => c.AnimCurveId || c.EmbeddedAnimCurve))) {
    throw new Error("이미 커브가 있는 트랙의 키를 덮어쓸 수 없습니다. " + child.name);
  }
  const old = keys.find(k => k.Key === edit.frame);
  const isColour = child.resourceType === "GMColourTrack";
  const key = old ?? (isColour ? colourKeyframe(edit.frame,unpackColour(edit.colour)) :
    realKeyframe(edit.frame, fields.map(() => ["scale","image_speed"].includes(child.name) ? 1 : 0)));
  fields.forEach((field,index) => {
    if (edit[field] == null) return;
    key.Channels[index] = isColour ? colourChannel(unpackColour(edit[field]),key.Channels[index])
      : realChannel(edit[field],key.Channels[index]);
  });
  if (!old) {
    const i = keys.findIndex(k => k.Key > edit.frame);
    keys.splice(i < 0 ? keys.length : i,0,key);
  }
}

function editTrack(ctx, list, edit, length) {
  const { type, name, keys = [], curves = [] } = edit;
  const old = one(list,name,type);
  if (type === "GMGroupTrack") {
    if (!old) list.push(makeGroup(name));
    return;
  }
  const dir = { GMGraphicTrack:"sprites", GMInstanceTrack:"objects", GMAudioTrack:"sounds" }[type];
  const target = ref(ctx,dir,name);
  const item = old ?? (type === "GMAudioTrack" ? makeAudio(name,length) : buildAssetTrack(dir.slice(0,-1),name,length,{}));
  if (!old) list.push(item);
  const clips = item.keyframes.Keyframes;
  if (clips.length !== 1 || clips[0].Channels[0]?.Id?.path !== target.path) throw new Error("단일 에셋 클립을 확인하세요. " + name);
  const clip = clips[0];
  if (edit.start != null) clip.Key = edit.start;
  if (edit.duration != null || !old) clip.Length = edit.duration ?? length - clip.Key;
  if (clip.Length <= 0 || clip.Key + clip.Length > length) throw new Error("클립이 시퀀스 범위를 벗어났습니다.");
  for (const key of keys) {
    if (key.frame > length) throw new Error("키가 시퀀스 범위를 벗어났습니다.");
    for (const [prop,fields] of Object.entries(props)) {
      if (!fields.some(field => key[field] != null)) continue;
      const child = one(item.tracks,prop,prop === "blend_multiply" ? "GMColourTrack" : "GMRealTrack");
      if (!child) throw new Error("지원하지 않는 속성입니다. " + prop);
      editKey(child,key,fields);
    }
  }
  for (const prop of curves) {
    const child = one(item.tracks,prop,"GMRealTrack");
    if (!child) throw new Error("커브를 적용할 트랙이 없습니다. " + prop);
    item.tracks[item.tracks.indexOf(child)] = toCurve(child,length);
  }
}

export const sequenceTools = [
  upsert("sequences","sequence_upsert","시퀀스 설정과 그룹·스프라이트·오브젝트·오디오 트랙을 이름별로 병합. keys는 실수·색상 키, curves는 베지어로 변환.",{
    length:num.positive().optional(), playbackSpeed:num.positive().optional(), playback:uint.max(2).optional(),
    ...optional("xorigin yorigin volume backdropWidth backdropHeight"), showBackdrop:z.boolean().optional(),
    tracks:z.array(track).optional()
  },async (ctx,name,{tracks,...patch},old) => {
    if (tracks) {
      const length = patch.length ?? old.length;
      for (const edit of tracks) {
        const list = edit.group ? one(old.tracks, edit.group,"GMGroupTrack")?.tracks : old.tracks;
        if (!list) throw new Error("상위 그룹을 찾을 수 없습니다. " + edit.group);
        editTrack(ctx,list,edit,length);
      }
      patch.tracks = old.tracks;
    }
    return update(ctx,"sequences",name,patch);
  })
];
