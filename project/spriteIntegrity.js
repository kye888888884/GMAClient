import fs from "node:fs";
import { PNG } from "pngjs";
import { keyframeStore } from "./sequenceKeyframes.js";

export function spriteSequence(sequence = {}) {
  // Match the embedded sequence in a GameMaker 2024.x bitmap sprite.
  return {
    "$GMSequence":"v1", "%Name":"", autoRecord:true, backdropHeight:1080,
    backdropImageOpacity:0.5, backdropImagePath:"", backdropWidth:1920,
    backdropXOffset:0, backdropYOffset:0, events:keyframeStore("MessageEventKeyframe"),
    eventStubScript:null, eventToFunction:{}, length:1, lockOrigin:false,
    moments:keyframeStore("MomentsEventKeyframe"), name:"", playback:1,
    playbackSpeed:15, playbackSpeedType:0, resourceType:"GMSequence", resourceVersion:"2.0",
    showBackdrop:true, showBackdropImage:false, timeUnits:1, tracks:[],
    visibleRange:{x:0,y:0}, volume:1, xorigin:0, yorigin:0, ...sequence
  };
}

export function missingSequenceVersion(sprite) {
  const seq = sprite.sequence;
  return sprite.type === 0 && sprite.$GMSprite === "v2" && sprite.frames?.length > 0 &&
    (!seq?.$GMSequence || seq.resourceType !== "GMSequence" || !seq.resourceVersion);
}

export function inspectPixels(file, {width,height}) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      width*height > 4096*4096 || fs.statSync(file).size > 32*1024*1024) {
    throw Error("프레임이 픽셀 검사 범위를 벗어났습니다.");
  }
  const bytes = fs.readFileSync(file);
  if (bytes.length < 24 || bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== height) {
    throw Error("PNG와 스프라이트 크기가 다릅니다.");
  }
  const {data} = PNG.sync.read(bytes);
  let visiblePixels = 0;
  for (let i=3; i<data.length; i+=4) if (data[i]) visiblePixels++;
  return {width,height,visiblePixels,totalPixels:width*height};
}

export function solidPng(width,height,hex) {
  const image = new PNG({width,height});
  image.data.fill(Buffer.from(hex.slice(1)+"ff","hex"));
  return PNG.sync.write(image);
}
