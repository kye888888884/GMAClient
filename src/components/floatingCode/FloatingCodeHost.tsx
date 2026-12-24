import { useEffect, useState } from "react";
import { PictureInPicture2 } from "lucide-react";
import FloatingCodeWindow, { FloatingTargetIcon } from "./FloatingCodeWindow";
import {
  fitFloatingCodeWindow,
  focusFloatingCodeWindow,
  getFloatingCodeDrag,
  getFloatingCodeTitle,
  openFloatingCodeWindow,
  setFloatingCodeDrag,
  updateFloatingCodeWindow,
  useFloatingCodeDrag,
  useFloatingCodeWindows
} from "./floatingCodeStore";

export default function FloatingCodeHost() {
  const windows = useFloatingCodeWindows();
  const drag = useFloatingCodeDrag();
  const [ghostPos, setGhostPos] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const handleResize = () => {
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      for (const win of windows) {
        if (win.maximized) continue;
        const fitted = fitFloatingCodeWindow(win.rect, viewport);
        if (
          fitted.x !== win.rect.x ||
          fitted.y !== win.rect.y ||
          fitted.width !== win.rect.width ||
          fitted.height !== win.rect.height
        ) {
          updateFloatingCodeWindow(win.id, { rect: fitted });
        }
      }
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [windows]);

  useEffect(() => {
    if (!drag) {
      setGhostPos(null);
      return;
    }

    const isInsideCodeSplitZone = (target: EventTarget | null) =>
      target instanceof Element && Boolean(target.closest("[data-code-drop-zone]"));

    const handleDragOver = (event: DragEvent) => {
      const current = getFloatingCodeDrag();
      if (!current) return;
      if (isInsideCodeSplitZone(event.target)) {
        setGhostPos(null);
        return;
      }
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      setGhostPos({ x: event.clientX, y: event.clientY });
    };

    const handleDrop = (event: DragEvent) => {
      const current = getFloatingCodeDrag();
      if (!current) return;
      if (isInsideCodeSplitZone(event.target)) {
        setGhostPos(null);
        return;
      }
      event.preventDefault();
      setGhostPos(null);
      setFloatingCodeDrag(null);
      openFloatingCodeWindow(current.target, {
        dropPoint: { x: event.clientX, y: event.clientY }
      });
      current.onDroppedOutside?.();
    };

    const handleDragEnd = () => {
      setGhostPos(null);
      setFloatingCodeDrag(null);
    };

    window.addEventListener("dragover", handleDragOver);
    window.addEventListener("drop", handleDrop);
    window.addEventListener("dragend", handleDragEnd);
    return () => {
      window.removeEventListener("dragover", handleDragOver);
      window.removeEventListener("drop", handleDrop);
      window.removeEventListener("dragend", handleDragEnd);
    };
  }, [drag]);

  const visibleWindows = windows.filter((win) => !win.minimized);
  const minimizedWindows = windows.filter((win) => win.minimized);

  return (
    <>
      {visibleWindows.map((win) => (
        <FloatingCodeWindow key={win.id} state={win} />
      ))}

      {minimizedWindows.length > 0 && (
        <div
          className="fixed bottom-3 left-1/2 z-[9190] flex max-w-[calc(100vw-32px)] -translate-x-1/2 items-center gap-1.5 overflow-x-auto rounded-[6px] border border-[#4A4A4A] bg-[#222222]/95 px-2 py-1.5 shadow-2xl backdrop-blur-sm"
          aria-label="최소화된 코드 창"
        >
          {minimizedWindows.map((win) => {
            const info = getFloatingCodeTitle(win.target);
            return (
              <button
                key={win.id}
                type="button"
                onClick={() => focusFloatingCodeWindow(win.id)}
                className="flex h-7 shrink-0 items-center gap-1.5 rounded-[4px] border border-[#454545] bg-[#2E2E2E] px-2.5 text-[11px] text-[#E6E6E6] hover:border-[#36A364] hover:bg-[#24362C]"
                title={`${info.title} 복원`}
              >
                <FloatingTargetIcon target={win.target} size={13} />
                <span className="max-w-[180px] truncate font-medium">{info.title}</span>
                {win.dirty && <span className="text-[#E7C36A]">*</span>}
              </button>
            );
          })}
        </div>
      )}

      {drag && ghostPos && (
        <div
          className="gm-floating-code-drop-ghost"
          style={{ left: ghostPos.x, top: ghostPos.y }}
        >
          <PictureInPicture2 size={15} className="shrink-0 text-[#5CD68D]" />
          <FloatingTargetIcon target={drag.target} size={14} />
          <div className="min-w-0">
            <div className="truncate text-[11px] font-bold text-[#ECFDF3]">{drag.title}</div>
            <div className="text-[10px] text-[#9BE3B6]">여기에 놓아 플로팅 창으로 띄우기</div>
          </div>
        </div>
      )}
    </>
  );
}
