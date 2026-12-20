export const TILE_INDEX_MASK = 0x0007ffff;
export const TILE_MIRROR = 0x10000000;
export const TILE_FLIP = 0x20000000;
export const TILE_ROTATE = 0x40000000;

export function normalizeTileValue(value) {
  const number = Number(value);
  return Number.isFinite(number) ? (number | 0) >>> 0 : 0;
}

export function decodeTileValue(value) {
  const u = normalizeTileValue(value);
  return {
    u,
    index: u & TILE_INDEX_MASK,
    mirror: (u & TILE_MIRROR) !== 0,
    flip: (u & TILE_FLIP) !== 0,
    rotate: (u & TILE_ROTATE) !== 0
  };
}

export function encodeTileValue(index, { mirror = false, flip = false, rotate = false } = {}) {
  let u = normalizeTileValue(index) & TILE_INDEX_MASK;
  if (mirror) u = (u | TILE_MIRROR) >>> 0;
  if (flip) u = (u | TILE_FLIP) >>> 0;
  if (rotate) u = (u | TILE_ROTATE) >>> 0;
  return u >>> 0;
}

export function calculateTileGrid(metadata, spriteWidth = 0, spriteHeight = 0) {
  const tileWidth = Number(metadata?.tileWidth) > 0 ? Number(metadata.tileWidth) : 0;
  const tileHeight = Number(metadata?.tileHeight) > 0 ? Number(metadata.tileHeight) : 0;
  const tilexoff = Math.max(0, Number(metadata?.tilexoff) || 0);
  const tileyoff = Math.max(0, Number(metadata?.tileyoff) || 0);
  const tilehsep = Math.max(0, Number(metadata?.tilehsep) || 0);
  const tilevsep = Math.max(0, Number(metadata?.tilevsep) || 0);
  const width = Math.max(0, Number(spriteWidth) || 0);
  const height = Math.max(0, Number(spriteHeight) || 0);
  const sheetCols = tileWidth > 0 && width >= tilexoff + tileWidth
    ? Math.floor((width - tilexoff + tilehsep) / (tileWidth + tilehsep))
    : 0;
  const sheetRows = tileHeight > 0 && height >= tileyoff + tileHeight
    ? Math.floor((height - tileyoff + tilevsep) / (tileHeight + tilevsep))
    : 0;
  return {
    tileWidth,
    tileHeight,
    tilexoff,
    tileyoff,
    tilehsep,
    tilevsep,
    sheetCols,
    sheetRows,
    tileCount: sheetCols * sheetRows,
    cols: sheetCols,
    rows: sheetRows
  };
}

export function tileIndexToCell(index, sheetCols) {
  const cols = Number(sheetCols) > 0 ? Math.floor(Number(sheetCols)) : 0;
  const value = normalizeTileValue(index);
  if (!cols || value === 0) return { col: 0, row: 0 };
  return {
    col: value % cols,
    row: Math.floor(value / cols)
  };
}

export function tileIndexToSource(index, metadata, spriteWidth = 0, spriteHeight = 0) {
  const grid = calculateTileGrid(metadata, spriteWidth, spriteHeight);
  const value = normalizeTileValue(index);
  if (value === 0 || value >= grid.tileCount) return null;
  const cell = tileIndexToCell(value, grid.sheetCols);
  return {
    ...cell,
    sx: grid.tilexoff + cell.col * (grid.tileWidth + grid.tilehsep),
    sy: grid.tileyoff + cell.row * (grid.tileHeight + grid.tilevsep),
    ...grid
  };
}

export function tileCellToIndex(col, row, sheetCols) {
  const cols = Number(sheetCols) > 0 ? Math.floor(Number(sheetCols)) : 0;
  if (!cols) return 0;
  return row * cols + col;
}

export function sourcePointToTileCell(sourceX, sourceY, metadata, spriteWidth = 0, spriteHeight = 0) {
  const grid = calculateTileGrid(metadata, spriteWidth, spriteHeight);
  if (!grid.sheetCols || !grid.sheetRows) return null;
  const x = Number(sourceX);
  const y = Number(sourceY);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const col = Math.floor((x - grid.tilexoff) / (grid.tileWidth + grid.tilehsep));
  const row = Math.floor((y - grid.tileyoff) / (grid.tileHeight + grid.tilevsep));
  if (col < 0 || row < 0 || col >= grid.sheetCols || row >= grid.sheetRows) return null;
  const source = grid.tilexoff + col * (grid.tileWidth + grid.tilehsep);
  const sourceY0 = grid.tileyoff + row * (grid.tileHeight + grid.tilevsep);
  if (x < source || x >= source + grid.tileWidth
    || y < sourceY0 || y >= sourceY0 + grid.tileHeight) return null;
  const index = tileCellToIndex(col, row, grid.sheetCols);
  if (index >= grid.tileCount) return null;
  return { col, row, index, ...grid };
}
