import { fitEditorWindow, readEditorWindowSize } from "../components/spriteEditorWindowGeometry";

const storageKey = "gm.resourceEditor.geometry.v1";
export const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });

export function initialBounds({ type, defaultSize, minSize }) {
  const screen = viewport();
  try {
    const { x, y, width, height } = JSON.parse(localStorage.getItem(storageKey));
    if ([x, y, width, height].every(Number.isFinite)) {
      return fitEditorWindow({ x, y, width, height }, screen, minSize);
    }
  } catch { /* Storage may be disabled or empty. */ }
  // Use the previous standalone sprite window's size until the shell records its own.
  if (type === "sprite") defaultSize = readEditorWindowSize();
  return fitEditorWindow({
    ...defaultSize, x: Math.round((screen.width - defaultSize.width) / 2),
    y: Math.round((screen.height - defaultSize.height) / 2)
  }, screen, minSize);
}

export function rememberBounds({ x, y, width, height }) {
  try { localStorage.setItem(storageKey, JSON.stringify({ x, y, width, height })); } catch {}
}
