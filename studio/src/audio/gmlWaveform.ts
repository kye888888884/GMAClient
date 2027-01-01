import type { MusicClip } from '../gml/audio'

export function clipEnd(clip: MusicClip, duration: number) {
  const natural = clip.loop ? duration : clip.start + (clip.length - clip.offset) / clip.pitch
  return Math.min(clip.end ?? Infinity, natural)
}

// Keep samples in timeline coordinates. A negative peak is a gap between
// GML voices, distinct from a silent part of a playing track.
export function gmlWaveform(clips: MusicClip[], buffers: Map<string,AudioBuffer>, duration: number) {
  const bins = Math.min(18000, Math.max(900, Math.ceil(duration * 50)))
  const peaks = new Array<number>(bins).fill(-1)
  const step = duration / bins
  for (const clip of clips) {
    const buffer = buffers.get(clip.name)
    if (!buffer) continue
    const channels = Array.from({length:buffer.numberOfChannels}, (_,i) => buffer.getChannelData(i))
    const end = Math.min(duration,clipEnd(clip,duration))
    for (let i = Math.floor(clip.start / step + 1e-8); i < bins && i * step < end; i++) {
      const start = Math.max(clip.start, i * step)
      const time = clip.offset + (start - clip.start) * clip.pitch
      const first = Math.floor(time * buffer.sampleRate)
      const count = Math.ceil((Math.min(end,(i + 1) * step) - start) * clip.pitch * buffer.sampleRate)
      const stride = Math.max(1, Math.ceil(count / 64))
      let peak = 0
      for (let j = first; j < first + count; j += stride) {
        if (!clip.loop && j >= buffer.length) break
        for (const samples of channels) peak = Math.max(peak, Math.abs(samples[j % buffer.length]))
      }
      peaks[i] = peak
    }
  }
  return peaks
}
