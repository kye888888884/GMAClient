// Register after Three.js so its internal GL state is rebuilt before redraw.
export function watchCanvasContext(canvas, restore, suspend, kind = "webgl") {
  const prefix = kind === "2d" ? "" : "webgl";
  let lost = false;
  function onLost(event) {
    // On a 2D canvas preventDefault would disable automatic restoration.
    if (prefix) event.preventDefault();
    if (lost) return;
    lost = true;
    suspend?.();
  }
  function onRestore() {
    if (!lost) return;
    lost = false;
    restore();
  }
  canvas.addEventListener(prefix + "contextlost", onLost);
  canvas.addEventListener(prefix + "contextrestored", onRestore);
  return {
    get lost() { return lost; },
    dispose() {
      canvas.removeEventListener(prefix + "contextlost", onLost);
      canvas.removeEventListener(prefix + "contextrestored", onRestore);
    }
  };
}
