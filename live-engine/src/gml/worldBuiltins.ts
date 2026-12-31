import type { GmlRuntime } from './runtime.ts'
import type { Registry } from './builtins.ts'
import { evaluateCurve } from './curves.ts'
import { contains, CURVE, distance, Instance, OBJECT, overlap, regionHits, ROOM, setPolar, setVelocity } from './geometry.ts'
import { eventTypes } from './resources.ts'
import { ALL, angleTo, clamp, DEG, int, Method, NOONE, num, str, Struct, truth } from './values.ts'
import type { Value } from './values.ts'

export function asInstance(value: Struct) {
  if (!(value instanceof Instance)) throw new Error('인스턴스 컨텍스트가 필요합니다.')
  return value
}
export function worldBuiltins(rt: GmlRuntime): Registry {
  const s = rt.state, vm = rt.vm
  const schedule = (a: Value[], self: Struct, deferred: boolean) => {
    if (s.timers.size >= 4096) throw new Error('예약된 콜백이 4,096개를 넘었습니다.')
    const [delay,unit,callback] = deferred ? a.slice(1) : a
    if (deferred && a[0] !== 0) throw new Error('전역 시간 소스만 지원합니다.')
    const args = deferred && Array.isArray(a[4]) ? a[4] : []
    const remaining = deferred ? int(a[5] ?? 1) : truth(a[3]) ? -1 : 1
    if (remaining !== -1 && !(remaining > 0)) throw new Error('반복 횟수는 양수 또는 -1이어야 합니다.')
    if (!(callback instanceof Method)) throw new Error('예약 콜백에는 함수 또는 메서드가 필요합니다.')
    if (unit !== 0 && unit !== 1) throw new Error('콜백 시간 단위는 초 또는 프레임이어야 합니다.')
    const period = Math.max(1,unit === 1 ? Math.floor(num(delay)) : rt.config.fps * num(delay))
    if (!Number.isFinite(period)) throw new Error('콜백 간격을 확인해 주세요.')
    const id = s.nextTimer--
    const due = deferred ? Infinity : rt.frame + period
    s.timers.set(id,{ callback,owner:callback.bound ?? self,due,period,args,remaining })
    return id
  }
  const query = (target: Value) => {
    const list = rt.targets(target)
    vm.spend(list.length)
    return list
  }
  function solidAt(obj: Instance, x: number, y: number, target: Value = ALL, solid = true) {
    const box = rt.box(obj, x, y)
    for (const i of query(target)) {
      if (i === obj || solid && !i.fields.solid) continue
      if (overlap(box, rt.box(i), vm)) return i
    }
  }
  const position = (a: Value[]) => query(a[2]).find(i => contains(rt.box(i), num(a[0]), num(a[1])))
  function closest(a: Value[], sign: number) {
    let score = Infinity, result = NOONE
    for (const i of query(a[2])) {
      const distance = sign * Math.hypot(i.fields.x - num(a[0]), i.fields.y - num(a[1]))
      if (distance < score) { result = i.id; score = distance }
    }
    return result
  }
  function contact(self: Struct, a: Value[], solid: boolean, outside = false) {
    const i = asInstance(self), f = i.fields
    const dir = num(a[0]) * DEG
    const dx = Math.cos(dir), dy = -Math.sin(dir)
    const n = num(a[1]) <= 0 ? 1000 : Math.min(4096, Math.floor(num(a[1])))
    for (let step = 0; step < n; step++) {
      if (outside && !solidAt(i, f.x, f.y, ALL, solid)) break
      if (!outside && solidAt(i, f.x + dx, f.y + dy, ALL, solid)) break
      f.x += dx
      f.y += dy
      i.box = undefined
    }
    return undefined
  }
  function bounce(self: Struct, solid: boolean) {
    const i = asInstance(self), f = i.fields
    const hx = solidAt(i, f.x + f.hspeed, f.y, ALL, solid)
    const vy = solidAt(i, f.x, f.y + f.vspeed, ALL, solid)
    if (hx || vy) setVelocity(f, hx ? -f.hspeed : f.hspeed, vy ? -f.vspeed : f.vspeed)
    else if (solidAt(i, f.x + f.hspeed, f.y + f.vspeed, ALL, solid)) setVelocity(f, -f.hspeed, -f.vspeed)
    return undefined
  }
  const testRegion = (shape: 'circle' | 'ellipse' | 'line' | 'rectangle') => (a: Value[], self: Struct) => {
    const circle = shape === 'circle', p = circle ? 3 : 4
    const x = num(a[0]), y = num(a[1]), r = num(a[2])
    const hit = query(a[p]).find(i => (i !== self || !truth(a[p + 2])) && regionHits(rt.box(i),
      circle ? x - r : x, circle ? y - r : y, circle ? x + r : r, circle ? y + r : num(a[3]),
      truth(a[p + 1]), vm, shape))
    return hit?.id ?? NOONE
  }
  const make = (depth: boolean) => (a: Value[]) => {
    const layer = depth ? rt.atDepth(num(a[2])) : rt.layer(a[2])
    if (!layer) throw new Error(`${rt.room.name}에 인스턴스 레이어가 없습니다. ${str(a[2])}`)
    if (a[4] !== undefined && !(a[4] instanceof Struct)) throw new Error('추가 초기값에는 구조체가 필요합니다.')
    return rt.create(int(a[3]), num(a[0]), num(a[1]), layer, a[4]).id
  }
  const mouse = (button: number, mask: number) => button === -1 ? !!mask : button === 0 ? !mask : !!(mask & (1 << (button - 1)))
  const activate = (active: boolean) => (a: Value[]) => {
    const id = int(a[0])
    for (const i of s.instances.values()) if (id === ALL || i.id === id || rt.classes.get(id)?.subclasses.has(i.fields.object_index)) i.active = active
    rt.invalidate()
    return undefined
  }
  const event = (id: number, n: number) => eventTypes[id] + '_' + (id === 4 ? rt.assetNames.get(n) : n)
  const layerFor = (v: Value) => {
    const l = rt.layer(v)
    if (!l) throw new Error(`레이어가 없습니다. ${str(v)}`)
    return l
  }
  const background = (v: Value) => {
    const bg = layerFor(v).background
    if (!bg) throw new Error('배경 레이어를 찾을 수 없습니다.')
    return bg
  }
  const sprite = (v: Value) => rt.draw.spriteInfo(int(v))
  const zero = () => 0
  return {
    instance_create_layer: make(false),
    instance_create_depth: make(true),
    instance_create: a => make(true)([a[0], a[1], 0, a[2]]),
    instance_destroy: (a, self) => {
      for (const i of a.length ? query(a[0]) : [asInstance(self)]) rt.destroy(i, a.length <= 1 || truth(a[1]))
      return undefined
    },
    instance_exists: a => Number(rt.targets(a[0]).length > 0),
    instance_number: a => rt.targets(a[0]).length,
    instance_find: a => rt.targets(a[0])[int(a[1])]?.id ?? NOONE,
    instance_nearest: a => closest(a, 1),
    instance_furthest: a => closest(a, -1),
    instance_deactivate_all: (a, self) => {
      for (const i of s.instances.values()) if (!truth(a[0]) || self !== i) i.active = false
      rt.invalidate()
      return undefined
    },
    instance_activate_all: () => activate(true)([ALL]),
    instance_deactivate_object: activate(false),
    instance_activate_object: activate(true),
    instance_change: (a, self) => {
      const i = asInstance(self), obj = rt.classes.get(int(a[0]))?.resource
      if (!obj) throw new Error('변경할 오브젝트가 없습니다.')
      if (truth(a[1])) rt.dispatch(i, 'Destroy_0')
      i.fields.object_index = int(a[0])
      i.fields.sprite_index = rt.id(obj.sprite)
      i.fields.mask_index = rt.id(obj.mask)
      i.fields.solid = Number(!!obj.solid)
      i.fields.visible = Number(obj.visible !== false)
      i.box = undefined
      rt.invalidate()
      if (truth(a[1])) rt.dispatch(i, 'Create_0')
      return undefined
    },
    instance_place: (a, self) => solidAt(asInstance(self), num(a[0]), num(a[1]), a[2], false)?.id ?? NOONE,
    instance_position: a => position(a)?.id ?? NOONE,
    place_meeting: (a, self) => Number(!!solidAt(asInstance(self), num(a[0]), num(a[1]), a[2], false)),
    place_free: (a, self) => Number(!solidAt(asInstance(self), num(a[0]), num(a[1]))),
    place_empty: (a, self) => Number(!solidAt(asInstance(self), num(a[0]), num(a[1]), a[2] ?? ALL, false)),
    position_meeting: a => Number(!!position(a)),
    position_empty: a => Number(!position([a[0], a[1], a[2] ?? ALL])),
    collision_point: (a, self) => query(a[2]).find(i => (i !== self || !truth(a[4])) &&
      contains(rt.box(i), num(a[0]), num(a[1]), truth(a[3])))?.id ?? NOONE,
    collision_rectangle: testRegion('rectangle'),
    collision_circle: testRegion('circle'),
    collision_ellipse: testRegion('ellipse'),
    collision_line: testRegion('line'),
    distance_to_object: (a, self) => {
      const box = rt.box(asInstance(self))
      let d = Infinity
      for (const i of query(a[0])) if (i !== self) d = Math.min(d, distance(box, rt.box(i)))
      return d === Infinity ? -1 : d
    },
    distance_to_point: (a, self) => distance(rt.box(asInstance(self)),
      { left: num(a[0]), top: num(a[1]), right: num(a[0]), bottom: num(a[1]) }),
    move_wrap: (a,self) => {
      const f = asInstance(self).fields, margin = num(a[2])
      const wrap = (v: number, extent: number) => v < -margin ? v + extent + 2*margin
        : v > extent + margin ? v - extent - 2*margin : v
      if (truth(a[0])) f.x = wrap(f.x,rt.room.width)
      if (truth(a[1])) f.y = wrap(f.y,rt.room.height)
      return undefined
    },
    move_contact_solid: (a, self) => contact(self, a, true),
    move_contact_all: (a, self) => contact(self, a, false),
    move_outside_solid: (a, self) => contact(self, a, true, true),
    move_bounce_solid: (_, self) => bounce(self, true),
    move_bounce_all: (_, self) => bounce(self, false),
    move_towards_point: (a, self) => {
      const f = asInstance(self).fields
      setPolar(f, num(a[2]), angleTo(num(a[0]) - f.x, num(a[1]) - f.y))
      return undefined
    },
    motion_set: (a, self) => { setPolar(asInstance(self).fields, num(a[1]), num(a[0])); return undefined },
    motion_add: (a, self) => {
      const f = asInstance(self).fields
      setVelocity(f, f.hspeed + num(a[1]) * Math.cos(num(a[0]) * DEG), f.vspeed - num(a[1]) * Math.sin(num(a[0]) * DEG))
      return undefined
    },
    object_is_ancestor: a => Number(a[0] !== a[1] && !!rt.classes.get(int(a[1]))?.subclasses.has(int(a[0]))),
    object_get_parent: a => rt.id(rt.classes.get(int(a[0]))?.resource.parent),
    object_get_name: a => rt.assets.objects[int(a[0]) - OBJECT]?.name ?? '',
    object_get_sprite: a => rt.id(rt.classes.get(int(a[0]))?.resource.sprite),
    object_exists: a => Number(rt.classes.has(int(a[0]))),
    animcurve_get_channel: a => {
      const curve = rt.assets.curves?.[int(a[0]) - CURVE]
      const index = typeof a[1] === 'string' ? curve?.channels.findIndex(c => c.name === a[1]) : int(a[1])
      if (!curve || index === undefined || !curve.channels[index]) return undefined
      const channel = new Struct()
      Object.assign(channel.fields, { curve: a[0], index, name: curve.channels[index].name })
      return channel
    },
    animcurve_channel_evaluate: a => {
      if (!(a[0] instanceof Struct)) throw new Error('애니메이션 커브 채널이 필요합니다.')
      const { curve, index } = a[0].fields
      const asset = rt.assets.curves?.[int(curve) - CURVE]
      if (!asset) throw new Error('애니메이션 커브를 찾을 수 없습니다.')
      vm.spend(24)
      return evaluateCurve(asset, int(index), num(a[1]))
    },
    asset_get_index: a => rt.id(str(a[0])),
    asset_get_name: a => rt.assetNames.get(int(a[0])) ?? '',
    sprite_exists: a => Number(!!sprite(a[0])),
    sprite_get_name: a => sprite(a[0])?.name ?? '',
    sprite_get_width: a => sprite(a[0])?.width ?? 0,
    sprite_get_height: a => sprite(a[0])?.height ?? 0,
    sprite_get_xoffset: a => sprite(a[0])?.ox ?? 0,
    sprite_get_yoffset: a => sprite(a[0])?.oy ?? 0,
    sprite_get_number: a => sprite(a[0])?.frames.length ?? 0,
    sprite_get_bbox_left: a => sprite(a[0])?.left ?? 0,
    sprite_get_bbox_right: a => sprite(a[0])?.right ?? 0,
    sprite_get_bbox_top: a => sprite(a[0])?.top ?? 0,
    sprite_get_bbox_bottom: a => sprite(a[0])?.bottom ?? 0,
    layer_get_id: a => rt.layer(a[0])?.id ?? -1,
    layer_background_get_id: a => {
      const l = rt.layer(a[0])
      return l?.background ? l.id : -1
    },
    layer_background_sprite: a => { background(a[0]).sprite = int(a[1]); return undefined },
    layer_background_htiled: a => { background(a[0]).htiled = truth(a[1]); return undefined },
    layer_background_vtiled: a => { background(a[0]).vtiled = truth(a[1]); return undefined },
    layer_x: a => { layerFor(a[0]).x = num(a[1]); return undefined },
    layer_y: a => { layerFor(a[0]).y = num(a[1]); return undefined },
    layer_get_x: a => layerFor(a[0]).x ?? 0,
    layer_get_y: a => layerFor(a[0]).y ?? 0,
    layer_get_name: a => layerFor(a[0]).name,
    layer_get_all: () => s.layers.map(l => l.id),
    layer_exists: a => Number(!!rt.layer(a[0])),
    layer_create: a => rt.addLayer(num(a[0]), a[1] === undefined ? undefined : str(a[1])).id,
    layer_get_depth: a => layerFor(a[0]).depth,
    layer_depth: a => {
      const l = layerFor(a[0])
      l.depth = num(a[1])
      for (const i of s.instances.values()) if (i.fields.layer === l.id) i.fields.depth = l.depth
      return undefined
    },
    layer_set_visible: a => { layerFor(a[0]).visible = truth(a[1]); return undefined },
    layer_get_visible: a => Number(layerFor(a[0]).visible),
    event_inherited: () => { rt.inherited(); return undefined },
    event_user: (a, self, other) => {
      rt.dispatch(asInstance(self), 'Other_' + (10 + int(a[0])), other instanceof Instance ? other : undefined)
      return undefined
    },
    event_perform: (a, self) => { rt.dispatch(asInstance(self), event(int(a[0]), int(a[1]))); return undefined },
    event_perform_object: (a, self) => {
      rt.dispatch(asInstance(self), event(int(a[1]), int(a[2])), undefined, int(a[0]))
      return undefined
    },
    alarm_get: (a, self) => asInstance(self).fields.alarm[int(a[0])],
    alarm_set: (a, self) => {
      const n = int(a[0])
      if (!(n >= 0 && n <= 11)) throw new Error('알람 번호는 0~11입니다.')
      asInstance(self).fields.alarm[n] = int(a[1])
      return undefined
    },
    room_get_name: a => rt.assets.rooms[int(a[0]) - ROOM]?.name ?? '',
    room_get_width: a => rt.assets.rooms[int(a[0]) - ROOM]?.width,
    room_get_height: a => rt.assets.rooms[int(a[0]) - ROOM]?.height,
    room_exists: a => Number(!!rt.assets.rooms[int(a[0]) - ROOM]),
    room_next: a => rt.assets.rooms[int(a[0]) - ROOM + 1] ? int(a[0]) + 1 : -1,
    room_previous: a => rt.assets.rooms[int(a[0]) - ROOM - 1] ? int(a[0]) - 1 : -1,
    room_restart: () => { rt.goto(s.currentRoom); return undefined },
    room_goto: a => { rt.goto(int(a[0])); return undefined },
    room_goto_next: () => { rt.goto(s.currentRoom + 1); return undefined },
    room_goto_previous: () => { rt.goto(s.currentRoom - 1); return undefined },
    game_restart: () => {
      for (const i of rt.targets(ALL)) rt.destroy(i, false)
      s.restarting = true
      rt.goto(ROOM)
      return undefined
    },
    game_end: () => { s.ended = true; return undefined },
    game_get_speed: a => a[0] === 1 ? 1_000_000 / rt.config.fps : rt.config.fps,
    get_timer: () => s.frame * 1_000_000 / rt.config.fps,
    keyboard_check: a => Number(rt.key(s.keys, int(a[0]))),
    keyboard_check_direct: a => Number(rt.key(s.keys, int(a[0]))),
    keyboard_check_pressed: a => Number(rt.key(s.pressed, int(a[0]))),
    keyboard_check_released: a => Number(rt.key(s.released, int(a[0]))),
    keyboard_clear: a => { const code = int(a[0]); s.keys.delete(code); s.pressed.delete(code); s.released.delete(code); return undefined },
    mouse_check_button: a => Number(mouse(int(a[0]), s.mouse)),
    mouse_check_button_pressed: a => Number(a[0] === 0 ? !s.mouse && !!s.mouseReleased : mouse(int(a[0]), s.mousePressed)),
    mouse_check_button_released: a => Number(a[0] === 0 ? !!s.mousePressed : mouse(int(a[0]), s.mouseReleased)),
    gamepad_is_connected: zero, gamepad_button_check: zero, gamepad_button_check_pressed: zero,
    gamepad_button_check_released: zero, gamepad_get_description: () => '',
    io_clear: () => { rt.clearKeys(); return undefined },
    display_get_gui_width: () => s.guiWidth || s.outputWidth, display_get_gui_height: () => s.guiHeight || s.outputHeight,
    display_get_width: () => s.outputWidth, display_get_height: () => s.outputHeight,
    window_get_width: () => s.outputWidth, window_get_height: () => s.outputHeight,
    display_set_gui_size: a => {
      s.guiWidth = Math.max(0,num(a[0]))
      s.guiHeight = Math.max(0,num(a[1]))
      return undefined
    },
    device_mouse_x: () => rt.mouseX, device_mouse_y: () => rt.mouseY,
    device_mouse_x_to_gui: () => s.mouseX * (s.guiWidth || s.outputWidth) / s.outputWidth,
    device_mouse_y_to_gui: () => s.mouseY * (s.guiHeight || s.outputHeight) / s.outputHeight,
    window_get_caption: () => s.caption,
    window_set_caption: a => { s.caption = str(a[0]); return undefined },
    window_get_fullscreen: () => Number(s.fullscreen),
    window_set_fullscreen: a => { s.fullscreen = truth(a[0]); return undefined },
    camera_set_view_target: a => { s.viewTarget = int(a[1]); return undefined },
    camera_set_view_pos: a => { s.viewX = num(a[1]); s.viewY = num(a[2]); return undefined },
    camera_set_view_size: a => { s.viewWidth = clamp(num(a[1]), 1, 8192); s.viewHeight = clamp(num(a[2]), 1, 8192); return undefined },
    camera_get_view_angle: () => 0, // The preview uses an axis-aligned camera.
    camera_get_view_x: () => s.viewX, camera_get_view_y: () => s.viewY,
    camera_get_view_width: () => s.viewWidth, camera_get_view_height: () => s.viewHeight,
    os_is_paused: () => 0,
    call_later: (a,self) => schedule(a,self,false),
    time_source_create: (a,self) => schedule(a,self,true),
    time_source_start: a => {
      const timer = s.timers.get(int(a[0]))
      if (timer && timer.due === Infinity) timer.due = rt.frame + timer.period
      return undefined
    },
    time_source_destroy: a => { s.timers.delete(int(a[0])); return undefined },
    call_cancel: a => { s.timers.delete(int(a[0])); return undefined },
    show_error: a => {
      if (truth(a[1])) throw new Error(str(a[0]))
      rt.log(str(a[0]))
      return undefined
    },
    show_debug_message: a => {
      let text = ''
      for (const value of a) {
        text += (text.length ? ' ' : '') + str(value).slice(0,512)
        if (text.length >= 512) break
      }
      rt.log(text)
      return undefined
    },
    show_message: a => { rt.log(str(a[0])); return undefined },
  }
}
