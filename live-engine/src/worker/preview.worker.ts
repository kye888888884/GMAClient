import { engineOptions, type EngineOptions } from '../options.ts'
import { unpackBase } from '../gml/resources.ts'
import { diagnostic } from '../gml/values.ts'
import { ModelRequired } from '../gml/modelBuffers.ts'
import { Playback } from './playback.ts'
import { Checkpoints } from './checkpoints.ts'
import { RestartRequired } from '../gml/liveRoom.ts'
import { ProjectStream } from './projectStream.ts'
import { loadImages, releaseImages, WebRenderer } from '../render/renderer.ts'
import { CanvasRenderer } from '../render/canvasRenderer.ts'
import type { PreviewRenderer } from '../render/renderer.ts'
import type { WorkerReply, PreviewBase, PreviewRequest, AssetQuery, AssetResult } from './messages.ts'

const port = globalThis as unknown as {
  onmessage: (e: MessageEvent<PreviewRequest | PreviewBase | AssetResult | {kind:'dispose'}>) => void
  postMessage: (message: WorkerReply, transfer?: Transferable[]) => void
}
let provideBase: (data: PreviewBase) => void
const base = new Promise<PreviewBase>(resolve => { provideBase = resolve })
let latest = 0
let disposed = false
let warmTimer: ReturnType<typeof setTimeout> | undefined
let ticket = 0
const assetReads = new Map<number,(message:AssetResult)=>void>()
function readAsset(query:AssetQuery) {
  return new Promise<AssetResult>((resolve,reject)=>{
    const id=++ticket
    assetReads.set(id,reply=>reply.error ? reject(new Error(reply.error)) : resolve(reply))
    port.postMessage({kind:'requestAsset',ticket:id,query})
  })
}
function cancelReads() {
  for (const [id,reply] of assetReads) reply({kind:'asset',ticket:id,error:'리소스 읽기가 중단됐습니다.'})
  assetReads.clear()
}

// A nested setTimeout(0) is clamped to ~4ms. Yield to input without paying
// the timer clamp on every slice of a long first seek.
const tasks = new MessageChannel()
const waiting: Array<() => void> = []
tasks.port1.onmessage = () => waiting.shift()?.()
function yieldToInput() {
  return new Promise<void>(resolve => { waiting.push(resolve); tasks.port2.postMessage(null) })
}
function scheduleWarmup(player: Playback,id: number,delay: number) {
  const slice = () => {
    if (disposed || latest !== id) return
    if (player.warmSlice(performance.now()+5)) warmTimer = setTimeout(slice,4)
  }
  warmTimer = setTimeout(slice,delay)
}
let session: Promise<Awaited<ReturnType<typeof initialize>>> | undefined

async function initialize(options?: EngineOptions) {
  const config = engineOptions(options)
  const data = await base
  const pack = 'pack' in data ? data.pack : unpackBase(new Uint8Array(data instanceof ArrayBuffer ? data : data.bytes),config.fps)
  if ('bytes' in data) {
    pack.assets.soundLengths = data.soundLengths
    data.soundLengths.forEach((seconds,i) => {
      if (seconds >= 10 && pack.assets.musicFiles) pack.assets.musicFiles[i] ??= pack.assets.sounds[i]
    })
  }
  const images = await loadImages(pack)
  const canvas = new OffscreenCanvas(config.width,config.height)
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true })
  let renderer: PreviewRenderer
  try { renderer = gl ? new WebRenderer(canvas,gl,images) : new CanvasRenderer(canvas,images) }
  catch (error) { releaseImages(images); throw error }
  let stream:ProjectStream | undefined
  if (pack.stream) {
    try { stream = new ProjectStream(pack,renderer,images,readAsset) }
    catch (error) { renderer.dispose(); throw error }
  }
  const player = new Playback(pack.assets,stream ?? renderer,config)
  if ('pack' in data) player.saves=data.saves
  const close = () => {
    canvas.removeEventListener('webglcontextlost',lost)
    player.dispose()
    cancelReads()
    if (stream) stream.dispose()
    else renderer.dispose()
  }
  const lost = () => {
    if (disposed) return
    close()
    session = undefined
    clearTimeout(warmTimer)
    latest++
    port.postMessage({kind:'contextLost'})
  }
  canvas.addEventListener('webglcontextlost',lost)
  port.postMessage({ kind:'initialized' })
  return {player,renderer,close,stream,config}
}

async function processRequest(message: PreviewRequest) {
  clearTimeout(warmTimer)
  const id = latest = message.id
  let current: Playback | undefined
  try {
    if (message.seek && session) {
      await yieldToInput()
      if (id !== latest) return
    }
    const { player, renderer, stream, config } = await (session ??= initialize(message.engine))
    if (id !== latest) return
    current = player
    if (message.delta && !player.expandDelta(message)) {
      port.postMessage({kind:'requestCode',id})
      return
    }
    const before = player.rt
    const edit=message.liveEdit
    const roomPlan=edit?.rooms && stream ? await stream.planRooms(before,edit.rooms) : undefined
    if (id !== latest) return
    if (stream && edit && (edit.sprites || edit.images?.length)) {
      await stream.refreshSprites(before,edit)
      if (id !== latest) return
    }
    if (message.refreshImages) {
      if (!stream) throw new Error('이 세션은 이미지 스트리밍을 지원하지 않습니다.')
      await stream.replaceImages(message.refreshImages)
      if (id !== latest) return
    }
    if (stream && message.load) {
      await stream.prepareStart(message.load.project,before,message.hot || message.pausedEdit)
      if (id !== latest) return
    }
    const start=()=>player.start(message,roomPlan?.sources)
    try {
      start()
    } catch (error) {
      if (!stream || !message.load || before || message.liveEdit || config.mode!=='run') throw error
      await stream.recoverStart(message.load.project,error,start,()=>id===latest)
      if (id!==latest) return
    }
    if (roomPlan && stream) {
      roomPlan.apply()
      await stream.prepareStart(player.rt.project,player.rt,true)
      if (id !== latest) return
    }
    let changed = before !== player.rt
    if (edit?.paused && stream) {
      // Draw events can mutate globals, RNG and surfaces. Render a paused
      // frame speculatively, without executing Step or keeping Draw effects.
      const backup=new Checkpoints()
      backup.store(player.rt,renderer)
      if (backup.count) {
        try {
          player.rt.redraw()
          if (stream.waiting) await stream.settle(player.rt)
          changed=true
        } finally {
          const restored=backup.restoreBefore(player.rt,player.rt.frame+1,-1,renderer)
          backup.clear()
          if (restored!==true) throw new Error('일시정지 상태 복원에 실패했습니다.')
        }
      }
      if (id !== latest) return
    }
    if (stream && (stream.waiting || player.rt.pendingRoom)) {
      const entering = player.rt.pendingRoom
      await stream.settle(player.rt)
      if (entering) player.roomReady()
      if (id !== latest) return
      changed = true
    }
    let last = performance.now()
    while (!player.done) {
      const deadline = performance.now() + (message.seek ? 5 : 14)
      do {
        player.advance(message)
        if (stream && (stream.waiting || player.rt.pendingRoom)) {
          const entering = player.rt.pendingRoom
          await stream.settle(player.rt)
          if (entering) player.roomReady()
          if (id !== latest) return
        }
        changed = true
      } while (!player.done && performance.now() < deadline)
      if (player.done) break
      if (performance.now() - last > 100) {
        last = performance.now()
        port.postMessage({ id, kind: 'progress', frame: player.rt.frame, progress: player.progress })
      }
      // Keep the worker responsive to newer code and scrub requests.
      await yieldToInput()
      if (id !== latest) return
    }
    // A transition or game_end can consume a tick without producing a
    // picture. The transferred canvas is empty until Draw runs again.
    const drawn = !player.rt.liveRun || player.rt.presentedFrame === player.rt.frame
    // A structural edit can replay input from the start. The original run
    // already committed those saves. Hot edits still execute a real tick.
    const replay = before !== player.rt && !!message.replayInputs
    const saves = player.rt.state.data.takeChanges(player.rt.draw,replay)
    const bitmap = changed && drawn ? renderer.canvas.transferToImageBitmap() : undefined
    port.postMessage({ id, kind: 'frame', state: { ...player.status(), symbols: message.load ? player.rt.symbols() : undefined }, bitmap, sounds: player.sounds, saves }, bitmap ? [bitmap] : [])
    // A 250ms debounce never fires during continuous 50/60 Hz playback.
    // Prioritize a new pointer destination over speculation while scrubbing.
    if (config.mode==='preview') {
      const delay = message.pausedEdit || !config.studio ? 250 : message.seek ? 80 : 1
      scheduleWarmup(player,id,delay)
    }
    if (!player.rt.frame && !player.rt.state.music.length) {
      void player.firstMusic(() => latest === id).then(clip => {
        if (clip && id === latest) port.postMessage({id,kind:'music',clip})
      }).catch(() => {
        // Speculative execution can encounter input-dependent code. Only
        // the real preview can report a diagnostic or start an audio voice.
      })
    }
  } catch (error) {
    if (latest !== id) return
    if (error instanceof RestartRequired && current?.rt) {
      port.postMessage({id,kind:'frame',state:{...current.status(),restartRequired:error.message},sounds:current.sounds})
      return
    }
    if (error instanceof ModelRequired && session) {
      const {stream,config}=await session
      if (id!==latest) return
      if (message.frame<=config.fps*15 && stream?.requireModel(error.model)) {
        port.postMessage({kind:'requestCode',id,retryModel:true})
        return
      }
    }
    if (!current) session = undefined
    port.postMessage({ id, kind: 'error', problem: diagnostic(error, current?.rt?.frame) })
  }
}
port.onmessage = ({ data }) => {
  if (disposed) return
  if ('kind' in data && data.kind==='asset') {
    const done=assetReads.get(data.ticket)
    assetReads.delete(data.ticket)
    done?.(data)
  } else if ('kind' in data) {
    disposed = true
    cancelReads()
    clearTimeout(warmTimer)
    latest++
    void session?.then(s => s.close()).catch(() => {}).finally(() => port.postMessage({kind:'disposed'}))
    if (!session) port.postMessage({kind:'disposed'})
  } else if (data instanceof ArrayBuffer || 'bytes' in data || 'pack' in data) provideBase(data)
  else {
    // A superseding request can cancel presentation, but cannot mutate a
    // partially completed streamed room transition or pending GPU batch.
    latest = data.id
    serial = serial.then(()=>latest===data.id && !disposed ? processRequest(data) : undefined)
  }
}
let serial = Promise.resolve()
port.postMessage({ kind: 'requestBase' })
