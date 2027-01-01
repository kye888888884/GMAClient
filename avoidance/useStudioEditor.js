import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DEFAULT_MARKER_COLOR, sortMarkersByTime } from '../studio/src/types/timeline'
import { formatTime as timecode } from '../studio/src/utils/time'
import { timelineEnabled } from '../studio/src/gml/roomTimelines'
import { engineKey, newRoomTimeline, showTimeline, updateNativeProject } from "./nativeProject.js"
import { useStudioTransport } from "./useStudioTransport.js"
import { useStudioKeys, useStudioPlaybackCapture } from "./useStudioKeys.js"

// A marker drag can fire at pointer frequency. Keep the source text, assets
// and other rooms shared across edits, and leave the undo snapshot untouched.
const editMarkers = p => ({...p,markers:p.markers.map(marker=>({...marker}))})

export function useStudioEditor(local) {
  const [project, setProject] = useState(local.initial)
  const projectRef = useRef(project)
  const {fps} = project
  const roomInfo = local.roomInfo

  const editGroup = useRef({ path: '', time: 0 })
  const [selectedId, setSelectedId] = useState(project.markers[0].id)
  // The timeline defaults to its first marker even before the user selects one.
  const [inspectedId, setInspectedId] = useState(null)
  const [multiSelectedIds, setMultiSelectedIds] = useState(null)
  const [revealMarkerId, setRevealMarkerId] = useState(null)
  const [revealMarkerRequest, setRevealMarkerRequest] = useState(0)
  const [toasts, setToasts] = useState([])
  const [copiedMarkerCount, setCopiedMarkerCount] = useState(0)
  const pushToast = useCallback((message, type = 'info') => {
    const toast = { id: crypto.randomUUID(), message, type }
    setToasts(current => [...current, toast].slice(-5))
  }, [])
  const dismissToast = useCallback((id) => {
    setToasts(current => current.filter(toast => toast.id !== id))
  }, [])
  const copyToastMessage = useCallback(async (message) => {
    try {
      await navigator.clipboard.writeText(message)
      pushToast('메시지가 복사되었습니다.', 'success')
    } catch {
      pushToast('메시지 복사에 실패했습니다.', 'error')
    }
  }, [pushToast])
  const setNotice = useCallback((message) => {
    const type = /실패|수 없습니다|못했습니다|오류/.test(message) ? 'error'
      : /주의|건너뛰|경계/.test(message) ? 'warning'
        : /완료|저장했습니다|불러왔습니다|추가했습니다|복사됨|복제됨|붙여넣기 완료/.test(message) ? 'success' : 'info'
    pushToast(message, type)
  }, [pushToast])
  const [recentlyAddedMarkerId, setRecentlyAddedMarkerId] = useState(null)
  const markerFlashTimer = useRef(null)
  const addMarkerRef = useRef(() => {})
  const [loopRange, setLoopRange] = useState(null)
  const [rangeSelection, setRangeSelection] = useState(null)
  const undoStack = useRef([])
  const redoStack = useRef([])
  const [historyState,setHistoryState] = useState({ undo: false, redo: false })
  const syncHistory = useCallback(() => {
    const undo = !!undoStack.current.length, redo = !!redoStack.current.length
    setHistoryState(last => last.undo === undo && last.redo === redo ? last : {undo,redo})
  }, [])
  const markerDragSnapshot = useRef(null)
  const markerDragIds = useRef([])
  const copiedMarkersRef = useRef([])
  const selected = project.markers.find(m => m.id === selectedId) ?? project.markers[0]
  const rangeMarkers = useMemo(() => rangeSelection
    ? project.markers.filter(marker => marker.timeSec >= rangeSelection.startSec && marker.timeSec <= rangeSelection.endSec)
    : project.markers.filter(marker => multiSelectedIds?.includes(marker.id)),
  [rangeSelection, project.markers, multiSelectedIds])
  const targetMarkers = useMemo(() => rangeSelection || multiSelectedIds !== null
    ? rangeMarkers : selected ? [selected] : [], [multiSelectedIds, rangeMarkers, rangeSelection, selected])
  const resetSelection = useCallback((id) => {
    markerDragSnapshot.current = null
    setSelectedId(id)
    setInspectedId(null)
    setRangeSelection(null)
    setMultiSelectedIds(null)
    setRecentlyAddedMarkerId(null)
    setRevealMarkerId(null)
    setLoopRange(null)
  }, [])

  const playbackShortcut = useStudioPlaybackCapture()
  const transport = useStudioTransport({provider:local.provider,project,projectRef,setProject,resetSelection,setNotice,loopRange,setLoopRange})
  const {activeRoomRef,engine,applyEngine,duration,jump,frame,setFrame,canMove} = transport

  const inspectMarker = useCallback(id => {
    setSelectedId(id)
    setInspectedId(id)
    transport.setPreviewOptionsOpen(false)
  }, [transport.setPreviewOptionsOpen])

  const updateProject = useCallback((draft, recordHistory=true, typing) => {
    const current = projectRef.current
    const room = activeRoomRef.current
    let next = updateNativeProject(current,draft,room,roomInfo)
    if (engineKey(next) !== engineKey(current)) next = showTimeline(next,next.gml.room)
    else if (timelineEnabled(current,room) !== timelineEnabled(next,room)) resetSelection(next.markers[0].id)
    const changed = (key) => current[key] !== next[key] &&
      JSON.stringify(current[key]) !== JSON.stringify(next[key])
    const now = performance.now()
    const coalesce = !!typing && typing === editGroup.current.path && now - editGroup.current.time < 750
    editGroup.current = { path: typing ?? '', time: now }
    if (recordHistory && !coalesce && (['gml', 'bpm', 'beatOffsetSec', 'seed', 'title', 'markers', 'roomTimelines', 'preview']).some(changed)) {
      undoStack.current.push(current)
      if (undoStack.current.length > 25) undoStack.current.shift()
      redoStack.current = []
    }
    syncHistory()
    projectRef.current = next
    setProject(next)
    applyEngine(next,current,{typing})
  }, [syncHistory, roomInfo, applyEngine, activeRoomRef, resetSelection])

  // External saves share the same worker path. Never let an old debounced
  // edit or an undo record overwrite a newer disk snapshot.
  useLayoutEffect(() => local.attach({
    read: () => projectRef.current,
    replace(next,resources) {
      const previous = projectRef.current
      if (next !== previous) {
        undoStack.current = []
        redoStack.current = []
        editGroup.current = {path:'',time:0}
        markerDragSnapshot.current = null
        syncHistory()
        if (engineKey(next) !== engineKey(previous)) next = showTimeline(next,next.gml.room)
        else if (next.timelineRoom !== activeRoomRef.current) next = showTimeline(next,activeRoomRef.current)
        if (next.timelineRoom !== previous.timelineRoom || next.markers !== previous.markers)
          resetSelection(next.markers[0].id)
        projectRef.current = next
        setProject(next)
      }
      applyEngine(next,previous,{resources})
    },
  }),[local.attach,applyEngine,syncHistory,resetSelection,activeRoomRef])

  const updateGml = (value, path) => {
    if (value.instances.some(i => !i.nativeId)) {
      value = { ...value, instances: value.instances.map(i => i.nativeId ? i :
        { ...i, nativeId: 'inst_' + crypto.randomUUID().slice(0,8).toUpperCase() }) }
    }
    updateProject({ ...projectRef.current, gml: value },true,path)
  }
  const setPreview = preview => updateProject({...projectRef.current,preview})
  const setRooms = rooms => {
    const p = projectRef.current
    const selected = new Set(rooms)
    const tracks = p.roomTimelines.map(t=>({...t,enabled:selected.has(t.room)}))
    const known = new Set(tracks.map(t=>t.room))
    for (const room of local.rooms) {
      if (!known.has(room)) tracks.push({...newRoomTimeline(room,p.timelineDefaults),enabled:selected.has(room)})
    }
    updateProject(showTimeline({...p,roomTimelines:tracks}, activeRoomRef.current))
  }
  const setSeed = seed => updateProject({...projectRef.current,seed})

  const restoreHistory = useCallback((snapshot) => {
    updateProject(showTimeline(snapshot,activeRoomRef.current),false)
    const markers = projectRef.current.markers
    if (!markers.some(marker => marker.id === selectedId)) {
      setSelectedId(markers[0].id)
      setInspectedId(null)
    }
  }, [selectedId, updateProject])
  const undoTimeline = useCallback(() => {
    const previous = undoStack.current.pop()
    if (!previous) return
    redoStack.current.push(projectRef.current)
    restoreHistory(previous)
    setNotice('실행 취소했습니다.')
  }, [restoreHistory, setNotice])
  const redoTimeline = useCallback(() => {
    const next = redoStack.current.pop()
    if (!next) return
    undoStack.current.push(projectRef.current)
    restoreHistory(next)
    setNotice('다시 실행했습니다.')
  }, [restoreHistory, setNotice])
  const deleteMarkers = useCallback((markerIds) => {
    const ids = new Set(markerIds)
    const protectedStart = projectRef.current.markers.find(marker => marker.timeSec === 0)
    if (protectedStart && ids.has(protectedStart.id)) {
      ids.delete(protectedStart.id)
      setNotice('0초 시작 마커는 삭제할 수 없어 선택에서 제외했습니다.')
    }
    const removed = projectRef.current.markers.filter(marker => ids.has(marker.id))
    if (!removed.length || removed.length === projectRef.current.markers.length) return
    const next = { ...projectRef.current, markers: projectRef.current.markers.filter(marker => !ids.has(marker.id)) }
    updateProject(next)
    if (ids.has(selectedId)) {
      setSelectedId(next.markers[0].id)
      setInspectedId(null)
    }
    setNotice(`${removed.length}개의 마커를 삭제했습니다.`)
  }, [selectedId, updateProject, setNotice])

  const copySelectedMarkers = useCallback(() => {
    if (!targetMarkers.length) return
    copiedMarkersRef.current = [...targetMarkers]
      .sort((a, b) => a.timeSec - b.timeSec)
      .map(marker => structuredClone(marker))
    setCopiedMarkerCount(copiedMarkersRef.current.length)
    pushToast(`마커 ${copiedMarkersRef.current.length}개 복사됨`, 'success')
  }, [pushToast, targetMarkers])
  const pasteCopiedMarkers = useCallback(() => {
    if (!copiedMarkersRef.current.length) return
    const current = projectRef.current
    const copied = copiedMarkersRef.current
    const baseFrame = Math.round(copied[0].timeSec * fps)
    const targetFrame = engine.current?.getCurrentFrame() ?? 0
    const lastFrame = Math.round(duration * fps)
    const pasted = copied.map(marker => ({
      ...structuredClone(marker),
      id: crypto.randomUUID(),
      timeSec: Math.min(lastFrame, targetFrame + Math.round(marker.timeSec * fps) - baseFrame) / fps,
      events: (marker.events ?? []).map(event => ({ ...structuredClone(event), id: crypto.randomUUID() })),
    }))
    try {
      updateProject({ ...current, markers: sortMarkersByTime([...current.markers, ...pasted]) })
    } catch (error) {
      pushToast(`마커를 붙여넣을 수 없습니다. ${error instanceof Error ? error.message : String(error)}`, 'error')
      return
    }
    if (pasted.length === 1) inspectMarker(pasted[0].id)
    else {
      setSelectedId(pasted[0].id)
      setInspectedId(null)
    }
    setMultiSelectedIds(pasted.map(marker => marker.id))
    setRangeSelection(null)
    setFrame(engine.current?.getCurrentFrame() ?? frame)
    pushToast(`마커 ${pasted.length}개 붙여넣기 완료 (${timecode(pasted[0].timeSec)})`, 'success')
  }, [duration, frame, fps, engine, setFrame, pushToast, updateProject, inspectMarker])

  const addMarker = () => {
    if (!canMove()) return
    const rawTime = engine.current.getCurrentTimeSec()
    if (projectRef.current.markers.some(marker => Math.round(marker.timeSec * fps) === Math.round(rawTime * fps))) {
      setNotice('현재 프레임에 이미 마커가 있습니다.')
      return
    }
    const time = Math.round(rawTime * fps) / fps
    const next = editMarkers(projectRef.current)
    const nextNumber = next.markers.reduce((max, item) => Math.max(max, Number(/^마커 (\d+)$/.exec(item.name)?.[1] ?? 0)), 0) + 1
    const marker = { id: crypto.randomUUID(), name: `마커 ${nextNumber}`, timeSec: time, color: DEFAULT_MARKER_COLOR, events: [] }
    next.markers.push(marker); next.markers.sort((a, b) => a.timeSec - b.timeSec)
    updateProject(next)
    setMultiSelectedIds(null)
    inspectMarker(marker.id)
    setRecentlyAddedMarkerId(marker.id)
    if (markerFlashTimer.current) clearTimeout(markerFlashTimer.current)
    markerFlashTimer.current = setTimeout(() => setRecentlyAddedMarkerId(null), 300)
    setNotice(`${marker.name}을 ${timecode(time)}에 추가했습니다.`)
  }
  useLayoutEffect(() => { addMarkerRef.current = addMarker })
  useEffect(() => () => {
    if (markerFlashTimer.current) clearTimeout(markerFlashTimer.current)
  }, [])
  const beginMarkerDrag = (markerId, markerIds) => {
    markerDragSnapshot.current = projectRef.current
    markerDragIds.current = markerIds
    if (markerIds.length < 2 || !(multiSelectedIds?.includes(markerId))) {
      setSelectedId(markerId)
    }
  }
  const changeMarkerTime = (markerId, timeSec) => {
    const snapshot = markerDragSnapshot.current
    const selectedIds = new Set(markerDragIds.current)
    const source = snapshot?.markers.find(item => item.id === markerId)
    if (!snapshot || !source) return
    const dragged = snapshot.markers.filter(item => selectedIds.has(item.id))
    if (!dragged.length || dragged[0].timeSec === 0) return
    const requested = Math.round(timeSec * fps) - Math.round(source.timeSec * fps)
    const min = -Math.round(dragged[0].timeSec * fps)
    const max = Math.round(duration * fps) - Math.round(dragged.at(-1).timeSec * fps)
    const deltaFrames = Math.max(min, Math.min(max, requested))
    const next = editMarkers(snapshot)
    for (const marker of next.markers) {
      if (deltaFrames && selectedIds.has(marker.id)) marker.timeSec = (Math.round(marker.timeSec * fps) + deltaFrames) / fps
    }
    try { updateProject(next, false) }
    catch (error) { setNotice(error instanceof Error ? error.message : String(error)) }
  }
  const endMarkerDrag = () => {
    const previous = markerDragSnapshot.current
    markerDragSnapshot.current = null
    const dragged = markerDragIds.current
    markerDragIds.current = []
    if (!previous || JSON.stringify(previous.markers) === JSON.stringify(projectRef.current.markers)) return
    if (dragged.length === 1) {
      setMultiSelectedIds(null)
      inspectMarker(dragged[0])
    }
    undoStack.current.push(previous)
    if (undoStack.current.length > 25) undoStack.current.shift()
    redoStack.current = []
    syncHistory()
  }
  const moveMarkers = (markerIds, deltaSec) => {
    const ids = new Set(markerIds)
    const next = editMarkers(projectRef.current)
    const protectedStart = next.markers.find(marker => marker.timeSec === 0)
    if (protectedStart && ids.has(protectedStart.id)) {
      setNotice('0초 시작 마커는 이동할 수 없어 일괄 이동을 취소했습니다.')
      return
    }
    const deltaFrames = Math.round(deltaSec * fps)
    if (!Number.isFinite(deltaFrames) || deltaFrames === 0) return
    for (const marker of next.markers) {
      if (ids.has(marker.id)) marker.timeSec = Math.max(0, Math.round(marker.timeSec * fps + deltaFrames) / fps)
    }
    try {
      updateProject(next)
      setNotice(`${ids.size}개 마커를 ${deltaFrames}프레임 이동했습니다.`)
    } catch (error) {
      setNotice(`일괄 이동을 적용할 수 없습니다: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const selectMarker = (marker, extendSelection = false) => {
    if (extendSelection) {
      setInspectedId(null)
      setRangeSelection(null)
      setMultiSelectedIds(current => {
        const selectedIds = current ?? [selectedId]
        return selectedIds.includes(marker.id)
          ? selectedIds.filter(id => id !== marker.id)
          : [...selectedIds, marker.id]
      })
      setSelectedId(marker.id)
      return
    }
    setMultiSelectedIds(null)
    inspectMarker(marker.id)
    void jump(marker.timeSec)
  }
  const setMarkerFrame = (id, requested) => {
    const current = projectRef.current
    const marker = current.markers.find(item => item.id === id)
    if (!marker || marker.timeSec === 0 || current.timelineRoom !== activeRoomRef.current) return
    const target = requested ?? engine.current?.getCurrentFrame()
    const last = Math.round(duration * current.fps)
    if (!Number.isInteger(target) || target < 0 || target > last) {
      setNotice(`재생 위치는 0~${last} 프레임 범위로 입력해 주세요.`)
      return
    }
    // Preserve the original seconds for untouched markers after an FPS change.
    const timeSec = target === Math.round(marker.timeSec * current.fps) ? marker.timeSec : target / current.fps
    if (timeSec !== marker.timeSec) {
      const markers = current.markers.map(item => item.id === id ? { ...item, timeSec } : item)
      try { updateProject({ ...current, markers }) }
      catch (error) { setNotice('이동 실패 · ' + error.message); return }
    }
    setRevealMarkerId(id)
    setRevealMarkerRequest(value => value + 1)
    if (requested != null) void jump(timeSec)
  }
  const updateMarkerColors = (markerIds, color) => {
    if (!/^#[0-9a-f]{6}$/i.test(color) || markerIds.length === 0) return
    const ids = new Set(markerIds)
    const next = editMarkers(projectRef.current)
    let changed = false
    for (const marker of next.markers) {
      if (ids.has(marker.id) && (marker.color ?? DEFAULT_MARKER_COLOR) !== color) {
        marker.color = color
        changed = true
      }
    }
    if (!changed) return
    try { updateProject(next) }
    catch (error) { setNotice(`마커 색상을 변경할 수 없습니다: ${error instanceof Error ? error.message : String(error)}`) }
  }
  const updateMarkerName = useCallback((name) => {
    const markerName = name.trim() || '마커'
    const next = editMarkers(projectRef.current)
    const marker = next.markers.find(item => item.id === selectedId)
    if (!marker || marker.name === markerName) return
    marker.name = markerName
    try { updateProject(next) }
    catch (error) { setNotice(`수정 실패 · ${error instanceof Error ? error.message : String(error)}`) }
  }, [selectedId, updateProject, setNotice])

  useStudioKeys({transport,playbackShortcut,projectRef,addMarkerRef,copySelectedMarkers,pasteCopiedMarkers,deleteMarkers,
    setMultiSelectedIds,setSelectedId:inspectMarker,setRevealMarkerId,setRevealMarkerRequest,targetMarkers,undoTimeline,redoTimeline,selectedId})
  const inspected = selected.id === inspectedId ? selected : null
  return {project,transport,toasts,setNotice,dismissToast,copyToastMessage,historyState,undoTimeline,redoTimeline,
    setPreview,setRooms,setSeed,selected,updateGml,updateMarkerName,addMarker,copySelectedMarkers,pasteCopiedMarkers,
    copiedMarkerCount,targetMarkers,recentlyAddedMarkerId,selectedId,revealMarkerId,revealMarkerRequest,selectMarker,
    beginMarkerDrag,changeMarkerTime,endMarkerDrag,deleteMarkers,moveMarkers,updateMarkerColors,rangeSelection,
    setRangeSelection,setLoopRange,inspected,closeInspector:()=>setInspectedId(null),setMarkerFrame}
}
