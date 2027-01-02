export interface PropertyOverride { propertyId:{name:string}; value:string }
export interface GmlObject {
  properties?: { name:string; varType:number; value:string }[]
  overriddenProperties?: PropertyOverride[]
  name: string
  sprite?: string
  mask?: string
  parent?: string
  visible?: boolean
  solid?: boolean
  persistent?: boolean
  events: Record<string, string>
}
export interface GmlScript { name: string; code: string }
export interface GmlShader { name: string; vertex: string; fragment: string }
export interface GmlPlacement {
  nativeId?: string
  room: string
  object: string
  layer: string
  x: number
  y: number
  code?: string
}
export interface GmlTimeline { name: string; moments: Record<string,string> }
export interface GmlProject {
  version: 1
  room: string
  durationSec: number
  objects: GmlObject[]
  scripts: GmlScript[]
  shaders: GmlShader[]
  timelines?: GmlTimeline[]
  instances: GmlPlacement[]
  roomCodes?: Record<string, string>
}

export function validAssetName(name: unknown): name is string {
  return typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,95}$/.test(name) &&
    !/^(?:__proto__|prototype|constructor|global|self|other|all|noone|true|false|undefined|con|prn|aux|nul|com\d|lpt\d)$/i.test(name)
}

export const gmlEventLabels: Record<string, string> = {
  Create_0: 'Create', Step_0: 'Step', Step_1: 'Begin Step', Step_2: 'End Step',
  Draw_0: 'Draw', Draw_64: 'Draw GUI', Draw_72: 'Draw Begin', Draw_73: 'Draw End',
  Draw_74: 'Draw GUI Begin', Draw_75: 'Draw GUI End', Draw_76: 'Pre Draw', Draw_77: 'Post Draw',
  Other_8: 'End of Path',
  Other_72: 'Async Save/Load',
  Mouse_60: 'Mouse Wheel Up', Mouse_61: 'Mouse Wheel Down',
  ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [
    'Mouse_' + (50+i), 'Global ' + ['Left','Right','Middle'][i%3] + ' ' + ['Down','Pressed','Released'][Math.floor(i/3)],
  ])),
  ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => ['Other_' + (40+i), 'Outside View ' + i])),
  ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => ['Other_' + (50+i), 'Boundary View ' + i])),
  Destroy_0: 'Destroy', CleanUp_0: 'Clean Up',
  Other_0: 'Outside Room', Other_1: 'Intersect Boundary', Other_2: 'Game Start', Other_3: 'Game End',
  Other_4: 'Room Start', Other_5: 'Room End', Other_7: 'Animation End',
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => ['Alarm_' + i, 'Alarm ' + i])),
  ...Object.fromEntries(Array.from({ length: 16 }, (_, i) => ['Other_' + (i + 10), 'User ' + i])),
}

export function eventLabel(key: string) {
  return gmlEventLabels[key] ?? key.replace('_', ' · ')
}

export function validEventKey(key: string) {
  return Object.hasOwn(gmlEventLabels, key) || key.startsWith('Collision_') && validAssetName(key.slice(10)) ||
    /^(KeyPress|KeyRelease|Keyboard)_(?:[01]?\d{1,2}|2[0-4]\d|25[0-5])$/.test(key)
}

const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const between = (x: unknown, min: number, max: number) =>
  typeof x === 'number' && Number.isFinite(x) && x >= min && x <= max

// Sharing this check with the server keeps drafts (including syntax errors) recoverable.
// Parse and range-check executable code only in the isolated preview.
export const sourceFileLimit = (local: boolean) => local ? 1_000_000 : 200_000
const projectSourceLimit = 3_000_000

export function validateGmlProject(value: unknown, local = false, streamed = false): asserts value is GmlProject {
  const countLimit = streamed ? 8192 : 512
  const totalLimit = streamed ? 16_000_000 : projectSourceLimit
  if (!record(value) || value.version !== 1 || !validAssetName(value.room) || !between(value.durationSec, 1, 7200) ||
      !Array.isArray(value.objects) || !Array.isArray(value.scripts) || !Array.isArray(value.shaders) ||
      !Array.isArray(value.instances) || value.objects.length > countLimit || value.scripts.length > countLimit ||
      value.shaders.length > (streamed ? 512 : 64) || value.instances.length > 4096) {
    throw new Error('GML 프로젝트 형식 또는 리소스 수가 올바르지 않습니다.')
  }
  const names = new Set<string>()
  let size = 0
  const limit = sourceFileLimit(local)
  const code = (text: unknown, file: string) => {
    if (typeof text !== 'string') throw new Error(`${file} 소스가 문자열이 아닙니다.`)
    if (text.length > limit) {
      throw new Error(`${file} · ${text.length.toLocaleString('ko-KR')}자로 파일당 ${limit / 10000}만 자 한도를 넘었습니다.`)
    }
    size += text.length
    if (size > totalLimit) {
      throw new Error(`GML과 셰이더 소스 합계가 ${totalLimit / 10000}만 자를 넘었습니다. (${file}까지 ${size.toLocaleString('ko-KR')}자)`)
    }
  }
  for (const item of [...value.objects, ...value.scripts, ...value.shaders]) {
    if (!record(item) || !validAssetName(item.name) || names.has(item.name.toLowerCase())) {
      throw new Error('GML 리소스 이름이 잘못되었거나 중복됩니다.')
    }
    names.add(item.name.toLowerCase())
  }
  for (const obj of value.objects) {
    if (!record(obj.events) || Object.keys(obj.events).length > 512 ||
        [obj.sprite, obj.mask, obj.parent].some(v => v !== undefined && !validAssetName(v)) ||
        [obj.visible, obj.solid, obj.persistent].some(v => v !== undefined && typeof v !== 'boolean')) {
      throw new Error(`${obj.name}의 속성 또는 이벤트 설정이 올바르지 않습니다.`)
    }
    for (const [key, text] of Object.entries(obj.events)) {
      if (!validEventKey(key)) throw new Error(`지원하지 않는 이벤트입니다. ${key}`)
      code(text, `${obj.name}/${key}.gml`)
    }
  }
  for (const script of value.scripts) code(script.code, script.name + '.gml')
  for (const shader of value.shaders) {
    code(shader.vertex, shader.name + '.vsh')
    code(shader.fragment, shader.name + '.fsh')
  }
  if (value.timelines !== undefined) {
    if (!streamed || !Array.isArray(value.timelines) || value.timelines.length>5000) throw new Error('타임라인 목록을 확인하세요.')
    for (const timeline of value.timelines) {
      if (!record(timeline) || !validAssetName(timeline.name) || !record(timeline.moments)) throw new Error('타임라인 형식을 확인하세요.')
      for (const [n,text] of Object.entries(timeline.moments)) {
        if (!/^(0|[1-9]\d{0,9})$/.test(n) || Number(n)>2147483647) throw new Error('모멘트 위치를 확인하세요.')
        code(text, timeline.name+'/moment_'+n+'.gml')
      }
    }
  }
  if (value.roomCodes !== undefined) {
    if (!record(value.roomCodes)) throw new Error('룸 생성 코드 형식이 잘못됐습니다.')
    for (const [room, text] of Object.entries(value.roomCodes)) {
      if (!validAssetName(room)) throw new Error('룸 이름을 확인해 주세요.')
      code(text, room + '/RoomCreationCode.gml')
    }
  }
  for (const item of value.instances) {
    if (!record(item) || !validAssetName(item.room) || !validAssetName(item.object) ||
        typeof item.layer !== 'string' || !item.layer.trim() || item.layer.length > 100 ||
        !between(item.x, -100000, 100000) || !between(item.y, -100000, 100000)) {
      throw new Error('룸 인스턴스의 오브젝트, 레이어 또는 위치를 확인해 주세요.')
    }
    if (item.nativeId !== undefined && !validAssetName(item.nativeId)) throw new Error('배치 이름을 확인해 주세요.')
    if (item.code !== undefined) code(item.code, `${item.room}/${item.nativeId ?? item.object}`)
  }
}
