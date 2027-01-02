const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const clientDir = path.resolve(__dirname, "..");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "gm-sound-upload-"));
const tempYyp = path.join(tempRoot, "SmokeUpload.yyp");
const tempPort = 4999;
const tempSoundName = "SmokeWavTemp";

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function encodeStereoSineWav() {
  const sampleRate = 44100;
  const frameCount = sampleRate;
  const dataSize = frameCount * 2 * 2;
  const wav = Buffer.alloc(44 + dataSize);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + dataSize, 4);
  wav.write("WAVE", 8, "ascii");
  wav.write("fmt ", 12, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 4, 28);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(dataSize, 40);
  let offset = 44;
  for (let frame = 0; frame < frameCount; frame += 1) {
    const sample = Math.sin((2 * Math.PI * 440 * frame) / sampleRate);
    const int16 = sample < 0
      ? Math.round(sample * 0x8000)
      : Math.round(sample * 0x7fff);
    wav.writeInt16LE(int16, offset);
    wav.writeInt16LE(int16, offset + 2);
    offset += 4;
  }
  return wav;
}

async function waitForServer(timeoutMs = 30000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(`http://127.0.0.1:${tempPort}/local/sounds`, { cache: "no-store" });
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Temporary sound server did not become ready on port ${tempPort}`);
}

async function jsonRequest(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `Request failed: ${response.status}`);
  return data;
}

async function main() {
  const { selectedProject } = await import("./selectedProject.mjs");
  fs.copyFileSync(selectedProject().yypPath, tempYyp);
  fs.mkdirSync(path.join(tempRoot, "sounds"), { recursive: true });

  const serverProcess = spawn(process.execPath, [path.join(clientDir, "localServer.js")], {
    cwd: clientDir,
    env: {
      ...process.env,
      PORT: String(tempPort),
      GM_PROJECT_DIR: "", GMA_DATA_DIR: path.join(tempRoot, ".test-data"), GM_PROJECT_PATH: tempYyp
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  let serverOutput = "";
  serverProcess.stdout.on("data", (chunk) => { serverOutput += chunk.toString(); });
  serverProcess.stderr.on("data", (chunk) => { serverOutput += chunk.toString(); });

  try {
    await waitForServer();
    await jsonRequest(`http://127.0.0.1:${tempPort}/local/sounds/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: tempSoundName, folderPath: "" })
    });

    const originalWav = encodeStereoSineWav();
    const upload = await jsonRequest(`http://127.0.0.1:${tempPort}/local/sounds/${tempSoundName}/upload`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-File-Name": `${tempSoundName}.wav`
      },
      body: originalWav
    });

    assert.equal(upload.ok, true);
    assert.equal(upload.soundFile, `${tempSoundName}.wav`);
    assert.equal(upload.sizeBytes, originalWav.length);

    const diskPath = path.join(tempRoot, "sounds", tempSoundName, `${tempSoundName}.wav`);
    const diskWav = fs.readFileSync(diskPath);
    const diskHash = sha256(diskWav);
    const originalHash = sha256(originalWav);
    assert.equal(diskHash, originalHash);

    const streamedResponse = await fetch(`http://127.0.0.1:${tempPort}/local/sounds/${tempSoundName}/audio`, { cache: "no-store" });
    assert.equal(streamedResponse.ok, true);
    const streamedWav = Buffer.from(await streamedResponse.arrayBuffer());
    const streamedHash = sha256(streamedWav);
    assert.equal(streamedHash, originalHash);

    console.log(JSON.stringify({
      uploadBytes: originalWav.length,
      originalSha256: originalHash,
      diskSha256: diskHash,
      streamSha256: streamedHash,
      diskHashMatches: diskHash === originalHash,
      streamHashMatches: streamedHash === originalHash,
      soundFile: upload.soundFile,
      duration: upload.duration,
      sampleRate: upload.sampleRate
    }, null, 2));
  } finally {
    if (serverProcess.exitCode === null) {
      serverProcess.kill("SIGTERM");
      await new Promise((resolve) => serverProcess.once("exit", resolve));
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  fs.rmSync(tempRoot, { recursive: true, force: true });
  process.exitCode = 1;
});
