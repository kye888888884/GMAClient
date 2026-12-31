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
export class Playback {
  rt!: GmlRuntime
  private assets: GmlAssets
  private config: Readonly<EngineOptions>
  private readonly autoSize?: Partial<EngineOptions>
  private renderer?: PreviewRenderer
  private code?: PreviewCode
  private revision?: number
  readonly checkpoints = new Checkpoints()
  readonly cache = new ParseCache()
  // The idle simulation never owns the displayed world or a render target.
  private warmer?: GmlRuntime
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
  private recordInput(frame: number, input: GmlInput) {
    // Keep only changes, and discard the branch replaced by a scrub.
    while (this.history.length && this.history.at(-1)!.frame >= frame) this.history.pop()
    const last = this.history.at(-1)
    if (last?.input === input) return
    const key = JSON.stringify(input)
    if (last?.key !== key) this.history.push({ frame,input,key })
  }
  get sounds() { return this.rt.sounds }

  /** Prepare sparse, bounded checkpoints only while the Studio worker is idle.
   * A clean scrub ignores player input. Do not speculate past native room
   * transitions or about the pixels of a persistent surface. */
  warmSlice(deadline: number): boolean {
    const {code,config,renderer} = this
    if (!code || this.warmed || this.failed || !this.done || config.mode !== 'preview' ||
        (!config.studio && !this.rt.bundledTemplate) || this.rt.state.roomStartFrame || this.rt.state.ended ||
        this.rt.pendingRoom || this.rt.room.name !== code.project.room ||
        (!this.rt.draw.snapshotSafe && !renderer?.forkForSeek)) return false
    const end = Math.ceil(code.project.durationSec*config.fps)
    // Cover ordinary songs at one-second intervals. Keep very long previews
    // bounded and leave room for exact marker/drag destinations in the LRU.
    const stride = Math.max(Math.round(config.fps),Math.ceil(end/96))
    const limit = Math.min(end,Math.max(6000,this.target+3000))
    const noSurface = () => { throw new Error('requires a render target') }
    try {
      if (!this.warmer && !this.rt.draw.snapshotSafe) {
        const pixels = [...this.rt.draw.state.surfaces.values()].reduce((n,s)=>n+s.w*s.h,0)
        if (pixels > 2 * 1024 * 1024) return false
        this.warmRenderer = renderer!.forkForSeek!()
      }
      const probe = this.warmer ??= new GmlRuntime(this.assets,code.project,{
        ...code, cache:this.cache, engine:config, particleStartFrame:Infinity,
        renderer:this.warmRenderer ?? (renderer && {
          supportsShaders:renderer.supportsShaders,
          measure:(s,n) => renderer.measure(s,n),
          text:(s,n) => ({texture:null,width:renderer.measure(s,n),height:n}),
          prepare(){}, clear(){}, triangles(){}, flush(){},
          surface:noSurface, release:noSurface, copy:noSurface,
        }),
      })
      while (probe.frame < limit && !probe.state.ended && !probe.state.roomStartFrame && !probe.pendingRoom) {
        if (performance.now() >= deadline) return true
        probe.tick(cleanInput,false)
        if (!probe.pendingRoom && !probe.state.roomStartFrame && (probe.frame+1)%stride === 0) this.checkpoints.store(probe,this.warmRenderer)
      }
      if (probe.frame < end && !probe.pendingRoom && !probe.state.ended && !probe.state.roomStartFrame) return false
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
    this.warmRenderer?.dispose()
    this.warmRenderer = undefined
  }
  dispose() {
    this.invalidateTimeline()
  }
  private invalidateTimeline() {
    this.checkpoints.clear()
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
    const { project, seed, bpm, offset } = code
    if (this.autoSize) this.config = projectOptions(this.assets,this.autoSize,project.room)
    const next = new GmlRuntime(this.assets, project, { engine:this.config, seed, bpm, offset, musicDuration: code.musicDuration,
      roomTempos: code.roomTempos, cache: this.cache, renderer: this.renderer, particleStartFrame:this.target })
    this.rt = next
    this.clean = true
    this.grace = 0
    this.failed = false
  }
  start(req: PreviewRequest,roomSources:{path:string;text:string}[] = []) {
    this.watch = req.watch
    this.stop = false
    this.target = Math.max(0, Math.min(18_000_000, Math.floor(req.frame)))
    // A live edit is a frame boundary, never a seek or a replay of held input.
    if (req.liveEdit && this.rt) this.target=this.rt.frame+(req.liveEdit.paused ? 0 : 1)
    // A single step is continuous playback. A scrub starts a fresh visual
    // interval even when the worker restores a checkpoint from an earlier seek.
    const step = req.seek && !req.load && !this.replaying && this.rt && this.target === this.rt.frame + 1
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
      const hot = req.hot && !this.failed && this.code?.seed === code.seed && this.code.bpm === code.bpm && this.code.offset === code.offset &&
        this.code.musicDuration === code.musicDuration && JSON.stringify(this.code.roomTempos) === JSON.stringify(code.roomTempos) &&
        this.rt && !this.replaying && this.target >= this.rt.frame && this.rt.patchEvents(code.project,roomSources,!!req.liveEdit)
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
      const canAdvance = this.clean && this.target > this.rt.frame
      const restored = this.checkpoints.restoreBefore(this.rt,this.target,canAdvance ? this.rt.frame : -1,this.renderer)
      if (restored === 'restart' || (!restored && !canAdvance)) this.boot(this.code)
      this.clean = true
      this.grace = 0
    }
    this.rt.particles.visibleFrom = start
    this.grace = Math.max(req.grace, this.grace)
    if (this.replaying) this.inputIndex = this.history.findLastIndex(change => change.frame <= this.rt.frame)
    if (this.done) this.replaying = false
    if (this.config.mode === 'preview' && this.rt.frame === 0 && this.clean && !this.rt.pendingRoom)
      this.checkpoints.store(this.rt,this.renderer)
  }
  advance(req: PreviewRequest) {
    const rt = this.rt
    const replay = this.replaying
    let input: GmlInput
    if (replay) {
      if (this.history[this.inputIndex + 1]?.frame === rt.frame + 1) this.inputIndex++
      input = rt.frame < this.replayUntil ? this.history[this.inputIndex]?.input ?? cleanInput : cleanInput
    }
    else {
      input = this.grace > 0 ? { ...this.input, invincible: true } : this.input
      if (this.grace > 0) this.grace--
      if (input.pressed?.length || input.released?.length || input.mousePressed || input.mouseReleased || input.teleport || input.revive) {
        this.input = { ...input, invincible: this.input.invincible, pressed: [], released: [],
          mousePressed: 0, mouseReleased: 0, teleport: false, revive: false }
      }
      if ((!this.assets.native && !input.invincible) || input.keys?.length || input.pressed?.length || input.released?.length ||
          input.mouse || input.infiniteJump || input.showHitbox || input.teleport || input.revive) this.clean = false
    }
    // Streamed run mode gets a bounded replay from the host on reload.
    // Do not retain a second, unbounded log of pointer changes here.
    if (this.assets.native && (!this.assets.streamed || rt.project.roomCodes) && rt.frame >= this.replayUntil) this.recordInput(rt.frame + 1,input)
    const entry = rt.state.roomStartFrame
    const before = rt.global.deaths
    // There is just one transferable bitmap per request. When the audio
    // clock advances by multiple ticks, run every Draw event and update
    // off-screen surfaces but composite only the last or terminal screen.
    const present = rt.frame + 1 === this.target
    try {
      rt.tick(input, present)
    } catch (error) {
      this.failed = true
      throw error
    }
    if (entry !== rt.state.roomStartFrame && !replay) {
      this.invalidateTimeline()
      this.clean = true
    }
    if (!replay) {
      if (rt.bundledTemplate && req.stopOnDeath && rt.global.deaths !== before && !rt.player) this.stop = true
    }
    // A landmark is the tick before presentation, so Draw runs exactly once.
    // Preserve the normal two-second cadence; build denser coverage during scrubs.
    if (this.config.mode === 'preview' && this.clean && !rt.pendingRoom) {
      const stride = Math.round(this.config.fps) * (replay ? 1 : 2)
      if ((rt.frame+1)%stride === 0 || (replay && rt.frame+1 === this.target)) {
        this.checkpoints.store(rt,this.renderer)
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
