const MIN_WIDTH = 960;
const MIN_HEIGHT = 620;
const DEFAULT_SIZE = { width: 1320, height: 760 };
const SIZE_KEY = "gm.spriteEditor.windowSize";

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function readEditorWindowSize() {
  try {
    const saved = JSON.parse(window.localStorage.getItem(SIZE_KEY));
    if (Number.isFinite(saved?.width) && Number.isFinite(saved?.height)) {
      return { width: Math.max(MIN_WIDTH, saved.width), height: Math.max(MIN_HEIGHT, saved.height) };
    }
  } catch {
    // Storage can be disabled.
  }
  return DEFAULT_SIZE;
}

export function saveEditorWindowSize({ width, height }) {
  try {
    window.localStorage.setItem(SIZE_KEY, JSON.stringify({ width, height }));
  } catch {
    // Resizing still works when storage is disabled.
  }
}

const spriteMinimum = { width: MIN_WIDTH, height: MIN_HEIGHT };

export function fitEditorWindow(rect, viewport, minimum = spriteMinimum) {
  const width = clamp(rect.width, minimum.width, viewport.width);
  const height = clamp(rect.height, minimum.height, viewport.height);
  return {
    x: clamp(rect.x, 0, viewport.width - width),
    y: clamp(rect.y, 0, viewport.height - height),
    width,
    height,
  };
}

export function resizeEditorWindow(rect, edge, dx, dy, viewport, minimum = spriteMinimum) {
  const start = fitEditorWindow(rect, viewport, minimum);
  const minWidth = Math.min(minimum.width, viewport.width);
  const minHeight = Math.min(minimum.height, viewport.height);
  let { x, y, width, height } = start;
  if (edge.includes("w")) {
    x = clamp(start.x + dx, 0, start.x + width - minWidth);
    width += start.x - x;
  } else if (edge.includes("e")) {
    width = clamp(width + dx, minWidth, viewport.width - x);
  }
  if (edge.includes("n")) {
    y = clamp(start.y + dy, 0, start.y + height - minHeight);
    height += start.y - y;
  } else if (edge.includes("s")) {
    height = clamp(height + dy, minHeight, viewport.height - y);
  }
  return { x, y, width, height };
}
