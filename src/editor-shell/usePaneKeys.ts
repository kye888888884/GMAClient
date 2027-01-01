import { useLayoutEffect } from "react";
import { flushSync } from "react-dom";
import { flushWorkspace } from "../utils/useAutoSaveResource";
import { useStableHandlers } from "../utils/useStableHandlers";
import type { EditorPaneProps } from "./types";

type Scope = Pick<EditorPaneProps, "isFocused" | "isActive" | "hostMode">;
type Key = (event: KeyboardEvent) => void;

// The shell stops bubbling to the workspace. Capture inside the focused host,
// leaving native text editing and the shell's own Save shortcut intact.
export function usePaneKeys({ isActive, isFocused, hostMode }: Scope, down?: Key, up?: Key, reset?: () => void) {
  const handlers = useStableHandlers({
    down: (event: KeyboardEvent) => down?.(event),
    up: (event: KeyboardEvent) => up?.(event),
    reset: () => reset?.()
  });
  useLayoutEffect(() => {
    if (!isActive || !isFocused) return;
    function keydown(event: KeyboardEvent) {
      const target = event.target;
      if (!(target instanceof Element) || event.defaultPrevented || event.isComposing) return;
      const floating = !!target.closest(".resource-shell");
      if (floating !== (hostMode === "floating") || document.querySelector('dialog[open], [aria-modal="true"]')) return;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.code === "KeyS") {
        // DeferredInput commits on blur. Publish that revision before shell capture.
        const deferred = target instanceof HTMLInputElement &&
          (target.inputMode === "decimal" || target.hasAttribute("data-commit-on-save"));
        if (deferred) {
          flushSync(() => target.blur());
          target.closest<HTMLElement>(".resource-pane")?.focus({ preventScroll: true });
        }
        if (!floating && target.matches("textarea,select,input")) {
          event.preventDefault();
          event.stopPropagation();
          void flushWorkspace("manual");
        }
        return;
      }
      if (target.closest("input,textarea,select,[contenteditable]:not([contenteditable=false]),.cm-editor,[role=dialog]")) return;
      handlers.down(event);
    }
    document.addEventListener("keydown", keydown, true);
    document.addEventListener("keyup", handlers.up, true);
    window.addEventListener("blur", handlers.reset);
    return () => {
      document.removeEventListener("keydown", keydown, true);
      document.removeEventListener("keyup", handlers.up, true);
      window.removeEventListener("blur", handlers.reset);
      handlers.reset();
    };
  }, [isActive, isFocused, hostMode, handlers]);
}
