import { useEffect, useRef } from "react";

const panels = {
  left: { label: "시퀀스 속성 너비 조절", key: "gm_sequence_properties_width", min: 164, max: 420 },
  right: { label: "Context Inspector 너비 조절", key: "gm_sequence_inspector_width", min: 184, max: 480 },
  bottom: { label: "Timeline 높이 조절", key: "gm_sequence_timeline_height", min: 220, max: Infinity }
};

// Let CSS lay out the panels during a drag. The canvas observers handle the new size.
export default function SequencePanelHandle({ side, panel, center }) {
  const drag = useRef(null);
  const { label, key, min, max } = panels[side];
  const vertical = side === "bottom";
  const dimension = vertical ? "height" : "width";
  const sign = side === "left" ? 1 : -1;
  const size = ref => ref.current.getBoundingClientRect()[dimension];
  const coordinate = e => vertical ? e.clientY : e.clientX;
  const bounds = () => {
    const start = size(panel);
    const minimum = Math.max(min, parseFloat(getComputedStyle(panel.current)[vertical ? "minHeight" : "minWidth"]) || 0);
    return { start, minimum, maximum: Math.min(max, start + size(center) - (vertical ? 150 : 400)) };
  };
  const resize = (range, delta) => {
    const next = Math.max(range.minimum, Math.min(range.maximum, Math.round(range.start + sign * delta)));
    panel.current.style[dimension] = next + "px";
  };
  const save = () => {
    try { localStorage.setItem(key, String(Math.round(size(panel)))); } catch {}
  };
  const finish = () => {
    if (!drag.current) return;
    drag.current = null;
    save();
  };

  // The right-hand panel is mounted after its handle.
  useEffect(() => {
    try {
      const stored = Number(localStorage.getItem(key));
      if (Number.isFinite(stored) && stored >= min) panel.current.style[dimension] = Math.min(stored, max) + "px";
    } catch {}
  }, [panel, dimension, key, min, max]);

  return <div role="separator" aria-orientation={vertical ? "horizontal" : "vertical"} aria-label={label}
    title={label + " · 더블클릭으로 초기화"} tabIndex={0}
    className={"group relative z-10 shrink-0 touch-none select-none hover:bg-[#36a364]/20 active:bg-[#36a364]/35 " +
      (vertical ? "h-[6px] cursor-row-resize" : "w-[6px] cursor-col-resize")}
    onPointerDown={e => {
      if (e.button !== 0 || !e.isPrimary) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { ...bounds(), from: coordinate(e) };
    }}
    onPointerMove={e => {
      if (drag.current && e.isPrimary) resize(drag.current, coordinate(e) - drag.current.from);
    }}
    onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
    onDoubleClick={() => {
      panel.current.style[dimension] = "";
      try { localStorage.removeItem(key); } catch {}
    }}
    onKeyDown={e => {
      const delta = (vertical ? {ArrowUp:-1, ArrowDown:1} : {ArrowLeft:-1, ArrowRight:1})[e.key];
      if (!delta) return;
      e.preventDefault();
      resize(bounds(), delta * (e.shiftKey ? 24 : 8));
      save();
    }}>
    <div className={"absolute bg-[#454545] group-hover:bg-[#36a364] group-focus-visible:bg-[#36a364] " +
      (vertical ? "inset-x-0 top-1/2 h-px" : "inset-y-0 left-1/2 w-px")}/>
  </div>;
}
