import { MOUSE } from "three";

// OrbitControls reverses ROTATE/PAN when any modifier is down. Only Shift
// changes the middle button here. Right always pans, left belongs to editing.
export function bindViewportNavigation(controls, canvas) {
  const buttons = controls.mouseButtons;
  buttons.LEFT = null;
  function configure(event) {
    const reversed = event.shiftKey || event.ctrlKey || event.metaKey;
    buttons.MIDDLE = reversed && !event.shiftKey ? MOUSE.PAN : MOUSE.ROTATE;
    buttons.RIGHT = reversed ? MOUSE.ROTATE : MOUSE.PAN;
  }
  const prevent = event => event.preventDefault();
  configure({});
  canvas.addEventListener("pointerdown", configure, true);
  canvas.addEventListener("contextmenu", prevent);
  return () => {
    canvas.removeEventListener("pointerdown", configure, true);
    canvas.removeEventListener("contextmenu", prevent);
  };
}
