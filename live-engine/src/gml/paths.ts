import type { GmlPlacement } from '../types/gml.ts'

export const eventPath = (object: string, key: string) => 'objects/' + object + '/' + key + '.gml'
export const scriptPath = (name: string) => 'scripts/' + name + '/' + name + '.gml'
export const roomPath = (name: string) => 'rooms/' + name + '/RoomCreationCode.gml'
export const roomInstancePath = (room: string, name: string) => 'rooms/' + room + '/InstanceCreationCode_' + name + '.gml'
export const placementPath = (index: number, item?: GmlPlacement) =>
  item?.nativeId ? roomInstancePath(item.room,item.nativeId) : 'instances/' + index + '.gml'
export function shaderPath(name: string, stage: 'vertex' | 'fragment') {
  return 'shaders/' + name + '/' + name + (stage === 'vertex' ? '.vsh' : '.fsh')
}
