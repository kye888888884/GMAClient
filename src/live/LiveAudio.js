// The VM owns timing and voices. Browser decoders and buffers are scoped to a
// single preview, and stale promises must never start voices after a swap.
export class LiveAudio {
  voices = new Map();
  buffers = new Map();
  downloads = new Map();
  controller = new AbortController();
  size = 0;
  enabled = false;
  musicVolume = 1;
  effectsVolume = 1;
  rate = 1;
  constructor(provider, warn) {
    this.provider = provider;
    this.warn = warn;
  }
  mute() {
    this.enabled = false;
    this.stop();
  }
  async unlock() {
    const context = this.context ??= new AudioContext();
    if (this.enabled && context.state === "running") return true;
    await context.resume();
    if (this.context !== context) return false;
    this.enabled = true;
    return true;
  }
  // The timeline waveform and live voices use the same decoded buffer.
  engineBuffer(name) {
    this.context ??= new AudioContext();
    return this.buffer(name);
  }
  setMix(music, effects, rate) {
    this.musicVolume = music;
    this.effectsVolume = effects;
    this.rate = rate;
    for (const voice of this.voices.values()) this.apply(voice);
  }
  release(voice) {
    if (voice.started) voice.source.stop();
    voice.source?.disconnect();
    voice.gain?.disconnect();
    voice.started = false;
    voice.source = voice.gain = null;
  }
  stop() {
    for (const voice of this.voices.values()) this.release(voice);
    this.voices.clear();
  }
  clear() {
    this.stop();
    this.controller.abort();
    this.controller = new AbortController();
    this.downloads.clear();
    this.buffers.clear();
    this.size = 0;
  }
  dispose() {
    this.enabled = false;
    this.clear();
    void this.context?.close();
    this.context = null;
  }
  async buffer(name) {
    if (this.buffers.has(name)) {
      const buffer = this.buffers.get(name);
      this.buffers.delete(name);
      this.buffers.set(name,buffer);
      return buffer;
    }
    const { signal } = this.controller;
    if (!this.downloads.has(name)) {
      const pending = this.provider.readSound(name, signal)
        .then(bytes => { signal.throwIfAborted(); return this.context.decodeAudioData(bytes); })
        .then(decoded => {
          signal.throwIfAborted();
          const bytes = decoded.length * decoded.numberOfChannels * 4;
          if (bytes <= 48 * 1024 ** 2) {
            this.buffers.set(name, decoded);
            this.size += bytes;
            while (this.size > 48 * 1024 ** 2) {
              const [key, old] = this.buffers.entries().next().value;
              this.buffers.delete(key);
              this.size -= old.length * old.numberOfChannels * 4;
            }
          }
          return decoded;
        }).finally(() => { if (!signal.aborted) this.downloads.delete(name); });
      this.downloads.set(name, pending);
    }
    return this.downloads.get(name);
  }
  async play(voice) {
    const { id, name } = voice.event;
    try {
      const buffer = await this.buffer(name);
      if (this.voices.get(id) !== voice || !this.enabled) return;
      const offset = Math.max(0, voice.event.offset);
      if (!buffer.duration || (!voice.event.loop && offset >= buffer.duration)) return;
      const { context } = this;
      const source = voice.source = context.createBufferSource();
      const gain = voice.gain = context.createGain();
      source.buffer = buffer;
      source.connect(gain).connect(context.destination);
      this.apply(voice);
      source.start(0, offset % buffer.duration);
      voice.started = true;
    } catch (error) {
      this.release(voice);
      if (this.voices.get(id) === voice) this.warn(name + " · " + error.message);
    }
  }
  apply({ event, source, gain }) {
    if (!source) return;
    source.loop = event.loop;
    source.playbackRate.value = Math.max(0.01, Math.min(16, event.pitch * this.rate));
    gain.gain.value = Math.max(0, Math.min(2, event.gain)) * (event.music ? this.musicVolume : this.effectsVolume);
  }
  sync(events) {
    if (!this.enabled) return;
    const active = new Set();
    for (const event of events.slice(-64)) {
      const { id, name, revision } = event;
      active.add(id);
      let voice = this.voices.get(id);
      if (voice && (voice.event.name !== name || voice.event.revision !== revision)) {
        this.release(voice);
        voice = null;
      }
      if (!voice) {
        this.voices.set(id, voice = { event });
        void this.play(voice);
      } else {
        voice.event = event;
        this.apply(voice);
      }
    }
    for (const [id, voice] of this.voices) if (!active.has(id)) {
      this.release(voice);
      this.voices.delete(id);
    }
  }
}
