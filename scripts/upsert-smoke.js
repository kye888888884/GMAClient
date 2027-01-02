import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { selectedProject } from "./selectedProject.mjs";
import { GmCliBridge, resolveObjectEventSpec, buildMissingRoomToolResult } from "../project/gmCliBridge.js";

const stripTrailingCommas = (text) => text.replace(/,\s*([}\]])/g, "$1");

const { rootPath: sourceRoot } = selectedProject();
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "gm-upsert-smoke-"));

try {
  fs.mkdirSync(path.join(tempRoot, "objects", "objT1Manager"), { recursive: true });
  fs.copyFileSync(
    path.join(sourceRoot, "objects", "objT1Manager", "objT1Manager.yy"),
    path.join(tempRoot, "objects", "objT1Manager", "objT1Manager.yy")
  );
  fs.copyFileSync(
    path.join(sourceRoot, "objects", "objT1Manager", "Create_0.gml"),
    path.join(tempRoot, "objects", "objT1Manager", "Create_0.gml")
  );
  fs.writeFileSync(path.join(tempRoot, "UpsertSmoke.yyp"), `{
  "$GMProject":"v1",
  "resourceType":"GMProject",
  "%Name":"UpsertSmoke",
  "resources":[
    {"id":{"name":"objT1Manager","path":"objects/objT1Manager/objT1Manager.yy",},},
  ],
}
`, "utf8");

  fs.mkdirSync(path.join(tempRoot, "fonts", "fDefault12"), { recursive: true });
  fs.copyFileSync(
    path.join(sourceRoot, "fonts", "fDefault12", "fDefault12.yy"),
    path.join(tempRoot, "fonts", "fDefault12", "fDefault12.yy")
  );
  fs.mkdirSync(path.join(tempRoot, "sounds", "sndJump"), { recursive: true });
  fs.copyFileSync(
    path.join(sourceRoot, "sounds", "sndJump", "sndJump.yy"),
    path.join(tempRoot, "sounds", "sndJump", "sndJump.yy")
  );
  fs.mkdirSync(path.join(tempRoot, "sprites", "sprPlayerIdle"), { recursive: true });
  fs.copyFileSync(
    path.join(sourceRoot, "sprites", "sprPlayerIdle", "sprPlayerIdle.yy"),
    path.join(tempRoot, "sprites", "sprPlayerIdle", "sprPlayerIdle.yy")
  );

  const bridge = new GmCliBridge(tempRoot);
  const result = await bridge.upsertObjectEvent({
    objectName: "objT1Manager",
    event: "Draw",
    mode: "replace",
    code: "draw_text(0, 0, \"upsert-smoke\");",
    description: "Smoke test Draw event"
  });
  const yyPath = path.join(tempRoot, "objects", "objT1Manager", "objT1Manager.yy");
  const yyText = fs.readFileSync(yyPath, "utf8");
  const parsed = JSON.parse(yyText.replace(/,\s*([}\]])/g, "$1"));
  const event = (parsed.eventList || []).find((item) =>
    Number(item.eventType) === 8 &&
    Number(item.eventNum) === 0 &&
    item.resourceType === "GMEvent"
  );
  if (!event) throw new Error("Draw event was not registered in $GMEvent format");
  if (event.$GMEvent !== "v1") throw new Error("Registered event lost $GMEvent format");
  if (event.eventType !== 8 || event.eventNum !== 0) {
    throw new Error("Draw event metadata is invalid");
  }
  const gmlText = fs.readFileSync(path.join(tempRoot, "objects", "objT1Manager", "Draw_0.gml"), "utf8");
  if (gmlText !== "draw_text(0, 0, \"upsert-smoke\");") throw new Error("Draw GML content mismatch");
  const normalizedDrawGui = resolveObjectEventSpec("DrawGUI").normalizedName;
  const normalizedDraw64 = resolveObjectEventSpec("Draw_64").normalizedName;
  const normalizedAlarm = resolveObjectEventSpec("alarm0").normalizedName;
  const normalizedCleanUp0 = resolveObjectEventSpec("CleanUp_0").normalizedName;
  const normalizedCreate0 = resolveObjectEventSpec("Create_0").normalizedName;
  if (normalizedDrawGui !== "Draw_GUI" || normalizedDraw64 !== "Draw_GUI") throw new Error("Draw GUI event normalization mismatch");
  if (normalizedAlarm !== "Alarm_0") throw new Error("Alarm event normalization mismatch");
  if (normalizedCleanUp0 !== "CleanUp" || normalizedCreate0 !== "Create") throw new Error("CleanUp_0/Create_0 event normalization mismatch");
  let invalidEventError = "";
  try { resolveObjectEventSpec("TotallyInvalidEvent"); } catch (error) { invalidEventError = String(error?.message || ""); }
  if (!invalidEventError.includes("Supported names:") || !invalidEventError.includes("CleanUp")) {
    throw new Error("Invalid event error hint mismatch: " + invalidEventError);
  }
  const missingRoom = buildMissingRoomToolResult("rDoesNotExist", ["rTest01", "rTest"]);
  if (missingRoom.ok !== false || !missingRoom.error.includes("rDoesNotExist") || !missingRoom.hint.includes("rTest01")) {
    throw new Error("Missing room structured recovery mismatch");
  }
  const fontResult = bridge.upsertFont({
    name: "fSmokeKorean",
    fontName: "Malgun Gothic",
    size: 24,
    bold: false,
    italic: false,
    antiAlias: 1,
    usesSDF: true,
    rangePresets: ["korean"],
    customRanges: [{ lower: 32, upper: 127 }]
  });
  const fontParsed = JSON.parse(stripTrailingCommas(fs.readFileSync(
    path.join(tempRoot, "fonts", "fSmokeKorean", "fSmokeKorean.yy"),
    "utf8"
  )));
  if (!fontParsed.ranges?.some((range) => range.lower === 44032 && range.upper === 55203)) {
    throw new Error("Font korean preset range was not converted");
  }
  if (fontParsed.resourceType !== "GMFont" || fontParsed["$GMFont"] !== "") {
    throw new Error("Font YY structure is invalid");
  }

  const soundResult = bridge.updateSoundProperties({
    soundName: "sndJump",
    volume: 1.8,
    compression: "compressed",
    channelType: "stereo",
    sampleRate: 48000,
    bitDepth: 2,
    preload: true,
    audioGroup: "audiogroup_default"
  });
  const soundParsed = JSON.parse(stripTrailingCommas(fs.readFileSync(
    path.join(tempRoot, "sounds", "sndJump", "sndJump.yy"),
    "utf8"
  )));
  if (soundParsed.volume !== 1 || soundParsed.compression !== 1 || soundParsed.channelFormat !== 1) {
    throw new Error("Sound property mappings are invalid");
  }

  const sequenceResult = bridge.upsertSequence({
    name: "seqIntro",
    length: 60,
    playbackSpeed: 30,
    playback: "once",
    origin: { x: 0, y: 0 },
    tracks: [{
      assetType: "sprite",
      assetName: "sprPlayerIdle",
      keyframes: [
        { frame: 0, x: 320, y: 100, scaleX: 0.5, scaleY: 0.5, rotation: 0, alpha: 0 },
        { frame: 30, x: 320, y: 240, scaleX: 1, scaleY: 1, rotation: 0, alpha: 1 }
      ]
    }]
  });
  const sequenceParsed = JSON.parse(stripTrailingCommas(fs.readFileSync(
    path.join(tempRoot, "sequences", "seqIntro", "seqIntro.yy"),
    "utf8"
  )));
  if (sequenceParsed.resourceType !== "GMSequence" || sequenceParsed["$GMSequence"] !== "v1") {
    throw new Error("Sequence YY structure is invalid");
  }
  if (sequenceParsed.playback !== 0 || sequenceParsed.tracks?.length !== 1) {
    throw new Error("Sequence root mapping is invalid");
  }
  const realTracks = sequenceParsed.tracks[0].tracks.filter((track) => track.resourceType === "GMRealTrack");
  const colourTrack = sequenceParsed.tracks[0].tracks.find((track) => track.resourceType === "GMColourTrack");
  if (realTracks.length !== 6 || !colourTrack) {
    throw new Error("Sequence keyframe subtracks are incomplete");
  }
  const graphic = sequenceParsed.tracks[0];
  const expected = ["%Name", "builtinName", "events", "inheritsTrackColour", "interpolation",
    "isCreationTrack", "keyframes", "modifiers", "name", "resourceType", "resourceVersion", "trackColour", "tracks", "traits"];
  for (const track of [graphic, ...graphic.tracks]) {
    if (Object.keys(track).join() !== ["$" + track.resourceType, ...expected].join() ||
        track.isCreationTrack !== false || track.inheritsTrackColour !== true ||
        track.interpolation !== (track.name === "image_index" ? 0 : 1)) {
      throw new Error("Invalid sequence track: " + track.name);
    }
  }
  const positionTrack = realTracks.find((track) => track.name === "position");
  const positionFrames = positionTrack.keyframes.Keyframes.map((keyframe) => Number(keyframe.Key));
  if (positionFrames.join(",") !== "0,30") {
    throw new Error("Sequence keyframes are not sorted or aligned");
  }
  console.log(JSON.stringify({
    ok: true,
    targetPath: result.targetPath,
    event: { eventType: event.eventType, eventNum: event.eventNum, resourceType: event.resourceType },
    gmlText,
    font: { targetPath: fontResult.targetPath, ranges: fontParsed.ranges },
    sound: { targetPath: soundResult.targetPath, volume: soundParsed.volume, compression: soundParsed.compression, channelFormat: soundParsed.channelFormat },
    sequence: {
      targetPath: sequenceResult.targetPath,
      playback: sequenceParsed.playback,
      trackCount: sequenceParsed.tracks.length,
      positionFrames
    },
    normalizedEvents: {
      DrawGUI: normalizedDrawGui,
      Draw64: normalizedDraw64,
      alarm0: normalizedAlarm
    },
    missingRoom
  }, null, 2));
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
