import { useEffect, useRef, useState } from 'react'
import { Check, Diamond, GripVertical, LocateFixed, Pipette, SkipForward, X } from 'lucide-react'
import { DEFAULT_MARKER_COLOR, MARKER_COLOR_PALETTE } from '../studio/src/types/timeline'
import { CommitTextInput } from '../studio/src/ui/components/CommitInputs'
import { formatTime } from '../studio/src/utils/time'
import './markerInspector.css'

function positionFrame(text, fps) {
  const value = text.trim()
  const time = /^(\d+):([0-5]?\d(?:\.\d+)?)$/.exec(value)
  const seconds = time ? Number(time[1]) * 60 + Number(time[2])
    : /^(?:\d+\.?\d*|\.\d+)$/.test(value) ? Number(value) : NaN
  return Math.round(seconds * fps)
}

function ColorPicker({ color, change }) {
  const picker = useRef(null)
  // Native change commits the final color once, unlike continuous input events.
  useEffect(() => {
    const node = picker.current
    const commit = () => change(node.value)
    node.addEventListener('change', commit)
    return () => node.removeEventListener('change', commit)
  }, [change])
  return <div className="mi-colors" role="group" aria-label="마커 색상">
    {MARKER_COLOR_PALETTE.map(value => <button key={value} type="button"
      title={value} aria-label={'마커 색상 ' + value} aria-pressed={value === color}
      style={{ background: value }} onClick={() => change(value)}>
      {value === color && <Check size={12} strokeWidth={3}/>}
    </button>)}
    <label title="사용자 지정 색상" style={{ color }}>
      <Pipette size={14}/>
      <input type="color" ref={picker} aria-label="사용자 지정 마커 색상" defaultValue={color}/>
    </label>
  </div>
}

const clamp = n => Math.min(1, Math.max(0, n))

export default function MarkerInspector({ marker, fps, rename, recolor, setFrame, jump, close }) {
  const drag = useRef(null)
  const [position, setPosition] = useState({ x: 1, y: 1 })
  const color = (marker.color ?? DEFAULT_MARKER_COLOR).toLowerCase()
  const locked = marker.timeSec === 0
  const frame = Math.round(marker.timeSec * fps)
  const move = value => setFrame(marker.id, value)
  function start(event) {
    if (event.button !== 0 || event.target.closest('button')) return
    const box = event.currentTarget.parentElement
    const area = box.parentElement
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, position,
      width: area.clientWidth - box.offsetWidth, height: area.clientHeight - box.offsetHeight }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  function slide(event) {
    const from = drag.current
    if (from?.id !== event.pointerId) return
    setPosition({
      x: from.width > 0 ? clamp(from.position.x + (event.clientX - from.x) / from.width) : 1,
      y: from.height > 0 ? clamp(from.position.y + (event.clientY - from.y) / from.height) : 1
    })
  }
  // Proportional offsets keep the inspector inside the preview after resizing.
  const left = position.x * 100, top = position.y * 100
  return <div className="studio-marker-layer">
    <section className="studio-marker-inspector" aria-label="마커 인스펙터"
      style={{ left: left + '%', top: top + '%', transform: 'translate(-' + left + '%, -' + top + '%)' }}
      onKeyDownCapture={event => { if (event.nativeEvent.isComposing) event.stopPropagation() }}>
      <header onPointerDown={start} onPointerMove={slide} onLostPointerCapture={() => { drag.current = null }}
        onDoubleClick={() => setPosition({ x: 1, y: 1 })} title="드래그로 이동 · 두 번 클릭하여 위치 초기화">
        <GripVertical size={13}/><Diamond size={11} color={color} fill={color}/>
        <strong>마커 인스펙터</strong><small>{fps} FPS</small>
        <button type="button" aria-label="마커 인스펙터 닫기" title="닫기" onClick={close}><X size={14}/></button>
      </header>
      <div className="mi-fields" key={marker.id}>
        <label className="mi-row">이름
          <CommitTextInput aria-label="마커 이름" value={marker.name} maxLength={96}
            onCommit={name => { if (name.trim()) rename(name) }}/>
        </label>
        <div className="mi-row">색상
          <ColorPicker key={color} color={color} change={value => recolor([marker.id], value)}/>
        </div>
        <div className="mi-row" title={locked ? '0초 시작 마커는 이동할 수 없습니다.' : undefined}>
          재생 위치
          <div className="mi-time">
            <CommitTextInput aria-label="마커 재생 위치" title="분:초.밀리초 또는 초" value={formatTime(marker.timeSec)}
              disabled={locked} onCommit={text => move(positionFrame(text, fps))}/>
            <label><CommitTextInput aria-label="마커 프레임" inputMode="numeric" value={String(frame)}
              disabled={locked} onCommit={text => move(/^\d+$/.test(text.trim()) ? Number(text) : NaN)}/>f</label>
          </div>
        </div>
        <div className="mi-actions">
          <button type="button" disabled={locked} onClick={() => move(null)} title="현재 재생헤드 위치로 마커 이동">
            <LocateFixed size={13}/>{locked ? '시작 위치 고정' : '현재 위치 적용'}
          </button>
          <button type="button" onClick={() => jump(marker.timeSec)} title="재생헤드를 이 마커로 이동">
            <SkipForward size={13}/>마커로 이동
          </button>
        </div>
      </div>
    </section>
  </div>
}
