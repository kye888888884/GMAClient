import { abgrUint32ToRgba } from "./particleColors";

const real = (name, ...values) => values.map(value => ({ name, type: 0, value: String(value) }));
const colour = (name, value) => ({ name, type: 1, value: String(value) });
const sampler = (name, value) => ({ name, type: 2, value });
const hue = [...real("g_HueShift", 0.5), ...real("g_HueSaturation", 1)];
const wind = [
  sampler("param_sprite", "_effect_windblown_particles_leaf_sprite"),
  ...real("param_num_particles", 60),
  ...real("param_particle_spawn_time", 100),
  ...real("param_particle_spawn_all_at_start", 1),
  ...real("param_warmup_frames", 0),
  ...real("param_particle_mass_min", 0.005),
  ...real("param_particle_mass_max", 0.01),
  ...real("param_particle_start_sprite_scale", 1),
  ...real("param_particle_end_sprite_scale", 1),
  colour("param_particle_col_1", 0xffffffff),
  colour("param_particle_col_alt_1", 0xffffffff),
  colour("param_particle_col_2", 0xffffffff),
  colour("param_particle_col_alt_2", 0xffffffff),
  ...real("param_particle_col_2_pos", 0.33),
  ...real("param_particle_col_enabled_2", 0),
  colour("param_particle_col_3", 0xffffffff),
  colour("param_particle_col_alt_3", 0xffffffff),
  ...real("param_particle_col_3_pos", 0.66),
  ...real("param_particle_col_enabled_3", 0),
  colour("param_particle_col_4", 0xffffffff),
  colour("param_particle_col_alt_4", 0xffffffff),
  ...real("param_particle_initial_velocity_range_x_min", -100),
  ...real("param_particle_initial_velocity_range_x_max", 100),
  ...real("param_particle_initial_velocity_range_y_min", -100),
  ...real("param_particle_initial_velocity_range_y_max", 100),
  ...real("param_particle_initial_rotation_min", 0),
  ...real("param_particle_initial_rotation_max", 360),
  ...real("param_particle_rot_speed_min", -360),
  ...real("param_particle_rot_speed_max", 360),
  ...real("param_particle_align_vel", 1),
  ...real("param_particle_lifetime_min", 100),
  ...real("param_particle_lifetime_max", 100),
  ...real("param_particle_update_skip", 1),
  ...real("param_particle_spawn_border_prop", 0.25),
  ...real("param_particle_src_blend", 5),
  ...real("param_particle_dest_blend", 6),
  ...real("param_trails_only", 0),
  ...real("param_trail_chance", 40),
  ...real("param_trail_lifetime_min", 0.5),
  ...real("param_trail_lifetime_max", 1),
  ...real("param_trail_thickness_min", 0.15),
  ...real("param_trail_thickness_max", 0.15),
  colour("param_trail_col_1", 0x1affffff),
  colour("param_trail_col_alt_1", 0x40ffffff),
  colour("param_trail_col_2", 0x1affffff),
  colour("param_trail_col_alt_2", 0x40ffffff),
  ...real("param_trail_col_2_pos", 0.5),
  ...real("param_trail_col_enabled_2", 1),
  colour("param_trail_col_3", 0x1affffff),
  colour("param_trail_col_alt_3", 0x40ffffff),
  ...real("param_trail_col_3_pos", 0.66),
  ...real("param_trail_col_enabled_3", 0),
  colour("param_trail_col_4", 0x00ffffff),
  colour("param_trail_col_alt_4", 0x00ffffff),
  ...real("param_trail_min_segment_length", 20),
  ...real("param_trail_src_blend", 5),
  ...real("param_trail_dest_blend", 6),
  ...real("param_num_blowers", 3),
  ...real("param_blower_size_min", 0.2),
  ...real("param_blower_size_max", 0.6),
  ...real("param_blower_speed_min", 0.2),
  ...real("param_blower_speed_max", 0.5),
  ...real("param_blower_rot_speed_min", -180),
  ...real("param_blower_rot_speed_max", 180),
  ...real("param_blower_force_min", 5),
  ...real("param_blower_force_max", 15),
  ...real("param_blower_camvec_scale", -1),
  ...real("param_force_grid_sizex", 8),
  ...real("param_force_grid_sizey", 8),
  ...real("param_wind_vector_x", -4),
  ...real("param_wind_vector_y", -1),
  ...real("param_dragcoeff", 1),
  ...real("param_grav_accel", 300),
  ...real("param_debug_grid", 0)
];

// Preserve order and multiplicity. Only instantiate these on explicit preset selection.
export const roomEffects = {
  _filter_twirl_distort: [...real("g_DistortAngle", 12), ...real("g_DistortRadius", 1), ...real("g_DistortOffset", 0, 0)],
  _filter_tintfilter: [colour("g_TintCol", 0xffffffff)],
  _filter_greyscale: real("g_Intensity", 1),
  _filter_linear_blur: [...real("g_LinearBlurVector", 32, 0), sampler("g_NoiseTexture", "_filter_linear_blur_noise")],
  _filter_screenshake: [...real("g_Magnitude", 10), ...real("g_ShakeSpeed", 0.25), sampler("g_NoiseTexture", "_filter_screenshake_noise")],
  _filter_vignette: [...real("g_VignetteEdges", 0.5, 1.2), ...real("g_VignetteSharpness", 2), sampler("g_VignetteTexture", "_filter_vignette_texture")],
  _filter_pixelate: real("g_CellSize", 16),
  _filter_hue: hue,
  _filter_colourise: [...real("g_Intensity", 1), colour("g_TintCol", 0xff3380ff)],
  _filter_old_film: [
    ...real("g_OldFilmFlickerIntensity", 0.2), ...real("g_OldFilmFlickerSpeed", 5),
    ...real("g_OldFilmJitterIntensity", 4), ...real("g_OldFilmSaturation", 0.5),
    ...real("g_OldFilmSpeckIntensity", 0.4), ...real("g_OldFilmBarScale", 1),
    ...real("g_OldFilmBarSpeed", 1), ...real("g_OldFilmBarFrequency", 40),
    ...real("g_OldFilmRingScale", 1), ...real("g_OldFilmRingSharpness", 64),
    ...real("g_OldFilmRingIntensity", 1), sampler("g_OldFilmTexture", "_filter_old_film_texture")
  ],
  _effect_windblown_particles: wind
};

// Project-defined identifiers, kept separate from GameMaker's built-in FX.
export const customEffects = {
  _filter_hue_shift: hue,
  _ef_windblown_particles: wind,
  _ef_rain: [...real("g_Intensity", 1), ...real("g_Speed", 1)],
  _ef_fog: [...real("g_Density", 0.5), colour("g_FogColour", 0xffffffff)]
};
export const previewEffects = new Set(["_filter_tintfilter", "_filter_greyscale", "_filter_pixelate", "_filter_vignette"]);

// Called while composing back to front, before grid, selection and other editor overlays.
export function drawRoomEffect(ctx, layer, scratch, { x, y }, width, height, zoom) {
  if (!layer.effectEnabled || !previewEffects.has(layer.effectType)) return;
  const param = (name, fallback, index = 0) => {
    const value = Number(layer.properties?.filter(p => p.name === name)[index]?.value);
    return Number.isFinite(value) ? value : fallback;
  };
  const { canvas } = ctx;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, width, height);
  ctx.clip();
  if (layer.effectType === "_filter_tintfilter") {
    const { r, g, b, a } = abgrUint32ToRgba(param("g_TintCol", 0xffffffff));
    ctx.globalCompositeOperation = "multiply";
    ctx.fillStyle = `rgba(${r},${g},${b},${a / 255})`;
    ctx.fillRect(x, y, width, height);
  } else if (layer.effectType === "_filter_vignette") {
    const inner = Math.max(0, param("g_VignetteEdges", 0.5));
    const outer = Math.max(inner + 0.001, param("g_VignetteEdges", 1.2, 1));
    ctx.translate(x + width / 2, y + height / 2);
    ctx.scale(width / 2, height / 2);
    const gradient = ctx.createRadialGradient(0, 0, inner, 0, 0, outer);
    gradient.addColorStop(0, "#0000");
    gradient.addColorStop(0.5, `rgba(0,0,0,${Math.pow(0.5, Math.max(0, param("g_VignetteSharpness", 2)))})`);
    gradient.addColorStop(1, "#000");
    ctx.fillStyle = gradient;
    ctx.fillRect(-1, -1, 2, 2);
  } else {
    const pixel = layer.effectType === "_filter_pixelate";
    const ratio = pixel ? Math.max(1, param("g_CellSize", 16) * zoom * ctx.getTransform().a) : 1;
    const buffer = scratch.current ??= document.createElement("canvas");
    const w = Math.max(1, Math.round(canvas.width / ratio)), h = Math.max(1, Math.round(canvas.height / ratio));
    if (buffer.width !== w) buffer.width = w;
    if (buffer.height !== h) buffer.height = h;
    buffer.getContext("2d").drawImage(canvas, 0, 0, w, h);
    ctx.resetTransform();
    if (!pixel) ctx.filter = `grayscale(${Math.max(0, Math.min(1, param("g_Intensity", 1)))})`;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(buffer, 0, 0, canvas.width, canvas.height);
  }
  ctx.restore();
}
