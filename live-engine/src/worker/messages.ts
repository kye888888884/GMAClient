import type { MusicClip } from '../gml/audio.ts'
import type { GmlProject } from '../types/gml.ts'
import type { GmlInput, SoundEvent } from '../gml/runtime.ts'
import type { Diagnostic } from '../gml/values.ts'
import type { SaveEntry } from '../gml/virtualData.ts'

export interface RoomTempo { room: string; bpm: number; beatOffsetSec: number }
export interface PreviewCode {
  studioTimelines?: {room:string;durationSec:number}[]
  roomTempos?: RoomTempo[]; project: GmlProject; seed: number; bpm: number; offset?: number; musicDuration?: number
}
/** A normalized project bypasses the template archive and ZIP decoding entirely. */
export type PreviewBase = ArrayBuffer | { bytes: ArrayBuffer; soundLengths: number[] } | { pack: import('../gml/resources.ts').GmlPack; saves?: SaveEntry[] }
export interface LiveEdit {
  // A full workspace revision can change the active and cached room pages.
  rooms?: { first: import('../gml/resources.ts').RoomPage; tilesets: Record<string,import('../gml/resources.ts').TileSource> }
  sprites?: import('../gml/resources.ts').SpriteAsset[]
  images?: string[]
  paused?: boolean
}
export interface PreviewRequest {
  liveEdit?: LiveEdit
  delta?: import('./sourceDelta.ts').SourceDelta
  refreshImages?:string[]
  replayInputs?:{frame:number;input:GmlInput}[]
  engine?: import('../options.ts').EngineOptions
  id: number
  frame: number
  load?: PreviewCode
  revision?: number
  hot?: boolean
  /** Re-evaluate the displayed Studio tick, without advancing the clock. */
  pausedEdit?: boolean
  seek?: boolean
  input: GmlInput
  stopOnDeath: boolean
  grace: number
  watch?: string
}
export interface GmlStatus {
  restartRequired?: string
  output?: { width:number; height:number }
  music?: MusicClip[]
  roomStartFrame?: number
  gameSpeed?: number
  phase: 'starting' | 'seeking' | 'ready' | 'error'
  frame: number
  room: string
  count: number
  particles: number
  instances: number
  dead: boolean
  ended?: boolean
  backend?: string
  symbols?: { functions: string[]; names: string[] }
  problem?: Diagnostic
  logs: string[]
  fields: [string, string][]
  subject?: string
  player?: { x: number; y: number }
  progress?: number
}
export const emptyStatus = (): GmlStatus => ({
  phase: 'starting', frame: 0, room: '', count: 0, particles: 0, instances: 0, dead: false, logs: [], fields: [],
})
export type AssetQuery = { room:string } | { images:string[] } | { model:string }
export type AssetResult = { kind:'asset'; ticket:number; error?:string; model?:ArrayBuffer; room?:import('../gml/resources.ts').RoomPage; files?:import('../gml/resources.ts').SourceFiles }
export type WorkerReply = PreviewReply | { kind: 'contextLost' } | { kind: 'disposed' } | { kind: 'requestBase' } | { kind: 'initialized' }
  | { kind: 'requestCode'; id:number; retryModel?:boolean }
  | { kind:'requestAsset'; ticket:number; query:AssetQuery }
export type PreviewReply =
  | { id: number; kind: 'music'; clip: MusicClip }
  | { id: number; kind: 'frame'; state: GmlStatus; bitmap?: ImageBitmap; sounds: SoundEvent[]; saves?: SaveEntry[] }
  | { id: number; kind: 'progress'; frame: number; progress: number }
  | { id: number; kind: 'error'; problem: Diagnostic }
