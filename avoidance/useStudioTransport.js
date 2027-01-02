import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useGmlMusic } from '../studio/src/audio/useGmlMusic'
import { readPreference, writePreference } from '../studio/src/storage/preferences'
import { formatTime as timecode } from '../studio/src/utils/time'
import { timelineEnabled } from '../studio/src/gml/roomTimelines'
import { emptyStatus } from '@gma/live-engine'
import { useLiveSession } from "../src/live/LiveScreen.jsx"
import { engineKey, liveDraft, showTimeline } from "./nativeProject.js"

const storedTimelineHeight = () => {
  const value = Number(readPreference('avoidance-timeline-height'))
  return Number.isFinite(value) && value >= 180 && value <= 500 ? value : 225
}
const storedBoolean = (key, fallback = false) => {
  const value = readPreference(key)
  return value === null ? fallback : value === 'true'
}
const storedVolume = (key, fallback) => {
  const value = Number(readPreference(key) ?? fallback)
  return Number.isFinite(value) && value >= 0 && value <= 1 ? value : fallback
}

// Simulation time is absolute. Markers, the ruler and the readout are
// relative to the most recent Room Start, including after in-game transitions.
export function useStudioTransport({provider,project,projectRef,setProject,resetSelection,setNotice,loopRange,setLoopRange}) {
  const {gml, fps} = project
  const configKey = engineKey(project)
  const watch = useRef()
  const [gmlStatus, setGmlStatus] = useState(emptyStatus)
  const [gameInput, setGameInput] = useState(false)
  const activeRoom = project.timelineRoom ?? (gmlStatus.room || gml.room)
  const enabled = timelineEnabled(project, activeRoom)
  const roomStart = (gmlStatus.roomStartFrame ?? 0) / fps
  const activeRoomRef = useRef(gml.room)
  const entryRef = useRef(0)
  const codeTimer = useRef(null)
  const [playing, setPlaying] = useState(false)
  const [frame, setFrame] = useState(0)
  const snapshotBar = useRef(null)
  const [bulletCount, setBulletCount] = useState(0)
  const [playerDead, setPlayerDead] = useState(false)
  const [rate, setRate] = useState(1)
  const [bgmVolume, setBgmVolume] = useState(() => storedVolume('avoidance-bgm-volume', 0.5))
  const [sfxVolume, setSfxVolume] = useState(() => storedVolume('avoidance-sfx-volume', 0.5))
  const [sfxMuted, setSfxMuted] = useState(() => storedBoolean('avoidance-sfx-muted'))
  const [previewOptionsOpen, setPreviewOptionsOpen] = useState(false)
  const [timelineHeight, setTimelineHeight] = useState(storedTimelineHeight)
  const {width,height} = gmlStatus.output ?? project
  const [canvasFrameSize, setCanvasFrameSize] = useState({width:width+2,height:height+2})
  const stage = useRef(null)
  const inputToggle = useRef(null)
  const lastDraft = useRef(null)
  const previewWrap = useRef(null)
  const timelineDock = useRef(null)
  const transportTime = useRef(null)
  const transportFrame = useRef(null)
  const transportTimeText = useRef('')
  const activeBulletReadout = useRef(null)
  const [engineInstance, setEngineInstance] = useState(null)
  const sfx = useRef(null)
  const engine = useRef(null)
  const playingRef = useRef(false)
  const timelineDrag = useRef(null)
  const music = useGmlMusic(gmlStatus.music, sfx, gml.durationSec)
  const duration = music.duration
  const durationRef = useRef(duration)
  const live = useLiveSession(stage,provider.workspaceId,delta=>{
    if (delta.gameInput !== undefined) setGameInput(delta.gameInput)
    if (delta.audioError) setNotice(delta.audioError)
    const state = delta.status
    if (!state) return
    const entry = state.roomStartFrame ?? 0
    if (state.phase === 'ready' && (activeRoomRef.current !== state.room || entryRef.current !== entry)) {
      activeRoomRef.current = state.room
      entryRef.current = entry
      const next = showTimeline(projectRef.current, state.room)
      projectRef.current = next
      setProject(next)
      setFrame(Math.max(0, state.frame - entry))
      resetSelection(next.markers[0].id)
    }
    setGmlStatus(state)
    if (state.phase === 'ready') setPlayerDead(state.dead)
    if ((state.phase === 'error' || state.ended) && playingRef.current) pause()
  },provider)
  useLayoutEffect(() => {
    durationRef.current = duration
    live.current.duration = roomStart + (enabled ? duration : 7200)
  }, [duration,roomStart,enabled,live])

  const canMove = useCallback(() => {
    if (!projectRef.current.roomTimelines) return true
    const state = engine.current?.getGmlStatus()
    return !!state && (state.phase === 'ready' || state.phase === 'seeking') &&
      state.room === activeRoomRef.current && timelineEnabled(projectRef.current, state.room)
  }, [])
  useEffect(() => {
    const move = (event) => {
      const timelineResize = timelineDrag.current
      if (timelineResize) {
        const height = Math.max(180, Math.min(500, timelineResize.height + timelineResize.startY - event.clientY))
        setTimelineHeight(height)
        writePreference('avoidance-timeline-height', String(height))
        return
      }
    }
    const up = () => {
      timelineDrag.current = null
      document.body.classList.remove('resizing-timeline')
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
  }, [])

  const pause = useCallback(({keepFocus=false} = {}) => {
    playingRef.current = false
    setPlaying(false)
    if (!keepFocus) live.current?.canvas?.blur()
    live.current?.setPlaying(false)
    setFrame(engine.current?.getCurrentFrame() ?? 0)
  }, [live])
  const play = useCallback(() => {
    const session = live.current
    if (!session || session.engine?.getGmlStatus().phase === 'error') return
    if (session.clock() >= session.duration && canMove()) session.seek(session.engine.getRoomStartSec())
    playingRef.current = true
    setPlaying(true)
    session.setPlaying(true)
  }, [canMove,live])
  const jump = useCallback((time, resume = false) => {
    if (!canMove()) return
    const start = engine.current.getRoomStartSec()
    setPlayerDead(false)
    live.current.seek(start + Math.max(0,time))
    if (resume && !playingRef.current) play()
  }, [canMove,play,live])
  const unlockSfx = useCallback(() => {
    void live.current?.audio.unlock().catch(error => setNotice('소리를 시작할 수 없습니다. '+error.message))
  }, [live,setNotice])

  useLayoutEffect(() => {
    const session = live.current
    const initial = projectRef.current
    session.screenLabel = '탄막 게임 프리뷰'
    session.releaseOnEscape = true
    session.inputToggle = inputToggle.current
    session.restart = true
    const draft = liveDraft(initial,provider)
    provider.selected = draft.code.project.room
    lastDraft.current = {project:initial,code:draft.code}
    session.apply(draft)
    const instance = session.engine
    sfx.current = session.audio
    engine.current = instance
    setEngineInstance(instance)
    if (watch.current) instance.inspectGml(watch.current)
    const writeSnapshotProgress = (progress) => {
      if (snapshotBar.current) snapshotBar.current.style.transform = `scaleX(${progress})`
    }
    instance.onSnapshotProgress = writeSnapshotProgress
    writeSnapshotProgress(instance.getSnapshotProgress())
    const writeTransportTime = (currentFrame, timeSec = currentFrame / fps) => {
      const timeText = timelineEnabled(projectRef.current, activeRoomRef.current)
        ? `${timecode(timeSec)} / ${timecode(durationRef.current)}` : timecode(timeSec)
      const frameText = `FRAME ${String(currentFrame).padStart(5, '0')}`
      const nextText = `${timeText} | ${frameText}`
      if (transportTime.current && transportTimeText.current !== nextText) {
        transportTime.current.textContent = timeText
        if (transportFrame.current) transportFrame.current.textContent = frameText
        transportTimeText.current = nextText
      }
    }
    const writeActiveBulletCount = (count) => {
      if (!activeBulletReadout.current) return
      const nextText = initial.preview.hazards.length ? `탄막 ${count.toLocaleString()}` : '탄막 미지정'
      if (activeBulletReadout.current.textContent !== nextText) activeBulletReadout.current.textContent = nextText
    }
    writeActiveBulletCount(instance.getActiveBulletCount())
    let lastFrameBucket = -1
    const unsubscribeAppFrame = instance.subscribeFrame((timeSec, count) => {
      const currentFrame = Math.round(timeSec * fps)
      const frameBucket = Math.floor(timeSec * 10)
      const bucketChanged = frameBucket !== lastFrameBucket
      if (!playingRef.current || bucketChanged) {
        lastFrameBucket = frameBucket
        writeTransportTime(currentFrame, timeSec)
        writeActiveBulletCount(count)
      }
    })
    instance.onFrame = (nextFrame, _markerIndex, count, died) => {
      if (!playingRef.current) {
        setFrame(nextFrame)
        setBulletCount(count)
        writeTransportTime(nextFrame)
      }
      if (died) setPlayerDead(true)
      if (playingRef.current && session.clock() >= session.duration) pause()
    }
    return () => {
      unsubscribeAppFrame()
      if (codeTimer.current !== null) clearTimeout(codeTimer.current)
      instance.onFrame = instance.onSnapshotProgress = () => {}
      engine.current = null
    }
  }, [configKey, fps, pause, live, provider])
  useEffect(() => {
    const hide = () => { if (document.hidden) pause() }
    document.addEventListener('visibilitychange',hide)
    return () => {
      document.removeEventListener('visibilitychange',hide)
    }
  }, [pause])

  useLayoutEffect(() => {
    const node = previewWrap.current
    if (!node) return
    const resizeCanvasFrame = () => {
      const style = window.getComputedStyle(node)
      const availableWidth = node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 2
      const availableHeight = node.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - 2
      const scale = Math.max(0, Math.min(availableWidth / width, availableHeight / height))
      const contentWidth = Math.floor(width * scale)
      const next = { width: contentWidth + 2, height: contentWidth * height / width + 2 }
      setCanvasFrameSize(previous =>
        previous.width === next.width && previous.height === next.height ? previous : next)
    }
    resizeCanvasFrame()
    const observer = new ResizeObserver(resizeCanvasFrame)
    observer.observe(node)
    return () => observer.disconnect()
  }, [width,height])

  useEffect(() => {
    live.current.audio.setMix(bgmVolume,sfxMuted ? 0 : sfxVolume,rate)
    writePreference('avoidance-bgm-volume', String(bgmVolume))
    writePreference('avoidance-sfx-volume', String(sfxVolume))
    writePreference('avoidance-sfx-muted', String(sfxMuted))
  }, [bgmVolume,sfxVolume,sfxMuted,rate,live])

  useEffect(() => {
    live.current.setLoopRange(loopRange && enabled ? {
      startSec:roomStart + loopRange.startSec, endSec:roomStart + loopRange.endSec,
    } : null)
  }, [enabled,roomStart,loopRange,live])
  const switchRate = value => {
    live.current.setRate(value)
    setRate(value)
  }
  const stepFrame = delta => {
    if (!canMove()) return
    pause()
    if (delta === 1) live.current.step()
    else jump((engine.current.getCurrentFrame()+delta)/fps)
  }

  const runGml = () => {
    clearTimeout(codeTimer.current)
    pause()
    live.current.setLoopRange(null)
    setLoopRange(null)
    const current = projectRef.current
    const {code} = liveDraft(current,provider)
    lastDraft.current = {project:current,code}
    live.current.restartWithCode(code)
    play()
  }
  const toggleInput = () => {
    const surface = live.current.canvas
    if (gameInput) surface.blur()
    else {
      surface.focus({preventScroll:true})
      if (!playingRef.current) play()
    }
  }
  const inspectGml = useCallback(name => {
    watch.current = name
    engine.current?.inspectGml(name)
  }, [])
  const applyEngine = useCallback((next, previous, {resources=false,typing=false}={})=>{
    clearTimeout(codeTimer.current)
    if (engineKey(next) !== engineKey(previous)) {
      pause()
      activeRoomRef.current = next.gml.room
      entryRef.current = 0
      transportTimeText.current = ''
      setGmlStatus(emptyStatus())
      setPlayerDead(false)
      setFrame(0)
      setBulletCount(0)
      resetSelection(next.markers[0].id)
      return // The layout effect creates a new worker with the new configuration.
    }
    const apply = () => {
      const current = projectRef.current
      const draft = liveDraft(current,provider)
      const {project,code:before} = lastDraft.current
      const {code} = draft
      if (!resources && before.seed === code.seed && before.bpm === code.bpm && before.offset === code.offset &&
          JSON.stringify(before.roomTempos) === JSON.stringify(code.roomTempos) &&
          JSON.stringify(before.studioTimelines) === JSON.stringify(code.studioTimelines) &&
          (project.gml === current.gml || JSON.stringify(before.project) === JSON.stringify(code.project))) return
      lastDraft.current = {project:current,code}
      live.current.apply(draft,resources ? null : [])
    }
    if (typing) codeTimer.current = setTimeout(apply,playingRef.current ? 180 : 70)
    else apply()
  }, [pause,resetSelection,provider,live])
  return {gmlStatus,gameInput,toggleInput,activeRoom,enabled,roomStart,activeRoomRef,playing,playingRef,
    frame,bulletCount,playerDead,snapshotBar,rate,bgmVolume,setBgmVolume,sfxVolume,setSfxVolume,
    sfxMuted,setSfxMuted,previewOptionsOpen,setPreviewOptionsOpen,timelineHeight,timelineDrag,canvasFrameSize,
    stage,live,inputToggle,previewWrap,timelineDock,transportTime,transportFrame,activeBulletReadout,engineInstance,
    engine,music,duration,canMove,pause,play,jump,unlockSfx,runGml,switchRate,stepFrame,inspectGml,applyEngine,
    width,height,setFrame}
}
