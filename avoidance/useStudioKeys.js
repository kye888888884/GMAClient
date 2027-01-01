import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'

const playbackKeys = new Set(['Space','Comma','Period','KeyR','KeyM'])

// Register once before LiveSession attaches its window capture listeners.
// Keep ownership through keyup, even when Ctrl is released first.
export function useStudioPlaybackCapture() {
  const shortcut = useRef(null)
  useLayoutEffect(() => {
    const held = new Set()
    const intercept = e => {
      if (held.has(e.code)) {
        if (e.type === 'keyup') held.delete(e.code)
        e.preventDefault()
        e.stopImmediatePropagation()
        return
      }
      if (e.type !== 'keydown' || !e.ctrlKey || e.altKey || e.shiftKey || e.metaKey ||
          !playbackKeys.has(e.code) || e.repeat || e.isComposing || e.defaultPrevented ||
          !shortcut.current || document.hidden || document.querySelector('dialog[open], [aria-modal="true"]')) return
      const focus = document.activeElement
      if (focus?.isContentEditable || focus?.closest('input,textarea,select,.cm-editor,.project-hub,.studio-explorer-menu,.resource-shell,.resource-quick-open,[data-shell-tools]')) return
      e.preventDefault()
      e.stopImmediatePropagation()
      held.add(e.code)
      shortcut.current(e.code)
    }
    const clear = () => held.clear()
    const types = ['keydown','keypress','keyup']
    for (const type of types) window.addEventListener(type,intercept,true)
    window.addEventListener('blur',clear)
    return () => {
      for (const type of types) window.removeEventListener(type,intercept,true)
      window.removeEventListener('blur',clear)
      clear()
    }
  }, [])
  return shortcut
}

function currentMarkerIndex({markers,fps}, frame) {
  return markers.findLastIndex(marker=>Math.round(marker.timeSec*fps)<=frame)
}

export function useStudioKeys({transport,playbackShortcut,projectRef,addMarkerRef,copySelectedMarkers,pasteCopiedMarkers,deleteMarkers,
  setMultiSelectedIds,setSelectedId,setRevealMarkerId,setRevealMarkerRequest,targetMarkers,undoTimeline,redoTimeline,selectedId}) {
  const {engine,playingRef,play,pause,jump,unlockSfx,canMove,previewWrap,timelineDock,live} = transport
  const visitMarker = useCallback(delta => {
    const project = projectRef.current
    const index = currentMarkerIndex(project,engine.current.getCurrentFrame())
    const target = project.markers[index + delta]
    if (!target) {
      if (delta === 0) void jump(0,true)
      return
    }
    setMultiSelectedIds(null)
    setSelectedId(target.id)
    setRevealMarkerId(target.id)
    setRevealMarkerRequest(request=>request+1)
    void jump(target.timeSec,delta === 0)
  }, [engine,projectRef,jump,setMultiSelectedIds,setSelectedId,setRevealMarkerId,setRevealMarkerRequest])

  useLayoutEffect(() => {
    playbackShortcut.current = code => {
      if (!engine.current) return
      unlockSfx()
      if (code === 'Space') {
        if (playingRef.current) pause({keepFocus:true})
        else void play()
      } else if (canMove()) {
        if (code === 'KeyM') addMarkerRef.current()
        else visitMarker(code === 'Comma' ? -1 : code === 'Period' ? 1 : 0)
      }
    }
  })

  useEffect(() => {
    const down = e => {
      if (e.defaultPrevented || document.hidden || document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return
      const focus = document.activeElement
      if (focus?.isContentEditable || focus?.closest('input,textarea,select,.cm-editor,.project-hub,.gm-tree-panel,.studio-explorer-menu')) return
      const player = engine.current
      if (!player) return
      unlockSfx()
      const {preview,markers} = projectRef.current
      if (e.ctrlKey || e.metaKey) {
        if (e.altKey) return
        if (e.code === 'KeyZ' || e.code === 'KeyY') {
          e.preventDefault()
          if (e.shiftKey || e.code === 'KeyY') redoTimeline()
          else undoTimeline()
        } else if (canMove() && !e.shiftKey) {
          if (e.code === 'KeyC' && !window.getSelection()?.toString() && targetMarkers.length) {
            e.preventDefault()
            copySelectedMarkers()
          } else if (e.code === 'KeyV') {
            e.preventDefault()
            pasteCopiedMarkers()
          } else if (['ArrowLeft','ArrowRight'].includes(e.code) &&
              (previewWrap.current?.contains(focus) || timelineDock.current?.contains(focus))) {
            e.preventDefault()
            visitMarker(e.code === 'ArrowLeft' ? -1 : 1)
          }
        }
        return
      }
      if (e.altKey || focus?.closest('.local-toolbar, .project-options, .studio-marker-inspector')) return
      if (e.code === 'Space') {
        e.preventDefault()
        if (!e.repeat) playingRef.current ? pause() : void play()
      } else if (!e.shiftKey && e.code === 'Tab' && preview.teleport && live.current?.movePlayerToPointer()) {
        e.preventDefault()
      } else if (!e.shiftKey && e.code === 'KeyT' && preview.revive && player.getGmlStatus().dead) {
        e.preventDefault()
        if (e.repeat) return
        player.revivePlayerInPlace(0)
        if (!playingRef.current) void play()
      } else if (canMove() && !e.shiftKey && ['KeyM','KeyR','Delete','Backspace'].includes(e.code)) {
        e.preventDefault()
        if (e.repeat) return
        if (e.code === 'KeyM') addMarkerRef.current()
        else if (e.code === 'KeyR') void jump(markers[currentMarkerIndex(projectRef.current,player.getCurrentFrame())]?.timeSec ?? 0,true)
        else deleteMarkers([selectedId])
      } else {
        if (e.code.startsWith('Arrow')) e.preventDefault()
        player.setKey(e.code,true)
      }
    }
    const up = e => engine.current?.setKey(e.code,false)
    const blur = () => engine.current?.clearKeys()
    const onFocus = event => {
      if (event.target.closest?.('.resource-shell')) blur()
    }
    window.addEventListener('focusin',onFocus)
    window.addEventListener('keydown',down)
    window.addEventListener('keyup',up)
    window.addEventListener('blur',blur)
    window.addEventListener('pointerdown',unlockSfx)
    return () => {
      window.removeEventListener('focusin',onFocus)
      window.removeEventListener('keydown',down)
      window.removeEventListener('keyup',up)
      window.removeEventListener('blur',blur)
      window.removeEventListener('pointerdown',unlockSfx)
    }
  }, [engine,playingRef,play,pause,jump,unlockSfx,canMove,previewWrap,timelineDock,live,projectRef,addMarkerRef,
    copySelectedMarkers,pasteCopiedMarkers,deleteMarkers,visitMarker,
    targetMarkers,undoTimeline,redoTimeline,selectedId])
}
