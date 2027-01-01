import { useEffect, useRef, useState } from 'react'
import type { RoomTimeline } from '../types/timeline'

export function TimelineRooms({ rooms, timelines, current, apply, close }: {
  rooms: string[]
  timelines: RoomTimeline[]
  current: string
  apply: (names: string[]) => void
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [selected, setSelected] = useState(() => new Set(timelines.filter(t => t.enabled).map(t => t.room)))
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  return <dialog ref={dialog} className="timeline-rooms" role="dialog" aria-modal="true"
    aria-labelledby="timeline-rooms-title" onCancel={close}>
    <h2 id="timeline-rooms-title">탄막 룸 설정</h2>
    <p>선택한 룸에 입장하면 해당 룸의 타임라인이 열립니다.<br/>
      선택을 해제해도 마커와 설정은 유지됩니다.</p>
    <div className="timeline-room-list">
      {rooms.map(room => <label key={room}>
        <input type="checkbox" checked={selected.has(room)} onChange={e => {
          const next = new Set(selected)
          if (e.target.checked) next.add(room)
          else next.delete(room)
          setSelected(next)
        }}/>
        <span>{room}</span>{room === current && <small>현재 룸</small>}
      </label>)}
    </div>
    <footer>
      <span>{selected.size}개 선택</span>
      <button onClick={close}>취소</button>
      <button onClick={() => apply(rooms.filter(room => selected.has(room)))}>적용</button>
    </footer>
  </dialog>
}
