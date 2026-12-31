export function projectSpeed(options) {
  const fps = Number(options?.option_game_speed);
  return Number.isFinite(fps) && fps >= 1 && fps <= 240 ? fps : 60;
}
