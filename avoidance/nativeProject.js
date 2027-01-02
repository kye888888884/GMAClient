import { newTimeline, storeTimeline } from "../studio/src/gml/roomTimelines.ts";
import { sortMarkersByTime } from "../studio/src/types/timeline.ts";
import { validateGmlProject } from "../live-engine/src/types/gml.ts";
import { previewSettings, validTimelines } from "../project/studioSettings.js";

// Draft-only identity survives code edits via object spread. Symbols are
// omitted from the GameMaker document, live engine messages and JSON.
const origins = Symbol("eventOrigins");

export function changeStudioEvent(object, from, to) {
  const events = Object.fromEntries(Object.entries(object.events).map(([key, code]) =>
    [key === from ? to : key, code]));
  const ids = { ...object[origins], [to]: object[origins]?.[from] ?? from };
  delete ids[from];
  return { ...object, events, [origins]: ids };
}

export function studioEventMoves(before, after) {
  const moves = [];
  for (const object of after.objects) {
    if (!object[origins]) continue;
    const base = before.objects.find(item => item.name === object.name);
    if (!base) continue;
    for (const [to, id] of Object.entries(object[origins])) {
      if (!Object.hasOwn(object.events, to) || Object.hasOwn(base.events, to)) continue;
      const from = Object.keys(base.events).find(key => !Object.hasOwn(object.events, key) &&
        (base[origins]?.[key] ?? key) === id);
      if (from) moves.push({ name: object.name, from, to });
    }
  }
  return moves;
}

// Width and height describe the launch viewport. The worker reports the
// actual output size if a game subsequently changes rooms on its own.
export function withProjectInfo(p, rooms, fps) {
  const room = rooms.find(r=>r.name === p.gml.room);
  if (!room) throw new Error("미리보기 룸을 찾을 수 없습니다.");
  const {width,height} = room.output ?? room.view ?? room;
  const preview = previewSettings(p.preview,p.gml.objects,rooms.map(r=>r.name));
  if (p.width===width && p.height===height && p.fps===fps &&
      JSON.stringify(preview)===JSON.stringify(p.preview)) return p;
  return {...p,width,height,fps,preview};
}

export function newRoomTimeline(room, defaults) {
  return {...newTimeline(room),...defaults};
}

export function showTimeline(p, room) {
  const t = p.roomTimelines.find(item=>item.room===room) ?? newRoomTimeline(room,p.timelineDefaults);
  const gml = p.gml.durationSec===t.durationSec ? p.gml : {...p.gml,durationSec:t.durationSec};
  return {...p,timelineRoom:room,markers:t.markers,bpm:t.bpm,beatOffsetSec:t.beatOffsetSec,gml};
}

export function initialProject(title, data) {
  const {project:gml} = data.code;
  const {settings,order,config} = data;
  const timelineDefaults = {bpm:data.code.bpm,durationSec:gml.durationSec};
  const known = new Set(order);
  const tracks = settings?.roomTimelines?.filter(t=>known.has(t.room)) ?? [newRoomTimeline(gml.room,timelineDefaults)];
  if (!validTimelines(tracks,order,config.fps,tracks))
    throw new Error("저장된 룸 타임라인을 읽을 수 없습니다. 기존 설정을 유지했습니다.");
  const project = withProjectInfo({
    version:1, mode:"gml", title, gml, timelineDefaults, preview:settings?.preview,
    seed:settings?.seed ?? 0x6d2b79f5, roomTimelines:tracks
  }, data.assets.rooms,config.fps);
  return showTimeline(project,gml.room);
}

export function updateNativeProject(current, draft, activeRoom, rooms) {
  const switched = current.gml.room !== draft.gml.room;
  let next = withProjectInfo(draft,rooms,current.fps);
  if (switched) {
    // Selecting a new launch room enables its timeline. Explicit choices
    // made in the room dialog (including disabled tracks) take precedence.
    if (!next.roomTimelines.some(t=>t.room===next.gml.room))
      next = {...next,roomTimelines:[...next.roomTimelines,newRoomTimeline(next.gml.room,next.timelineDefaults)]};
    next = showTimeline(next,next.gml.room);
  } else {
    next = storeTimeline({...next,markers:sortMarkersByTime(next.markers)},activeRoom);
  }
  if (draft.gml !== current.gml) validateGmlProject(next.gml,true,true);
  if (!Number.isInteger(next.seed) || next.seed<0 || next.seed>0xffffffff)
    throw new Error("시드 값을 확인하세요.");
  if (!validTimelines(next.roomTimelines,rooms.map(r=>r.name),current.fps,current.roomTimelines))
    throw new Error("마커는 서로 다른 프레임에 배치해야 합니다. 시간과 룸 설정을 확인하세요.");
  return next;
}

export function engineKey(project) {
  const {fps,width,height,preview,gml} = project;
  return JSON.stringify([fps,width,height,preview,gml.room]);
}

// Supply the editor draft to GMA's live view. Only the timeline needs
// checkpointed playback, scoped controls and a selectable initialization room.
export function liveDraft(p, source) {
  const {initRoom,...roles} = p.preview;
  const room = initRoom ?? p.gml.room;
  const targetRoom = room === p.gml.room ? undefined : p.gml.room;
  const track = p.roomTimelines.find(t=>t.room===p.gml.room) ?? p.timelineDefaults;
  const {bpm,durationSec,beatOffsetSec:offset=0} = track;
  const roomTempos = p.roomTimelines.filter(t=>t.enabled && (t.bpm!==bpm || t.beatOffsetSec!==offset))
    .map(({room,bpm,beatOffsetSec})=>({room,bpm,beatOffsetSec}));
  const studioTimelines = p.roomTimelines.filter(t=>t.enabled).map(({room,durationSec})=>({room,durationSec}));
  const {revision,order,warnings,config} = source.current;
  return {
    revision,order,warnings,
    config:{...config,width:p.width,height:p.height,
      studio:{...roles,targetRoom}},
    code:{project:{...p.gml,room,durationSec},seed:p.seed,bpm,offset,roomTempos,studioTimelines}
  };
}

export function placementCenter(project, assets) {
  const room = assets.rooms.find(r=>r.name===project.room);
  const view = room.view ?? room;
  return {x:Math.round((view.x ?? 0)+view.width/2),y:Math.round((view.y ?? 0)+view.height/2)};
}
