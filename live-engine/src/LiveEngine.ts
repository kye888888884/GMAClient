import { engineOptions, type EngineOptions } from './options.ts'
import type { AssetProvider, ProjectChange } from './provider.ts'
import { GmlBridge } from './worker/bridge.ts'
import type { GmlStatus, PreviewCode } from './worker/messages.ts'
import type { SoundEvent } from './gml/audio.ts'

export interface EngineLoopRange {
  startSec: number
  endSec: number
}
export type EngineFrameListener = (timeSec: number, activeBulletCount: number) => void

export class LiveEngine {
  private readonly gml: GmlBridge
  onGmlStatus: (state: GmlStatus) => void = () => {}
  /** Invalidate host-side audio/asset caches only after a successful swap. */
  onResourcesReloaded: () => void = () => {}
  onGmlSounds: (sounds: SoundEvent[]) => void = () => {}
  private frame = 0
  private readonly firstFrame: number
  private lastClock = 0
  private rafId: number | null = null
  private lastReport = 0
  private running = false
  private deadReported = false
  private loopRange: EngineLoopRange | null = null
  private readonly frameListeners = new Set<EngineFrameListener>()
  invincible = false
  infiniteJump = false
  pauseOnDeath = true
  showHitboxes = false
  onFrame: (frame: number, markerIndex: number, bulletCount: number, dead: boolean) => void = () => {}
  onSnapshotProgress: (progress: number) => void = () => {}

  subscribeFrame(fn: EngineFrameListener) {
    this.frameListeners.add(fn)
    return () => this.frameListeners.delete(fn)
  }

  private notifyFrameListeners() {
    const timeSec = this.getCurrentTimeSec()
    const activeBulletCount = this.getActiveBulletCount()
    for (const listener of this.frameListeners) listener(timeSec, activeBulletCount)
  }

  readonly config: Readonly<EngineOptions>
  private readonly clock: () => number

  constructor(canvas: HTMLCanvasElement, provider: AssetProvider, code: PreviewCode, clock: () => number, options?: Partial<EngineOptions>) {
    this.config = engineOptions({ width:canvas.width, height:canvas.height, ...options })
    // Live games have no frame-zero Draw. Request the first real frame
    // before announcing readiness, including when opening a paused panel.
    this.firstFrame = provider.readRoom && this.config.mode === 'run' && !this.config.studio ? 1 : 0
    if (canvas.width !== this.config.width) canvas.width = this.config.width
    if (canvas.height !== this.config.height) canvas.height = this.config.height
    this.clock = clock
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('캔버스를 초기화할 수 없습니다.')
    const bridge = this.gml = new GmlBridge(ctx,provider,this.config)
    bridge.onResourcesReloaded = () => {
      this.onGmlSounds([])
      this.onResourcesReloaded()
    }
    bridge.onState = state => {
      this.onGmlStatus(state)
      this.onSnapshotProgress(state.progress ?? (state.phase === 'ready' ? 1 : 0))
    }
    bridge.onPresented = (status, sounds) => {
      if (!this.running) this.onGmlStatus(status)
      if (!status.dead) this.deadReported = false
      if (this.running) this.onGmlSounds(sounds)
      if (!this.running || status.dead || status.ended) {
        if (status.dead && this.pauseOnDeath || status.ended) this.frame = status.frame
        this.report()
        this.notifyFrameListeners()
      }
    }
    this.loop = this.loop.bind(this)
    this.setCode(code,true)
  }

  setCode(code: PreviewCode, reset = false) {
    if (reset) {
      this.frame = this.firstFrame
      this.lastClock = this.clock()
      this.deadReported = false
      this.gml.clearKeys()
    }
    if (reset || !this.running) this.onGmlSounds([])
    this.gml.setCode(code, this.frame, this.running && !reset)
    this.notifyFrameListeners()
  }
  reload(change?: ProjectChange) { this.gml.reload(change) }
  tryLiveEdit(code: PreviewCode, edit: import('./worker/messages.ts').LiveEdit) {
    return this.gml.tryLiveEdit(code,edit)
  }
  /** For running streamed games with unchanged dimensions and collision masks. */
  tryRefreshImages(paths:string[],code?:PreviewCode) { return this.gml.tryRefreshImages(paths,code) }
  getGmlStatus() { return this.gml.state }
  goToRoom(name: string) { this.gml.goToRoom(name) }
  inspectGml(name: string) { this.gml.inspect(name) }
  setGmlMouse(x: number, y: number, buttons: number) { this.gml.setMouse(x, y, buttons) }
  setGmlWheel(delta:number) { this.gml.setWheel(delta) }
  setKey(code: string, down: boolean) { this.gml.setKey(code, down) }
  clearKeys() { this.gml.clearKeys() }
  setRunning(running: boolean) {
    if (!running && this.rafId !== null) {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    this.running = running
    this.gml.setRunning(running)
    this.lastClock = this.clock()
    if (running) {
      this.startLoop()
    } else {
      this.onGmlStatus(this.gml.state)
      this.report()
      this.notifyFrameListeners()
    }
  }
  setLoopRange(range: EngineLoopRange | null) {
    this.loopRange = range && range.endSec > range.startSec ? range : null
  }
  getRoomStartSec() { return (this.gml.state.roomStartFrame ?? 0) / this.config.fps }
  getCurrentTimeSec() { return this.getCurrentFrame() / this.config.fps }
  getCurrentFrame() { return Math.max(0,this.frame - (this.gml.state.roomStartFrame ?? 0)) }
  movePlayerTo(x: number, y: number) { this.gml.setMouse(x, y, 0, true) }
  getActiveBulletCount() { return this.gml.state.count }
  revivePlayerInPlace(graceTicks = this.config.fps) { this.gml.revivePlayer(graceTicks) }
  getSnapshotProgress() { return this.gml.state.progress ?? Number(this.gml.state.phase === 'ready') }
  seek(time: number) {
    if (!Number.isFinite(time)) return
    const target = Math.max(0, Math.round(time * this.config.fps))
    this.frame = target
    this.onGmlSounds([])
    this.gml.seek(target)
    this.deadReported = false
    this.lastClock = this.clock()
    this.report()
    this.notifyFrameListeners()
  }
  protected get markerIndex() { return -1 }
  grantPlayerGrace(graceTicks = this.config.fps/2) { if (Number.isFinite(graceTicks)) this.gml.protect(Math.round(graceTicks)) }

  private startLoop() {
    if (this.rafId !== null) return
    this.scheduleNextFrame()
  }

  private scheduleNextFrame() {
    this.rafId = requestAnimationFrame(this.loop)
  }

  private loop(now: number) {
    this.rafId = null
    const clock = this.clock()
    if (this.loopRange && clock < this.lastClock) this.seek(clock)
    this.lastClock = clock
    this.frame = Math.max(0, Math.floor(clock * this.config.fps + 1e-6))
    this.gml.advance(this.frame, {
      invincible: this.invincible, infiniteJump: this.infiniteJump, showHitbox: this.showHitboxes,
    }, this.pauseOnDeath)
    this.notifyFrameListeners()
    if (now - this.lastReport > 50) { this.lastReport = now; this.report() }
    if (this.running && this.rafId === null) this.scheduleNextFrame()
  }

  protected report() {
    const newlyDead = this.gml.state.phase === 'ready' && this.gml.state.dead && !this.deadReported
    if (newlyDead) this.deadReported = true
    this.onFrame(this.getCurrentFrame(), this.markerIndex, this.getActiveBulletCount(), newlyDead)
  }

  dispose() {
    this.gml.dispose()
    if (this.rafId !== null) cancelAnimationFrame(this.rafId)
    this.rafId = null
    this.running = false
    this.frameListeners.clear()
  }
}
