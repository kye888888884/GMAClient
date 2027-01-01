import { useEffect, useState, type RefObject } from 'react'
import type { LiveAudio } from '../../../src/live/LiveAudio.js'
import type { MusicClip } from '../gml/audio'
import { formatTime } from '../utils/time'
import { clipEnd, gmlWaveform } from './gmlWaveform'

const emptyPeaks: number[] = []

export function useGmlMusic(clips: MusicClip[] | undefined, manager: RefObject<LiveAudio>, seconds: number) {
  const [view,setView] = useState<{ clips: MusicClip[]; duration: number; peaks: number[]; error?: string }>()
  const clip = clips?.at(-1)
  const duration = clips?.reduce((end,c) => Math.max(end,clipEnd(c,seconds)),seconds) ?? seconds
  useEffect(() => {
    if (!clips?.length) return
    let active = true
    const buffers = new Map<string,AudioBuffer>()
    const audio = manager.current
    async function render(items: MusicClip[]) {
      for (const item of items) {
        if (!buffers.has(item.name)) buffers.set(item.name,await audio.engineBuffer(item.name))
        if (!active) return
      }
      setView({ clips:items, duration, peaks:gmlWaveform(items,buffers,duration) })
    }
    void render(clips).catch(error => {
      if (active) setView({ clips,duration,peaks:emptyPeaks,error:String(error) })
    })
    return () => { active = false }
  },[clips,duration,manager])
  const result = view && view.clips === clips && view.duration === duration ? view : undefined
  const title = clip ? clip.file + ' · 타임라인 ' + formatTime(clip.start) + ' → 원곡 ' + formatTime(clip.offset)
    : 'GML에서 재생하는 배경음악을 자동으로 표시합니다.'
  return {
    clip, duration, peaks: result?.peaks ?? emptyPeaks, title: result?.error ?? title,
    label: clip?.file ?? 'BGM 자동 감지',
    empty: !clip ? 'GML에서 BGM이 재생되면 파형이 표시됩니다' :
      result?.error ? 'BGM 파일을 읽을 수 없습니다' : 'BGM 파형을 읽는 중…',
  }
}
