import type { ProjectYY, RoomLayer, RoomYY } from '../src/gml/resources.ts'
import type { GmlProject } from '../src/types/gml.ts'
import type { TimelineProject } from '../src/types/timeline.ts'
import type { ProjectDisk } from './disk.ts'

export type Project = TimelineProject & { gml: GmlProject; mode: 'gml' }
export type NativeIndex = ProjectYY & { Folders?: { name: string; folderPath: string }[] }
export type Workspace = { disk: ProjectDisk; roomLayers: Map<string,string[]>; project: { gml: GmlProject } }
// Match the library's own resources only, never user scripts that call live_call().
const gmliveScripts = new Set(['gmlive', 'gmliveapi', 'gmliveapi_js', 'gmlive_nodeactivate', 'gmlive_notonce'])
export function isGmliveResource(kind: string, name: string) {
  return kind === 'scripts' ? gmliveScripts.has(name.toLowerCase()) :
    kind === 'objects' && name.toLowerCase() === 'obj_gmlive'
}
export const layersOf = (room: Pick<RoomYY, 'layers'>): RoomLayer[] =>
  room.layers.flatMap(layer => [layer, ...layersOf({ layers: layer.layers ?? [] })])
