import {
  normalizeTileValue,
  TILE_INDEX_MASK,
  TILE_MIRROR,
  TILE_FLIP,
  TILE_ROTATE
} from "../src/utils/tileIndex.js";

export {
  normalizeTileValue,
  TILE_INDEX_MASK,
  TILE_MIRROR,
  TILE_FLIP,
  TILE_ROTATE
};

function toTileJsonValue(value) {
  const unsigned = normalizeTileValue(value);
  return unsigned & 0x80000000 ? (unsigned | 0) : unsigned;
}

export function decodeTileCompressedData(tokens, expectedLength = null) {
  if (!Array.isArray(tokens)) return [];
  const output = [];
  for (let index = 0; index < tokens.length && (!expectedLength || output.length < expectedLength);) {
    const token = Number(tokens[index]);
    if (!Number.isFinite(token)) {
      index += 1;
      continue;
    }
    if (token < 0) {
      if (token === -2147483648) {
        output.push(normalizeTileValue(token));
        index += 1;
        continue;
      }
      const count = -token;
      if (!count || index + 1 >= tokens.length) {
        index += 1;
        continue;
      }
      const value = normalizeTileValue(tokens[index + 1]);
      for (let repeat = 0; repeat < count && (!expectedLength || output.length < expectedLength); repeat += 1) {
        output.push(value);
      }
      index += 2;
      continue;
    }
    if (token === 0) {
      index += 1;
      continue;
    }
    const count = token;
    for (let offset = 0; offset < count && index + 1 + offset < tokens.length
      && (!expectedLength || output.length < expectedLength); offset += 1) {
      output.push(normalizeTileValue(tokens[index + 1 + offset]));
    }
    index += 1 + count;
  }
  if (expectedLength && output.length < expectedLength) {
    while (output.length < expectedLength) output.push(0);
  }
  return output.slice(0, expectedLength || output.length);
}

export function encodeTileCompressedData(data) {
  const values = (Array.isArray(data) ? data : []).map(normalizeTileValue);
  const output = [];
  let index = 0;
  while (index < values.length) {
    let runLength = 1;
    while (index + runLength < values.length && values[index + runLength] === values[index]) {
      runLength += 1;
    }
    if (runLength >= 2) {
      const count = Math.min(runLength, 2147483647);
      output.push(-count, toTileJsonValue(values[index]));
      index += runLength;
      continue;
    }

    const literals = [];
    while (index < values.length) {
      let nextRun = 1;
      while (index + nextRun < values.length && values[index + nextRun] === values[index]) {
        nextRun += 1;
      }
      if (nextRun >= 2) break;
      literals.push(values[index]);
      index += 1;
      if (literals.length >= 2147483647) break;
    }
    if (literals.length) {
      output.push(literals.length);
      for (const literal of literals) {
        output.push(toTileJsonValue(literal));
      }
    }
  }
  return output;
}

export function decodeTileLayer(tiles) {
  const source = tiles && typeof tiles === "object" ? tiles : {};
  const width = Math.max(0, Math.floor(Number(source.SerialiseWidth) || 0));
  const height = Math.max(0, Math.floor(Number(source.SerialiseHeight) || 0));
  const expectedLength = width * height;
  if (Array.isArray(source.TileCompressedData)) {
    return {
      format: "TileCompressedData",
      width,
      height,
      data: decodeTileCompressedData(source.TileCompressedData, expectedLength)
    };
  }
  if (Array.isArray(source.TileSerialiseData)) {
    const data = source.TileSerialiseData.map(normalizeTileValue);
    if (expectedLength > 0 && data.length < expectedLength) {
      while (data.length < expectedLength) data.push(0);
    }
    return {
      format: "TileSerialiseData",
      width,
      height,
      data: expectedLength > 0 ? data.slice(0, expectedLength) : data
    };
  }
  return {
    format: "TileSerialiseData",
    width,
    height,
    data: expectedLength > 0 ? Array(expectedLength).fill(0) : []
  };
}

export function reencodeTileLayer(tiles, incoming, fallbackFormat = "TileSerialiseData") {
  const old = tiles && typeof tiles === "object" ? tiles : {};
  const width = Math.max(0, Math.floor(Number(incoming?.width ?? incoming?.SerialiseWidth ?? old.SerialiseWidth) || 0));
  const height = Math.max(0, Math.floor(Number(incoming?.height ?? incoming?.SerialiseHeight ?? old.SerialiseHeight) || 0));
  const expectedLength = width * height;
  const sourceData = Array.isArray(incoming?.data)
    ? incoming.data
    : (Array.isArray(incoming?.TileSerialiseData) ? incoming.TileSerialiseData : []);
  const data = Array.from({ length: expectedLength }, (_, index) => normalizeTileValue(sourceData[index] ?? 0));
  const format = incoming?.format === "TileCompressedData"
    || incoming?.tileFormat === "TileCompressedData"
    || (!incoming?.format && !incoming?.tileFormat && Array.isArray(old.TileCompressedData))
    ? "TileCompressedData"
    : (incoming?.format === "TileSerialiseData"
      || incoming?.tileFormat === "TileSerialiseData"
      ? "TileSerialiseData"
      : fallbackFormat);

  const output = {
    ...old,
    SerialiseHeight: height,
    SerialiseWidth: width
  };
  if (width <= 0 || height <= 0) {
    output.TileCompressedData = [];
    output.TileDataFormat = 1;
    output.TileSerialiseData = [];
    return output;
  }
  if (format === "TileCompressedData") {
    const oldDecoded = decodeTileLayer(old);
    const unchanged = oldDecoded.format === "TileCompressedData"
      && oldDecoded.width === width
      && oldDecoded.height === height
      && oldDecoded.data.length === data.length
      && oldDecoded.data.every((value, index) => normalizeTileValue(value) === normalizeTileValue(data[index]));
    const encoded = unchanged ? old.TileCompressedData : encodeTileCompressedData(data);
    const decoded = decodeTileCompressedData(encoded, null);
    if (decoded.length !== expectedLength
      || decoded.some((value, index) => normalizeTileValue(value) !== normalizeTileValue(data[index]))) {
      throw Object.assign(new Error(`TileCompressedData RLE validation failed: expected ${expectedLength}, decoded ${decoded.length}`), { status: 400 });
    }
    output.TileCompressedData = encoded;
    output.TileDataFormat = 1;
    output.TileSerialiseData = [];
  } else {
    const oldDecoded = decodeTileLayer(old);
    const unchanged = oldDecoded.format === "TileSerialiseData"
      && oldDecoded.width === width
      && oldDecoded.height === height
      && oldDecoded.data.length === data.length
      && oldDecoded.data.every((value, index) => normalizeTileValue(value) === normalizeTileValue(data[index]));
    const serialised = unchanged
      ? (Array.isArray(old.TileSerialiseData) ? old.TileSerialiseData : data.map(toTileJsonValue))
      : data.map(toTileJsonValue);
    if (serialised.length !== expectedLength) {
      throw Object.assign(new Error(`TileSerialiseData validation failed: expected ${expectedLength}, got ${serialised.length}`), { status: 400 });
    }
    output.TileSerialiseData = serialised;
    output.TileDataFormat = 1;
    delete output.TileCompressedData;
  }
  return output;
}
