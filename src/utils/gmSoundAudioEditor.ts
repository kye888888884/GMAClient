function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

const channelDataCache = new WeakMap<AudioBuffer, Float32Array<ArrayBuffer>[]>();

export function getCachedChannelData(buffer: AudioBuffer): Float32Array<ArrayBuffer>[] {
  const cached = channelDataCache.get(buffer);
  if (cached) return cached;

  const channels: Float32Array<ArrayBuffer>[] = [];
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    const raw = buffer.getChannelData(channel);
    const copy = new Float32Array(raw.length);
    copy.set(raw);
    channels.push(copy);
  }
  channelDataCache.set(buffer, channels);
  return channels;
}

function getFrameRange(buffer: AudioBuffer, startSec: number, endSec: number) {
  const start = clamp(Number.isFinite(startSec) ? startSec : 0, 0, buffer.duration);
  const end = clamp(Number.isFinite(endSec) ? endSec : buffer.duration, 0, buffer.duration);
  const startFrame = clamp(Math.floor(start * buffer.sampleRate), 0, buffer.length);
  const endFrame = clamp(Math.ceil(end * buffer.sampleRate), startFrame, buffer.length);
  return { start: Math.min(start, end), end: Math.max(start, end), startFrame, endFrame };
}

export function cloneAudioBuffer(buffer: AudioBuffer): AudioBuffer {
  const copy = new AudioBuffer({
    numberOfChannels: buffer.numberOfChannels,
    length: buffer.length,
    sampleRate: buffer.sampleRate
  });
  const channels = getCachedChannelData(buffer);
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    copy.copyToChannel(channels[channel], channel);
  }
  return copy;
}

function createCopyBuffer(buffer: AudioBuffer, length: number): AudioBuffer {
  return new AudioBuffer({
    numberOfChannels: buffer.numberOfChannels,
    length: Math.max(1, length),
    sampleRate: buffer.sampleRate
  });
}

export function trimBuffer(buffer: AudioBuffer, startSec: number, endSec: number): AudioBuffer {
  const { startFrame, endFrame } = getFrameRange(buffer, startSec, endSec);
  const length = Math.max(1, endFrame - startFrame);
  const result = createCopyBuffer(buffer, length);
  const channels = getCachedChannelData(buffer);
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    result.copyToChannel(channels[channel].slice(startFrame, endFrame), channel);
  }
  return result;
}

export function deleteRegion(buffer: AudioBuffer, startSec: number, endSec: number): AudioBuffer {
  const { startFrame, endFrame } = getFrameRange(buffer, startSec, endSec);
  if (endFrame <= startFrame) return cloneAudioBuffer(buffer);
  const crossfadeFrames = clamp(Math.round(buffer.sampleRate * 0.004), 0, Math.floor(Math.min(startFrame, buffer.length - endFrame)));
  const resultLength = Math.max(1, buffer.length - (endFrame - startFrame));
  const result = createCopyBuffer(buffer, resultLength);
  const channels = getCachedChannelData(buffer);

  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    const input = channels[channel];
    const output = result.getChannelData(channel);
    const leftTailStart = Math.max(0, startFrame - crossfadeFrames);
    let outputIndex = 0;

    for (let inputIndex = 0; inputIndex < leftTailStart; inputIndex += 1) {
      output[outputIndex++] = input[inputIndex];
    }
    for (let index = 0; index < crossfadeFrames; index += 1) {
      const fade = (index + 1) / (crossfadeFrames + 1);
      const leftIndex = leftTailStart + index;
      const rightIndex = endFrame + index;
      output[outputIndex++] = input[leftIndex] * (1 - fade) + input[rightIndex] * fade;
    }
    for (let inputIndex = endFrame + crossfadeFrames; inputIndex < buffer.length; inputIndex += 1) {
      output[outputIndex++] = input[inputIndex];
    }
  }
  return result;
}

export function silenceRegion(buffer: AudioBuffer, startSec: number, endSec: number): AudioBuffer {
  const { startFrame, endFrame } = getFrameRange(buffer, startSec, endSec);
  const result = cloneAudioBuffer(buffer);
  for (let channel = 0; channel < result.numberOfChannels; channel += 1) {
    result.getChannelData(channel).fill(0, startFrame, endFrame);
  }
  return result;
}

export function autoTrimSilence(
  buffer: AudioBuffer,
  thresholdDb = -45,
  paddingMs = 10
): AudioBuffer {
  const threshold = Math.pow(10, thresholdDb / 20);
  let first = buffer.length;
  let last = -1;
  const channels = getCachedChannelData(buffer);

  for (let frame = 0; frame < buffer.length; frame += 1) {
    let peak = 0;
    for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
      peak = Math.max(peak, Math.abs(channels[channel][frame]));
    }
    if (peak > threshold) {
      if (frame < first) first = frame;
      last = frame;
    }
  }

  if (last < first) return cloneAudioBuffer(buffer);
  const padding = Math.round(buffer.sampleRate * (paddingMs / 1000));
  const startFrame = clamp(first - padding, 0, buffer.length);
  const endFrame = clamp(last + padding + 1, 0, buffer.length);
  return trimBuffer(buffer, startFrame / buffer.sampleRate, endFrame / buffer.sampleRate);
}

export function normalizeBuffer(buffer: AudioBuffer, targetDb = -1): AudioBuffer {
  let peak = 0;
  const channels = getCachedChannelData(buffer);
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    const data = channels[channel];
    for (let index = 0; index < data.length; index += 1) peak = Math.max(peak, Math.abs(data[index]));
  }
  if (peak <= 0) return cloneAudioBuffer(buffer);
  const target = Math.pow(10, targetDb / 20);
  const gain = target / peak;
  const result = cloneAudioBuffer(buffer);
  for (let channel = 0; channel < result.numberOfChannels; channel += 1) {
    const data = result.getChannelData(channel);
    for (let index = 0; index < data.length; index += 1) {
      data[index] = clamp(data[index] * gain, -1, 1);
    }
  }
  return result;
}

function softLimit(value: number): number {
  if (value > 1) return 1 - Math.exp(-(value - 1)) * 0.05;
  if (value < -1) return -1 + Math.exp((value + 1)) * 0.05;
  return value;
}

export function applyGain(buffer: AudioBuffer, gainDb: number): AudioBuffer {
  const gain = Math.pow(10, gainDb / 20);
  const result = cloneAudioBuffer(buffer);
  for (let channel = 0; channel < result.numberOfChannels; channel += 1) {
    const data = result.getChannelData(channel);
    for (let index = 0; index < data.length; index += 1) {
      data[index] = softLimit(data[index] * gain);
    }
  }
  return result;
}

export function applyFadeIn(buffer: AudioBuffer, startSec = 0, endSec?: number): AudioBuffer {
  const start = clamp(Number.isFinite(startSec) ? startSec : 0, 0, buffer.duration);
  const end = clamp(endSec === undefined ? Math.min(buffer.duration, start + 0.15) : endSec, start, buffer.duration);
  const { startFrame, endFrame } = getFrameRange(buffer, start, end);
  const result = cloneAudioBuffer(buffer);
  const length = Math.max(1, endFrame - startFrame);
  for (let channel = 0; channel < result.numberOfChannels; channel += 1) {
    const data = result.getChannelData(channel);
    for (let frame = startFrame; frame < endFrame; frame += 1) {
      const phase = (frame - startFrame) / length;
      data[frame] *= Math.sin(phase * Math.PI * 0.5);
    }
  }
  return result;
}

export function applyFadeOut(buffer: AudioBuffer, startSec = 0, endSec?: number): AudioBuffer {
  const start = clamp(Number.isFinite(startSec) ? startSec : Math.max(0, buffer.duration - 0.15), 0, buffer.duration);
  const end = clamp(endSec === undefined ? buffer.duration : endSec, start, buffer.duration);
  const { startFrame, endFrame } = getFrameRange(buffer, start, end);
  const result = cloneAudioBuffer(buffer);
  const length = Math.max(1, endFrame - startFrame);
  for (let channel = 0; channel < result.numberOfChannels; channel += 1) {
    const data = result.getChannelData(channel);
    for (let frame = startFrame; frame < endFrame; frame += 1) {
      const phase = (frame - startFrame) / length;
      data[frame] *= Math.cos(phase * Math.PI * 0.5);
    }
  }
  return result;
}

export function reverseBuffer(buffer: AudioBuffer, startSec = 0, endSec = buffer.duration): AudioBuffer {
  const { startFrame, endFrame } = getFrameRange(buffer, startSec, endSec);
  const result = cloneAudioBuffer(buffer);
  for (let channel = 0; channel < result.numberOfChannels; channel += 1) {
    const data = result.getChannelData(channel);
    let left = startFrame;
    let right = Math.max(startFrame, endFrame - 1);
    while (left < right) {
      const temp = data[left];
      data[left] = data[right];
      data[right] = temp;
      left += 1;
      right -= 1;
    }
  }
  return result;
}

export async function changePitchSpeed(buffer: AudioBuffer, rate: number): Promise<AudioBuffer> {
  const safeRate = clamp(rate, 0.5, 2);
  const context = new OfflineAudioContext(
    buffer.numberOfChannels,
    Math.max(1, Math.ceil(buffer.length / safeRate)),
    buffer.sampleRate
  );
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.playbackRate.value = safeRate;
  source.connect(context.destination);
  source.start();
  return context.startRendering();
}

export async function applyLowPass(buffer: AudioBuffer, freq = 1200): Promise<AudioBuffer> {
  const context = new OfflineAudioContext(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
  const source = context.createBufferSource();
  const filter = context.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = clamp(freq, 20, buffer.sampleRate / 2);
  source.buffer = buffer;
  source.connect(filter);
  filter.connect(context.destination);
  source.start();
  return context.startRendering();
}

export async function applyHighPass(buffer: AudioBuffer, freq = 800): Promise<AudioBuffer> {
  const context = new OfflineAudioContext(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
  const source = context.createBufferSource();
  const filter = context.createBiquadFilter();
  filter.type = "highpass";
  filter.frequency.value = clamp(freq, 20, buffer.sampleRate / 2);
  source.buffer = buffer;
  source.connect(filter);
  filter.connect(context.destination);
  source.start();
  return context.startRendering();
}

export async function applySimpleReverb(
  buffer: AudioBuffer,
  decaySec = 1.2,
  mix = 0.3
): Promise<AudioBuffer> {
  const context = new OfflineAudioContext(buffer.numberOfChannels, buffer.length + Math.ceil(decaySec * buffer.sampleRate), buffer.sampleRate);
  const source = context.createBufferSource();
  const convolver = context.createConvolver();
  const dry = context.createGain();
  const wet = context.createGain();
  const impulseLength = Math.max(1, Math.ceil(decaySec * buffer.sampleRate));
  const impulse = context.createBuffer(buffer.numberOfChannels, impulseLength, buffer.sampleRate);

  for (let channel = 0; channel < impulse.numberOfChannels; channel += 1) {
    const data = impulse.getChannelData(channel);
    for (let index = 0; index < data.length; index += 1) {
      const decay = Math.pow(1 - index / data.length, decaySec);
      data[index] = (Math.random() * 2 - 1) * decay;
    }
  }
  convolver.buffer = impulse;
  const safeMix = clamp(mix, 0, 1);
  dry.gain.value = 1 - safeMix;
  wet.gain.value = safeMix;
  source.buffer = buffer;
  source.connect(dry);
  dry.connect(context.destination);
  source.connect(convolver);
  convolver.connect(wet);
  wet.connect(context.destination);
  source.start();
  return context.startRendering();
}

export function applyBitcrusher(
  buffer: AudioBuffer,
  bits = 6,
  downsample = 4
): AudioBuffer {
  const result = cloneAudioBuffer(buffer);
  const safeBits = clamp(Math.round(bits), 1, 16);
  const safeDownsample = clamp(Math.round(downsample), 1, 16);
  const levels = Math.pow(2, safeBits);
  for (let channel = 0; channel < result.numberOfChannels; channel += 1) {
    const data = result.getChannelData(channel);
    let held = data[0] || 0;
    for (let frame = 0; frame < data.length; frame += 1) {
      if (frame % safeDownsample === 0) {
        held = Math.round(clamp(data[frame], -1, 1) * levels * 0.5) / (levels * 0.5);
      }
      data[frame] = clamp(held, -1, 1);
    }
  }
  return result;
}

export function encodePcmToWav(channels: Float32Array[], sampleRate: number): Uint8Array {
  if (!Array.isArray(channels) || channels.length < 1) {
    throw new Error("WAV 인코딩에는 최소 1개 채널이 필요합니다.");
  }
  if (!Number.isInteger(sampleRate) || sampleRate <= 0) {
    throw new Error("오디오 버퍼의 샘플레이트가 유효하지 않습니다.");
  }

  const channelCount = channels.length;
  const frameCount = channels[0].length;
  if (!frameCount) {
    throw new Error("오디오 버퍼에 샘플이 없습니다.");
  }
  for (const channel of channels) {
    if (channel.length !== frameCount) {
      throw new Error("모든 오디오 채널의 프레임 길이가 같아야 합니다.");
    }
  }

  const bytesPerSample = 2;
  const blockAlign = channelCount * bytesPerSample;
  const dataSize = frameCount * blockAlign;
  const bytes = new Uint8Array(44 + dataSize);
  const view = new DataView(bytes.buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index += 1) {
      view.setUint8(offset + index, text.charCodeAt(index));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channelCount, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let frame = 0; frame < frameCount; frame += 1) {
    for (let channel = 0; channel < channelCount; channel += 1) {
      const s = Math.max(-1, Math.min(1, channels[channel][frame]));
      const int16 = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
      view.setInt16(offset, int16, true);
      offset += 2;
    }
  }
  return bytes;
}

export function encodeAudioBufferToWav(buffer: AudioBuffer): Uint8Array {
  if (!Number.isInteger(buffer.sampleRate) || buffer.sampleRate <= 0) {
    throw new Error("오디오 버퍼의 샘플레이트가 유효하지 않습니다.");
  }
  if (!buffer.length) {
    throw new Error("오디오 버퍼에 샘플이 없습니다.");
  }
  const channels = getCachedChannelData(buffer);
  return encodePcmToWav(channels, buffer.sampleRate);
}
