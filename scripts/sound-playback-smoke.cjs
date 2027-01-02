const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const playerPath = path.resolve(__dirname, "..", "src", "components", "GmSoundWaveformPlayer.tsx");
const soundsPath = path.resolve(__dirname, "..", "src", "components", "SoundsTab.jsx");
const aiPath = path.resolve(__dirname, "..", "src", "components", "GmSoundAiPanel.tsx");
const enginePath = path.resolve(__dirname, "..", "src", "utils", "SoundAudioEngine.ts");

const player = fs.readFileSync(playerPath, "utf8");
const sounds = fs.readFileSync(soundsPath, "utf8") +
  fs.readFileSync(path.resolve(__dirname, "../src/editor-shell/SoundEditorPane.jsx"), "utf8");
const ai = fs.readFileSync(aiPath, "utf8");
const engine = fs.readFileSync(enginePath, "utf8");
const editorPath = path.resolve(__dirname, "..", "src", "utils", "gmSoundAudioEditor.ts");
const editor = fs.readFileSync(editorPath, "utf8");

assert.match(engine, /private context: AudioContext \| null/);
assert.match(engine, /context\.state === "suspended"/);
assert.match(engine, /await context\.resume\(\)/);
assert.match(engine, /const source = context\.createBufferSource\(\)/);
assert.match(engine, /const gain = context\.createGain\(\)/);
assert.match(engine, /gain\.gain\.value = volume/);
assert.match(engine, /source\.connect\(gain\)/);
assert.match(engine, /gain\.connect\(context\.destination\)/);
assert.match(engine, /source\.onended = null/);
assert.match(engine, /source\.disconnect\(\)/);
assert.match(engine, /gain\.disconnect\(\)/);
assert.match(engine, /getCurrentTime\(\)/);
assert.doesNotMatch(engine, /linearRampToValueAtTime|exponentialRampToValueAtTime|setTargetAtTime|cancelScheduledValues/);

assert.match(player, /audioBuffer: AudioBuffer \| null/);
assert.match(player, /usePaneSize\(tabActive\)/);
assert.match(fs.readFileSync(path.resolve(__dirname, "../src/editor-shell/usePaneSize.ts"), "utf8"), /new ResizeObserver/);
assert.match(player, /engineRef\.current\?\.setVolume/);
assert.match(player, /engineRef\.current\?\.dispose/);
assert.match(player, /playheadRef\.current = next/);
assert.match(player, /drawRef\.current\?\.\(\)/);
assert.match(player, /context\.setTransform\(dpr, 0, 0, dpr, 0, 0\)/);
assert.match(player, /getCachedChannelData\(buffer\)/);
assert.doesNotMatch(player, /\.getChannelData\(/);
assert.doesNotMatch(player, /new AudioContext|createBufferSource|createGain|cancelScheduledValues|fetch\(`/);
assert.match(sounds, /audio\.volume = Math\.max\(0, Math\.min\(1,/);
assert.match(sounds, /audioBuffer=\{audioBuffer\}/);
assert.match(sounds, /onPlaybackStart=\{stopPreview\}/);
assert.match(ai, /previewRef\.current\.volume = 0/);
assert.match(ai, /onPlaybackStart\?/);
assert.doesNotMatch(ai, /\.getChannelData\(/);
assert.match(editor, /const channelDataCache = new WeakMap<AudioBuffer, Float32Array<ArrayBuffer>\[\]>\(\);/);
assert.match(editor, /export function getCachedChannelData\(buffer: AudioBuffer\): Float32Array<ArrayBuffer>\[\]/);
assert.match(editor, /const result = cloneAudioBuffer\(buffer\)/);
assert.doesNotMatch(editor, /buffer\.getChannelData\([^)]*\)\s*\[[^\]]+\]\s*=/);
assert.doesNotMatch(engine, /cloneForPlayback|getChannelData/);

console.log(JSON.stringify({
  dedicatedSoundAudioEngine: true,
  independentGainPerPlayback: true,
  directGainValueAtPlaybackAndVolumeChanges: true,
  sourceAndGainDisconnectedOnStopAndEnd: true,
  deprecatedVolumeRampsAbsent: true,
  playerHasNoFetchOrAudioContext: true,
  previewVolumeClamped: true
}, null, 2));
