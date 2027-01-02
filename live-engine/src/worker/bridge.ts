import { engineOptions, type EngineOptions } from '../options.ts'
import type { AssetProvider, ProjectChange, ReadBase } from '../provider.ts'
import type { GmlInput, SoundEvent } from '../gml/runtime.ts'
import type { GmlStatus, PreviewCode, PreviewReply, PreviewRequest, WorkerReply } from './messages.ts'
import { emptyStatus } from './messages.ts'
import { sourceDelta } from './sourceDelta.ts'
import type { Diagnostic } from '../gml/values.ts'
import type { AssetQuery, AssetResult, LiveEdit } from './messages.ts'

const keyCodes: Record<string, number> = {
  Backspace:8, Tab:9, Enter:13, NumpadEnter:13, Space:32, Escape:27, Pause:19,
  ArrowUp:38, ArrowLeft:37, ArrowRight:39, ArrowDown:40, Home:36, End:35, Delete:46,
  Insert:45, PageUp:33, PageDown:34, PrintScreen:44,
  ShiftLeft:160, ShiftRight:161, ControlLeft:162, ControlRight:163, AltLeft:164, AltRight:165,
  NumpadMultiply:106, NumpadAdd:107, NumpadSubtract:109, NumpadDecimal:110, NumpadDivide:111,
  Comma:188, Period:190, Slash:191, Backquote:192, Minus:189, Equal:187, Semicolon:186, Quote:222,
  BracketLeft:219, Backslash:220, BracketRight:221,
}
export function codeToKeys(code: string): number[] {
  if (/^Key[A-Z]$/.test(code) || /^Digit\d$/.test(code)) return [code.charCodeAt(code.length - 1)]
  if (/^F(?:[1-9]|1[012])$/.test(code)) return [111 + Number(code.slice(1))]
  if (/^Numpad\d$/.test(code)) return [96 + Number(code.slice(-1))]
  const id = keyCodes[code]
  return !id ? [] : id >= 160 && id <= 165 ? [id, 16 + Math.floor((id-160)/2)] : [id]
}
export class GmlBridge {
  private ctx: CanvasRenderingContext2D
  private worker?: Worker
  private startup: 'script' | 'base' | 'running' = 'script'
  private startupRetried = false
  readonly config: Readonly<EngineOptions>
  private readonly readBase: ReadBase
  private readonly provider?: AssetProvider
  private readonly transfers = new Map<Worker,AbortController>()
  private unsubscribe?: () => void
  private download?: AbortController
  private disposed = false
  private lastContextLoss = -Infinity
  // A failed image decode can roll back the visible session. Keep the most
  // recent editor code separately for subsequent resources-only retries.
  private requestedCode?: PreviewCode
  private committed?: PreviewCode
  private running = false
  private sourceVersion?: number
  private retryAssets = false
  private pendingChange?: ProjectChange
  private changeTask?: ReturnType<typeof setTimeout>
  private fallback?: { worker: Worker; code: PreviewCode; state: GmlStatus }
  private timeout?: ReturnType<typeof setTimeout>
  private seq = 0
  private busy = false
  private request?: PreviewRequest
  private queued = false
  private pendingRoom?: string
  private code?: PreviewCode
  private revision = 0
  private target = 0
  private input: GmlInput = {}
  private stopOnDeath = true
  private replayInputs:{frame:number;input:GmlInput}[] = []
  private lastRecorded = ''
  private grace = 0
  private held = new Set<string>()
  private pressed = new Set<number>()
  private released = new Set<number>()
  private mouse?: GmlInput['mouse']
  private mousePressed = 0
  private wheel = 0
  private mouseReleased = 0
  private teleport = false
  private revive = false
  private watch?: string
  private lastStatusTime = 0
  state = emptyStatus()
  onResourcesReloaded: () => void = () => {}
  onState: (status: GmlStatus) => void = () => {}
  onPresented: (status: GmlStatus, sounds: SoundEvent[]) => void = () => {}

  constructor(ctx: CanvasRenderingContext2D, provider: AssetProvider | ReadBase, options?: Partial<EngineOptions>) {
    this.ctx = ctx
    this.config = engineOptions(options)
    this.readBase = typeof provider === 'function' ? provider : signal => provider.readBase(signal)
    if (typeof provider === 'object') {
      this.provider = provider
      this.unsubscribe = provider.subscribe?.(change => this.scheduleReload(change))
    }
  }
  setRunning(running: boolean) { this.running = running }
  private accept(change: ProjectChange): ProjectChange | undefined {
    const {version} = change
    if (this.disposed) return
    if (version === undefined) return change
    const previous = this.sourceVersion
    if (!Number.isSafeInteger(version) || (previous !== undefined && version <= previous)) return
    this.sourceVersion = version
    if (previous !== undefined && version !== previous+1) return { kind:'resources',code:change.code }
    return change
  }
  private scheduleReload(event: ProjectChange) {
    const change = this.accept(event)
    if (!change) return
    // A later code-only save must not discard a pending image/room invalidation.
    const code = change.code ?? this.pendingChange?.code
    this.pendingChange = change.kind === 'resources' || this.pendingChange?.kind === 'resources'
      ? {kind:'resources',code} : change
    this.changeTask ??= setTimeout(() => {
      this.changeTask = undefined
      const current = this.pendingChange
      this.pendingChange = undefined
      if (current) this.applyChange(current)
    }, 16)
  }
  private retire(worker: Worker, initialized: boolean) {
    this.cancelAssets(worker)
    if (!initialized) { worker.terminate(); return }
    // A blocked worker cannot complete the handshake. Bound its lifetime too.
    const timeout = setTimeout(() => worker.terminate(), 750)
    worker.onmessage = ({data}: MessageEvent<WorkerReply>) => {
      if (data.kind === 'frame') data.bitmap?.close()
      if (data.kind === 'disposed') {
        clearTimeout(timeout)
        worker.terminate()
      }
    }
    worker.postMessage({ kind:'dispose' })
  }
  /** Keep the last working session until the new asset graph presents a frame.
   * Project edits reuse the same VM and parse cache whenever possible. */
  reload(event: ProjectChange = { kind:'resources' }) {
    const change = this.accept(event)
    if (!change) return
    const pending = this.pendingChange
    this.pendingChange = undefined
    clearTimeout(this.changeTask)
    this.changeTask = undefined
    this.applyChange(pending && (pending.kind === 'resources' || change.kind === 'resources')
      ? {kind:'resources',code:change.code ?? pending.code} : change)
  }
  private applyChange(change: ProjectChange) {
    const code = change.code ?? this.requestedCode ?? this.code
    if (!code) return
    if (change.kind === 'code' && !this.retryAssets) {
      const pausedEdit = !!this.config.studio && !this.running && !!this.committed && !this.fallback &&
        this.startup==='running' && this.state.phase!=='seeking'
      this.setCode(code, this.target, pausedEdit ? 'paused' : this.running)
      return
    }
    this.retryAssets = false
    this.download?.abort()
    if (this.worker) {
      if (!this.fallback && this.committed && this.startup === 'running') {
        this.fallback = {worker:this.worker, code:this.committed, state:this.state}
      } else this.retire(this.worker, this.startup === 'running')
    }
    this.worker = undefined
    this.startupRetried = false
    this.setCode(code,this.target,false)
  }
  private ensureWorker() {
    if (this.worker) return this.worker
    const worker = new Worker(new URL('./preview.worker.ts', import.meta.url), { type: 'module', name: 'GMA · Live Engine' })
    this.startup = 'script'
    worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
      if (data.kind === 'requestAsset') {
        if (worker === this.worker || worker === this.fallback?.worker) void this.deliverAsset(worker,data.ticket,data.query)
        return
      }
      if (worker !== this.worker) {
        if (data.kind === 'frame') data.bitmap?.close()
        return
      }
      if (data.kind === 'disposed') return
      if (data.kind === 'requestCode') {
        // The worker may have been restored from a different base. Resend the
        // complete request only if this is still the newest operation.
        if (this.request?.id === data.id && (this.request.load || data.retryModel)) {
          // The interrupted tick was never presented. Rerun from a clean VM
          // with the same bounded input log used by a structural asset swap.
          worker.postMessage(data.retryModel ? {...this.request,load:this.code,hot:false,seek:false,
            engine:this.config,replayInputs:this.replayInputs,refreshImages:undefined,liveEdit:undefined} : this.request)
          this.watchdog()
        }
        return
      }
      if (data.kind === 'contextLost') {
        // The worker still owns the exact CPU asset revision. Rebuild it once
        // at the latest requested frame. A looping GPU failure must stop.
        const now = performance.now()
        if (this.fallback || !this.code || now - this.lastContextLoss < 10_000) {
          this.fail('그래픽 컨텍스트가 중단되었습니다. 다시 실행하세요.',true)
        } else {
          this.lastContextLoss = now
          this.send(this.code,true)
        }
        return
      }
      if (data.kind === 'requestBase') {
        if (this.startup !== 'script') return
        this.startup = 'base'
        this.watchdog()
        const controller = this.download = new AbortController()
        void this.deliverBase(worker,controller.signal)
        return
      }
      if (data.kind === 'error' && this.startup !== 'running') this.retryAssets = true
      this.startup = 'running'
      this.startupRetried = false
      if (data.kind === 'initialized') {
        this.watchdog()
        return
      }
      this.receive(data)
    }
    worker.onerror = event => {
      event.preventDefault()
      if (worker !== this.worker) return
      if (!event.message && this.retryScript()) return
      this.fail(event.message || '미리보기 워커를 시작할 수 없습니다.', true)
    }
    worker.onmessageerror = () => {
      if (this.worker === worker) this.fail('미리보기 결과를 읽지 못했습니다.', true)
    }
    this.worker = worker
    return worker
  }
  private cancelAssets(worker:Worker) {
    this.transfers.get(worker)?.abort()
    this.transfers.delete(worker)
  }
  private async deliverAsset(worker:Worker,ticket:number,query:AssetQuery) {
    let controller = this.transfers.get(worker)
    if (!controller) this.transfers.set(worker,controller = new AbortController())
    const {signal} = controller
    const message:AssetResult = {kind:'asset',ticket}
    if (worker === this.worker) this.watchdog()
    try {
      if ('room' in query && this.provider?.readRoom) message.room = await this.provider.readRoom(query.room,signal)
      else if ('model' in query && this.provider?.readModel) message.model = await this.provider.readModel(query.model,signal)
      else if ('images' in query && this.provider?.readImages) message.files = await this.provider.readImages(query.images,signal)
      else throw new Error('이 프로젝트 데이터 공급자는 지연 로딩을 지원하지 않습니다.')
      if (!signal.aborted) worker.postMessage(message,message.model ? [message.model] : [])
    } catch (error) {
      if (!signal.aborted) worker.postMessage({kind:'asset',ticket,error:String(error)})
    }
  }
  private async deliverBase(worker: Worker, signal: AbortSignal) {
    try {
      const base = await this.readBase(signal)
      if (signal.aborted || worker !== this.worker) return
      // Normalized snapshots may share buffers with the editor. Let structured
      // clone preserve aliasing without detaching the editor's memory.
      if ('pack' in base) worker.postMessage(base)
      else worker.postMessage(base, [base instanceof ArrayBuffer ? base : base.bytes])
    } catch (error) {
      if (!signal.aborted && worker === this.worker) this.fail('엔진 파일 로딩 실패 · ' + String(error),true)
    }
  }
  private retryScript() {
    // A failed script fetch raises an ErrorEvent without a message. Do not
    // rerun user code, retry a parse error, or restart a stalled tick.
    if (this.startup !== 'script' || this.startupRetried || !this.request?.load) return false
    this.startupRetried = true
    this.worker?.terminate()
    this.worker = undefined
    this.request = { ...this.request, id: ++this.seq }
    try {
      this.ensureWorker().postMessage(this.request)
      this.watchdog()
    } catch (error) { this.fail(String(error), true) }
    return true
  }
  private watchdog() {
    clearTimeout(this.timeout)
    this.timeout = setTimeout(() => {
      if (this.retryScript()) return
      this.fail(this.startup === 'running' ? '미리보기가 응답하지 않아 중단했습니다. 코드를 수정한 뒤 다시 실행하세요.'
        : '미리보기 엔진을 불러오는 시간이 초과됐습니다. 연결을 확인하고 다시 실행하세요.', true)
    }, this.startup === 'base' ? 35_000 : this.startup === 'script' ? 20_000 : this.state.phase === 'starting' ? 15_000 : 6500)
  }
  private fail(error: string | Diagnostic, terminate = false) {
    clearTimeout(this.timeout)
    this.busy = this.queued = false
    this.pendingRoom = undefined
    this.request = undefined
    if (terminate) {
      this.startupRetried = false
      this.seq++
      if (this.worker) this.cancelAssets(this.worker)
      this.worker?.terminate()
      this.worker = undefined
    }
    this.download?.abort()
    if (this.fallback) {
      if (this.worker) this.retire(this.worker,this.startup === 'running')
      this.retryAssets = true
      this.worker = this.fallback.worker
      this.state = this.fallback.state
      this.committed = this.fallback.code
      this.startup = 'running'
      this.fallback = undefined
      this.seq++
    }
    if (this.committed) this.code = this.committed
    const problem = typeof error === 'string' ? { path: '', line: 1, column: 1, message: error } : error
    this.state = { ...this.state, phase: 'error', problem, progress: undefined }
    this.onState(this.state)
  }
  private receive(reply: PreviewReply) {
    if (reply.id !== this.seq) {
      if (reply.kind === 'frame') reply.bitmap?.close()
      return
    }
    if (reply.kind === 'error') {
      this.fail(reply.problem)
      return
    }
    if (reply.kind === 'music') {
      if (this.state.phase === 'ready' && !this.state.music) {
        this.state = { ...this.state, music:[reply.clip] }
        this.onState(this.state)
      }
      return
    }
    if (reply.kind === 'progress') {
      this.watchdog()
      // A slow live tick (e.g. streaming a new room) is not a scrub. Do
      // not stop and re-anchor the playback clock behind a queued frame.
      if (this.config.mode==='run' && this.provider?.readRoom && this.state.phase==='ready' &&
          !this.request?.seek && !this.request?.load) return
      this.state = { ...this.state, phase: 'seeking', progress: reply.progress }
      this.onState(this.state)
      return
    }
    clearTimeout(this.timeout)
    this.request = undefined
    this.busy = false
    if (reply.saves) this.provider?.writeSaves?.(reply.saves)
    if (reply.bitmap) {
      try {
        if (this.config.roomViewport) {
          const {canvas} = this.ctx
          if (canvas.width !== reply.bitmap.width) canvas.width = reply.bitmap.width
          if (canvas.height !== reply.bitmap.height) canvas.height = reply.bitmap.height
        }
        this.ctx.drawImage(reply.bitmap, 0, 0)
      }
      finally { reply.bitmap.close() }
    }
    if (reply.state.restartRequired) this.code = this.committed
    else this.committed = this.code
    const replaced = !!this.fallback
    if (this.fallback) {
      this.retire(this.fallback.worker,true)
      this.fallback = undefined
    }
    const previous = this.state
    reply.state.symbols ??= previous.symbols
    const sameRoom = previous.room === reply.state.room && previous.roomStartFrame === reply.state.roomStartFrame
    const first = sameRoom ? previous.music?.[0] : undefined
    if (!reply.state.music && first && (reply.state.frame - (reply.state.roomStartFrame ?? 0)) / this.config.fps < first.start) reply.state.music = previous.music
    if (reply.state.music && JSON.stringify(reply.state.music) === JSON.stringify(previous.music)) {
      reply.state.music = previous.music
    }
    this.state = reply.state
    if (replaced) this.onResourcesReloaded()
    this.onPresented(reply.state, reply.sounds)
    const now = performance.now()
    if (!sameRoom || previous.music !== reply.state.music || previous.phase !== 'ready' || now - this.lastStatusTime > 140 || reply.state.dead !== previous.dead ||
        reply.state.subject !== previous.subject || reply.state.ended) {
      this.lastStatusTime = now
      this.onState(reply.state)
    }
    if ((this.pendingRoom || this.queued) && !this.busy && !(reply.state.dead && this.stopOnDeath)) this.send()
  }
  tryRefreshImages(paths:string[],code?:PreviewCode) {
    if (!this.provider?.readImages || this.config.mode!=='run' ||
        !this.worker || !this.running || this.fallback || this.retryAssets || this.state.phase!=='ready' ||
        this.request?.load || this.disposed || !paths.length) return false
    this.target = Math.max(this.target,this.state.frame,this.request?.frame ?? 0)+1
    if (code) {
      this.requestedCode = this.code = code
      this.revision++
    }
    this.send(code,false,!!code,paths)
    return true
  }
  tryLiveEdit(code:PreviewCode,edit:LiveEdit) {
    if (this.config.mode!=='run' || !this.provider?.readRoom || !this.worker || this.fallback ||
        !this.committed || this.retryAssets || this.disposed || this.startup!=='running') return false
    this.requestedCode = this.code = code
    this.revision++
    this.target = Math.max(this.state.frame,this.request?.frame ?? 0)
    this.send(code,false,true,undefined,{...edit,paused:!this.running})
    return true
  }
  private send(load?: PreviewCode, seek = false, patch: boolean | 'paused' = false, refreshImages?:string[],liveEdit?:LiveEdit) {
    if (this.disposed) return
    this.queued = false
    const roomGoto = this.pendingRoom
    if (load || seek || refreshImages) {
      if (!patch && !refreshImages) this.pendingRoom = undefined
    } else if (roomGoto) {
      this.pendingRoom = undefined
      if (this.state.ended || roomGoto === this.state.room) return
      // The transition tick has no Draw. Present the destination's first
      // Step and Draw in this request even when the clock is paused.
      this.target = this.state.frame + 2
    }
    const keys = Array.from(new Set(Array.from(this.held).flatMap(codeToKeys)))
    const pausedEdit = patch==='paused'
    const message: PreviewRequest = {
      refreshImages,liveEdit,pausedEdit,
      id: ++this.seq, frame: this.target, load, engine: load ? this.config : undefined, revision: this.revision, hot:patch===true, seek, watch: this.watch,
      input: { ...this.input, keys, pressed: Array.from(this.pressed), released: Array.from(this.released),
        roomGoto: load || seek || refreshImages ? undefined : roomGoto,
        mouse: this.mouse, teleport: this.teleport },
      stopOnDeath: this.stopOnDeath, grace: this.grace,
    }
    // Selecting a different inspector at a paused frame must not consume
    // edge-triggered input intended for the next tick.
    if (!seek && ((!load && message.frame > this.state.frame) || (liveEdit && !liveEdit.paused))) {
      message.input.mousePressed = this.mousePressed
      if (this.wheel) message.input.wheel=this.wheel
      this.wheel=0
      message.input.mouseReleased = this.mouseReleased
      this.mousePressed = this.mouseReleased = 0
      message.input.revive = this.revive
      this.revive = false
      this.pressed.clear()
      this.released.clear()
      this.teleport = false
      this.grace = 0
    }
    if (this.config.mode==='run') this.recordForRestart(message)
    const incremental = this.state.phase === 'ready' && !this.request?.load && !this.fallback && this.worker &&
      this.provider?.readRoom && this.startup === 'running'
    this.busy = true
    this.request = message
    if (load || seek || refreshImages) {
      this.state = { ...this.state, music: load && !pausedEdit ? undefined : this.state.music, phase: load || refreshImages ? 'starting' : 'seeking', progress: 0, problem: undefined }
      this.onState(this.state)
    }
    try {
      const delta = load && this.committed && incremental ? sourceDelta(this.committed,load) : undefined
      this.ensureWorker().postMessage(delta ? {...message,load:undefined,delta} : message)
      this.watchdog()
    } catch (error) { this.fail(String(error), true) }
  }
  private recordForRestart(message:PreviewRequest) {
    // Replaying a short session after a full asset swap needs the menu /
    // player input which led to this room, including one-shot key edges.
    const limit=Math.ceil(this.config.fps*15)
    if (!message.frame || message.frame>limit || (message.load && message.load.project.room!==this.committed?.project.room)) {
      this.replayInputs.length=0
      this.lastRecorded=''
      return
    }
    if (message.load) { message.replayInputs=this.replayInputs; return }
    if (message.seek || message.frame<=this.state.frame) return
    const start=this.state.frame+1
    const input=message.input
    const previous=this.replayInputs.at(-1)
    if (previous && previous.frame>=start) {
      while (this.replayInputs.length && this.replayInputs.at(-1)!.frame>=start) this.replayInputs.pop()
      this.lastRecorded=''
    }
    const key=JSON.stringify(input)
    if (key!==this.lastRecorded) {
      this.replayInputs.push({frame:start,input})
      this.lastRecorded=key
    }
    if (input.pressed?.length || input.released?.length || input.mousePressed || input.mouseReleased || input.wheel || input.teleport || input.revive || input.roomGoto) {
      const held={...input,pressed:[],released:[],mousePressed:0,mouseReleased:0,wheel:0,teleport:false,revive:false,roomGoto:undefined}
      this.replayInputs.push({frame:start+1,input:held})
      this.lastRecorded=JSON.stringify(held)
    }
  }
  setCode(code: PreviewCode, frame: number, patch: boolean | 'paused') {
    if (this.disposed) return
    if (this.retryAssets || this.pendingChange) {
      this.target = frame
      this.reload({kind:this.retryAssets ? 'resources' : 'code',code})
      return
    }
    this.requestedCode = this.code = code
    this.revision++
    if (patch!==true) this.revive = false
    this.target = frame
    this.send(code, false, patch==='paused' ? patch : patch && this.state.phase === 'ready')
  }
  seek(frame: number) {
    this.revive = false
    this.grace = 0
    this.target = frame
    if (this.retryAssets && !this.committed) { this.reload(); return }
    this.send(!this.worker || this.state.phase === 'error' || this.request?.load ? this.code : undefined, true)
  }
  goToRoom(name: string) {
    if (!name || this.disposed || !this.worker || !this.provider?.readRoom || this.config.mode !== 'run' ||
        this.config.studio || this.state.phase !== 'ready' || this.state.ended) return
    this.pendingRoom = name
    if (!this.busy) this.send()
  }
  advance(frame: number, input: GmlInput, stopOnDeath: boolean) {
    this.target = frame
    this.input = input
    this.stopOnDeath = stopOnDeath
    if (this.state.phase === 'error' || this.state.ended) return
    if (this.busy) { this.queued ||= frame !== this.request?.frame; return }
    if (this.state.frame !== frame) this.send()
  }
  inspect(name: string) {
    this.watch = name
    if (this.state.phase === 'error') return
    if (this.busy) this.queued = true
    else this.send()
  }
  setKey(code: string, down: boolean) {
    if (this.held.has(code) === down) return
    if (down) this.held.add(code)
    else this.held.delete(code)
    const remaining = Array.from(this.held).flatMap(codeToKeys)
    for (const key of codeToKeys(code)) {
      if (down) this.pressed.add(key)
      else if (!remaining.includes(key)) this.released.add(key)
    }
  }
  clearKeys() {
    this.wheel=0
    this.held.clear()
    this.pressed.clear()
    this.released.clear()
    if (this.mouse) this.mouse.buttons = 0
    this.mousePressed = this.mouseReleased = 0
    this.teleport = false
  }
  setWheel(delta:number) { this.wheel=Math.sign(delta) }
  setMouse(x: number, y: number, buttons: number, teleport = false) {
    const before = this.mouse?.buttons ?? 0
    this.mousePressed |= buttons & ~before
    this.mouseReleased |= before & ~buttons
    this.mouse = { x, y, buttons }
    if (this.config.roomViewport) {
      this.mouse.width = this.ctx.canvas.width
      this.mouse.height = this.ctx.canvas.height
    }
    this.teleport ||= teleport
  }
  revivePlayer(ticks: number) {
    this.revive = true
    this.protect(ticks)
  }
  protect(ticks: number) { this.grace = Math.max(this.grace, ticks) }
  dispose() {
    if (this.disposed) return
    this.disposed = true
    clearTimeout(this.changeTask)
    this.pendingChange = undefined
    this.unsubscribe?.()
    this.download?.abort()
    this.seq++
    clearTimeout(this.timeout)
    if (this.worker) this.retire(this.worker,this.startup === 'running')
    if (this.fallback) this.retire(this.fallback.worker,true)
    this.fallback = undefined
    this.worker = undefined
    this.requestedCode = this.committed = this.code = this.request = undefined
    this.queued = this.busy = this.revive = false
    this.clearKeys()
  }
}
