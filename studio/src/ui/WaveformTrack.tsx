import { useWaveformColors } from "/avoidance/studioTheme.js";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { AudioLoadStatus } from '../audio/AudioTimeline'
import { DEFAULT_MARKER_COLOR, MARKER_COLOR_PALETTE } from '../types/timeline'
import type { TimelineMarker, TimelineRange } from '../types/timeline'
import type { GmlPreview } from '../gml/GmlPreview'

interface WaveformTrackProps {
  headerActions?: ReactNode
  emptyAudioLabel?: string
  peaks: number[]
  audioDuration: number
  duration: number
  current: number
  isPlaying: boolean
  engine: GmlPreview | null
  recentlyAddedMarkerId: string | null
  markers: TimelineMarker[]
  targetMarkerIds: string[]
  selectedId: string
  revealMarkerId: string | null
  revealMarkerRequest: number
  loadStatus: AudioLoadStatus
  formatTime: (timeSec: number) => string
  onSeek: (time: number) => void
  onMarker: (marker: TimelineMarker, extendSelection?: boolean) => void
  onMarkerDragStart: (markerId: string, markerIds: string[]) => void
  onMarkerTimeChange: (markerId: string, timeSec: number) => void
  onMarkerDragEnd: () => void
  onDeleteMarker: (markerId: string) => void
  onDeleteRange: (markerIds: string[]) => void
  onMoveRange: (markerIds: string[], deltaSec: number) => void
  onColorRange: (markerIds: string[], color: string) => void
  range: TimelineRange | null
  onRangeChange: (range: TimelineRange | null) => void
  onLoopRange: (range: TimelineRange | null) => void
}

interface PointerGesture {
  pointerId: number
  startX: number
  startTime: number
  mode: 'pending' | 'range' | 'pan'
  startScroll: number
}

interface OverviewGesture {
  pointerId: number
  startX: number
  startZoom: number
  startScroll: number
  mode: 'move' | 'left' | 'right'
  leftTime: number
  rightTime: number
}

interface MarkerContextMenu {
  marker: TimelineMarker
  x: number
  y: number
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
const tickIntervals = [0.2, 0.5, 1, 5, 10]
const TIMELINE_PADDING_X = 24

export function WaveformTrack({
  headerActions, emptyAudioLabel, peaks, audioDuration, duration, current, isPlaying, engine, recentlyAddedMarkerId, markers, targetMarkerIds, selectedId, revealMarkerId, revealMarkerRequest, loadStatus,
  formatTime, onSeek, onMarker, onMarkerDragStart, onMarkerTimeChange, onMarkerDragEnd,
  onDeleteMarker, onDeleteRange, onMoveRange, onColorRange, range, onRangeChange, onLoopRange,
}: WaveformTrackProps) {
  const inks = useWaveformColors()
  const canvas = useRef<HTMLCanvasElement>(null)
  const overviewCanvas = useRef<HTMLCanvasElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const playheadRef = useRef<HTMLDivElement>(null)
  const layoutMetricsRef = useRef({ pxPerSec: 0, paddingLeft: TIMELINE_PADDING_X, durationSec: duration })
  const liveCurrent = useRef(current)
  const overview = useRef<HTMLDivElement>(null)
  const gesture = useRef<PointerGesture | null>(null)
  const overviewGesture = useRef<OverviewGesture | null>(null)
  const scrubbing = useRef(false)
  const spaceHeld = useRef(false)
  const pointerInside = useRef(false)
  const markerDrag = useRef<{ id: string; pointerId: number } | null>(null)
  const suppressMarkerClick = useRef(false)
  const [zoom, setZoom] = useState(1)
  const [scrollLeft, setScrollLeft] = useState(0)
  const [loopActive, setLoopActive] = useState(false)
  const [dragTime, setDragTime] = useState<number | null>(null)
  const [dragMarkerId, setDragMarkerId] = useState<string | null>(null)
  const [moveDelta, setMoveDelta] = useState('0.5')
  const [trackWidth, setTrackWidth] = useState(0)
  const [hoverTip, setHoverTip] = useState<{ marker: TimelineMarker; x: number; y: number } | null>(null)
  const [contextMenu, setContextMenu] = useState<MarkerContextMenu | null>(null)

  useEffect(() => {
    const node = track.current
    if (!node) return
    const resize = () => {
      setTrackWidth(node.clientWidth)
      const axisWidth = Math.max(1, node.clientWidth - TIMELINE_PADDING_X * 2)
      const contentWidth = axisWidth * zoom + TIMELINE_PADDING_X * 2
      setScrollLeft(value => clamp(value, 0, Math.max(0, contentWidth - node.clientWidth)))
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(node)
    return () => observer.disconnect()
  }, [zoom])

  const axisBaseWidth = Math.max(1, trackWidth - TIMELINE_PADDING_X * 2)
  const contentWidth = Math.max(1, axisBaseWidth * zoom + TIMELINE_PADDING_X * 2)
  const timeAxisWidth = Math.max(1, contentWidth - TIMELINE_PADDING_X * 2)
  const pxPerSec = timeAxisWidth / Math.max(1e-9, duration)
  const maxScroll = Math.max(0, contentWidth - trackWidth)
  const timeToX = useCallback((timeSec: number, zoomLevel = zoom) => {
    const axisWidth = Math.max(1, axisBaseWidth * zoomLevel)
    return TIMELINE_PADDING_X + clamp(timeSec, 0, duration) / Math.max(1e-9, duration) * axisWidth
  }, [axisBaseWidth, duration, zoom])
  const updatePlayhead = (timeSec: number) => {
    const { pxPerSec: latestPxPerSec, paddingLeft, durationSec } = layoutMetricsRef.current
    const time = Number.isFinite(timeSec) ? Math.max(0, Math.min(durationSec, timeSec)) : 0
    liveCurrent.current = time
    const x = paddingLeft + Math.max(0, time) * latestPxPerSec
    if (Number.isFinite(x) && playheadRef.current) {
      playheadRef.current.style.transform = `translate3d(${x}px, 0, 0)`
    }
  }
  useEffect(() => {
    if (!engine) return
    const unsubscribe = engine.subscribeFrame(timeSec => updatePlayhead(timeSec))
    return () => { unsubscribe() }
  }, [engine])
  useLayoutEffect(() => {
    layoutMetricsRef.current = { pxPerSec, paddingLeft: TIMELINE_PADDING_X, durationSec: duration }
    updatePlayhead(engine ? engine.getCurrentTimeSec() : current)
  }, [current, pxPerSec, duration, engine])
  const timeToPercent = (timeSec: number) => `${timeToX(timeSec) / contentWidth * 100}%`
  const timeToPercentWidth = (startSec: number, endSec: number) =>
    `${Math.max(0, endSec - startSec) / Math.max(1e-9, duration) * timeAxisWidth / contentWidth * 100}%`
  useEffect(() => {
    const node = track.current
    const marker = markers.find(item => item.id === revealMarkerId)
    if (!node || !marker || duration <= 0) return
    const markerX = timeToX(marker.timeSec)
    const margin = 32
    setScrollLeft(currentScroll => {
      if (markerX < currentScroll + margin) {
        return clamp(markerX - margin, 0, maxScroll)
      }
      if (markerX > currentScroll + node.clientWidth - margin) {
        return clamp(markerX - node.clientWidth + margin, 0, maxScroll)
      }
      return currentScroll
    })
  }, [revealMarkerId, revealMarkerRequest, markers, duration, timeToX, maxScroll])
  const visibleStart = duration > 0
    ? clamp((scrollLeft - TIMELINE_PADDING_X) / timeAxisWidth * duration, 0, duration)
    : 0
  const visibleEnd = duration > 0
    ? clamp((scrollLeft + trackWidth - TIMELINE_PADDING_X) / timeAxisWidth * duration, 0, duration)
    : duration
  const pixelsPerSecond = duration > 0 ? timeAxisWidth / duration : 0
  const rulerInterval = tickIntervals.find(interval => interval * pixelsPerSecond >= 68) ?? 0.2
  const rulerMarks = useMemo(() => {
    if (!duration || !rulerInterval) return []
    const first = Math.max(0, Math.floor(visibleStart / rulerInterval) * rulerInterval)
    const marks: number[] = []
    for (let time = first; time <= visibleEnd + rulerInterval; time += rulerInterval) {
      if (time <= duration) marks.push(Number(time.toFixed(3)))
    }
    return marks
  }, [duration, rulerInterval, visibleEnd, visibleStart])
  const rangeMarkers = range
    ? markers.filter(marker => marker.timeSec >= range.startSec && marker.timeSec <= range.endSec)
    : []
  const overviewAxisWidth = 900 - TIMELINE_PADDING_X * 2
  const viewportLeft = duration > 0
    ? (TIMELINE_PADDING_X + visibleStart / duration * overviewAxisWidth) / 900 * 100
    : 0
  const viewportWidth = duration > 0
    ? Math.max(0, visibleEnd - visibleStart) / duration * overviewAxisWidth / 900 * 100
    : 100

  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx || duration <= 0) return
    const width = Math.max(1200, Math.round(contentWidth * 1.5))
    const height = 88
    if (canvas.current!.width !== width) canvas.current!.width = width
    ctx.clearRect(0, 0, width, height)
    ctx.fillStyle = inks.panel
    ctx.fillRect(0, 0, width, height)
    const contentScale = width / contentWidth
    const startX = TIMELINE_PADDING_X * contentScale
    const endX = (contentWidth - TIMELINE_PADDING_X) * contentScale
    ctx.fillStyle = inks.workspace
    ctx.fillRect(0, 0, startX, height)
    ctx.fillRect(endX, 0, width - endX, height)
    ctx.strokeStyle = inks.muted
    for (const x of [startX, endX]) {
      ctx.beginPath()
      ctx.moveTo(Math.round(x) + 0.5, 0)
      ctx.lineTo(Math.round(x) + 0.5, height)
      ctx.stroke()
    }
    const interval = tickIntervals.find(value => value * (width / duration) >= 68) ?? 0.2
    for (let time = Math.floor(visibleStart / interval) * interval; time <= visibleEnd + interval; time += interval) {
      const x = timeToX(time) * contentScale
      ctx.strokeStyle = inks.border
      ctx.beginPath()
      ctx.moveTo(x, 0)
      ctx.lineTo(x, height)
      ctx.stroke()
    }
    if (peaks.length) {
      for (let i = 0; i < peaks.length; i++) {
        if (peaks[i] < 0) continue
        const time = i / peaks.length * audioDuration
        const x = timeToX(time) * contentScale
        const h = Math.max(1, peaks[i] * 37)
        ctx.fillStyle = inks.focus
        const peakWidth = audioDuration / peaks.length / Math.max(1e-9, duration) * timeAxisWidth * contentScale
        ctx.fillRect(x, height / 2 - h, Math.max(1, peakWidth - 0.5), h * 2)
      }
    } else {
      ctx.fillStyle = inks.border
      ctx.fillRect(0, height / 2, width, 1)
    }
  }, [inks, peaks, audioDuration, duration, zoom, visibleStart, visibleEnd, contentWidth, timeAxisWidth, trackWidth, timeToX])

  useEffect(() => {
    const ctx = overviewCanvas.current?.getContext('2d')
    if (!ctx || duration <= 0) return
    const width = 900, height = 18
    ctx.clearRect(0, 0, width, height)
    ctx.fillStyle = inks.panel
    ctx.fillRect(0, 0, width, height)
    ctx.fillStyle = inks.workspace
    ctx.fillRect(0, 0, TIMELINE_PADDING_X, height)
    ctx.fillRect(width - TIMELINE_PADDING_X, 0, TIMELINE_PADDING_X, height)
    ctx.strokeStyle = inks.muted
    ctx.beginPath()
    ctx.moveTo(TIMELINE_PADDING_X + 0.5, 0)
    ctx.lineTo(TIMELINE_PADDING_X + 0.5, height)
    ctx.moveTo(width - TIMELINE_PADDING_X + 0.5, 0)
    ctx.lineTo(width - TIMELINE_PADDING_X + 0.5, height)
    ctx.stroke()
    if (peaks.length) {
      const barWidth = overviewAxisWidth / peaks.length
      for (let index = 0; index < peaks.length; index++) {
        if (peaks[index] < 0) continue
        const barHeight = Math.max(1, peaks[index] * (height - 2))
        ctx.fillStyle = inks.accent
        ctx.fillRect(TIMELINE_PADDING_X + index * barWidth,
          (height - barHeight) / 2, Math.max(1, barWidth), barHeight)
      }
    }
    for (const marker of markers) {
      const x = TIMELINE_PADDING_X + marker.timeSec / duration * (width - TIMELINE_PADDING_X * 2)
      ctx.strokeStyle = marker.color ?? DEFAULT_MARKER_COLOR
      ctx.fillStyle = marker.color ?? DEFAULT_MARKER_COLOR
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(x, 0)
      ctx.lineTo(x, height)
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(x, height / 2, 2, 0, Math.PI * 2)
      ctx.fill()
    }
  }, [inks, peaks, duration, markers, overviewAxisWidth])

  const xToTime = useCallback((clientX: number, element: HTMLDivElement, scroll = scrollLeft, zoomLevel = zoom) => {
    const box = element.getBoundingClientRect()
    const axisWidth = Math.max(1, axisBaseWidth * zoomLevel)
    const contentX = clientX - box.left - element.clientLeft + scroll
    return clamp((contentX - TIMELINE_PADDING_X) / axisWidth * duration, 0, duration)
  }, [axisBaseWidth, duration, scrollLeft, zoom])
  const positionFromClient = xToTime
  const seekFromRuler = (clientX: number) => {
    if (!overview.current || !track.current) return
    onSeek(positionFromClient(clientX, track.current))
  }
  const setZoomAt = useCallback((nextZoom: number, localX: number) => {
    const next = clamp(nextZoom, 1, 20)
    const node = track.current
    if (!node || next === zoom || duration <= 0) return
    const anchoredTime = xToTime(node.getBoundingClientRect().left + localX, node)
    const nextWidth = Math.max(1, node.clientWidth - TIMELINE_PADDING_X * 2) * next + TIMELINE_PADDING_X * 2
    setZoom(next)
    setScrollLeft(clamp(timeToX(anchoredTime, next) - localX, 0, Math.max(0, nextWidth - node.clientWidth)))
  }, [duration, timeToX, xToTime, zoom])
  const zoomBy = (factor: number) => {
    const node = track.current
    if (node) setZoomAt(zoom * factor, node.clientWidth / 2)
  }
  useEffect(() => {
    const node = track.current
    if (!node) return
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault()
      if (event.shiftKey) {
        const horizontalDelta = event.deltaX !== 0 ? event.deltaX : event.deltaY
        setScrollLeft(value => clamp(value + horizontalDelta, 0, maxScroll))
        return
      }
      if (!event.ctrlKey && !event.metaKey) {
        setScrollLeft(value => clamp(value + (event.deltaX !== 0 ? event.deltaX : event.deltaY), 0, maxScroll))
        return
      }
      const box = node.getBoundingClientRect()
      const factor = Math.exp(-event.deltaY * 0.002)
      setZoomAt(zoom * factor, event.clientX - box.left)
    }
    node.addEventListener('wheel', handleWheel, { passive: false })
    return () => node.removeEventListener('wheel', handleWheel)
  }, [contentWidth, maxScroll, setZoomAt, trackWidth, zoom])
  const clearRange = useCallback(() => {
    onRangeChange(null)
    setLoopActive(false)
    onLoopRange(null)
  }, [onLoopRange, onRangeChange])
  const updateLoopForRange = (nextRange: TimelineRange) => {
    if (loopActive) onLoopRange(nextRange.endSec > nextRange.startSec ? nextRange : null)
  }
  const timeForMarker = (timeSec: number) => formatTime(timeSec).replace(/(\.\d{2})\d$/, '$1')

  const beginTrackGesture = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button === 1 || (event.button === 0 && spaceHeld.current)) {
      event.preventDefault()
      gesture.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startTime: 0,
        mode: 'pan',
        startScroll: scrollLeft,
      }
      event.currentTarget.setPointerCapture(event.pointerId)
      return
    }
    if (event.button !== 0) return
    const playheadClientX = event.currentTarget.getBoundingClientRect().left + event.currentTarget.clientLeft +
      timeToX(isPlaying ? engine?.getCurrentTimeSec() ?? liveCurrent.current : liveCurrent.current) - scrollLeft
    if (Math.abs(event.clientX - playheadClientX) <= 10) {
      event.preventDefault()
      scrubbing.current = true
      event.currentTarget.setPointerCapture(event.pointerId)
      onSeek(positionFromClient(event.clientX, event.currentTarget))
      return
    }
    gesture.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startTime: positionFromClient(event.clientX, event.currentTarget),
      mode: 'pending',
      startScroll: scrollLeft,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const moveTrackGesture = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (scrubbing.current) {
      onSeek(positionFromClient(event.clientX, event.currentTarget))
      return
    }
    const active = gesture.current
    if (!active || active.pointerId !== event.pointerId) return
    const distance = event.clientX - active.startX
    if (active.mode === 'pan') {
      setScrollLeft(clamp(active.startScroll - distance, 0, maxScroll))
      return
    }
    const time = positionFromClient(event.clientX, event.currentTarget)
    if (active.mode === 'pending' && Math.abs(distance) >= 4) active.mode = 'range'
    if (active.mode === 'range') {
      const nextRange = { startSec: Math.min(active.startTime, time), endSec: Math.max(active.startTime, time) }
      onRangeChange(nextRange)
      updateLoopForRange(nextRange)
    }
  }
  const endTrackGesture = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (scrubbing.current) {
      scrubbing.current = false
      return
    }
    const active = gesture.current
    if (!active || active.pointerId !== event.pointerId) return
    gesture.current = null
    if (active.mode === 'pending') {
      clearRange()
      onSeek(active.startTime)
    } else if (active.mode === 'range') {
      const time = positionFromClient(event.clientX, event.currentTarget)
      const nextRange = { startSec: Math.min(active.startTime, time), endSec: Math.max(active.startTime, time) }
      onRangeChange(nextRange)
      updateLoopForRange(nextRange)
    }
  }

  const beginOverviewGesture = <T extends HTMLElement,>(event: ReactPointerEvent<T>, mode: OverviewGesture['mode']) => {
    if (event.button !== 0 || !overview.current || duration <= 0) return
    event.preventDefault()
    event.stopPropagation()
    const box = overview.current.getBoundingClientRect()
    const localX = event.clientX - box.left
    let startScroll = scrollLeft
    if (mode === 'move' && (localX / box.width < viewportLeft / 100 || localX / box.width > (viewportLeft + viewportWidth) / 100)) {
      const overviewTime = clamp((localX - TIMELINE_PADDING_X) / Math.max(1, box.width - TIMELINE_PADDING_X * 2) * duration, 0, duration)
      startScroll = clamp(timeToX(overviewTime) - trackWidth / 2, 0, maxScroll)
      setScrollLeft(startScroll)
    }
    overviewGesture.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startZoom: zoom,
      startScroll,
      mode,
      leftTime: clamp((startScroll - TIMELINE_PADDING_X) / timeAxisWidth * duration, 0, duration),
      rightTime: clamp((startScroll + trackWidth - TIMELINE_PADDING_X) / timeAxisWidth * duration, 0, duration),
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const moveOverviewGesture = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = overviewGesture.current
    const node = overview.current
    if (!active || active.pointerId !== event.pointerId || !node) return
    const dx = event.clientX - active.startX
    if (active.mode === 'move') {
      setScrollLeft(clamp(active.startScroll + dx * timeAxisWidth / Math.max(1, node.clientWidth - TIMELINE_PADDING_X * 2), 0, maxScroll))
      return
    }
    const nextVisibleWidth = duration / active.startZoom +
      (active.mode === 'left' ? -dx : dx) * duration / Math.max(1, node.clientWidth - TIMELINE_PADDING_X * 2)
    const nextZoom = clamp(duration / Math.max(duration / 20, nextVisibleWidth), 1, 20)
    const nextWidth = Math.max(1, trackWidth - TIMELINE_PADDING_X * 2) * nextZoom + TIMELINE_PADDING_X * 2
    const nextAxisWidth = Math.max(1, nextWidth - TIMELINE_PADDING_X * 2)
    const nextScroll = active.mode === 'left'
      ? active.rightTime / duration * nextAxisWidth - trackWidth + TIMELINE_PADDING_X * 2
      : active.leftTime / duration * nextAxisWidth
    setZoom(nextZoom)
    setScrollLeft(clamp(nextScroll, 0, Math.max(0, nextWidth - trackWidth)))
  }
  const endOverviewGesture = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (overviewGesture.current?.pointerId === event.pointerId) overviewGesture.current = null
  }

  const beginScrub = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    const playheadClientX = track.current
      ? track.current.getBoundingClientRect().left + track.current.clientLeft +
        timeToX(isPlaying ? engine?.getCurrentTimeSec() ?? liveCurrent.current : liveCurrent.current) - scrollLeft
      : Number.POSITIVE_INFINITY
    if (Math.abs(event.clientX - playheadClientX) <= 10) event.stopPropagation()
    scrubbing.current = true
    event.currentTarget.setPointerCapture(event.pointerId)
    seekFromRuler(event.clientX)
  }
  const moveScrub = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (scrubbing.current) seekFromRuler(event.clientX)
  }
  const endScrub = () => { scrubbing.current = false }

  const moveMarker = (event: ReactPointerEvent<HTMLButtonElement>, marker: TimelineMarker) => {
    const active = markerDrag.current
    if (!active || active.pointerId !== event.pointerId || active.id !== marker.id) return
    const fps = engine?.config?.fps ?? 50
    const time = Math.round(positionFromClient(event.clientX, track.current ?? event.currentTarget.parentElement as HTMLDivElement) * fps) / fps
    onMarkerTimeChange(marker.id, time)
    setDragTime(time)
    setHoverTip({ marker, x: event.clientX, y: event.clientY })
    suppressMarkerClick.current = true
  }
  const beginMarkerDrag = (event: ReactPointerEvent<HTMLButtonElement>, marker: TimelineMarker) => {
    const markerIds = targetMarkerIds.includes(marker.id) ? targetMarkerIds : [marker.id]
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    markerDrag.current = { id: marker.id, pointerId: event.pointerId }
    setDragMarkerId(marker.id)
    onMarkerDragStart(marker.id, markerIds)
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const endMarkerDrag = (event: ReactPointerEvent<HTMLButtonElement>, marker: TimelineMarker) => {
    if (markerDrag.current?.pointerId !== event.pointerId || markerDrag.current.id !== marker.id) return
    markerDrag.current = null
    setDragMarkerId(null)
    onMarkerDragEnd()
    setDragTime(null)
    setTimeout(() => { suppressMarkerClick.current = false }, 0)
  }
  const showMarkerContextMenu = (event: ReactMouseEvent<HTMLButtonElement>, marker: TimelineMarker) => {
    event.preventDefault()
    event.stopPropagation()
    setHoverTip(null)
    setContextMenu({ marker, x: clamp(event.clientX, 0, window.innerWidth - 180), y: clamp(event.clientY, 0, window.innerHeight - 90) })
  }
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || !pointerInside.current || event.defaultPrevented ||
          event.target instanceof HTMLElement && (event.target.isContentEditable ||
            event.target.closest('.resource-shell, .gm-tree-panel, .studio-explorer-menu, input, textarea, select, [data-game-input="true"]'))) return
      spaceHeld.current = true
      event.preventDefault()
      event.stopPropagation()
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') spaceHeld.current = false
    }
    const onOutsidePointer = (event: PointerEvent) => {
      if (contextMenu && event.target instanceof Node && !document.querySelector('.marker-context-menu')?.contains(event.target)) setContextMenu(null)
    }
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setContextMenu(null)
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('pointerdown', onOutsidePointer)
    window.addEventListener('keydown', onEscape)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('pointerdown', onOutsidePointer)
      window.removeEventListener('keydown', onEscape)
    }
  }, [contextMenu])

  const toggleLoop = () => {
    if (!range || range.endSec <= range.startSec) return
    const enabled = !loopActive
    setLoopActive(enabled)
    onLoopRange(enabled ? range : null)
  }
  return <>
    <div className="timeline-header">
      <div className="timeline-heading"><span className="section-icon">▥</span><strong>타임라인</strong><span className="heading-sub">TIMELINE</span></div>
      <div className="timeline-header-right">
        {headerActions}
        <div className="timeline-tools">
          <button onClick={() => zoomBy(1 / 1.25)} aria-label="축소" disabled={zoom <= 1}>−</button>
          <span>{zoom.toFixed(1)}x</span>
          <button onClick={() => zoomBy(1.25)} aria-label="확대" disabled={zoom >= 20}>＋</button>
          <button onClick={() => { setZoom(1); setScrollLeft(0) }}>Fit</button>
          {range && <div className="range-actions">
            <strong>선택 {rangeMarkers.length}개</strong>
            <button onClick={() => onDeleteRange(rangeMarkers.map(marker => marker.id))} disabled={!rangeMarkers.length}>🗑 일괄 삭제</button>
            <input aria-label="일괄 이동 초" type="number" step="0.1" value={moveDelta} onChange={event => setMoveDelta(event.target.value)} />
            <button onClick={() => {
              const delta = Number(moveDelta)
              if (Number.isFinite(delta)) onMoveRange(rangeMarkers.map(marker => marker.id), delta)
            }}>⏩ 이동</button>
            <div className="range-color-swatches" aria-label="선택 마커 색상 변경">
              {MARKER_COLOR_PALETTE.map(color => <button key={color} type="button" title={`색상 ${color}`}
                aria-label={`범위 마커 색상 ${color}`} style={{ backgroundColor: color }}
                disabled={!rangeMarkers.length} onClick={() => onColorRange(rangeMarkers.map(marker => marker.id), color)} />)}
            </div>
            <button className={loopActive ? 'active' : ''} onClick={toggleLoop} disabled={range.endSec <= range.startSec}>🔁 루프</button>
            <button onClick={clearRange}>해제</button>
          </div>}
        </div>
      </div>
    </div>
    <div className="timeline-area" onPointerEnter={() => { pointerInside.current = true }} onPointerLeave={() => { pointerInside.current = false }}>
    <div ref={overview} className="overview-scrollbar" onPointerDown={event => beginOverviewGesture(event, 'move')}
      onPointerMove={moveOverviewGesture} onPointerUp={endOverviewGesture} onPointerCancel={endOverviewGesture}>
      <canvas ref={overviewCanvas} width={900} height={18} aria-hidden="true" />
      <div className="overview-window" style={{ left: `${viewportLeft}%`, width: `${viewportWidth}%` }}>
        <button className="overview-handle left" aria-label="보이는 구간 시작 조절" onPointerDown={event => beginOverviewGesture(event, 'left')} />
        <button className="overview-handle right" aria-label="보이는 구간 끝 조절" onPointerDown={event => beginOverviewGesture(event, 'right')} />
      </div>
    </div>
    <div className="ruler" onPointerDown={beginScrub} onPointerMove={moveScrub} onPointerUp={endScrub} onPointerCancel={endScrub}>
      <div className="ruler-content" style={{ width: `${contentWidth}px`, transform: `translateX(-${scrollLeft}px)` }}>
        <div className="timeline-edge-gutter left" />
        <div className="timeline-edge-gutter right" style={{ left: `${contentWidth - TIMELINE_PADDING_X}px` }} />
        {rulerMarks.map(time => <span key={time} style={{ left: timeToPercent(time) }}>{formatTime(time).slice(0, 5)}</span>)}
      </div>
    </div>
    <div ref={track} className="track" onPointerDown={beginTrackGesture} onPointerMove={moveTrackGesture}
      onPointerUp={endTrackGesture} onPointerCancel={endTrackGesture}
      onContextMenu={event => event.preventDefault()} role="slider" aria-label="타임라인 위치"
      aria-valuemin={0} aria-valuemax={duration} aria-valuenow={current} tabIndex={0}>
      <div className="track-content" style={{ width: `${contentWidth}px`, transform: `translateX(-${scrollLeft}px)` }}>
        <div className="timeline-edge-gutter left" />
        <div className="timeline-edge-gutter right" style={{ left: `${contentWidth - TIMELINE_PADDING_X}px` }} />
        {range && <div className="range-highlight" style={{ left: timeToPercent(range.startSec), width: timeToPercentWidth(range.startSec, range.endSec) }} />}
        <div className="marker-lane">
          {markers.map(marker => {
            const inRange = rangeMarkers.some(item => item.id === marker.id)
            const selected = marker.id === selectedId
            const targeted = targetMarkerIds.includes(marker.id)
            return <button key={marker.id} className={`marker-pin ${selected ? 'selected' : ''} ${targeted ? 'targeted' : ''} ${inRange ? 'in-range' : ''} ${recentlyAddedMarkerId === marker.id ? 'recently-added' : ''}`}
              style={{ left: timeToPercent(marker.timeSec), color: marker.color ?? DEFAULT_MARKER_COLOR }}
              aria-label={`${marker.name} · ${timeForMarker(marker.timeSec)}`}
              onPointerDown={event => beginMarkerDrag(event, marker)}
              onPointerMove={event => {
                if (markerDrag.current?.id === marker.id) moveMarker(event, marker)
                else setHoverTip({ marker, x: event.clientX, y: event.clientY })
              }}
              onPointerUp={event => endMarkerDrag(event, marker)}
              onPointerCancel={event => endMarkerDrag(event, marker)}
              onPointerEnter={event => setHoverTip({ marker, x: event.clientX, y: event.clientY })}
              onPointerLeave={() => { if (!markerDrag.current) setHoverTip(null) }}
              onClick={event => {
                event.stopPropagation()
                setHoverTip(null)
                if (!suppressMarkerClick.current) onMarker(marker, event.ctrlKey || event.metaKey)
              }}
              onContextMenu={event => showMarkerContextMenu(event, marker)}>
              <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M8 1.5 14 7.5 8 14.5 2 7.5Z" />
              </svg>
            </button>
          })}
        </div>
        <canvas ref={canvas} width={1200} height={88} className="waveform" />
        {!peaks.length && <span className="wave-empty" aria-live="polite">
          {loadStatus.loadPhase === 'decoding' ? 'BGM 로딩 중...' : emptyAudioLabel ?? '오디오를 업로드하면 파형이 표시됩니다'}
        </span>}
        <div ref={playheadRef} className="playhead-wrapper" style={{ left: 0 }}>
          <div className="playhead" style={{ left: 0 }}><i /></div>
          <div className="playhead-hit-zone" style={{ left: 0 }}
          onPointerDown={event => {
            if (event.button !== 0) return
            event.preventDefault()
            event.stopPropagation()
            scrubbing.current = true
            event.currentTarget.setPointerCapture(event.pointerId)
            seekFromRuler(event.clientX)
          }}
          onPointerMove={event => { if (scrubbing.current) seekFromRuler(event.clientX) }}
          onPointerUp={event => { event.stopPropagation(); scrubbing.current = false }}
          onPointerCancel={() => { scrubbing.current = false }} />
        </div>
      </div>
      {loadStatus.loadPhase === 'decoding' && <div className="waveform-loading" role="status">
        <span className="waveform-spinner" aria-hidden="true" />
        <span>🎵 BGM 로딩 중입니다...</span>
      </div>}
    </div>
    {hoverTip && !contextMenu && createPortal(<div className="marker-tooltip" style={{
      left: clamp(hoverTip.x + 12, 8, Math.max(8, window.innerWidth - Math.min(320, Math.max(0, window.innerWidth - 16)) - 8)),
      top: clamp(hoverTip.y - 30, 8, Math.max(8, window.innerHeight - 34)),
    }}>
      {hoverTip.marker.name} · {timeForMarker(dragMarkerId === hoverTip.marker.id && dragTime !== null ? dragTime : hoverTip.marker.timeSec)}
    </div>, document.body)}
    {contextMenu && createPortal(<div className="marker-context-menu" style={{ left: contextMenu.x, top: contextMenu.y }} onPointerDown={event => event.stopPropagation()}>
      <button onClick={() => {
        onDeleteMarker(contextMenu.marker.id)
        setContextMenu(null)
      }} disabled={contextMenu.marker.timeSec === 0}>🗑️ 마커 삭제</button>
      <button onClick={() => {
        onMarker(contextMenu.marker)
        setContextMenu(null)
      }}>⏩ 이 위치로 이동</button>
    </div>, document.body)}
    </div>
  </>
}
