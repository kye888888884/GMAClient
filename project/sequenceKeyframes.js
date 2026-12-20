// Shared by the Sequence editor and the agent's sequence writer.
export function realChannel(value, previous) {
  if (previous?.resourceType === "RealKeyframe" && Object.hasOwn(previous, "RealValue")) {
    return { ...previous, RealValue: Number(value) };
  }
  const channel = {
    "$RealKeyframe": "",
    AnimCurveId: null,
    EmbeddedAnimCurve: null,
    RealValue: 0,
    resourceType: "RealKeyframe",
    resourceVersion: "2.0",
    ...previous
  };
  channel.RealValue = Number(value);
  return channel;
}

export function packColour({ r, g, b, a }) {
  const byte = (value) => Math.min(255, Math.max(0, Math.round(value)));
  return (byte(a) << 24 | byte(b) << 16 | byte(g) << 8 | byte(r)) >>> 0;
}

export function unpackColour(value) {
  return { r: value & 255, g: value >>> 8 & 255, b: value >>> 16 & 255, a: value >>> 24 };
}

export function colourChannel(rgba, previous) {
  if (previous?.resourceType === "ColourKeyframe" && Object.hasOwn(previous, "Colour")) {
    return { ...previous, Colour: packColour(rgba) };
  }
  const channel = {
    "$ColourKeyframe": "",
    AnimCurveId: null,
    Colour: 0,
    EmbeddedAnimCurve: null,
    resourceType: "ColourKeyframe",
    resourceVersion: "2.0",
    ...previous
  };
  channel.Colour = packColour(rgba);
  return channel;
}

export function keyframeStore(type, Keyframes = []) {
  const resourceType = `KeyframeStore<${type}>`;
  return { [`$${resourceType}`]: "", Keyframes, resourceType, resourceVersion: "2.0" };
}

export function sequenceKey(type, frame, channels, creation = false, original) {
  const { id, Channels, ...fields } = original ?? {};
  return {
    [`$Keyframe<${type}>`]: "",
    Channels: channels,
    Disabled: false,
    id: id || globalThis.crypto.randomUUID(),
    IsCreationKey: creation,
    Key: Number(frame),
    Length: 1,
    resourceType: `Keyframe<${type}>`,
    resourceVersion: "2.0",
    Stretch: false,
    ...fields
  };
}

export function assetChannel(type, Id) {
  return {
    [`$${type}`]: "", Id,
    ...(type === "AudioKeyframe" ? { Mode: 0 } : {}),
    resourceType: type, resourceVersion: "2.0"
  };
}

export function assetKeyframe(type, Id, length, frame = 0) {
  return sequenceKey(type, frame, { "0": assetChannel(type, Id) }, false, { Length: length });
}

export function realKeyframe(frame, values, creation = false) {
  return sequenceKey("RealKeyframe", frame,
    Object.fromEntries(values.map((value, index) => [index, realChannel(value)])), creation);
}

export function colourKeyframe(frame, rgba) {
  return sequenceKey("ColourKeyframe", frame, { "0": colourChannel(rgba) }, false);
}

// Upgrade legacy numeric channels without discarding unknown children.
export function normalizeSequenceKey(key, colour = false) {
  const channels = { ...key.Channels };
  if (colour) {
    if ([0, 1, 2, 3].every((i) => typeof channels[i] === "number")) {
      channels[0] = colourChannel({ r: channels[0], g: channels[1], b: channels[2], a: channels[3] });
      for (const i of [1, 2, 3]) delete channels[i];
    }
  } else {
    for (const [i, channel] of Object.entries(channels)) {
      if (/^\d+$/.test(i) && typeof channel === "number") channels[i] = realChannel(channel);
    }
  }
  const type = colour ? "ColourKeyframe" : "RealKeyframe";
  return sequenceKey(type, key.Key, channels, false, key);
}
