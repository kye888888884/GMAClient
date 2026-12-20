export const BLOB_N = 1;
export const BLOB_NE = 2;
export const BLOB_E = 4;
export const BLOB_SE = 8;
export const BLOB_S = 16;
export const BLOB_SW = 32;
export const BLOB_W = 64;
export const BLOB_NW = 128;

export type BlobSlot = {
  slotIndex: number;
  mask8: number;
  preview3x3: boolean[];
};

export type CornerSlot = {
  slotIndex: number;
  cornerMask: number;
  preview2x2: boolean[];
};

export type AutoTileSet = {
  name?: string;
  closed_edge?: boolean;
  tiles: number[];
};

export type TileMap = {
  width: number;
  height: number;
  data: number[];
};

export function decodeTileIndex(value: unknown): number {
  const u = Number(value);
  if (!Number.isFinite(u)) return 0;
  return ((u | 0) >>> 0) & 0x0007ffff;
}

function maskPreview(mask8: number): boolean[] {
  return [
    (mask8 & BLOB_NW) !== 0,
    (mask8 & BLOB_N) !== 0,
    (mask8 & BLOB_NE) !== 0,
    (mask8 & BLOB_W) !== 0,
    true,
    (mask8 & BLOB_E) !== 0,
    (mask8 & BLOB_SW) !== 0,
    (mask8 & BLOB_S) !== 0,
    (mask8 & BLOB_SE) !== 0
  ];
}

function buildValidBlobMasks(): number[] {
  const masks: number[] = [];
  for (let orthogonal = 0; orthogonal < 16; orthogonal += 1) {
    const n = (orthogonal & 1) !== 0;
    const e = (orthogonal & 2) !== 0;
    const s = (orthogonal & 4) !== 0;
    const w = (orthogonal & 8) !== 0;
    const edgeMask =
      (n ? BLOB_N : 0) |
      (e ? BLOB_E : 0) |
      (s ? BLOB_S : 0) |
      (w ? BLOB_W : 0);
    const diagonalSlots: number[] = [];
    if (n && e) diagonalSlots.push(BLOB_NE);
    if (e && s) diagonalSlots.push(BLOB_SE);
    if (s && w) diagonalSlots.push(BLOB_SW);
    if (w && n) diagonalSlots.push(BLOB_NW);
    for (let diagonal = 0; diagonal < (1 << diagonalSlots.length); diagonal += 1) {
      let mask = edgeMask;
      for (let index = 0; index < diagonalSlots.length; index += 1) {
        if ((diagonal & (1 << index)) !== 0) mask |= diagonalSlots[index];
      }
      masks.push(mask);
    }
  }
  return masks;
}

const VALID_BLOB_MASKS = buildValidBlobMasks();
VALID_BLOB_MASKS.push(BLOB_NE);
VALID_BLOB_MASKS.push(BLOB_NW);
const BROWN_AND_TOP_SLOTS = new Set([20, 21, 22, 23, 33, 34, 35, 36, 37, 42, 43, 45, 46]);
const HORIZONTAL_SLOTS = [20, 28, 33];
const VERTICAL_SLOTS = [16, 24, 32];

function assignBlobTemplate(): number[] {
  const table = new Array<number>(47).fill(-1);
  const used = new Set<number>();

  const horizontalMasks = [BLOB_E, BLOB_W, BLOB_E | BLOB_W];
  HORIZONTAL_SLOTS.forEach((slotIndex, index) => {
    const mask = horizontalMasks[index];
    table[slotIndex] = mask;
    used.add(mask);
  });

  const verticalMasks = [BLOB_N, BLOB_N | BLOB_S, BLOB_S];
  VERTICAL_SLOTS.forEach((slotIndex, index) => {
    const mask = verticalMasks[index];
    table[slotIndex] = mask;
    used.add(mask);
  });

  for (const slotIndex of BROWN_AND_TOP_SLOTS) {
    if (table[slotIndex] >= 0) continue;
    const available = VALID_BLOB_MASKS.find((candidate) =>
      (candidate & BLOB_N) === 0 &&
      !used.has(candidate));
    if (available === undefined) throw new Error("Unable to assign 47-tile north-empty template");
    table[slotIndex] = available;
    used.add(available);
  }

  for (let slotIndex = 0; slotIndex < table.length; slotIndex += 1) {
    if (table[slotIndex] >= 0) continue;
    const mask = VALID_BLOB_MASKS.find((candidate) => !used.has(candidate));
    if (mask === undefined) throw new Error("Unable to complete 47-tile template");
    table[slotIndex] = mask;
    used.add(mask);
  }
  return table;
}

export const BLOBBLOB_47_MASKS: number[] = assignBlobTemplate();

export const BLOB_47_TEMPLATE: BlobSlot[] = BLOBBLOB_47_MASKS.map((mask8, slotIndex) => ({
  slotIndex,
  mask8,
  preview3x3: maskPreview(mask8)
}));

export const GM_AUTOTILE_47_SLOTS: BlobSlot[] = BLOB_47_TEMPLATE;

export const CORNER_16_TEMPLATE: CornerSlot[] = Array.from({ length: 16 }, (_, slotIndex) => ({
  slotIndex,
  cornerMask: slotIndex,
  preview2x2: [
    (slotIndex & 1) !== 0,
    (slotIndex & 2) !== 0,
    (slotIndex & 4) !== 0,
    (slotIndex & 8) !== 0
  ]
}));

function pickSlot9(slots9: number[], candidates: number[], fallbackIndexes: number[] = []): number {
  for (const index of candidates) {
    if (Number.isInteger(slots9[index]) && slots9[index] > 0) return slots9[index];
  }
  for (const index of fallbackIndexes) {
    if (Number.isInteger(slots9[index]) && slots9[index] > 0) return slots9[index];
  }
  return 0;
}

export function compileAutoTile3To47(
  slots3: [number, number, number],
  options: { capEndsWithOther?: boolean } = {}
): number[] {
  const [horizontal = 0, vertical = 0, other = 0] = slots3;
  const capEndsWithOther = options.capEndsWithOther !== false;
  return BLOB_47_TEMPLATE.map((slot) => {
    const isVertical = (slot.mask8 & BLOB_W) === 0
      && (slot.mask8 & BLOB_E) === 0
      && (((slot.mask8 & BLOB_N) !== 0) || ((slot.mask8 & BLOB_S) !== 0));
    if (isVertical) {
      const n = (slot.mask8 & BLOB_N) !== 0;
      const s = (slot.mask8 & BLOB_S) !== 0;
      const isMiddle = n && s;
      return !capEndsWithOther || isMiddle ? (vertical || other) : other;
    }
    const isHorizontal = (slot.mask8 & BLOB_N) === 0
      && (slot.mask8 & BLOB_S) === 0
      && (((slot.mask8 & BLOB_W) !== 0) || ((slot.mask8 & BLOB_E) !== 0));
    if (isHorizontal) {
      const w = (slot.mask8 & BLOB_W) !== 0;
      const e = (slot.mask8 & BLOB_E) !== 0;
      const isMiddle = w && e;
      return !capEndsWithOther || isMiddle ? (horizontal || other) : other;
    }
    return other;
  });
}

export function compileAutoTile9To47(slots9: number[]): number[] {
  if (!Array.isArray(slots9) || slots9.length !== 9) {
    throw new Error("slots9 must contain exactly 9 entries");
  }
  const [TL, T, TR, L, C, R, BL, B, BR] = slots9;
  return BLOB_47_TEMPLATE.map((slot) => {
    if (slot.slotIndex === 28 || slot.slotIndex === 32) {
      return pickSlot9(slots9, [4]);
    }
    const n = (slot.mask8 & BLOB_N) !== 0;
    const e = (slot.mask8 & BLOB_E) !== 0;
    const s = (slot.mask8 & BLOB_S) !== 0;
    const w = (slot.mask8 & BLOB_W) !== 0;

    if (!n && !w && e && s) return pickSlot9(slots9, [0, 1, 3, 4], [1, 3, 4]);
    if (!n && !e && w && s) return pickSlot9(slots9, [2, 1, 5, 4], [1, 5, 4]);
    if (!n) return pickSlot9(slots9, [1, 4]);
    if (!s && !w && e && n) return pickSlot9(slots9, [6, 7, 3, 4], [7, 3, 4]);
    if (!s && !e && w && n) return pickSlot9(slots9, [8, 7, 5, 4], [7, 5, 4]);
    if (!s) return pickSlot9(slots9, [7, 4]);
    if (!w) return pickSlot9(slots9, [3, 4]);
    if (!e) return pickSlot9(slots9, [5, 4]);
    if (n && e && s && w) return pickSlot9(slots9, [4]);
    return pickSlot9(slots9, [4]);
  });
}

export function extractAutoTile3From47(tiles: number[]): [number, number, number] {
  const horizontal = pickSlot9(
    [tiles[20] ?? 0, tiles[28] ?? 0, tiles[33] ?? 0, 0, 0, 0, 0, 0, 0],
    [0, 1, 2]
  );
  const vertical = pickSlot9(
    [tiles[16] ?? 0, tiles[24] ?? 0, tiles[32] ?? 0, 0, 0, 0, 0, 0, 0],
    [0, 1, 2]
  );
  let other = 0;
  for (let index = 0; index < 47; index += 1) {
    const value = tiles[index] ?? 0;
    if (value > 0 && value !== horizontal && value !== vertical) {
      other = value;
      break;
    }
  }
  if (!other) other = horizontal || vertical;
  return [horizontal, vertical, other];
}

export function extractAutoTile9From47(tiles: number[]): number[] {
  const findSlot = (predicate: (slot: BlobSlot) => boolean): number => {
    const slot = BLOB_47_TEMPLATE.find(predicate);
    return slot ? (tiles[slot.slotIndex] ?? 0) : 0;
  };
  const n = (slot: BlobSlot) => (slot.mask8 & BLOB_N) !== 0;
  const e = (slot: BlobSlot) => (slot.mask8 & BLOB_E) !== 0;
  const s = (slot: BlobSlot) => (slot.mask8 & BLOB_S) !== 0;
  const w = (slot: BlobSlot) => (slot.mask8 & BLOB_W) !== 0;
  const TL = findSlot((slot) => !n(slot) && !w(slot) && e(slot) && s(slot))
    || findSlot((slot) => !n(slot)) || findSlot((slot) => n(slot) && w(slot) && !e(slot));
  const T = findSlot((slot) => !n(slot) && !w(slot) && !e(slot))
    || findSlot((slot) => !n(slot));
  const TR = findSlot((slot) => !n(slot) && !e(slot) && w(slot) && s(slot))
    || findSlot((slot) => !n(slot));
  const L = findSlot((slot) => n(slot) && !w(slot) && e(slot) && s(slot))
    || findSlot((slot) => !w(slot));
  const C = findSlot((slot) => n(slot) && e(slot) && s(slot) && w(slot));
  const R = findSlot((slot) => n(slot) && e(slot) && s(slot) && !w(slot))
    || findSlot((slot) => !e(slot));
  const BL = findSlot((slot) => !s(slot) && !w(slot) && e(slot) && n(slot))
    || findSlot((slot) => !s(slot));
  const B = findSlot((slot) => !s(slot) && !w(slot) && !e(slot))
    || findSlot((slot) => !s(slot));
  const BR = findSlot((slot) => !s(slot) && !e(slot) && w(slot) && n(slot))
    || findSlot((slot) => !s(slot));
  return [TL, T, TR, L, C, R, BL, B, BR];
}

export function assignAutoTileSlot(
  autoTile: { name?: string; "%Name"?: string; tiles: number[] },
  autoTileMeta: Record<string, unknown>,
  slotIndex: number,
  tileIndex: number
): { autoTile: { name?: string; "%Name"?: string; tiles: number[] }; autoTileMeta: Record<string, unknown>; nextSlot: number } {
  const name = typeof autoTile.name === "string"
    ? autoTile.name
    : (typeof autoTile["%Name"] === "string" ? autoTile["%Name"] : "");
  const safeTileIndex = Number.isInteger(tileIndex) && tileIndex >= 0 ? tileIndex : 0;
  const sourceMeta = autoTileMeta && typeof autoTileMeta === "object" ? autoTileMeta : {};
  const rawMeta = name && sourceMeta[name] && typeof sourceMeta[name] === "object"
    ? sourceMeta[name] as { mode?: string; slots?: unknown[]; capEndsWithOther?: boolean }
    : null;
  const mode = rawMeta?.mode;
  const tiles = Array.isArray(autoTile.tiles) ? [...autoTile.tiles] : [];

  if (mode === "9") {
    const slots = Array.isArray(rawMeta?.slots) && rawMeta.slots.length === 9
      ? rawMeta.slots.map((value) => Number.isInteger(value) && Number(value) >= 0 ? Number(value) : 0)
      : extractAutoTile9From47(tiles);
    if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= 9) {
      return { autoTile: { ...autoTile, tiles }, autoTileMeta: sourceMeta, nextSlot: 0 };
    }
    const nextSlots = [...slots];
    nextSlots[slotIndex] = safeTileIndex;
    return {
      autoTile: { ...autoTile, tiles: compileAutoTile9To47(nextSlots) },
      autoTileMeta: name
        ? { ...sourceMeta, [name]: { mode: "9", slots: nextSlots } }
        : sourceMeta,
      nextSlot: (slotIndex + 1) % 9
    };
  }

  if (mode === "3") {
    const slots = Array.isArray(rawMeta?.slots) && rawMeta.slots.length === 3
      ? rawMeta.slots.map((value) => Number.isInteger(value) && Number(value) >= 0 ? Number(value) : 0)
      : extractAutoTile3From47(tiles);
    const capEndsWithOther = rawMeta?.capEndsWithOther !== false;
    if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= 3) {
      return { autoTile: { ...autoTile, tiles }, autoTileMeta: sourceMeta, nextSlot: 0 };
    }
    const nextSlots: [number, number, number] = [...slots] as [number, number, number];
    nextSlots[slotIndex] = safeTileIndex;
    return {
      autoTile: { ...autoTile, tiles: compileAutoTile3To47(nextSlots, { capEndsWithOther }) },
      autoTileMeta: name
        ? { ...sourceMeta, [name]: { mode: "3", slots: nextSlots, capEndsWithOther } }
        : sourceMeta,
      nextSlot: (slotIndex + 1) % 3
    };
  }

  if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= tiles.length) {
    return { autoTile: { ...autoTile, tiles }, autoTileMeta: sourceMeta, nextSlot: 0 };
  }
  tiles[slotIndex] = safeTileIndex;
  return {
    autoTile: { ...autoTile, tiles },
    autoTileMeta: sourceMeta,
    nextSlot: (slotIndex + 1) % tiles.length
  };
}

export function resolveAutoTile47(
  col: number,
  row: number,
  width: number,
  height: number,
  data: number[] | null | undefined,
  tiles: number[],
  closedEdge = false
): number {
  const indexSet = new Set(tiles.filter((tileIndex) => Number.isInteger(tileIndex) && tileIndex > 0));
  const member = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= width || y >= height) return closedEdge;
    return indexSet.has(decodeTileIndex(data?.[y * width + x]));
  };
  const n = member(col, row - 1);
  const ne = member(col + 1, row - 1);
  const e = member(col + 1, row);
  const se = member(col + 1, row + 1);
  const s = member(col, row + 1);
  const sw = member(col - 1, row + 1);
  const w = member(col - 1, row);
  const nw = member(col - 1, row - 1);
  let mask = 0;
  if (n) mask |= BLOB_N;
  if (n && e && ne) mask |= BLOB_NE;
  if (e) mask |= BLOB_E;
  if (e && s && se) mask |= BLOB_SE;
  if (s) mask |= BLOB_S;
  if (s && w && sw) mask |= BLOB_SW;
  if (w) mask |= BLOB_W;
  if (w && n && nw) mask |= BLOB_NW;
  const slot = BLOB_47_TEMPLATE.find((entry) => entry.mask8 === mask);
  return slot?.slotIndex ?? 0;
}

export function applyAutoTile47(
  map: TileMap,
  positions: Array<{ col: number; row: number }>,
  autoTile: AutoTileSet
): TileMap {
  const width = Math.max(0, Math.floor(map.width));
  const height = Math.max(0, Math.floor(map.height));
  const data = Array.isArray(map.data) ? map.data.map((value) => ((Number(value) | 0) >>> 0)) : Array(width * height).fill(0);
  if (width <= 0 || height <= 0 || !Array.isArray(autoTile?.tiles) || autoTile.tiles.length !== 47) {
    return { width, height, data };
  }
  const tiles = autoTile.tiles;
  const affected = new Set<string>();
  const positionKeys = new Set(positions.map((position) => `${position.col}:${position.row}`));
  const indexSet = new Set(tiles.filter((tileIndex) => Number.isInteger(tileIndex) && tileIndex > 0));
  for (const position of positions) {
    for (let row = position.row - 1; row <= position.row + 1; row += 1) {
      for (let col = position.col - 1; col <= position.col + 1; col += 1) {
        if (col >= 0 && row >= 0 && col < width && row < height) affected.add(`${col}:${row}`);
      }
    }
  }
  for (const key of affected) {
    const [colText, rowText] = key.split(":");
    const col = Number(colText);
    const row = Number(rowText);
    const currentIndex = decodeTileIndex(data[row * width + col]);
    if (positionKeys.has(key) && currentIndex === 0) continue;
    if (!positionKeys.has(key) && !indexSet.has(currentIndex)) continue;
    const slotIndex = resolveAutoTile47(col, row, width, height, data, tiles, autoTile.closed_edge === true);
    data[row * width + col] = ((tiles[slotIndex] ?? 0) | 0) >>> 0;
  }
  return { width, height, data };
}

function cornerMaskForCell(
  col: number,
  row: number,
  width: number,
  height: number,
  data: number[] | null | undefined,
  tiles: number[],
  closedEdge: boolean
): number {
  const indexSet = new Set(tiles.filter((tileIndex) => Number.isInteger(tileIndex) && tileIndex > 0));
  const member = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= width || y >= height) return closedEdge;
    return indexSet.has(decodeTileIndex(data?.[y * width + x]));
  };
  let mask = 0;
  if (member(col - 1, row) && member(col, row - 1) && member(col, row)) mask |= 1;
  if (member(col + 1, row) && member(col, row - 1) && member(col, row)) mask |= 2;
  if (member(col - 1, row) && member(col, row + 1) && member(col, row)) mask |= 4;
  if (member(col + 1, row) && member(col, row + 1) && member(col, row)) mask |= 8;
  return mask;
}

export function applyAutoTile16(
  map: TileMap,
  positions: Array<{ col: number; row: number }>,
  autoTile: AutoTileSet
): TileMap {
  const width = Math.max(0, Math.floor(map.width));
  const height = Math.max(0, Math.floor(map.height));
  const data = Array.isArray(map.data) ? map.data.map((value) => ((Number(value) | 0) >>> 0)) : Array(width * height).fill(0);
  if (width <= 0 || height <= 0 || !Array.isArray(autoTile?.tiles) || autoTile.tiles.length !== 16) {
    return { width, height, data };
  }
  const affected = new Set<string>();
  const positionKeys = new Set(positions.map((position) => `${position.col}:${position.row}`));
  const indexSet = new Set(autoTile.tiles.filter((tileIndex) => Number.isInteger(tileIndex) && tileIndex > 0));
  for (const position of positions) {
    for (let row = position.row - 1; row <= position.row + 1; row += 1) {
      for (let col = position.col - 1; col <= position.col + 1; col += 1) {
        if (col >= 0 && row >= 0 && col < width && row < height) affected.add(`${col}:${row}`);
      }
    }
  }
  for (const key of affected) {
    const [colText, rowText] = key.split(":");
    const col = Number(colText);
    const row = Number(rowText);
    const currentIndex = decodeTileIndex(data[row * width + col]);
    if (positionKeys.has(key) && currentIndex === 0) continue;
    if (!positionKeys.has(key) && !indexSet.has(currentIndex)) continue;
    const cornerMask = cornerMaskForCell(col, row, width, height, data, autoTile.tiles, autoTile.closed_edge === true);
    data[row * width + col] = ((autoTile.tiles[cornerMask] ?? 0) | 0) >>> 0;
  }
  return { width, height, data };
}
