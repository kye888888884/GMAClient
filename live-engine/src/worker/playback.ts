import { avoidance } from '../profiles/avoidance.ts'
import { projectOptions, type EngineOptions } from '../options.ts'
import { RestartRequired } from '../gml/liveRoom.ts'
import { Checkpoints } from './checkpoints.ts'
import { applyDelta } from './sourceDelta.ts'
import { GmlRuntime } from '../gml/runtime.ts'
import { ParseCache } from '../gml/vm.ts'
import { ALL, str } from '../gml/values.ts'
import type { GmlInput } from '../gml/runtime.ts'
import type { GmlAssets } from '../gml/resources.ts'
import type { PreviewRenderer } from '../render/renderer.ts'
import type { GmlStatus, PreviewCode, PreviewRequest } from './messages.ts'

const internal = new Set(['id', 'object_index', 'xprevious', 'yprevious', 'xstart', 'ystart', 'gravity_direction',
  'image_blend','image_xscale','image_yscale','image_speed','image_alpha','sprite_index','mask_index',
  'solid','persistent','visible','layer','depth','friction','alarm'])
const motion = new Set(['x','y','speed','direction','hspeed','vspeed','gravity','image_index','image_angle'])
const cleanInput: GmlInput = { invincible: true, infiniteJump: false, showHitbox: false }
interface EditBase {
  code: PreviewCode
  snapshot: Checkpoints
  inputs: GmlInput[]
  visibleFrom: number
}
export class Playback {
  saves?: import('../gml/virtualData.ts').SaveEntry[]
  rt!: GmlRuntime
  private assets: GmlAssets
  private config: Readonly<EngineOptions>
  private readonly autoSize?: Partial<EngineOptions>
  private renderer?: PreviewRenderer
  private code?: PreviewCode
  private revision?: number
  readonly checkpoints: Checkpoints
  readonly cache = new ParseCache()
  // The idle simulation never owns the displayed world or a render target.
  private warmer?: GmlRuntime
  private warmInputIndex = -1
  private warmRenderer?: PreviewRenderer
  private warmed = false
  private grace = 0
  private clean = true
  private failed = false
  private replaying = false
  private watch?: string
  private input: GmlInput = {}
  private stop = false
  private target = 0
  // Input before the current room may be required to reach it (e.g. a menu).
  // Reuse those frames on a seek, then simulate the room with clean input.
  private history: { frame: number; input: GmlInput; key: string }[] = []
  private inputIndex = -1
  private replayUntil = 0
  // Unlike the clean seek cache this includes the actual player's inputs.
  private editBase?: EditBase
  // A paused edit takes effect at its displayed tick. Seeking (including
  // warmup) must run the same handlers and input prefix as the original pass.
  private edits: {frame:number; code:PreviewCode}[] = []
  private editAnchor?: Checkpoints
  private get editedThrough() { return this.edits.at(-1)?.frame ?? 0 }
  private codeAt(frame:number) {
    if (!this.edits.length) return this.code!
    let lo=0, hi=this.edits.length
    while (hi-lo>1) {
      const mid=(lo+hi)>>>1
      if (this.edits[mid].frame<=frame) lo=mid
      else hi=mid
    }
    return this.edits[lo].code
  }
  private selectEvents(rt:GmlRuntime) {
    const code=this.codeAt(rt.frame+1)
    if (rt.project!==code.project && !rt.patchEvents(code.project))
      throw new Error('수정한 프레임의 코드를 복원할 수 없습니다.')
    return code
  }
  private recordInput(frame: number, input: GmlInput) {
    // Keep only changes, and discard the branch replaced by a scrub.
    while (this.history.length && this.history.at(-1)!.frame >= frame) this.history.pop()
    const last = this.history.at(-1)
    if (last?.input === input) return
    const key = JSON.stringify(input)
    if (last?.key !== key) this.history.push({ frame,input,key })
  }
  get sounds() { return this.rt.sounds }

  // Streamed transitions finish asynchronously, after advance() has returned.
  // Capture the actual menu choices, RNG and persistent objects at Room Start.
  roomReady() {
    const rt = this.rt
    if (!this.config.studio || rt.pendingRoom || rt.roomFrame !== 0 ||
        rt.frame < this.replayUntil) return
    this.clean = true
    // Rewinding to the first frame re-enters the same room. Its later
    // checkpoints are still valid for this revision and input prefix.
    if (rt.frame===this.replayUntil) {
      if (this.checkpoints.isEntry(rt)) return
      // A cold seek can replay the menu before the idle worker has cached
      // this entry. It is still the same room and its edits are still valid.
      if (this.editedThrough>rt.frame) {
        this.checkpoints.store(rt,this.renderer)
        return
      }
    }
    this.invalidateTimeline()
    if (this.timelineDuration() !== undefined) this.checkpoints.store(rt,this.renderer)
  }
  private timelineDuration() {
    const tracks = this.code?.studioTimelines
    return tracks ? tracks.find(t=>t.room===this.rt.room.name)?.durationSec : this.code?.project.durationSec
  }
  private stride(length:number) {
    return this.config.studio ? Math.max(Math.round(this.config.fps/4),Math.ceil(length/480))
      : Math.max(Math.round(this.config.fps),Math.ceil(length/96))
  }
  /** Simulate a separate world, using only room pages already loaded by the host. */
  warmSlice(deadline: number): boolean {
    const {code,config,renderer,rt} = this
    if (!code || this.warmed || this.failed || !this.done || config.mode !== 'preview' ||
        (!config.studio && (!rt.bundledTemplate || rt.room.name !== code.project.room)) ||
        rt.state.ended || rt.pendingRoom || rt.physics.active ||
        (!rt.draw.snapshotSafe && !renderer?.forkForSeek)) return false
    let duration = this.timelineDuration()
    if (duration === undefined) return false
    for (const clip of rt.state.music) {
      if (!clip.loop && clip.pitch>0) duration = Math.max(duration,
        Math.min(clip.end ?? Infinity,clip.start+(clip.length-clip.offset)/clip.pitch))
    }
    const entry = rt.state.roomStartFrame
    const length = Math.ceil(duration*config.fps)
    const end = entry+length
    const stride = this.stride(length)
    const horizon = config.studio ? Math.max(6000,config.fps*120) : 6000
    const limit = Math.min(end,Math.max(entry+horizon,this.target+3000))
    const noSurface = () => { throw new Error('requires a render target') }
    try {
      if (!this.warmer && !this.rt.draw.snapshotSafe) {
        const pixels = [...this.rt.draw.state.surfaces.values()].reduce((n,s)=>n+s.w*s.h,0)
        if (pixels > 2 * 1024 * 1024) return false
        this.warmRenderer = renderer!.forkForSeek!()
      }
      const probe = this.warmer ??= new GmlRuntime(this.assets,this.codeAt(0).project,{
        ...code, cache:this.cache, engine:config, particleStartFrame:Infinity,
        calendarStart:rt.calendarMs-rt.elapsedMs,
        restore:config.studio && this.checkpoints.lastFrame>=entry ? next=>{
          if (this.checkpoints.restoreBefore(next,this.checkpoints.lastFrame+1,-1,this.warmRenderer)!==true)
            throw new Error('cannot restore preview checkpoint')
        } : undefined,
        renderer:this.warmRenderer ?? (renderer && {
          supportsShaders:renderer.supportsShaders,
          measure:(s,n) => renderer.measure(s,n),
          text:(s,n) => ({texture:null,width:renderer.measure(s,n),height:n}),
          prepare(){}, clear(){}, triangles(){}, flush(){},
          surface:noSurface, release:noSurface, copy:noSurface,
        }),
      })
      // Foreground scrubs fill the intervening range while this task waits.
      if (config.studio && !probe.pendingRoom && this.checkpoints.lastFrame>probe.frame+stride*2)
        this.checkpoints.restoreBefore(probe,this.checkpoints.lastFrame+1,probe.frame,this.warmRenderer)
      if (probe.frame < this.editedThrough || probe.frame < entry)
        this.warmInputIndex = this.history.findLastIndex(change=>change.frame<=probe.frame)
      while (probe.frame < limit && !probe.state.ended && !probe.physics.active) {
        if (performance.now() >= deadline) return true
        // An edit invalidates even the entry snapshot. Rebuild its prefix
        // from recorded inputs, never guessing at a subsequent transition.
        if (probe.pendingRoom) {
          if (probe.frame>entry) break
          const room = this.assets.rooms.find(r=>r.name===probe.pendingRoom)
          if (!room || room.deferred) break
          probe.resumeRoom(room)
          continue
        }
        if (this.edits.length) this.selectEvents(probe)
        let input = cleanInput
        if (probe.frame < Math.max(entry,this.editedThrough)) {
          if (this.history[this.warmInputIndex+1]?.frame === probe.frame+1) this.warmInputIndex++
          input = this.history[this.warmInputIndex]?.input ?? cleanInput
        }
        if (probe.frame < entry) {
          probe.tick(input,false)
          continue
        }
        if (probe.state.roomStartFrame!==entry || probe.room.name!==rt.room.name) break
        if (probe.frame===entry && config.studio) this.checkpoints.store(probe,this.warmRenderer)
        probe.tick(input,false)
        if (!probe.pendingRoom && probe.state.roomStartFrame===entry && (probe.roomFrame+1)%stride === 0)
          this.checkpoints.store(probe,this.warmRenderer)
      }
      if (probe.frame>=limit && probe.frame<end && !probe.pendingRoom && !probe.state.ended) return false
    } catch {
      // A speculative branch may encounter user code that needs real input.
      // Only an explicitly requested frame may report an execution diagnostic.
    }
    this.dropWarmer()
    this.warmed = true
    return false
  }
  private dropWarmer() {
    this.warmer = undefined
    this.warmInputIndex = -1
    this.warmRenderer?.dispose()
    this.warmRenderer = undefined
  }
  dispose() {
    this.invalidateTimeline()
  }
  private invalidateTimeline() {
    this.edits.length = 0
    this.editAnchor = undefined
    this.clearCache()
  }
  private clearCache(from?:number) {
    this.editBase = undefined
    if (from===undefined) this.checkpoints.clear()
    else this.checkpoints.discardFrom(from)
    this.dropWarmer()
    this.warmed = false
  }

  // While paused at the start, look for music triggered by a later Step,
  // Alarm or room transition. The preview, its RNG and checkpoints stay intact.
  async firstMusic(current: () => boolean) {
    const code = this.code
    if (!code || this.assets.streamed || this.rt.frame || this.rt.state.music.length || !this.assets.musicFiles?.some(Boolean)) return
    const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve,ms))
    await wait(250)
    if (!current()) return
    const probe = new GmlRuntime(this.assets,code.project,{ ...code,cache:this.cache,engine:this.config })
    const until = performance.now() + 1500
    const last = code.project.durationSec * this.config.fps
    while (current() && !probe.state.ended && probe.frame < last && performance.now() < until) {
      const deadline = performance.now() + 8
      do {
        probe.tick(cleanInput,false)
        if (probe.state.roomStartFrame) return
        if (probe.state.music.length) return probe.state.music[0]
      } while (probe.frame < last && !probe.state.ended && performance.now() < deadline)
      await wait(5)
    }
  }

  constructor(assets: GmlAssets, renderer?: PreviewRenderer, options?: Partial<EngineOptions>) {
    this.config = projectOptions(assets,options)
    this.checkpoints = new Checkpoints(!!this.config.studio)
    if (assets.native && (options?.width === undefined || options.height === undefined)) {
      this.autoSize = {...options,studio:this.config.studio}
    }
    this.assets = assets
    this.renderer = renderer
  }
  get done() { return this.stop || this.rt.state.ended || this.rt.frame >= this.target }
  expandDelta(req:PreviewRequest) {
    if (!req.delta) return true
    if (!this.code || this.failed || this.revision === undefined || req.revision !== this.revision+1) return false
    req.load = applyDelta(this.code,req.delta)
    return true
  }
  get progress() { return this.target > 0 ? Math.min(1, this.rt.frame / this.target) : 1 }
  private boot(code: PreviewCode) {
    this.editBase = undefined
    const { project, seed, bpm, offset } = code
    if (this.autoSize) this.config = projectOptions(this.assets,this.autoSize,project.room)
    const next = new GmlRuntime(this.assets, project, { engine:this.config, seed, bpm, offset, musicDuration: code.musicDuration,
      roomTempos: code.roomTempos, cache: this.cache, renderer: this.renderer, particleStartFrame:this.target, saves:this.saves })
    this.rt = next
    this.clean = true
    this.grace = 0
    this.failed = false
  }
  // Keep one short rolling interval rather than copying the world on every
  // playing tick. After a scrub only the final tick needs to be reproducible.
  private recordEditInput(input:GmlInput, replay:boolean, present:boolean, code:PreviewCode) {
    const {rt} = this
    if (!code || !this.config.studio || (replay && !present)) return
    if (rt.physics.active || !rt.draw.snapshotSafe || rt.pendingRoom) {
      this.editBase = undefined
      return
    }
    const prev = this.editBase
    if (!prev || replay || prev.code!==code || prev.inputs.length>=Math.ceil(this.config.fps/4)) {
      const snapshot = new Checkpoints(true)
      snapshot.store(rt)
      this.editBase = {code,snapshot,inputs:[input],visibleFrom:rt.particles.visibleFrom}
    } else prev.inputs.push(input)
  }
  // Recreate N-1 with the old handlers, then run N once with the new ones.
  // Never use the result of an earlier edit as the input to the next edit.
  // This keeps alarms, RNG, contacts and even side effects in Draw reversible.
  private editPausedFrame(code:PreviewCode) {
    const {editBase:base,rt,config,renderer} = this
    if (!base || !base.snapshot.count || !config.studio || this.target!==rt.frame ||
        rt.pendingRoom || !rt.roomFrame || rt.physics.active || !rt.draw.snapshotSafe ||
        base.snapshot.lastFrame+base.inputs.length!==rt.frame) return false
    const next = new GmlRuntime(this.assets,base.code.project,{
      ...base.code,engine:config,cache:this.cache,renderer,particleStartFrame:base.visibleFrom,
      calendarStart:rt.calendarMs-rt.elapsedMs,
      restore:vm=>{
        if (base.snapshot.restoreBefore(vm,rt.frame,-1,renderer)!==true)
          throw new Error('일시정지 프레임 복원에 실패했습니다.')
      },
    })
    for (const input of base.inputs.slice(0,-1)) {
      next.tick(input,false)
      if (next.pendingRoom || next.state.ended || next.state.roomStartFrame!==rt.state.roomStartFrame) return false
    }
    if (next.frame!==rt.frame-1 || !next.patchEvents(code.project)) return false
    next.tick(base.inputs.at(-1)!,true)
    this.rt = next
    // Commit only after the edited tick succeeds. Re-editing an earlier
    // frame replaces the future branch, including repeated edits at N.
    if (!this.edits.length) this.edits.push({frame:0,code:base.code})
    while (this.editedThrough>=rt.frame) this.edits.pop()
    this.edits.push({frame:rt.frame,code})
    // Earlier clean frames still use the same program. Keep them for an
    // immediate rewind and to start idle simulation close to the edit.
    this.clearCache(this.clean ? rt.frame : undefined)
    this.editAnchor = base.snapshot
    this.editBase = base
    this.clean = true
    return true
  }
  start(req: PreviewRequest,roomSources:{path:string;text:string}[] = []) {
    this.watch = req.watch
    this.stop = false
    this.target = Math.max(0, Math.min(18_000_000, Math.floor(req.frame)))
    // Live wall-clock samples may lag the frame that just finished. Only
    // an explicit seek or reload may rewind an interactive game.
    if (!req.seek && !req.load && this.assets.streamed && this.config.mode==='run' && this.rt)
      this.target=Math.max(this.target,this.rt.frame)
    // A live edit is a frame boundary, never a seek or a replay of held input.
    if (req.liveEdit && this.rt) this.target=this.rt.frame+(req.liveEdit.paused ? 0 : 1)
    // A single step is continuous playback. A scrub starts a fresh visual
    // interval even when the worker restores a checkpoint from an earlier seek.
    const step = req.seek && !req.load && !this.replaying && this.rt && this.target === this.rt.frame + 1
    if (req.seek) this.editBase = undefined
    const previousStart = this.rt?.particles.visibleFrom ?? 0
    this.input = req.input
    let reset = false
    if (!this.replaying) this.replayUntil = this.rt?.state.roomStartFrame ?? 0
    // A scrub may supersede the first request before the worker replies.
    // The bridge resends code for cold workers. A live worker can already
    // have simulated many frames of that revision, so keep its checkpoints.
    const alreadyLoaded = req.seek && req.revision !== undefined && req.revision === this.revision &&
      this.code && !this.failed
    if (req.load && !alreadyLoaded) {
      const code = req.load
      if (code.project.room !== this.code?.project.room || this.target === 0) {
        this.history.length = 0
        this.replayUntil = 0
      }
      const compatible = (req.hot || req.pausedEdit) && !this.failed && this.code?.seed === code.seed && this.code.bpm === code.bpm && this.code.offset === code.offset &&
        this.code.musicDuration === code.musicDuration && JSON.stringify(this.code.roomTempos) === JSON.stringify(code.roomTempos) &&
        this.rt && !this.replaying && this.target >= this.rt.frame
      if (compatible && req.pausedEdit && !req.seek && this.editPausedFrame(code)) {
        this.code = code
        this.revision = req.revision
        return
      }
      const hot = compatible && req.hot && this.rt.patchEvents(code.project,roomSources,!!req.liveEdit)
      if (!hot && req.liveEdit) throw new RestartRequired('초기화 코드 또는 리소스 구조 변경')
      this.invalidateTimeline()
      if (!hot) {
        // Some apparently safe text edits actually change globals, static
        // variables or constructors. Only the VM can make the final decision.
        if (this.assets.streamed && this.config.mode === 'run' && this.target > this.config.fps * 15) {
          this.target = this.replayUntil = 0
          this.history.length = 0
        }
        this.boot(code)
        reset = true
      }
      else this.clean = false
      this.code = code
      this.revision = req.revision
      if (reset && req.replayInputs && this.assets.streamed) {
        this.history=req.replayInputs.map(item=>({...item,key:JSON.stringify(item.input)}))
        this.replayUntil=this.target
      }
    }
    if (!this.code || !this.rt || this.failed) throw new Error('GML 미리보기를 다시 불러오세요.')
    this.replaying = !!req.seek || reset || this.target < this.rt.frame
    const start = this.replaying && !step ? this.target : previousStart
    if (this.replaying && !reset && !step) {
      // A checkpoint can skip over old gameplay inputs. A later edit must
      // freeze the scrubbed branch, not resurrect those discarded inputs.
      if (this.config.studio) this.recordInput(Math.max(this.replayUntil,this.editedThrough)+1,cleanInput)
      const canAdvance = this.clean && this.target > this.rt.frame
      const after = canAdvance ? this.rt.frame : -1
      const anchor = this.editAnchor
      const useAnchor = anchor && anchor.lastFrame < this.target && anchor.lastFrame > after
      let restored = this.checkpoints.restoreBefore(this.rt,this.target,useAnchor ? anchor.lastFrame : after,this.renderer)
      if (!restored && useAnchor) restored = anchor.restoreBefore(this.rt,this.target,after,this.renderer)
      if (restored === 'restart' || (!restored && !canAdvance)) this.boot(this.codeAt(0))
      this.clean = true
      this.grace = 0
    }
    this.rt.particles.visibleFrom = start
    this.grace = Math.max(req.grace, this.grace)
    if (this.replaying) this.inputIndex = this.history.findLastIndex(change => change.frame <= this.rt.frame)
    if (this.done) this.replaying = false
    if (this.config.mode === 'preview' && this.rt.frame === 0 && this.clean && !this.rt.pendingRoom &&
        !this.replayUntil && this.timelineDuration() !== undefined)
      this.checkpoints.store(this.rt,this.renderer)
  }
  advance(req: PreviewRequest) {
    const rt = this.rt
    const replay = this.replaying
    const code = this.edits.length ? this.selectEvents(rt) : this.code!
    const recordedUntil = Math.max(this.replayUntil,this.editedThrough)
    let input: GmlInput
    if (replay) {
      if (this.history[this.inputIndex + 1]?.frame === rt.frame + 1) this.inputIndex++
      input = rt.frame < recordedUntil ? this.history[this.inputIndex]?.input ?? cleanInput : cleanInput
    }
    else {
      input = this.grace > 0 ? { ...this.input, invincible: true } : this.input
      if (this.grace > 0) this.grace--
      if (input.pressed?.length || input.released?.length || input.mousePressed || input.mouseReleased || input.wheel || input.teleport || input.revive || input.roomGoto) {
        this.input = { ...input, invincible: this.input.invincible, pressed: [], released: [],
          mousePressed: 0, mouseReleased: 0, wheel:0, teleport: false, revive: false, roomGoto: undefined }
      }
      if ((!this.assets.native && !input.invincible) || input.keys?.length || input.pressed?.length || input.released?.length ||
          input.mouse || input.wheel || input.infiniteJump || input.showHitbox || input.teleport || input.revive || input.roomGoto) this.clean = false
    }
    // Streamed run mode gets a bounded replay from the host on reload.
    // Do not retain a second, unbounded log of pointer changes here.
    if (this.assets.native && (this.config.studio || !this.assets.streamed || rt.project.roomCodes) && rt.frame >= recordedUntil) this.recordInput(rt.frame + 1,input)
    const entry = rt.state.roomStartFrame
    const before = rt.global.deaths
    // There is just one transferable bitmap per request. When the audio
    // clock advances by multiple ticks, run every Draw event and update
    // off-screen surfaces but composite only the last or terminal screen.
    const present = rt.frame + 1 === this.target
    this.recordEditInput(input,replay,present,code)
    try {
      rt.tick(input, present)
    } catch (error) {
      this.failed = true
      throw error
    }
    if (entry !== rt.state.roomStartFrame && !rt.pendingRoom) {
      if (this.config.studio) this.roomReady()
      else if (!replay) {
        this.invalidateTimeline()
        this.clean = true
      }
    }
    if (!replay) {
      if (rt.bundledTemplate && req.stopOnDeath && rt.global.deaths !== before && !rt.player) this.stop = true
    }
    // A landmark is the tick before presentation, so Draw runs exactly once.
    if (this.config.mode === 'preview' && this.clean && !rt.pendingRoom && rt.frame>=this.replayUntil) {
      const duration = this.timelineDuration()
      const stride = this.config.studio ? this.stride((duration ?? 0)*this.config.fps)
        : Math.round(this.config.fps) * (replay ? 1 : 2)
      const exact = replay && rt.frame+1 === this.target
      // Avoid cloning every discarded intermediate frame again on each seek.
      const covered = this.config.studio && rt.frame<=this.checkpoints.lastFrame
      if (duration !== undefined && (!covered && (rt.roomFrame+1)%stride === 0 || exact)) {
        this.checkpoints.store(rt,this.renderer,exact)
      }
    }
    if (this.done) this.replaying = false
  }
  status(): GmlStatus {
    const rt = this.rt
    const subject = this.watch || (rt.bundledTemplate ? avoidance.watch : 'global')
    const self = subject === 'global' ? rt.vm.state.global : rt.of(subject)[0]
    const fields: [string, string][] = []
    if (self) {
      const keys = Object.keys(self.fields)
      keys.sort((a,b) => Number(motion.has(a)) - Number(motion.has(b)))
      for (const key of keys) {
        if (internal.has(key)) continue
        fields.push([key.slice(0,96), str(self.fields[key]).slice(0,128)])
        if (fields.length >= 64) break
      }
    }
    const player = rt.player?.fields
    return {
      roomStartFrame: rt.state.roomStartFrame,
      gameSpeed: rt.state.gameSpeed,
      output: this.config.roomViewport ? { width:rt.state.outputWidth, height:rt.state.outputHeight } : undefined,
      music: rt.state.music.length ? rt.state.music : undefined,
      phase: 'ready', backend: this.renderer?.backend, frame: rt.frame, room: rt.room.name,
      count: rt.hazards, instances: rt.targets(ALL).length, particles: rt.particles.rendered,
      player: player && { x: player.x, y: player.y }, ended: rt.state.ended,
      dead: rt.dead, subject,
      fields, logs: rt.state.logs.slice(-30),
    }
  }
}
