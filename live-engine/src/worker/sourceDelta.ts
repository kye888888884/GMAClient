import type { GmlObject, GmlScript, GmlShader, GmlTimeline } from '../types/gml.ts'
import type { PreviewCode } from './messages.ts'

type Changes<T> = [number, T][]
export interface SourceDelta {
  objects?: Changes<GmlObject>
  scripts?: Changes<GmlScript>
  shaders?: Changes<GmlShader>
  timelines?: Changes<GmlTimeline>
}

function sameExcept(a:object, b:object, omit:string[]) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const key of keys) {
    if (!omit.includes(key) && Reflect.get(a,key) !== Reflect.get(b,key)) return false
  }
  return true
}
function changes<T extends {name:string}>(before:T[], after:T[]) {
  if (before === after) return
  if (before.length !== after.length) return null
  const edits:Changes<T> = []
  for (let i = 0; i < after.length; i++) {
    if (before[i] === after[i]) continue
    if (edits.length >= 128 || before[i].name !== after[i].name) return null
    edits.push([i,after[i]])
  }
  return edits
}

// The host uses immutable code snapshots. Skip unchanged resource objects by
// identity, and only send small deltas when the rest of the snapshot matches.
// No cached editor data is detached or mutated by a worker transfer.
export function sourceDelta(before:PreviewCode, after:PreviewCode):SourceDelta | undefined {
  const a = before.project, b = after.project
  // Studio rebuilds these two lists for each draft. Equivalent lists should
  // not force every edited frame to retain a new copy of every resource.
  if (!sameExcept(before,after,['project','studioTimelines','roomTempos']) ||
      !sameExcept(a,b,['objects','scripts','shaders','timelines'])) return
  for (const key of ['studioTimelines','roomTempos'] as const) {
    if (before[key]!==after[key] && JSON.stringify(before[key])!==JSON.stringify(after[key])) return
  }
  if (!!a.timelines !== !!b.timelines) return
  const timelines = a.timelines && changes(a.timelines,b.timelines!)
  const objects = changes(a.objects,b.objects)
  const scripts = changes(a.scripts,b.scripts)
  const shaders = changes(a.shaders,b.shaders)
  if (objects === null || scripts === null || shaders === null || timelines === null) return
  return {objects,scripts,shaders,timelines}
}

function apply<T>(base:T[], edits?:Changes<T>) {
  if (!edits?.length) return base
  const next = base.slice()
  for (const [index,value] of edits) next[index] = value
  return next
}

export function applyDelta(base:PreviewCode, delta:SourceDelta):PreviewCode {
  const {project} = base
  return {...base, project:{...project,
    objects:apply(project.objects,delta.objects),
    scripts:apply(project.scripts,delta.scripts),
    shaders:apply(project.shaders,delta.shaders),
    ...(project.timelines && {timelines:apply(project.timelines,delta.timelines)}),
  }}
}
