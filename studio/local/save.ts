import { validTimelines } from '../src/gml/roomTimelines.ts'
import { eventPath, scriptPath, shaderPath, roomPath as roomFile, roomInstancePath as instanceFile } from '../src/gml/paths.ts'
import { assetRef, eventKey, eventTypes, parseYY } from '../src/gml/resources.ts'
import type { ObjectYY, RoomYY } from '../src/gml/resources.ts'
import { validateGmlProject } from '../src/types/gml.ts'
import type { GmlObject, GmlPlacement, GmlProject } from '../src/types/gml.ts'
import { decoder } from './disk.ts'
import type { Changes } from './disk.ts'
import { metadata } from './metadata.ts'
import { isGmliveResource, layersOf } from './project.ts'
import type { NativeIndex, Project, Workspace } from './project.ts'

type Ref = { name: string; path: string }
type Order = { ResourceOrderSettings: (Ref & { order: number })[] }
type Kind = 'objects' | 'scripts' | 'shaders'
const kinds: Kind[] = ['objects', 'scripts', 'shaders']
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const ref = (type: string, name?: string) => name ? assetRef(type,name) : null
const newEvent = (key: string) => {
  const split = key.indexOf('_'), type = key.slice(0,split), num = key.slice(split+1)
  return {
    '$GMEvent': 'v1', '%Name':'', collisionObjectId: type === 'Collision' ? assetRef('objects',num) : null,
    eventNum: type === 'Collision' ? 0 : Number(num), eventType: eventTypes.indexOf(type),
    isDnD:false, name:'', resourceType:'GMEvent', resourceVersion:'2.0',
  }
}
function baseResource(type: string, name: string, parent: Ref) {
  return { ['$' + type]: type === 'GMScript' ? 'v1' : '', '%Name':name, name, parent,
    resourceType:type, resourceVersion:'2.0' }
}
function newObject(name: string, parent: Ref) {
  return {
    ...baseResource('GMObject',name,parent), eventList: [], managed:true, overriddenProperties: [],
    parentObjectId:null, persistent:false, physicsAngularDamping:0.1, physicsDensity:0.5, physicsFriction:0.2,
    physicsGroup:0, physicsKinematic:false, physicsLinearDamping:0.1, physicsObject:false,
    physicsRestitution:0.1, physicsSensor:false, physicsShape:1, physicsShapePoints:[], physicsStartAwake:true,
    properties:[], solid:false, spriteId:null, spriteMaskId:null, visible:true,
  }
}
function newPlacement(item: GmlPlacement) {
  const name = item.nativeId!
  return {
    '$GMRInstance': 'v4', '%Name':name, name, objectId:assetRef('objects',item.object),
    x:item.x, y:item.y, rotation:0, scaleX:1, scaleY:1, imageIndex:0, imageSpeed:1, colour:4294967295,
    hasCreationCode:false, ignore:false, frozen:false, inheritCode:false, inheritedItemId:null,
    inheritItemSettings:false, isDnd:false, properties:[], resourceType:'GMRInstance', resourceVersion:'2.0',
  }
}

function verify(next: Project, index: NativeIndex, space: Workspace) {
  if (next?.mode !== 'gml') throw new Error('로컬 GML 프로젝트만 저장할 수 있습니다.')
  validateGmlProject(next.gml, true, true)
  const p = next.gml
  if (!space.roomLayers.has(p.room) || Object.keys(p.roomCodes ?? {}).some(n => !space.roomLayers.has(n))) {
    throw new Error('프로젝트에 없는 룸입니다.')
  }
  if (next.roomTimelines && !validTimelines(next.roomTimelines,[...space.roomLayers.keys()])) {
    throw new Error('룸별 타임라인 설정을 확인해 주세요.')
  }
  if (!Number.isFinite(next.bpm) || next.bpm <= 0 || next.bpm > 1000 ||
      !Array.isArray(next.markers) || next.markers.length > 5000 ||
      next.markers.some(m => !m || typeof m.id !== 'string' || typeof m.name !== 'string' || !Number.isFinite(m.timeSec))) {
    throw new Error('미리보기 설정을 확인해 주세요.')
  }
  const objects = new Map(p.objects.map(o => [o.name, o]))
  const sprites = new Set(index.resources.filter(r => r.id.path.startsWith('sprites/')).map(r => r.id.name))
  for (const obj of p.objects) {
    const seen = new Set([obj.name])
    let parent = obj.parent
    while (parent) {
      if (!objects.has(parent) || seen.has(parent) || seen.size >= 64) throw new Error('상위 오브젝트를 확인해 주세요. ' + obj.name)
      seen.add(parent)
      parent = objects.get(parent)?.parent
    }
    if ([obj.sprite, obj.mask].some(name => name && !sprites.has(name))) throw new Error('스프라이트를 확인해 주세요. ' + obj.name)
    for (const key of Object.keys(obj.events)) {
      if (key.startsWith('Collision_') && !objects.has(key.slice(10))) throw new Error('충돌 대상을 확인해 주세요. ' + key)
    }
  }
  const seen = new Set<string>()
  for (const item of p.instances) {
    const key = (item.room + '/' + item.nativeId).toLowerCase()
    if (!objects.has(item.object) || !space.roomLayers.get(item.room)?.includes(item.layer) ||
        !item.nativeId || seen.has(key)) throw new Error('룸 배치를 확인해 주세요. ' + key)
    seen.add(key)
  }
}

type EventMove = { name: string; from: string; to: string }

function planObject(space: Workspace, changes: Changes, parent: Ref, current: GmlObject, old: GmlObject | undefined, moves: EventMove[]) {
  const { disk } = space
  const name = current.name, yy = assetRef('objects',name).path
  const before = old?.events ?? {}, after = current.events
  const destinations = new Map<string,string>(), sources = new Map<string,string>()
  for (const {from,to} of moves) {
    // Hints can only pair a validated removal with a validated addition.
    if (typeof from !== 'string' || typeof to !== 'string' ||
        !Object.hasOwn(before,from) || Object.hasOwn(after,from) || destinations.has(from) ||
        Object.hasOwn(before,to) || !Object.hasOwn(after,to) || sources.has(to)) {
      throw new Error('이벤트 변경 대상이 올바르지 않습니다. ' + name)
    }
    destinations.set(from,to)
    sources.set(to,from)
  }
  for (const [key, code] of Object.entries(after)) {
    const path = eventPath(name,key)
    if (before[key] !== code) changes.set(path,disk.encode(eventPath(name,sources.get(key) ?? key),code))
  }
  for (const key of Object.keys(before)) if (!Object.hasOwn(after,key)) changes.set(eventPath(name,key), null)
  if (old && same(Object.keys(before),Object.keys(after)) &&
      (['parent','sprite','mask','visible','persistent','solid'] as const).every(k => old[k] === current[k])) return
  const doc = metadata<ObjectYY>(disk, changes, yy, newObject(name,parent))
  const obj = doc.value
  if (old?.parent !== current.parent) obj.parentObjectId = ref('objects',current.parent)
  if (old?.sprite !== current.sprite) obj.spriteId = ref('sprites',current.sprite)
  if (old?.mask !== current.mask) obj.spriteMaskId = ref('sprites',current.mask)
  if (old?.visible !== current.visible) obj.visible = current.visible !== false
  if (old?.persistent !== current.persistent) obj.persistent = !!current.persistent
  if (old?.solid !== current.solid) obj.solid = !!current.solid
  const registered = new Set<string>()
  for (let i = obj.eventList.length-1; i >= 0; i--) {
    const e = obj.eventList[i]
    // Keep an implicit self-collision registered when editing other object fields.
    const key = eventKey(e.eventType, e.eventNum, e.eventType === 4 && e.collisionObjectId == null ? name : e.collisionObjectId?.name)
    const destination = destinations.get(key)
    if (destination) {
      const {eventType,eventNum,collisionObjectId} = newEvent(destination)
      Object.assign(e,{eventType,eventNum,collisionObjectId})
      registered.add(destination)
    } else if (Object.hasOwn(before,key) && !Object.hasOwn(after,key)) obj.eventList.splice(i,1)
    else if (Object.hasOwn(after,key) && !Object.hasOwn(before,key)) throw new Error('기존 이벤트와 겹칩니다. ' + name + '.' + key)
    else registered.add(key)
  }
  for (const key of Object.keys(after)) if (!registered.has(key)) obj.eventList.push(newEvent(key))
  doc.save()
}

function planRooms(space: Workspace, changes: Changes, next: GmlProject) {
  const { disk, project: { gml: old } } = space
  for (const name of space.roomLayers.keys()) {
    const before = old.instances.filter(i => i.room === name)
    const after = next.instances.filter(i => i.room === name)
    const previousCode = old.roomCodes?.[name], code = next.roomCodes?.[name]
    if (same(before,after) && previousCode === code) continue
    const path = assetRef('rooms',name).path
    const doc = metadata<RoomYY>(disk,changes,path)
    const room = doc.value, layers = layersOf(room)
    room.instanceCreationOrder ??= []
    if (previousCode !== code) {
      const file = roomFile(name)
      if (code !== undefined || previousCode !== undefined) {
        changes.set(file, code !== undefined ? disk.encode(file,code) : null)
        room.creationCodeFile = code !== undefined ? 'RoomCreationCode.gml' : ''
      }
    }
    for (const oldItem of before) {
      if (after.some(i => i.nativeId === oldItem.nativeId)) continue
      const id = oldItem.nativeId!
      const layer = layers.find(l => l.instances?.some(i => i.name === id))
      if (!layer?.instances) throw new Error('기존 인스턴스를 찾을 수 없습니다. ' + id)
      layer.instances.splice(layer.instances.findIndex(i => i.name === id), 1)
      const position = room.instanceCreationOrder.findIndex(i => i.name === id)
      if (position >= 0) room.instanceCreationOrder.splice(position, 1)
      if (oldItem.code !== undefined) changes.set(instanceFile(name,id), null)
    }
    for (const item of after) {
      const id = item.nativeId!, prev = before.find(i => i.nativeId === id)
      if (same(prev,item)) continue
      const target = layers.find(l => l.name === item.layer && l.instances)
      if (!target?.instances) throw new Error('배치할 레이어를 찾을 수 없습니다. ' + item.layer)
      const origin = layers.find(l => l.instances?.some(i => i.name === id))
      const raw = origin?.instances?.find(i => i.name === id)
      if (!!raw !== !!prev) throw new Error('인스턴스 이름 충돌입니다. ' + id)
      const instance = raw ?? newPlacement(item)
      if (!prev) {
        if (!/^inst_[0-9A-F]{8}$/i.test(id)) throw new Error('새 인스턴스 이름이 잘못됐습니다. ' + id)
        room.instanceCreationOrder.push({ name:id, path })
      }
      if (origin !== target) {
        if (origin?.instances) origin.instances.splice(origin.instances.indexOf(instance), 1)
        target.instances.push(instance)
      }
      if (prev?.object !== item.object) instance.objectId = assetRef('objects',item.object)
      instance.x = item.x
      instance.y = item.y
      if (prev?.code !== item.code) {
        const file = instanceFile(name,id)
        instance.hasCreationCode = item.code !== undefined
        changes.set(file, item.code !== undefined ? disk.encode(file,item.code) : null)
      }
    }
    doc.save()
  }
}

export function planSave(space: Workspace, next: Project, eventMoves: EventMove[] = []) {
  const { disk, project: { gml: old } } = space
  const changes: Changes = new Map()
  const index = parseYY<NativeIndex>(decoder.decode(disk.sources.get(disk.index)!))
  verify(next,index,space)
  const p = next.gml
  const add: Ref[] = [], remove = new Set<string>()
  for (const kind of kinds) {
    const folder = kind[0].toUpperCase() + kind.slice(1)
    const group = index.Folders?.find(f => f.folderPath === 'folders/' + folder + '.yy')
    const parent = group ? { name: group.name, path: group.folderPath } : { name: index.name, path: disk.index }
    for (const item of old[kind]) {
      if (p[kind].some(i => i.name === item.name)) continue
      const name = item.name, yy = assetRef(kind,name).path
      if ('events' in item) {
        const raw = parseYY<ObjectYY>(decoder.decode(disk.sources.get(yy)!))
        if (raw.eventList.length !== Object.keys(item.events).length) throw new Error('지원하지 않는 이벤트가 있는 오브젝트는 GameMaker에서 삭제해 주세요. ' + name)
        for (const key of Object.keys(item.events)) changes.set(eventPath(name,key),null)
      } else if ('code' in item) changes.set(scriptPath(name),null)
      else { changes.set(shaderPath(name,'vertex'),null); changes.set(shaderPath(name,'fragment'),null) }
      changes.set(yy,null)
      remove.add(yy)
    }
    for (const item of p[kind]) {
      const name = item.name, id = assetRef(kind,name)
      const prev = old[kind].find(i => i.name === name)
      if (!prev) {
        if (isGmliveResource(kind,name)) throw new Error('GMLive 전용 리소스 이름은 사용할 수 없습니다. ' + name)
        if (index.resources.some(r => r.id.name.toLowerCase() === name.toLowerCase())) {
          throw new Error('이미 등록된 리소스 이름입니다. ' + name)
        }
        add.push(id)
      }
      if (same(prev,item)) continue
      if (kind === 'objects') planObject(space,changes,parent,item as GmlObject,prev as GmlObject | undefined,
        eventMoves.filter(move => move.name === name))
      if (kind === 'scripts') {
        if (!prev) metadata(disk,changes,id.path,{
          ...baseResource('GMScript',name,parent), isCompatibility:false, isDnD:false,
        }).save()
        const file = scriptPath(name)
        changes.set(file,disk.encode(file,p.scripts.find(s => s.name === name)!.code))
      }
      if (kind === 'shaders') {
        if (!prev) metadata(disk,changes,id.path,{ ...baseResource('GMShader',name,parent),type:1 }).save()
        for (const stage of ['vertex','fragment'] as const) {
          const code = p.shaders.find(s => s.name === name)![stage]
          const file = shaderPath(name,stage)
          if (old.shaders.find(s => s.name === name)?.[stage] !== code) changes.set(file,disk.encode(file,code))
        }
      }
    }
  }
  planRooms(space,changes,p)
  if (remove.size || add.length) {
    const yyp = metadata<NativeIndex>(disk, changes, disk.index)
    const registered = yyp.value.resources
    for (let i = registered.length - 1; i >= 0; i--) {
      if (remove.has(registered[i].id.path.replaceAll('\\','/'))) registered.splice(i,1)
    }
    for (const id of add) registered.push({ id })
    if (disk.sources.has(disk.order)) {
      const order = metadata<Order>(disk,changes,disk.order)
      const list = order.value.ResourceOrderSettings ??= []
      for (let i = list.length-1; i >= 0; i--) if (remove.has(list[i].path.replaceAll('\\','/'))) list.splice(i,1)
      let last = list.reduce((v, i) => Math.max(v,i.order ?? 0),0)
      for (const id of add) list.push({ ...id, order: ++last })
      order.save()
    }
    yyp.save()
  }
  return changes
}
