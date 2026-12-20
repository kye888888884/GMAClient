import { useLayoutEffect, useRef, useState } from "react";
import { Crosshair, Gauge, Image, Maximize2, Move, Palette, RotateCw, SlidersHorizontal } from "lucide-react";

const numberFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2, useGrouping: false });

// Keep the unrounded model value until the user actually edits the field.
export function SequenceNumberInput({ value, onCommit, min, max, integer = false, fallback = 0,
  className = "field h-8", disabled = false, ...props }) {
  const [text, setText] = useState(null);
  const display = numberFormat.format(value ?? fallback).replace(/^-0$/, "0");
  return <input {...props} type="text" inputMode="decimal" className={className} disabled={disabled}
    value={text ?? display}
    onChange={event => setText(event.target.value)}
    onBlur={event => {
      const raw = event.currentTarget.value.trim();
      setText(null);
      if (text == null || !raw || raw === display) return;
      const parsed = Number(raw);
      if (!Number.isFinite(parsed)) return;
      const next = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, integer ? Math.round(parsed) : parsed));
      if (next !== value) onCommit(next);
    }}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Escape" || event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") event.currentTarget.value = display;
        event.currentTarget.blur();
      }
    }}/>;
}

const properties = {
  position: [Move, "위치"],
  origin: [Crosshair, "원점"],
  scale: [Maximize2, "배율"],
  rotation: [RotateCw, "회전"],
  image_index: [Image, "이미지 프레임"],
  image_speed: [Gauge, "이미지 재생 속도"],
  blend_multiply: [Palette, "색상 곱하기"]
};

export function PropertyIcon({ name }) {
  const [Icon, label] = Object.hasOwn(properties, name) ? properties[name] : [SlidersHorizontal, name];
  return <span className="shrink-0 text-[#c6c6c6]" title={label + " · " + name}>
    <Icon size={13} aria-label={label}/>
  </span>;
}

const hexByte = value => Math.round(value).toString(16).padStart(2, "0").toUpperCase();
const rgbHex = ({r, g, b}) => "#" + hexByte(r) + hexByte(g) + hexByte(b);
const checker = { background: "repeating-conic-gradient(#858585 0 25%, #494949 0 50%) 0 0 / 10px 10px" };

function Swatch({ value, className }) {
  return <span className={"block overflow-hidden rounded-[2px] border border-[#777] " + className}>
    <span className="block h-full w-full" style={checker}>
      <span className="block h-full w-full" style={{background: rgbHex(value), opacity: value.a / 255}}/>
    </span>
  </span>;
}

function ColourDialog({ value, onClose, onCommit }) {
  const dialog = useRef(null);
  const [colour, setColour] = useState(value);
  useLayoutEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => node.close();
  }, []);
  return <dialog ref={dialog} aria-label="Colour Multiply" onCancel={onClose}
    onKeyDown={event => event.stopPropagation()} onClick={event => {
      event.stopPropagation();
      if (event.target === dialog.current) onClose();
    }}
    className="fixed inset-0 m-auto w-64 rounded-md border border-[#555] bg-[#252525] text-[11px] text-[#eee] shadow-xl backdrop:bg-black/30">
    <div className="space-y-3 p-3">
      <div className="flex items-center gap-2 font-semibold"><PropertyIcon name="blend_multiply"/>Colour Multiply</div>
      <div className="flex items-center gap-2">
        <Swatch value={colour} className="h-8 w-16"/>
        <span className="flex-1 font-mono">{rgbHex(colour)}{hexByte(colour.a)}</span>
        <input type="color" aria-label="RGB 색상" className="h-8 w-10 cursor-pointer" value={rgbHex(colour)}
          onChange={event => {
            const rgb = parseInt(event.target.value.slice(1), 16);
            setColour({...colour, r: rgb >> 16, g: (rgb >> 8) & 255, b: rgb & 255});
          }}/>
      </div>
      {["r","g","b","a"].map((channel, i) => {
        const label = ["Red","Green","Blue","Alpha"][i];
        const change = n => setColour(previous => ({ ...previous, [channel]: n }));
        return <div key={channel} className="flex items-center gap-2">
          <span className="w-8">{label}</span>
          <input aria-label={label} type="range" min={0} max={255} value={colour[channel]}
            className="min-w-0 flex-1" style={{accentColor:["#ed8787","#8acfa4","#83b8fd","#ddd"][i]}}
            onChange={event => change(Number(event.target.value))}/>
          <SequenceNumberInput aria-label={label + " 값"} className="field h-6 !w-11 !p-1 text-center"
            min={0} max={255} integer value={colour[channel]} onCommit={change}/>
        </div>;
      })}
      <div className="flex justify-end gap-2">
        <button type="button" className="rounded px-3 py-1 hover:bg-[#444]" onClick={onClose}>취소</button>
        <button type="button" className="rounded bg-[#355a46] px-3 py-1 text-[#c4f7d8] hover:bg-[#436c55]"
          onClick={() => { onCommit(colour); onClose(); }}>적용</button>
      </div>
    </div>
  </dialog>;
}

export function SequenceColourPicker({ value, disabled, onOpen, onCommit, compact = false }) {
  const [open, setOpen] = useState(false);
  const label = rgbHex(value) + " A:" + value.a;
  return <>
    <button type="button" title={"Colour Multiply · " + label} aria-haspopup="dialog" disabled={disabled}
      className="flex min-w-0 items-center gap-1 disabled:opacity-50" onClick={() => { onOpen(); setOpen(true); }}>
      <Swatch value={value} className={compact ? "h-4 w-6 shrink-0" : "h-8 w-11"}/>
      {compact && <span className="truncate text-[8px] text-[#ccc]">{label}</span>}
    </button>
    {open && <ColourDialog value={value} onClose={() => setOpen(false)} onCommit={onCommit}/>}
  </>;
}
