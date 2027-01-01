// The editor and the save endpoint use the same clock and validation rules.
// Dimensions and speed come from the project, never from studio.json.
export function projectSpeed(options) {
  const fps = Number(options?.option_game_speed);
  return Number.isFinite(fps) && fps >= 1 && fps <= 240 ? fps : 60;
}

export function previewSettings(value, objects, rooms) {
  const names = new Set(objects.map(o=>o.name));
  // Old presets supplied bindings and shortcuts without individual opt-in.
  // Keep manual settings from ordinary projects. Never rewrite a cache on open.
  if (value?.profile !== undefined && value.profile !== "game") value = undefined;
  const initRoom = rooms.includes(value?.initRoom) && value.initRoom;
  const player = names.has(value?.player) ? value.player : "";
  const gameOver = names.has(value?.gameOver) && player !== value.gameOver ? value.gameOver : "";
  const hazards = Array.isArray(value?.hazards) ? value.hazards.filter(name=>names.has(name)) : [];
  return {
    ...(initRoom ? {initRoom} : {}),
    player, gameOver, hazards:[...new Set(hazards)],
    teleport:!!player && value?.teleport === true,
    revive:!!player && !!gameOver && value?.revive === true
  };
}

export function validPreview(value, objects, rooms) {
  if (value === undefined) return true; // Existing caches and older clients.
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const normalized = previewSettings(value, objects, rooms);
  if (Object.hasOwn(value,"profile") || value.initRoom !== normalized.initRoom) return false;
  return Object.keys(normalized).every(key=>key === "hazards"
    ? Array.isArray(value.hazards) && value.hazards.length === normalized.hazards.length
    : value[key] === normalized[key]);
}

export function validTimelines(tracks, rooms, fps, previous = []) {
  if (!Array.isArray(tracks) || tracks.length > rooms.length) return false;
  const allowed = new Set(rooms);
  const old = new Map(previous.map(t=>[t.room,t.markers]));
  return tracks.every(t=>{
    if (!t || !allowed.delete(t.room) || typeof t.enabled !== "boolean" ||
        !Number.isFinite(t.bpm) || t.bpm <= 0 || t.bpm > 1000 ||
        !Number.isFinite(t.beatOffsetSec) || t.beatOffsetSec < 0 || t.beatOffsetSec > 1 ||
        !Number.isFinite(t.durationSec) || t.durationSec < 1 || t.durationSec > 7200 ||
        !Array.isArray(t.markers) || !t.markers.length || t.markers.length > 5000) return false;
    const ids = new Set();
    let unchanged;
    return t.markers.every((m,i,list)=>{
      if (!m || typeof m.id !== "string" || !m.id || ids.has(m.id) || typeof m.name !== "string" ||
          !Number.isFinite(m.timeSec) || m.timeSec < 0 ||
          (m.color !== undefined && !/^#[0-9a-f]{6}$/i.test(m.color))) return false;
      ids.add(m.id);
      if (!i) return true;
      const last = list[i-1];
      if (last.timeSec >= m.timeSec) return false;
      if (Math.round(last.timeSec*fps) < Math.round(m.timeSec*fps)) return true;
      // Lowering the project FPS can collapse two existing markers onto one
      // frame. Preserve their original seconds, but reject new collisions.
      unchanged ??= new Map(old.get(t.room)?.map(prev=>[prev.id,prev.timeSec]));
      return unchanged.get(m.id) === m.timeSec && unchanged.get(last.id) === last.timeSec;
    });
  });
}
