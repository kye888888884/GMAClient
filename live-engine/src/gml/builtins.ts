import type { SeededRng } from './SeededRng.ts'
import type { GmlVM } from './vm.ts'
import { ALL, angleTo, array, checkedText, clamp, DEG, hsv, int, lengthOfArray, MAX_TEXT, mergeColour,
  Method, NOONE, normalizeAngle, num, rgb, str, Struct, truth } from './values.ts'
import type { Value } from './values.ts'

export const constants: Record<string, number> = {
  all: ALL, noone: NOONE, pi: Math.PI, infinity: Infinity, NaN,
  vk_nokey: 0, vk_anykey: 1, vk_backspace: 8, vk_tab: 9, vk_enter: 13, vk_shift: 16,
  vk_control: 17, vk_alt: 18, vk_pause: 19, vk_escape: 27, vk_space: 32, vk_pageup: 33,
  vk_pagedown: 34, vk_end: 35, vk_home: 36, vk_left: 37, vk_up: 38, vk_right: 39, vk_down: 40,
  vk_printscreen: 44, vk_insert: 45, vk_delete: 46, vk_lshift: 160, vk_rshift: 161, vk_lcontrol: 162,
  vk_rcontrol: 163, vk_lalt: 164, vk_ralt: 165, vk_multiply: 106, vk_add: 107, vk_subtract: 109,
  vk_decimal: 110, vk_divide: 111, mb_left: 1, mb_right: 2, mb_middle: 3, mb_none: 0, mb_any: -1,
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => ['vk_f' + (1 + i), 112 + i])),
  ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => ['vk_numpad' + i, 96 + i])),
  ...Object.fromEntries('face1 face2 face3 face4 shoulderl shoulderr shoulderlb shoulderrb select start stickl stickr padu padd padl padr'.split(' ').map((s, i) => ['gp_' + s, 32769 + i])),
  c_white: 0xffffff, c_black: 0, c_red: 0xff, c_green: 0x008000, c_blue: 0xff0000,
  c_aqua: 0xffff00, c_fuchsia: 0xff00ff, c_lime: 0x00ff00, c_yellow: 0xffff, c_orange: 0xa5ff,
  c_dkgray: 0x404040, c_gray: 0x808080, c_ltgray: 0xc0c0c0, c_silver: 0xc0c0c0,
  c_dkgrey: 0x404040, c_grey: 0x808080, c_ltgrey: 0xc0c0c0, c_maroon: 0x80,
  c_purple: 0x800080, c_navy: 0x800000, c_olive: 0x8080, c_teal: 0x808000,
  fa_left: 0, fa_center: 1, fa_right: 2, fa_top: 0, fa_middle: 1, fa_bottom: 2,
  bm_normal: 0, bm_add: 1, bm_max: 2, bm_subtract: 3,
  bm_zero: 1, bm_one: 2, bm_src_colour: 3, bm_inv_src_colour: 4, bm_src_alpha: 5,
  bm_inv_src_alpha: 6, bm_dest_alpha: 7, bm_inv_dest_alpha: 8, bm_dest_colour: 9, bm_inv_dest_colour: 10,
  texturegroup_status_loaded: 3, texturegroup_status_fetched: 2,
  os_browser: 0, browser_unknown: 0, browser_not_a_browser: -1,
  buffer_fixed: 1, buffer_grow: 2, asset_font: 6, time_source_global: 0,
  time_source_units_seconds: 0, time_source_units_frames: 1,
  gamespeed_fps: 0, gamespeed_microseconds: 1, ev_create: 0, ev_destroy: 1, ev_alarm: 2, ev_step: 3,
  ev_collision: 4, ev_keyboard: 5, ev_mouse: 6, ev_other: 7, ev_draw: 8, ev_keypress: 9, ev_keyrelease: 10,
  ev_step_normal: 0, ev_step_begin: 1, ev_step_end: 2, ev_draw_normal: 0, ev_gui: 64,
  ev_outside: 0, ev_boundary: 1, ev_game_start: 2, ev_game_end: 3, ev_room_start: 4, ev_room_end: 5,
  ...Object.fromEntries(Array.from({ length: 16 }, (_, i) => ['ev_user' + i, 10 + i])),
  pr_pointlist: 1, pr_linelist: 2, pr_linestrip: 3, pr_trianglelist: 4, pr_trianglestrip: 5, pr_trianglefan: 6,
  application_surface: 0,
}
const mers = (a: number, b: number, rng: SeededRng) => Math.floor(rng.range(Math.ceil(Math.min(a, b)), Math.floor(Math.max(a, b)) + 1))
export type Builtin = (args: Value[], self: Struct, other?: Struct) => Value
export type Registry = Record<string, Builtin>
const unary: Record<string, (v: number) => number> = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan, arcsin: Math.asin, arccos: Math.acos, arctan: Math.atan,
  dsin: n => Math.sin(n * DEG), dcos: n => Math.cos(n * DEG), dtan: n => Math.tan(n * DEG),
  darcsin: n => Math.asin(n) / DEG, darccos: n => Math.acos(n) / DEG, darctan: n => Math.atan(n) / DEG,
  degtorad: n => n * DEG, radtodeg: n => n / DEG, abs: Math.abs, floor: Math.floor, ceil: Math.ceil,
  round: n => Math.abs(n % 1) === 0.5 ? Math.round(n / 2) * 2 : Math.round(n),
  sign: Math.sign, frac: n => n - Math.trunc(n), sqr: n => n * n, sqrt: Math.sqrt, exp: Math.exp,
  ln: Math.log, log2: Math.log2, log10: Math.log10, real: n => n, int32: n => n | 0, int64: Math.trunc,
  colour_get_red: c => c & 255, colour_get_green: c => c >> 8 & 255, colour_get_blue: c => c >> 16 & 255,
}
function struct(v: Value) {
  if (!(v instanceof Struct)) throw new Error('구조체가 필요합니다.')
  return v
}
function fieldNames(obj: Struct) {
  return Object.keys(obj.fields)
}
// Keep GML reference identity and cyclic links within the copy. Rebind
// methods only when their owner is a struct that was also cloned.
function cloneValue(vm: GmlVM, value: Value, max: number) {
  const seen = new Map<Struct | Method | Value[], Struct | Method | Value[]>()
  const methods: Method[] = []
  function copy(v: Value, depth: number): Value {
    vm.spend()
    if (!v || typeof v !== 'object' || v instanceof Struct && v.id !== undefined) return v
    const previous = seen.get(v)
    if (previous) return previous
    if (v instanceof Method) {
      const next = new Method(v.source,v.node,v.bound)
      seen.set(v,next)
      methods.push(next)
      return next
    }
    if (depth > max) return v
    if (Array.isArray(v)) {
      vm.reserve(v.length)
      const next: Value[] = []
      seen.set(v,next)
      for (const entry of v) next.push(copy(entry,depth + 1))
      return next
    }
    const obj = new Struct()
    seen.set(v,obj)
    const keys = fieldNames(v)
    vm.reserve(keys.length)
    for (const key of keys) obj.fields[key] = copy(v.fields[key], depth + 1)
    return obj
  }
  const result = copy(value,0)
  for (const method of methods) {
    const bound = method.bound && seen.get(method.bound)
    if (bound instanceof Struct) method.bound = bound
  }
  return result
}
export function coreBuiltins(vm: GmlVM, rng: SeededRng, seed: number): Registry {
  const generate = (v: string) => { vm.reserve(v.length); return checkedText(v) }
  const funcs: Registry = {
    arctan2: a => Math.atan2(num(a[0]), num(a[1])),
    darctan2: a => Math.atan2(num(a[0]), num(a[1])) / DEG,
    point_direction: a => angleTo(num(a[2]) - num(a[0]), num(a[3]) - num(a[1])),
    point_distance: a => Math.hypot(num(a[2]) - num(a[0]), num(a[3]) - num(a[1])),
    lengthdir_x: a => num(a[0]) * Math.cos(num(a[1]) * DEG),
    lengthdir_y: a => -num(a[0]) * Math.sin(num(a[1]) * DEG),
    angle_difference: a => normalizeAngle(num(a[0]) - num(a[1]) + 180) - 180,
    power: a => Math.pow(num(a[0]), num(a[1])),
    logn: a => Math.log(num(a[1])) / Math.log(num(a[0])),
    min: a => Math.min(...a.map(num)), max: a => Math.max(...a.map(num)),
    mean: a => a.map(num).reduce((x, y) => x + y, 0) / a.length,
    median: a => a.map(num).sort((x, y) => x - y)[a.length >> 1],
    clamp: a => clamp(num(a[0]), num(a[1]), num(a[2])),
    lerp: a => num(a[0]) + (num(a[1]) - num(a[0])) * num(a[2]),
    random: a => rng.next() * num(a[0]),
    random_range: a => rng.range(num(a[0]), num(a[1])),
    irandom: a => mers(0, int(a[0]), rng),
    irandom_range: a => mers(int(a[0]), int(a[1]), rng),
    choose: a => a[Math.floor(rng.next() * a.length)],
    random_get_seed: () => rng.snapshot(),
    random_set_seed: a => { rng.restore(int(a[0])); return undefined },
    randomize: () => { rng.restore(seed); return seed },
    merge_colour: a => mergeColour(int(a[0]), int(a[1]), num(a[2])),
    make_colour_rgb: a => rgb(num(a[0]), num(a[1]), num(a[2])),
    make_colour_hsv: a => hsv(num(a[0]), num(a[1]), num(a[2])),
    ord: a => str(a[0]).codePointAt(0) ?? 0, chr: a => String.fromCodePoint(int(a[0])),
    string: a => {
      const template = str(a[0])
      if (a.length < 2) return generate(template)
      let length = template.length
      return generate(template.replace(/\{(\d+)\}/g, (token, i) => {
        const value = str(a[1 + Number(i)])
        length += value.length - token.length
        if (length > MAX_TEXT) throw new Error('문자열 길이 한도를 초과했습니다.')
        return value
      }))
    },
    string_join: a => {
      const separator = str(a[0])
      let result = ''
      for (let i = 1; i < a.length; i++) result = checkedText(result + (i === 1 ? '' : separator) + str(a[i]))
      return generate(result)
    },
    string_lower: a => generate(str(a[0]).toLowerCase()),
    string_upper: a => generate(str(a[0]).toUpperCase()),
    string_length: a => Array.from(str(a[0])).length,
    string_pos: a => str(a[1]).indexOf(str(a[0])) + 1,
    string_char_at: a => Array.from(str(a[0]))[int(a[1]) - 1] ?? '',
    string_copy: a => generate(Array.from(str(a[0])).slice(Math.max(0, int(a[1]) - 1), Math.max(0, int(a[1]) - 1) + int(a[2])).join('')),
    string_format: a => generate(num(a[0]).toFixed(clamp(int(a[2]), 0, 20)).padStart(clamp(int(a[1]), 0, 1024), ' ')),
    string_repeat: a => {
      const text = str(a[0]), n = lengthOfArray(a[1], MAX_TEXT)
      if (text.length * n > MAX_TEXT) throw new Error('문자열 반복 한도를 초과했습니다.')
      return generate(text.repeat(n))
    },
    string_replace_all: a => {
      const source = str(a[0]), find = str(a[1]), replacement = str(a[2])
      if (!find) return source
      const parts = source.split(find)
      if (source.length + (parts.length - 1) * (replacement.length - find.length) > MAX_TEXT) throw new Error('문자열 길이 제한을 초과했습니다.')
      return generate(parts.join(replacement))
    },
    string_replace: a => generate(str(a[0]).replace(str(a[1]), () => str(a[2]))),
    is_undefined: a => Number(a[0] === undefined), is_string: a => Number(typeof a[0] === 'string'),
    is_real: a => Number(typeof a[0] === 'number'), is_numeric: a => Number(typeof a[0] === 'number'),
    is_array: a => Number(Array.isArray(a[0])), is_struct: a => Number(a[0] instanceof Struct),
    is_method: a => Number(a[0] instanceof Method), is_nan: a => Number(Number.isNaN(a[0])),
    is_infinity: a => Number(Math.abs(num(a[0])) === Infinity),
    bool: a => Number(truth(a[0])),
    array_create: a => {
      const n = lengthOfArray(a[0])
      vm.reserve(n)
      return Array<Value>(n).fill(a.length > 1 ? a[1] : 0)
    },
    array_concat: a => {
      const parts = a.map(v => array(v))
      vm.reserve(lengthOfArray(parts.reduce((n,part) => n + part.length, 0)))
      return ([] as Value[]).concat(...parts)
    },
    array_length: a => array(a[0]).length,
    array_push: a => {
      const arr = array(a[0])
      lengthOfArray(arr.length + a.length - 1)
      vm.reserve(a.length)
      return arr.push(...a.slice(1))
    },
    array_pop: a => array(a[0]).pop(),
    array_shift: a => { const arr = array(a[0]); vm.spend(arr.length); return arr.shift() },
    array_insert: a => {
      const arr = array(a[0])
      lengthOfArray(arr.length + a.length - 2)
      vm.spend(arr.length)
      vm.reserve(a.length - 2)
      arr.splice(int(a[1]), 0, ...a.slice(2))
      return undefined
    },
    array_delete: a => {
      const arr = array(a[0])
      vm.spend(arr.length)
      arr.splice(int(a[1]), int(a[2]))
      return undefined
    },
    array_resize: a => {
      const arr = array(a[0]), count = lengthOfArray(a[1])
      vm.reserve(Math.max(0, count - arr.length))
      if (count < arr.length) arr.length = count
      while (count > arr.length) arr.push(0)
      return undefined
    },
    array_copy: a => {
      const dest = array(a[0]), start = lengthOfArray(a[1]), source = array(a[2])
      const offset = lengthOfArray(a[3]), count = lengthOfArray(a[4])
      lengthOfArray(start + count)
      vm.reserve(count + Math.max(0, start - dest.length))
      const data = source.slice(offset, offset + count)
      while (dest.length < start) dest.push(0)
      for (let i = 0; i < count; i++) dest[start + i] = data[i] ?? 0
      return undefined
    },
    array_contains: a => { const arr = array(a[0]); vm.spend(arr.length); return Number(arr.includes(a[1])) },
    array_get: a => array(a[0])[int(a[1])],
    variable_clone: a => cloneValue(vm,a[0],lengthOfArray(a[1] ?? 128,128)),
    method_get_self: a => a[0] instanceof Method ? a[0].bound?.id ?? a[0].bound : undefined,
    time_bpm_to_seconds: a => 60 / num(a[0]),
    time_seconds_to_bpm: a => 60 / num(a[0]),
    variable_struct_get: a => struct(a[0]).fields[str(a[1])],
    variable_struct_set: a => { struct(a[0]).fields[str(a[1])] = a[2]; return undefined },
    variable_struct_exists: a => Number(Object.hasOwn(struct(a[0]).fields, str(a[1]))),
    variable_struct_get_names: a => fieldNames(struct(a[0])),
    variable_global_get: a => vm.global[str(a[0])],
    variable_global_set: a => { vm.global[str(a[0])] = a[1]; return undefined },
    variable_global_exists: a => Number(Object.hasOwn(vm.global, str(a[0]))),
    variable_instance_get: a => vm.targets(a[0])[0]?.fields[str(a[1])],
    variable_instance_set: a => {
      const obj = vm.targets(a[0])[0]
      if (obj) vm.host.writeField(obj, str(a[1]), a[2])
      return undefined
    },
    variable_instance_exists: a => Number(Object.hasOwn(vm.targets(a[0])[0]?.fields ?? {}, str(a[1]))),
    variable_instance_get_names: a => fieldNames(vm.targets(a[0])[0]),
    script_execute: (a, self, other) => {
      if (!(a[0] instanceof Method)) throw new Error('호출할 함수를 찾을 수 없습니다.')
      return vm.invoke(a[0], self, a.slice(1), other)
    },
    method: a => {
      const fn = a[1]
      if (!(fn instanceof Method)) throw new Error('메서드에 연결할 함수를 찾을 수 없습니다.')
      return new Method(fn.source, fn.node, vm.targets(a[0])[0])
    },
  }
  for (const [name, fn] of Object.entries(unary)) funcs[name] = a => fn(num(a[0]))
  for (const name of Object.keys(funcs)) {
    if (name.includes('colour')) funcs[name.replace('colour', 'color')] = funcs[name]
    if (name.includes('variable_struct')) funcs[name.slice(9)] = funcs[name]
  }
  return funcs
}
