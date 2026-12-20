const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

async function main() {
  const utilityUrl = pathToFileURL(path.resolve(__dirname, "..", "src", "utils", "gmSoundAudioEditor.ts")).href;
  const { encodePcmToWav } = await import(utilityUrl);

  const sampleRate = 44100;
  const frameCount = sampleRate;
  const left = new Float32Array(frameCount);
  const right = new Float32Array(frameCount);
  for (let frame = 0; frame < frameCount; frame += 1) {
    const sample = Math.sin((2 * Math.PI * 440 * frame) / sampleRate);
    left[frame] = sample;
    right[frame] = sample;
  }

  const wav = encodePcmToWav([left, right], sampleRate);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const signature = (offset, length) =>
    String.fromCharCode(...wav.subarray(offset, offset + length));

  assert.equal(wav.length, 44 + frameCount * 2 * 2);
  assert.equal(signature(0, 4), "RIFF");
  assert.equal(signature(8, 4), "WAVE");
  assert.equal(signature(12, 4), "fmt ");
  assert.equal(signature(36, 4), "data");

  let maxAmplitude = 0;
  let maxError = 0;
  for (let frame = 0; frame < frameCount; frame += 1) {
    for (let channel = 0; channel < 2; channel += 1) {
      const int16 = view.getInt16(44 + (frame * 2 + channel) * 2, true);
      const decoded = int16 < 0 ? int16 / 0x8000 : int16 / 0x7fff;
      maxAmplitude = Math.max(maxAmplitude, Math.abs(decoded));
      maxError = Math.max(maxError, Math.abs(decoded - left[frame]));
    }
  }

  assert.ok(maxAmplitude > 0.99, `maxAmplitude=${maxAmplitude}`);
  assert.ok(maxError < 0.001, `maxError=${maxError}`);

  console.log(JSON.stringify({
    totalBytes: wav.length,
    expectedBytes: 44 + frameCount * 2 * 2,
    signatures: {
      riff: signature(0, 4),
      wave: signature(8, 4),
      fmt: signature(12, 4),
      data: signature(36, 4)
    },
    maxAmplitude,
    maxError
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
