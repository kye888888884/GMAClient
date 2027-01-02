import type { GmlAssets } from '../resources'
import type { GmlObject, GmlProject, GmlScript, GmlShader } from '../../types/gml'
import { eventLabel } from '../../types/gml'
import { eventPath, placementPath, scriptPath, shaderPath, roomPath } from '../paths'
import { newShader } from '../defaults'

export type DocumentId =
  | { kind: 'object'; name: string; event: string }
  | { kind: 'script'; name: string }
  | { kind: 'shader'; name: string; stage: 'vertex' | 'fragment' }
  | { kind: 'instance'; index: number }
  | { kind: 'room'; name: string }
export function objectDoc(o: GmlObject): DocumentId {
  return { kind: 'object', name: o.name,
    event: ['Step_0','Create_0','Draw_0'].find(k => Object.hasOwn(o.events,k)) ?? Object.keys(o.events)[0] ?? 'Create_0' }
}
export function initialDoc(p: GmlProject): DocumentId {
  if (p.objects.length) return objectDoc((p.roomCodes ? undefined : p.objects.find(o => o.name === 'objPattern')) ??
    (p.roomCodes && p.objects.find(o => o.events.Step_0 && p.instances.some(i => i.room === p.room && i.object === o.name))) ?? p.objects[0])
  if (p.scripts.length) return { kind: 'script', name: p.scripts[0].name }
  if (p.roomCodes) return { kind:'room', name:p.room }
  return { kind: 'script', name: 'scrAvoidance' }
}
export function docPath(id: DocumentId, project?: GmlProject) {
  if (id.kind === 'object') return eventPath(id.name, id.event)
  if (id.kind === 'script') return scriptPath(id.name)
  if (id.kind === 'shader') return shaderPath(id.name, id.stage)
  if (id.kind === 'room') return roomPath(id.name)
  return placementPath(id.index, project?.instances[id.index])
}
export function idFromPath(path: string, project?: GmlProject): DocumentId | undefined {
  const [type, name, file] = path.split('/')
  if (type === 'objects' && file) return { kind: 'object', name, event: file.slice(0, -4) }
  if (type === 'scripts') return { kind: 'script', name }
  if (type === 'shaders') return { kind: 'shader', name, stage: file.endsWith('.vsh') ? 'vertex' : 'fragment' }
  if (type === 'rooms' && file === 'RoomCreationCode.gml') return { kind:'room', name }
  if (type === 'rooms' && project) {
    const index = project.instances.findIndex((item,i) => item.room === name && placementPath(i,item) === path)
    if (index !== -1) return { kind:'instance',index }
  }
  if (type === 'instances') return { kind: 'instance', index: parseInt(name) }
}
export function merge<T extends { name: string }>(items: T[], edits: T[]) {
  const map = new Map(items.map(item => [item.name,item]))
  for (const item of edits) map.set(item.name,item)
  return Array.from(map.values())
}
export function resolveDoc(p: GmlProject, a: GmlAssets, selected: DocumentId) {
  const objects = merge(a.objects,p.objects), scripts = merge(a.scripts,p.scripts)
  const object = selected.kind === 'object' ? objects.find(o => o.name === selected.name) : undefined
  const script = selected.kind === 'script' ? scripts.find(o => o.name === selected.name) : undefined
  const shader = selected.kind === 'shader' ? p.shaders.find(o => o.name === selected.name) : undefined
  const instance = selected.kind === 'instance' ? p.instances[selected.index] : undefined
  const room = selected.kind === 'room' && a.native ? a.rooms.find(r => r.name === selected.name) : undefined
  if (!object && !script && !shader && !instance && !room) return
  const path = docPath(selected,p)
  const text = (selected.kind === 'object' ? object?.events[selected.event] :
    selected.kind === 'shader' ? shader?.[selected.stage] :
    selected.kind === 'script' ? script?.code : selected.kind === 'room' ? p.roomCodes?.[selected.name] : instance?.code) ?? ''
  const title = selected.kind === 'instance' ? instance!.object + ' · 배치 ' + (selected.index + 1) : selected.name
  const label = selected.kind === 'object' ? eventLabel(selected.event) : selected.kind === 'instance' || selected.kind === 'room' ? 'Creation Code'
    : selected.kind === 'script' ? 'Script' : selected.stage === 'vertex' ? 'Vertex' : 'Fragment'
  const updateObject = (o: GmlObject) => ({ ...p, objects: merge(p.objects, [o]) })
  const setText = (code: string): GmlProject => {
    if (selected.kind === 'object' && object) return updateObject({ ...object, events: { ...object.events, [selected.event]: code } })
    if (selected.kind === 'script' && script) return { ...p, scripts: merge<GmlScript>(p.scripts, [{ ...script, code }]) }
    if (selected.kind === 'shader' && shader) return { ...p, shaders: merge<GmlShader>(p.shaders, [{ ...shader, [selected.stage]: code }]) }
    if (selected.kind === 'room') return { ...p, roomCodes:{ ...p.roomCodes, [selected.name]:code } }
    if (selected.kind === 'instance') return { ...p, instances: p.instances.map((v,i) => i === selected.index ? { ...v, code } : v) }
    return p
  }
  const base = selected.kind === 'object' ? a.objects.some(o => o.name === selected.name)
    : selected.kind === 'script' && a.scripts.some(o => o.name === selected.name)
  const local = selected.kind === 'object' ? p.objects.some(o => o.name === selected.name)
    : selected.kind !== 'script' || p.scripts.some(o => o.name === selected.name)
  return { id: selected, objects, scripts, object, script, shader, instance, text, title, label, path, setText, updateObject, base, local }
}
export type OpenDocument = NonNullable<ReturnType<typeof resolveDoc>>

export function uniqueName(p: GmlProject, a: GmlAssets, prefix: string) {
  const taken = new Set([...a.objects,...a.scripts,...a.sprites,...a.rooms,...a.particles,...(a.curves ?? []),...p.objects,...p.scripts,...p.shaders]
    .map(o => o.name.toLowerCase()).concat([...a.fonts,...a.sounds].map(s => s.toLowerCase())))
  let name = prefix
  for (let i = 2; taken.has(name.toLowerCase()); i++) name = prefix + i
  return name
}
export function defaultLayer(p: GmlProject, a: GmlAssets) {
  const layers = a.rooms.find(room => room.name === p.room)?.layers ?? []
  return ((a.native ? layers.find(l => l.visible !== false) : layers.find(l => l.name === 'World')) ?? layers[0])?.name ?? ''
}
export function addEffects(p: GmlProject, a: GmlAssets) {
  const name = uniqueName(p,a,'objPrism')
  const shader = uniqueName(p,a,'shdPrism')
  const obj: GmlObject = { name, events: {
    Create_0: `// 서피스와 파티클을 한 번 준비합니다.
buf = -1;
clock_s = 0;
use_fx = shaders_are_supported() && shader_is_compiled(${shader});
if (use_fx) u_time = shader_get_uniform(${shader}, "u_time");
ps = part_system_create();
part_system_automatic_draw(ps, false);
spark = part_type_create();
part_type_shape(spark, pt_shape_flare);
part_type_life(spark, 24, 62);
part_type_speed(spark, 0.8, 3.2, -0.01, 0);
part_type_direction(spark, 0, 360, 1.4, 0);
part_type_size(spark, 0.25, 0.55, -0.003, 0);
part_type_color3(spark, c_white, c_aqua, c_blue);
part_type_alpha3(spark, 1, 0.8, 0);
part_type_blend(spark, true);`,
    Step_0: `clock_s += 1 / 50;
part_particles_create(ps, 180, 180, spark, 4);`,
    Draw_0: `// 표면에 그린 뒤 셰이더를 통해 합성합니다.
if (!surface_exists(buf)) {
    buf = surface_create(360, 360);
}
surface_set_target(buf);
draw_clear_alpha(c_black, 0);
part_system_drawit(ps);
surface_reset_target();

if (use_fx) {
    shader_set(${shader});
    shader_set_uniform_f(u_time, clock_s * 2);
}
gpu_set_blendmode(bm_add);
draw_surface(buf, x - 180, y - 180);
gpu_set_blendmode(bm_normal);
if (use_fx) shader_reset();`,
    CleanUp_0: `if (surface_exists(buf)) surface_free(buf);
part_system_destroy(ps);
part_type_destroy(spark);`,
  } }
  const project: GmlProject = { ...p, objects: [...p.objects,obj], shaders: [...p.shaders,newShader(shader)],
    instances: [...p.instances,{ object: name, room: p.room, layer: defaultLayer(p,a), x: 400, y: 184 }] }
  return { project, id: { kind: 'object', name, event: 'Draw_0' } as DocumentId }
}
