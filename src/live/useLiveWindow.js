import { useLayoutEffect, useRef, useState } from "react";
import { fitFloatingCodeWindow, raiseFloatingWindow, resizeFloatingCodeWindow } from "../components/floatingCode/floatingCodeStore";

const storageKey = "gm_studio_liveRect";
const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });

function initialRect() {
  const size = viewport();
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved && [saved.x, saved.y, saved.width, saved.height].every(Number.isFinite)) {
      return fitFloatingCodeWindow(saved, size);
    }
  } catch { /* Storage is optional. */ }
  const width = Math.min(540, size.width * .85);
  const height = Math.min(660, size.height - 88);
  return fitFloatingCodeWindow({ x: size.width - width - 20, y: 60, width, height }, size);
}

// Keep only the normal bounds. Maximizing and minimizing leave the canvas
// mounted and never overwrite the user's saved position.
export function useLiveWindow(minimized, modalOpen) {
  const [rect, setRect] = useState(initialRect);
  const [expanded, setExpanded] = useState(false);
  const [z, setZ] = useState(0);
  const gesture = useRef(null);
  const normal = !minimized && !expanded;

  useLayoutEffect(() => {
    if (!minimized) setZ(raiseFloatingWindow());
    const fit = () => setRect(current => fitFloatingCodeWindow(current, viewport()));
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [minimized]);

  function begin(event, edge) {
    if (!normal || gesture.current || event.button !== 0 || event.target.closest("button")) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, rect, edge };
  }
  function move(event) {
    const start = gesture.current;
    if (!start || start.id !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    const bounds = start.rect;
    start.latest = start.edge
      ? resizeFloatingCodeWindow(bounds, start.edge, dx, dy, viewport())
      : fitFloatingCodeWindow({ ...bounds, x: bounds.x + dx, y: bounds.y + dy }, viewport());
    setRect(start.latest);
  }
  function finish(event) {
    const start = gesture.current;
    if (!start || start.id !== event.pointerId) return;
    gesture.current = null;
    if (start.latest) {
      try { localStorage.setItem(storageKey, JSON.stringify(start.latest)); } catch { /* private browsing */ }
    }
  }

  return {
    normal, expanded, begin, toggleSize: () => setExpanded(value => !value),
    windowProps: {
      className: "gma-live" + (minimized ? " gma-live-minimized" : expanded ? " gma-live-expanded" : ""),
      inert: modalOpen,
      style: {
        zIndex: modalOpen ? 40 : z,
        ...(normal && { left: rect.x, top: rect.y, width: rect.width, height: rect.height })
      },
      onPointerDownCapture: () => setZ(raiseFloatingWindow(z)),
      onPointerMove: move,
      onLostPointerCapture: finish,
      onPointerUp: finish,
      onPointerCancel: finish
    }
  };
}
