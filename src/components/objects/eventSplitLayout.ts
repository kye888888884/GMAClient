export const MAX_EVENT_ROWS = 2;
export const MAX_EVENT_COLS = 3;
export const MAX_EVENT_PANES = MAX_EVENT_ROWS * MAX_EVENT_COLS;

export type DropDirection = "top" | "bottom" | "left" | "right";

export type EventSplitLayout = {
  rows: string[][];
  rowWeights: number[];
  colWeights: number[][];
};

export type DropTarget =
  | { scope: "workspace"; direction: "top" | "bottom" }
  | { scope: "pane"; rowIndex: number; colIndex: number; direction: DropDirection; relativeX?: number };

export type PreviewRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type DropResolution = {
  allowed: boolean;
  reason?: string;
  direction: DropDirection;
  placementLabel: string;
  nextLayout: EventSplitLayout;
  previewRect: PreviewRect;
  changed: boolean;
};

const DIRECTION_LABELS: Record<DropDirection, string> = {
  top: "위쪽에 분할",
  bottom: "아래쪽에 분할",
  left: "왼쪽에 분할",
  right: "오른쪽에 분할"
};

export function createEmptyLayout(): EventSplitLayout {
  return { rows: [], rowWeights: [], colWeights: [] };
}

export function createSinglePaneLayout(fileName: string): EventSplitLayout {
  return {
    rows: [[fileName]],
    rowWeights: [1],
    colWeights: [[1]]
  };
}

export function normalizeWeights(weights: number[], count: number): number[] {
  if (count <= 0) return [];
  const safe = Array.from({ length: count }, (_, index) => {
    const value = Number(weights[index]);
    return Number.isFinite(value) && value > 0 ? value : 1;
  });
  const total = safe.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return Array.from({ length: count }, () => 1 / count);
  return safe.map((value) => value / total);
}

export function flattenLayout(layout: EventSplitLayout): string[] {
  const result: string[] = [];
  for (const row of layout.rows) {
    for (const fileName of row) result.push(fileName);
  }
  return result;
}

export function findPanePosition(
  layout: EventSplitLayout,
  fileName: string
): { rowIndex: number; colIndex: number } | null {
  for (let rowIndex = 0; rowIndex < layout.rows.length; rowIndex++) {
    const colIndex = layout.rows[rowIndex].indexOf(fileName);
    if (colIndex !== -1) return { rowIndex, colIndex };
  }
  return null;
}

export function layoutsEqual(left: EventSplitLayout, right: EventSplitLayout): boolean {
  if (left.rows.length !== right.rows.length) return false;
  for (let rowIndex = 0; rowIndex < left.rows.length; rowIndex++) {
    const a = left.rows[rowIndex];
    const b = right.rows[rowIndex];
    if (a.length !== b.length) return false;
    for (let colIndex = 0; colIndex < a.length; colIndex++) {
      if (a[colIndex] !== b[colIndex]) return false;
    }
  }
  return true;
}

export function cloneLayout(layout: EventSplitLayout): EventSplitLayout {
  return {
    rows: layout.rows.map((row) => [...row]),
    rowWeights: [...layout.rowWeights],
    colWeights: layout.colWeights.map((weights) => [...weights])
  };
}

export function removePane(layout: EventSplitLayout, fileName: string): EventSplitLayout {
  const pos = findPanePosition(layout, fileName);
  if (!pos) return layout;

  const rows: string[][] = [];
  const rowWeights: number[] = [];
  const colWeights: number[][] = [];

  for (let r = 0; r < layout.rows.length; r++) {
    if (r !== pos.rowIndex) {
      rows.push([...layout.rows[r]]);
      rowWeights.push(layout.rowWeights[r] ?? 1);
      colWeights.push(normalizeWeights(layout.colWeights[r] ?? [], layout.rows[r].length));
      continue;
    }
    const nextRow = layout.rows[r].filter((_, c) => c !== pos.colIndex);
    if (nextRow.length === 0) continue;
    const nextCols = (layout.colWeights[r] ?? []).filter((_, c) => c !== pos.colIndex);
    rows.push(nextRow);
    rowWeights.push(layout.rowWeights[r] ?? 1);
    colWeights.push(normalizeWeights(nextCols, nextRow.length));
  }

  return {
    rows,
    rowWeights: normalizeWeights(rowWeights, rows.length),
    colWeights
  };
}

export function replacePane(
  layout: EventSplitLayout,
  targetFileName: string,
  nextFileName: string
): EventSplitLayout {
  if (targetFileName === nextFileName) return layout;
  const existing = findPanePosition(layout, nextFileName);
  if (existing) return layout;
  const pos = findPanePosition(layout, targetFileName);
  if (!pos) return createSinglePaneLayout(nextFileName);
  const next = cloneLayout(layout);
  next.rows[pos.rowIndex][pos.colIndex] = nextFileName;
  return next;
}

// Selecting an event keeps the active slot and all splitter sizes. If the
// requested file is already visible, exchange the two files, never duplicate it.
export function showEventInPane(layout: EventSplitLayout, active: string | null, fileName: string) {
  const target = (active && findPanePosition(layout, active)) || findPanePosition(layout, flattenLayout(layout)[0]);
  if (!target) return createSinglePaneLayout(fileName);
  const previous = layout.rows[target.rowIndex][target.colIndex];
  if (previous === fileName) return layout;
  const existing = findPanePosition(layout, fileName);
  if (!existing) return replacePane(layout, previous, fileName);
  const next = cloneLayout(layout);
  next.rows[existing.rowIndex][existing.colIndex] = previous;
  next.rows[target.rowIndex][target.colIndex] = fileName;
  return next;
}

export function pruneLayoutToEvents(
  layout: EventSplitLayout,
  validFileNames: Set<string>
): EventSplitLayout {
  const rows: string[][] = [];
  const rowWeights: number[] = [];
  const colWeights: number[][] = [];

  for (let r = 0; r < layout.rows.length; r++) {
    const nextRow: string[] = [];
    const nextCols: number[] = [];
    const weights = normalizeWeights(layout.colWeights[r] ?? [], layout.rows[r].length);
    for (let c = 0; c < layout.rows[r].length; c++) {
      const fileName = layout.rows[r][c];
      if (!validFileNames.has(fileName)) continue;
      nextRow.push(fileName);
      nextCols.push(weights[c]);
    }
    if (nextRow.length === 0) continue;
    rows.push(nextRow);
    rowWeights.push(layout.rowWeights[r] ?? 1);
    colWeights.push(normalizeWeights(nextCols, nextRow.length));
  }

  return {
    rows,
    rowWeights: normalizeWeights(rowWeights, rows.length),
    colWeights
  };
}

export function getPaneRectPercent(layout: EventSplitLayout, fileName: string): PreviewRect | null {
  const pos = findPanePosition(layout, fileName);
  if (!pos) return null;
  const rowWeights = normalizeWeights(layout.rowWeights, layout.rows.length);
  let top = 0;
  for (let r = 0; r < pos.rowIndex; r++) top += rowWeights[r] * 100;
  const height = rowWeights[pos.rowIndex] * 100;

  const colWeights = normalizeWeights(
    layout.colWeights[pos.rowIndex] ?? [],
    layout.rows[pos.rowIndex].length
  );
  let left = 0;
  for (let c = 0; c < pos.colIndex; c++) left += colWeights[c] * 100;
  const width = colWeights[pos.colIndex] * 100;

  return { left, top, width, height };
}

function insertIntoRow(
  layout: EventSplitLayout,
  rowIndex: number,
  insertIndex: number,
  fileName: string
): EventSplitLayout {
  const next = cloneLayout(layout);
  const row = next.rows[rowIndex];
  const clampedIndex = Math.max(0, Math.min(row.length, insertIndex));
  const currentWeights = normalizeWeights(next.colWeights[rowIndex] ?? [], row.length);
  const newShare = 1 / (row.length + 1);
  const scaled = currentWeights.map((weight) => weight * (1 - newShare));
  row.splice(clampedIndex, 0, fileName);
  scaled.splice(clampedIndex, 0, newShare);
  next.colWeights[rowIndex] = normalizeWeights(scaled, row.length);
  next.rowWeights = normalizeWeights(next.rowWeights, next.rows.length);
  return next;
}

function insertNewRow(
  layout: EventSplitLayout,
  rowIndex: number,
  fileName: string
): EventSplitLayout {
  const next = cloneLayout(layout);
  const currentRows = normalizeWeights(next.rowWeights, next.rows.length);
  const newShare = next.rows.length === 0 ? 1 : 0.5;
  const scaledRows = currentRows.map((weight) => weight * (1 - newShare));
  const clampedRow = Math.max(0, Math.min(next.rows.length, rowIndex));
  next.rows.splice(clampedRow, 0, [fileName]);
  next.colWeights.splice(clampedRow, 0, [1]);
  scaledRows.splice(clampedRow, 0, newShare);
  next.rowWeights = normalizeWeights(scaledRows, next.rows.length);
  return next;
}

function nearestInsertIndexInRow(
  layout: EventSplitLayout,
  rowIndex: number,
  relativeX: number
): number {
  const row = layout.rows[rowIndex];
  if (!row || row.length === 0) return 0;
  const weights = normalizeWeights(layout.colWeights[rowIndex] ?? [], row.length);
  let cursor = 0;
  for (let c = 0; c < row.length; c++) {
    const mid = cursor + weights[c] * 0.5;
    if (relativeX < mid) return c;
    cursor += weights[c];
  }
  return row.length;
}

function blockedPreviewRect(
  layout: EventSplitLayout,
  target: DropTarget
): PreviewRect {
  if (target.scope === "workspace") {
    return target.direction === "top"
      ? { left: 0, top: 0, width: 100, height: 22 }
      : { left: 0, top: 78, width: 100, height: 22 };
  }
  const targetFile = layout.rows[target.rowIndex]?.[target.colIndex];
  const pane = targetFile ? getPaneRectPercent(layout, targetFile) : null;
  if (!pane) return { left: 0, top: 0, width: 100, height: 100 };
  if (target.direction === "left") {
    return { left: pane.left, top: pane.top, width: pane.width * 0.35, height: pane.height };
  }
  if (target.direction === "right") {
    return {
      left: pane.left + pane.width * 0.65,
      top: pane.top,
      width: pane.width * 0.35,
      height: pane.height
    };
  }
  if (target.direction === "top") {
    return { left: pane.left, top: pane.top, width: pane.width, height: pane.height * 0.35 };
  }
  return {
    left: pane.left,
    top: pane.top + pane.height * 0.65,
    width: pane.width,
    height: pane.height * 0.35
  };
}

export function resolveEventDrop(
  layout: EventSplitLayout,
  fileName: string,
  target: DropTarget
): DropResolution {
  const direction = target.direction;
  if (layout.rows.length === 0) {
    const nextLayout = createSinglePaneLayout(fileName);
    return {
      allowed: true,
      direction,
      placementLabel: "에디터에 열기",
      nextLayout,
      previewRect: { left: 0, top: 0, width: 100, height: 100 },
      changed: true
    };
  }

  const existingPos = findPanePosition(layout, fileName);
  const totalPanes = flattenLayout(layout).length;

  // Resolve target anchor before removing so pane identity survives relocation.
  const anchorFileName =
    target.scope === "pane" ? layout.rows[target.rowIndex]?.[target.colIndex] ?? null : null;

  if (!existingPos && totalPanes >= MAX_EVENT_PANES) {
    return {
      allowed: false,
      reason: `최대 ${MAX_EVENT_PANES}칸(상하 ${MAX_EVENT_ROWS}×좌우 ${MAX_EVENT_COLS})까지 배치할 수 있습니다.`,
      direction,
      placementLabel: "최대 6칸",
      nextLayout: layout,
      previewRect: blockedPreviewRect(layout, target),
      changed: false
    };
  }

  const baseLayout = existingPos ? removePane(layout, fileName) : layout;
  if (baseLayout.rows.length === 0) {
    const single = createSinglePaneLayout(fileName);
    return {
      allowed: true,
      direction,
      placementLabel: "현재 위치",
      nextLayout: single,
      previewRect: { left: 0, top: 0, width: 100, height: 100 },
      changed: false
    };
  }

  let nextLayout: EventSplitLayout | null = null;
  let blockedReason: string | undefined;

  if (target.scope === "workspace") {
    if (baseLayout.rows.length >= MAX_EVENT_ROWS) {
      blockedReason = `상하는 최대 ${MAX_EVENT_ROWS}칸까지 배치할 수 있습니다.`;
    } else {
      nextLayout = insertNewRow(baseLayout, target.direction === "top" ? 0 : baseLayout.rows.length, fileName);
    }
  } else {
    // If dragging a pane onto itself, keep it in place cleanly.
    if (existingPos && anchorFileName === fileName) {
      const rect = getPaneRectPercent(layout, fileName) ?? { left: 0, top: 0, width: 100, height: 100 };
      return {
        allowed: true,
        direction,
        placementLabel: "현재 위치",
        nextLayout: layout,
        previewRect: rect,
        changed: false
      };
    }

    const anchorPos = anchorFileName ? findPanePosition(baseLayout, anchorFileName) : null;
    if (!anchorPos) {
      // Fallback if anchor disappeared (should only happen for stale indices).
      if (baseLayout.rows.length < MAX_EVENT_ROWS && (direction === "top" || direction === "bottom")) {
        nextLayout = insertNewRow(baseLayout, direction === "top" ? 0 : baseLayout.rows.length, fileName);
      } else if (baseLayout.rows[0].length < MAX_EVENT_COLS) {
        nextLayout = insertIntoRow(baseLayout, 0, baseLayout.rows[0].length, fileName);
      } else {
        blockedReason = `최대 ${MAX_EVENT_PANES}칸(상하 ${MAX_EVENT_ROWS}×좌우 ${MAX_EVENT_COLS})까지 배치할 수 있습니다.`;
      }
    } else if (direction === "left" || direction === "right") {
      const targetRow = baseLayout.rows[anchorPos.rowIndex];
      if (targetRow.length >= MAX_EVENT_COLS) {
        blockedReason = `가로는 한 행에 최대 ${MAX_EVENT_COLS}칸까지 배치할 수 있습니다.`;
      } else {
        const insertIndex = direction === "left" ? anchorPos.colIndex : anchorPos.colIndex + 1;
        nextLayout = insertIntoRow(baseLayout, anchorPos.rowIndex, insertIndex, fileName);
      }
    } else if (baseLayout.rows.length < MAX_EVENT_ROWS) {
      // Only 1 row exists: split vertically into 2 rows.
      const insertRowIndex = direction === "top" ? anchorPos.rowIndex : anchorPos.rowIndex + 1;
      nextLayout = insertNewRow(baseLayout, insertRowIndex, fileName);
    } else {
      // Already 2 rows: allow inner top/bottom drops to place into the adjacent row when it has room.
      const adjacentRowIndex =
        direction === "bottom" && anchorPos.rowIndex === 0
          ? 1
          : direction === "top" && anchorPos.rowIndex === 1
            ? 0
            : -1;
      if (adjacentRowIndex === -1) {
        blockedReason = `상하는 최대 ${MAX_EVENT_ROWS}칸까지 배치할 수 있습니다.`;
      } else if (baseLayout.rows[adjacentRowIndex].length >= MAX_EVENT_COLS) {
        blockedReason = `가로는 한 행에 최대 ${MAX_EVENT_COLS}칸까지 배치할 수 있습니다.`;
      } else {
        const insertIndex = nearestInsertIndexInRow(
          baseLayout,
          adjacentRowIndex,
          typeof target.relativeX === "number" ? target.relativeX : 0.5
        );
        nextLayout = insertIntoRow(baseLayout, adjacentRowIndex, insertIndex, fileName);
      }
    }
  }

  if (!nextLayout) {
    return {
      allowed: false,
      reason: blockedReason || "배치할 수 없는 위치입니다.",
      direction,
      placementLabel: blockedReason || "배치 불가",
      nextLayout: layout,
      previewRect: blockedPreviewRect(layout, target),
      changed: false
    };
  }

  const changed = !layoutsEqual(layout, nextLayout);
  const previewRect = getPaneRectPercent(nextLayout, fileName) ?? {
    left: 0,
    top: 0,
    width: 100,
    height: 100
  };
  return {
    allowed: true,
    direction,
    placementLabel: changed ? DIRECTION_LABELS[direction] : "현재 위치",
    nextLayout,
    previewRect,
    changed
  };
}

export function resizeRowWeights(
  weights: number[],
  totalHeight: number,
  startY: number,
  currentY: number,
  minPx = 120
): number[] {
  const normalized = normalizeWeights(weights, weights.length);
  if (normalized.length !== 2 || totalHeight <= 0) return normalized;
  const minFraction = Math.min(0.42, Math.max(0.12, minPx / totalHeight));
  const deltaFraction = (currentY - startY) / totalHeight;
  const nextTop = Math.min(1 - minFraction, Math.max(minFraction, normalized[0] + deltaFraction));
  return [nextTop, 1 - nextTop];
}

export function resizeColWeights(
  weights: number[],
  leftIndex: number,
  totalWidth: number,
  startX: number,
  currentX: number,
  minPx = 180
): number[] {
  const normalized = normalizeWeights(weights, weights.length);
  if (leftIndex < 0 || leftIndex >= normalized.length - 1 || totalWidth <= 0) return normalized;
  const pairSum = normalized[leftIndex] + normalized[leftIndex + 1];
  const minFraction = Math.min(pairSum * 0.45, Math.max(0.1, minPx / totalWidth));
  const deltaFraction = (currentX - startX) / totalWidth;
  const nextLeft = Math.min(
    pairSum - minFraction,
    Math.max(minFraction, normalized[leftIndex] + deltaFraction)
  );
  const result = [...normalized];
  result[leftIndex] = nextLeft;
  result[leftIndex + 1] = pairSum - nextLeft;
  return normalizeWeights(result, result.length);
}

export function pickDefaultObjectEvent<T extends { eventType: number; eventNum: number; collisionObjectName?: string }>(
  sortedEvents: T[]
): T | null {
  if (!Array.isArray(sortedEvents) || sortedEvents.length === 0) return null;
  const createEvent = sortedEvents.find((event) => Number(event.eventType) === 0);
  return createEvent ?? sortedEvents[0];
}
