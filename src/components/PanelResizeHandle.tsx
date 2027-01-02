import { useTabEffect } from "../utils/tabActivity";
import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";

type PanelResizeHandleProps = {
  width: number;
  defaultWidth: number;
  minWidth: number;
  maxWidth: number | (() => number);
  /** Side of the divider occupied by the panel whose width changes. */
  direction: "left" | "right";
  label: string;
  onWidthChange: (width: number) => void;
  onResizeEnd?: () => void;
};

export default function PanelResizeHandle({
  width,
  defaultWidth,
  minWidth,
  maxWidth,
  direction,
  label,
  onWidthChange,
  onResizeEnd
}: PanelResizeHandleProps) {
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const previousBodyStyle = useRef<{ userSelect: string; cursor: string } | null>(null);
  const windowMoveRef = useRef<((event: PointerEvent) => void) | null>(null);
  const windowUpRef = useRef<((event: PointerEvent) => void) | null>(null);
  const windowBlurRef = useRef<(() => void) | null>(null);

  const resolveMaxWidth = () => {
    const resolved = typeof maxWidth === "function" ? maxWidth() : maxWidth;
    return Math.max(minWidth, resolved);
  };

  const clampWidth = (nextWidth: number) => {
    const clampedMax = resolveMaxWidth();
    return Math.min(clampedMax, Math.max(minWidth, Math.round(nextWidth)));
  };

  const finishDrag = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDragging(false);
    if (windowMoveRef.current) {
      window.removeEventListener("pointermove", windowMoveRef.current);
      windowMoveRef.current = null;
    }
    if (windowUpRef.current) {
      window.removeEventListener("pointerup", windowUpRef.current);
      window.removeEventListener("pointercancel", windowUpRef.current);
      windowUpRef.current = null;
    }
    if (windowBlurRef.current) {
      window.removeEventListener("blur", windowBlurRef.current);
      windowBlurRef.current = null;
    }
    if (previousBodyStyle.current) {
      document.body.style.userSelect = previousBodyStyle.current.userSelect;
      document.body.style.cursor = previousBodyStyle.current.cursor;
      previousBodyStyle.current = null;
    }
    onResizeEnd?.();
  };

  const updateWidth = (clientX: number) => {
    const drag = dragRef.current;
    if (!drag) return;
    const delta = clientX - drag.startX;
    const startWidth = drag.startWidth;
    const nextWidth = direction === "right"
      ? startWidth - delta
      : startWidth + delta;
    onWidthChange(clampWidth(nextWidth));
  };

  useTabEffect(() => () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    if (windowMoveRef.current) {
      window.removeEventListener("pointermove", windowMoveRef.current);
      windowMoveRef.current = null;
    }
    if (windowUpRef.current) {
      window.removeEventListener("pointerup", windowUpRef.current);
      window.removeEventListener("pointercancel", windowUpRef.current);
      windowUpRef.current = null;
    }
    if (windowBlurRef.current) {
      window.removeEventListener("blur", windowBlurRef.current);
      windowBlurRef.current = null;
    }
    if (previousBodyStyle.current) {
      document.body.style.userSelect = previousBodyStyle.current.userSelect;
      document.body.style.cursor = previousBodyStyle.current.cursor;
      previousBodyStyle.current = null;
    }
  }, []);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = { startX: event.clientX, startWidth: width };
    previousBodyStyle.current = {
      userSelect: document.body.style.userSelect,
      cursor: document.body.style.cursor
    };
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    setDragging(true);
    const handleWindowMove = (nativeEvent: PointerEvent) => updateWidth(nativeEvent.clientX);
    const handleWindowUp = () => finishDrag();
    const handleWindowBlur = () => finishDrag();
    windowMoveRef.current = handleWindowMove;
    windowUpRef.current = handleWindowUp;
    windowBlurRef.current = handleWindowBlur;
    window.addEventListener("pointermove", handleWindowMove);
    window.addEventListener("pointerup", handleWindowUp);
    window.addEventListener("pointercancel", handleWindowUp);
    window.addEventListener("blur", handleWindowBlur);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    updateWidth(event.clientX);
  };

  return (
    <div
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      tabIndex={0}
      className={`group relative z-10 w-[6px] shrink-0 cursor-col-resize touch-none ${dragging ? "bg-[#36A364]/35" : "bg-transparent"}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(event) => {
        event.currentTarget.releasePointerCapture?.(event.pointerId);
        finishDrag();
      }}
      onPointerCancel={finishDrag}
      onLostPointerCapture={() => finishDrag()}
      onDoubleClick={() => onWidthChange(clampWidth(defaultWidth))}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          const step = event.shiftKey ? 24 : 8;
          const directionSign = direction === "right" ? -1 : 1;
          const arrowSign = event.key === "ArrowRight" ? 1 : -1;
          onWidthChange(clampWidth(width + directionSign * arrowSign * step));
        }
      }}
    >
      <div className={`absolute inset-y-0 left-1/2 w-px -translate-x-1/2 transition-colors ${dragging ? "bg-[#36A364]" : "bg-[#454545] group-hover:bg-[#36A364]"}`} />
    </div>
  );
}
