export type SoundPlaybackOptions = {
  startSec: number;
  endSec?: number;
  loop: boolean;
  playbackRate: number;
  volume: number;
};

const clamp = (value: number, min: number, max: number) => (
  Math.max(min, Math.min(max, Number.isFinite(value) ? value : min))
);

export class SoundAudioEngine {
  private context: AudioContext | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private activeGain: GainNode | null = null;
  private startedAtCtxTime = 0;
  private startOffset = 0;
  private endOffset = 0;
  private playbackRate = 1;
  private loop = false;
  private loopStart = 0;
  private loopEnd = 0;
  private onEndedListener: (() => void) | null = null;
  private playbackRequestId = 0;

  private getContext(): AudioContext {
    if (!this.context) {
      this.context = new AudioContext();
    }
    return this.context;
  }

  async play(buffer: AudioBuffer, options: SoundPlaybackOptions): Promise<void> {
    this.stop();
    const playbackRequestId = this.playbackRequestId;

    const context = this.getContext();
    if (context.state === "suspended") {
      await context.resume();
    }
    if (playbackRequestId !== this.playbackRequestId) return;

    const duration = Math.max(0, buffer.duration);
    const startSec = clamp(options.startSec, 0, duration);
    const endSec = options.endSec === undefined
      ? duration
      : clamp(options.endSec, startSec, duration);
    const playbackRate = clamp(options.playbackRate, 0.01, 32);
    const volume = clamp(options.volume, 0, 1);

    const source = context.createBufferSource();
    const gain = context.createGain();
    source.buffer = buffer;
    source.playbackRate.value = playbackRate;
    source.loop = options.loop;

    if (options.loop) {
      source.loopStart = Math.max(0, Math.min(endSec, startSec));
      source.loopEnd = Math.max(source.loopStart, endSec);
      this.loopStart = source.loopStart;
      this.loopEnd = source.loopEnd;
    } else {
      this.loopStart = 0;
      this.loopEnd = 0;
    }

    gain.gain.value = volume;
    source.connect(gain);
    gain.connect(context.destination);

    this.activeSource = source;
    this.activeGain = gain;
    this.startedAtCtxTime = context.currentTime;
    this.startOffset = startSec;
    this.endOffset = endSec;
    this.playbackRate = playbackRate;
    this.loop = options.loop;

    source.onended = () => {
      if (this.activeSource !== source) return;
      source.onended = null;
      source.disconnect();
      gain.disconnect();
      this.activeSource = null;
      this.activeGain = null;
      if (!options.loop) {
        this.startOffset = endSec;
      }
      this.onEndedListener?.();
    };

    const remaining = Math.max(0.001, endSec - startSec);
    if (options.loop) {
      source.start(0, startSec);
    } else {
      source.start(0, startSec, remaining);
    }
  }

  setVolume(volume: number): void {
    if (!this.activeGain) return;
    this.activeGain.gain.value = clamp(volume, 0, 1);
  }

  setLoop(loop: boolean, loopStart?: number, loopEnd?: number): void {
    this.loop = loop;
    if (!this.activeSource) return;
    this.activeSource.loop = loop;
    if (loop) {
      const source = this.activeSource;
      const start = loopStart === undefined ? this.loopStart : clamp(loopStart, 0, this.endOffset);
      const end = loopEnd === undefined ? this.loopEnd : clamp(loopEnd, start, this.endOffset);
      source.loopStart = start;
      source.loopEnd = Math.max(start, end);
      this.loopStart = source.loopStart;
      this.loopEnd = source.loopEnd;
    }
  }

  getCurrentTime(): number {
    if (!this.context) return this.startOffset;

    const elapsed = (this.context.currentTime - this.startedAtCtxTime) * this.playbackRate;
    const base = this.startOffset + elapsed;
    if (this.loop) {
      const span = this.loopEnd - this.loopStart;
      if (span > 0) {
        return this.loopStart + ((((base - this.loopStart) % span) + span) % span);
      }
    }
    return clamp(base, this.startOffset, this.endOffset || base);
  }

  setOnEnded(listener: (() => void) | null): void {
    this.onEndedListener = listener;
  }

  isPlaying(): boolean {
    return this.activeSource !== null;
  }

  stop(): void {
    this.playbackRequestId += 1;
    const source = this.activeSource;
    if (source) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // The source may already have reached the end.
      }
      source.disconnect();
      this.activeSource = null;
    }

    const gain = this.activeGain;
    if (gain) {
      gain.disconnect();
      this.activeGain = null;
    }

    this.startedAtCtxTime = 0;
    this.startOffset = 0;
    this.endOffset = 0;
    this.playbackRate = 1;
    this.loop = false;
    this.loopStart = 0;
    this.loopEnd = 0;
  }

  dispose(): void {
    this.stop();
    this.onEndedListener = null;
    if (this.context) {
      void this.context.close();
      this.context = null;
    }
  }
}
