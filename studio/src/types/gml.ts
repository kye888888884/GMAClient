import type { TimelineProject } from './timeline.ts'
export * from '../../../live-engine/src/types/gml.ts'
import type { GmlProject } from '../../../live-engine/src/types/gml.ts'

export const gmlEnabled = (project: TimelineProject): project is TimelineProject & { gml: GmlProject } =>
  project.mode === 'gml' && project.gml !== undefined
