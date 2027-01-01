import { useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";

export function useEditorShortcuts(focus: number, minimized: boolean, save: () => void) {
  const root = useRef<HTMLDivElement>(null);
  const [isShellFocused, setFocused] = useState(false);
  const [toolsFocused, setToolsFocused] = useState(false);
  useLayoutEffect(() => {
    const track = (event: Event) => {
      const target = event.target;
      setFocused(!!root.current?.contains(target as Node));
      setToolsFocused(target instanceof Element && !!target.closest("[data-shell-tools]"));
    };
    document.addEventListener("pointerdown", track, true);
    document.addEventListener("focusin", track, true);
    return () => {
      document.removeEventListener("pointerdown", track, true);
      document.removeEventListener("focusin", track, true);
    };
  }, []);
  useLayoutEffect(() => {
    if (minimized) setFocused(false);
    else root.current?.focus({ preventScroll: true });
  }, [focus, minimized]);

  // Capture only Save. Let CodeMirror and native controls handle the rest
  // before stopping bubbling to the host's document/window shortcuts.
  function onKeyDownCapture(event: KeyboardEvent) {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && (event.code === "KeyS" || event.key.toLowerCase() === "s")) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat && !(event.target as Element).closest("[data-shell-tools] dialog")) save();
    }
  }
  const stop = (event: KeyboardEvent) => event.stopPropagation();
  function onKeyDown(event: KeyboardEvent) {
    // Chromium can undo the last edit outside the shell (and refocus the
    // explorer search field) even when propagation of the shortcut stops.
    if ((event.ctrlKey || event.metaKey) && !event.altKey &&
        (event.code === "KeyZ" || event.code === "KeyY") &&
        event.target instanceof HTMLElement && !event.target.isContentEditable &&
        !event.target.closest("input,textarea,select")) {
      event.preventDefault();
    }
    event.stopPropagation();
  }
  return { root, isShellFocused, toolsFocused, onKeyDownCapture, onKeyDown, onKeyUp: stop };
}
