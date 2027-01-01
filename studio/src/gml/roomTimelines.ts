import type { RoomTimeline, TimelineProject } from '../types/timeline'
import type { StudioProject } from './defaults'

export function newTimeline(room: string): RoomTimeline {
  return { room,enabled:true,bpm:140,beatOffsetSec:0,durationSec:90,
    markers:[{id:'m01',name:'시작',timeSec:0,events:[]}] }
}

export function initialTimelines(p: StudioProject, rooms: string[]): RoomTimeline[] {
  const candidates = rooms.filter(name => /(?:boss|avoidance)\d*$/i.test(name))
  const room = candidates.length === 1 && /^(?:r|rm_?)?(?:init|title|menu|options)$/i.test(p.gml.room)
    ? candidates[0] : p.gml.room
  const enabled = !/^(?:r|rm_?)?(?:init|title|menu|options|difficultyselect)$/i.test(room)
  return [{room,enabled,bpm:p.bpm,beatOffsetSec:p.beatOffsetSec ?? 0,durationSec:p.gml.durationSec,markers:p.markers}]
}

export function configureRooms(previous: RoomTimeline[], enabled: string[]) {
  const selected = new Set(enabled)
  const result = previous.map(t => ({...t,enabled:selected.delete(t.room)}))
  for (const room of selected) result.push(newTimeline(room))
  return result
}

// Keep the single-timeline editor fields as a view of the active room.
// The launch room stays unchanged during in-game room transitions.
export function showTimeline(p: StudioProject, room: string): StudioProject {
  if (!p.roomTimelines) return p
  const t = p.roomTimelines.find(t => t.room === room) ?? newTimeline(room)
  return {...p,timelineRoom:room,markers:t.markers,bpm:t.bpm,beatOffsetSec:t.beatOffsetSec,gml:{...p.gml,durationSec:t.durationSec}}
}

export function storeTimeline(p: StudioProject, room: string): StudioProject {
  if (!p.roomTimelines) return p
  const timelines = p.roomTimelines.map(t => t?.room === room && t.enabled ? {
    ...t,markers:p.markers,bpm:p.bpm,beatOffsetSec:p.beatOffsetSec ?? 0,durationSec:p.gml.durationSec,
  } : t)
  return {...p,roomTimelines:timelines}
}

export function timelineEnabled(project: TimelineProject, room: string) {
  return !project.roomTimelines || project.roomTimelines.some(t => t.room === room && t.enabled)
}

export function validTimelines(value: unknown, rooms: string[]): value is RoomTimeline[] {
  if (!Array.isArray(value) || value.length > rooms.length) return false
  const allowed = new Set(rooms)
  return value.every((t: RoomTimeline) => t && allowed.delete(t.room) && typeof t.enabled === 'boolean' &&
    Number.isFinite(t.bpm) && t.bpm > 0 && t.bpm <= 1000 &&
    Number.isFinite(t.beatOffsetSec) && t.beatOffsetSec >= 0 && t.beatOffsetSec <= 1 &&
    Number.isFinite(t.durationSec) && t.durationSec >= 1 && t.durationSec <= 7200 &&
    Array.isArray(t.markers) && t.markers.length > 0 && t.markers.length <= 5000 &&
    t.markers.every((m,i,list) => m && typeof m.id === 'string' && m.id && typeof m.name === 'string' &&
      Number.isFinite(m.timeSec) && m.timeSec >= 0 && (!i || Math.round(list[i-1].timeSec*50) < Math.round(m.timeSec*50)) &&
      (m.color === undefined || /^#[0-9a-f]{6}$/i.test(m.color))) &&
    new Set(t.markers.map(m => m.id)).size === t.markers.length)
}
