import { DeferredInput } from "./DeferredInput";
import { useEffect, useRef, useState } from "react";
import { SpriteEditorIcon } from "./SpriteEditorIcon";
import { canvasOffset, getPngExportLayout, maxResizeDimension, spriteAnchors } from "./spriteResize";

const popover = "absolute z-50 rounded border border-[#505050] bg-[#282828] p-2 text-[11px] text-[#ECECEC] shadow-xl";
const tile = "rounded border border-[#555] bg-[#303030] hover:bg-[#3B3B3B] focus-visible:outline focus-visible:outline-[#5CD68D]";

export function SpriteEditMenu({ popupRef, position, onSelect }) {
  useEffect(() => { popupRef.current?.querySelector("button")?.focus(); }, [popupRef]);
  return (
    <div ref={popupRef} id="sprite-edit-menu" role="menu" aria-label="편집" style={position} className={`${popover} w-36`}
      onKeyDown={(event) => {
        if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
        const buttons = [...event.currentTarget.querySelectorAll("button")];
        event.preventDefault();
        buttons[(buttons.indexOf(document.activeElement) + 1) % buttons.length]?.focus();
      }}>
      <button type="button" role="menuitem" onClick={() => onSelect("image")}
        className="block w-full rounded px-2 py-1.5 text-left hover:bg-[#303D36] focus-visible:bg-[#303D36]">이미지 크기</button>
      <button type="button" role="menuitem" onClick={() => onSelect("canvas")}
        className="block w-full rounded px-2 py-1.5 text-left hover:bg-[#303D36] focus-visible:bg-[#303D36]">캔버스 크기</button>
    </div>
  );
}

function ExportScope({ label, current, value, onChange }) {
  return (
    <label className="grid grid-cols-[45px_1fr] items-center gap-2">
      {label}
      <select className="compact-input h-7" value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="all">전체 {label}</option>
        <option value="current">{current}</option>
      </select>
    </label>
  );
}

export function SpriteExportPanel({ popupRef, position, frames, frameIndex, name, onDownload }) {
  const [layers, setLayers] = useState("all");
  const [frameScope, setFrameScope] = useState("current");
  const [pending, setPending] = useState(false);
  const layout = getPngExportLayout(frames, frameIndex, frameScope);
  useEffect(() => { popupRef.current?.querySelector("select")?.focus(); }, [popupRef]);

  async function download(event) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    try {
      await onDownload(frameScope, layers);
    } finally {
      setPending(false);
    }
  }

  return (
    <form ref={popupRef} id="sprite-export-panel" role="dialog" aria-label="PNG 내보내기" onSubmit={download}
      style={position} className={`${popover} w-56 space-y-2`}>
      <ExportScope label="레이어" current="현재 레이어" value={layers} onChange={setLayers} />
      <ExportScope label="프레임" current="현재 프레임" value={frameScope} onChange={setFrameScope} />
      <div aria-live="polite" className="border-t border-[#464646] pt-1.5 text-[#BABABA]">
        <p className="tabular-nums">{layout.width} × {layout.height} px · {layout.frames.length}프레임</p>
        <p className="truncate" title={`${name}.png`}>{name}.png</p>
      </div>
      <button type="submit" disabled={pending} className="primary-button w-full !min-h-7">
        <SpriteEditorIcon name="download" /> {pending ? "PNG 만드는 중…" : "다운로드"}
      </button>
    </form>
  );
}

function dimension(value) {
  return Math.max(1, Math.min(maxResizeDimension, Math.round(value)));
}

function scaledSize(original, scale) {
  const maxScale = maxResizeDimension / Math.max(original.width, original.height);
  const factor = Math.min(scale, maxScale);
  return { width: dimension(original.width * factor), height: dimension(original.height * factor) };
}

function ResizePreview({ source, original, size, kind, anchor, method }) {
  const preview = useRef(null);
  useEffect(() => {
    const canvas = preview.current;
    const ctx = canvas.getContext("2d");
    const { width, height } = size;
    const { width: oldWidth, height: oldHeight } = original;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!width || !height) return;
    const imageMode = kind === "image";
    const offset = imageMode ? { x: 0, y: 0 } : canvasOffset(anchor, oldWidth, oldHeight, width, height);
    const left = Math.min(0, offset.x);
    const top = Math.min(0, offset.y);
    const right = imageMode ? width : Math.max(width, offset.x + oldWidth);
    const bottom = imageMode ? height : Math.max(height, offset.y + oldHeight);
    const scale = Math.min((canvas.width - 22) / (right - left), (canvas.height - 22) / (bottom - top));
    const x = (canvas.width - (right - left) * scale) / 2 - left * scale;
    const y = (canvas.height - (bottom - top) * scale) / 2 - top * scale;
    const drawWidth = width * scale;
    const drawHeight = height * scale;
    const checker = document.createElement("canvas");
    checker.width = checker.height = 12;
    const swatch = checker.getContext("2d");
    swatch.fillStyle = "#4B4B4B";
    swatch.fillRect(0, 0, 12, 12);
    swatch.fillStyle = "#393939";
    swatch.fillRect(0, 0, 6, 6);
    swatch.fillRect(6, 6, 6, 6);

    ctx.fillStyle = ctx.createPattern(checker, "repeat");
    ctx.fillRect(x, y, drawWidth, drawHeight);
    ctx.imageSmoothingEnabled = false;
    if (imageMode) {
      const resized = document.createElement("canvas");
      resized.width = width;
      resized.height = height;
      const resizeContext = resized.getContext("2d");
      resizeContext.imageSmoothingEnabled = method === "bilinear";
      resizeContext.drawImage(source, 0, 0, width, height);
      ctx.drawImage(resized, x, y, drawWidth, drawHeight);
    } else {
      const sx = x + offset.x * scale;
      const sy = y + offset.y * scale;
      const sw = oldWidth * scale;
      const sh = oldHeight * scale;
      ctx.drawImage(source, sx, sy, sw, sh);
      ctx.save();
      ctx.beginPath();
      ctx.rect(sx, sy, sw, sh);
      ctx.clip();
      ctx.beginPath();
      ctx.rect(0, 0, canvas.width, canvas.height);
      ctx.rect(x, y, drawWidth, drawHeight);
      ctx.clip("evenodd");
      ctx.fillStyle = "rgba(237, 77, 85, 0.48)";
      ctx.fillRect(sx, sy, sw, sh);
      ctx.restore();
    }
    ctx.strokeStyle = "#67D5AF";
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(x, y, drawWidth, drawHeight);
    ctx.setLineDash([]);
  }, [source, original.width, original.height, size.width, size.height, kind, anchor, method]);

  return (
    <figure className="space-y-1">
      <canvas ref={preview} width={270} height={150} aria-label={kind === "image" ? "이미지 리사이즈 미리보기" : "캔버스 배치 및 잘림 미리보기"}
        className="block w-full rounded bg-[#181818]" />
      <figcaption className="flex flex-wrap justify-between gap-x-2 text-[10px] text-[#BBB]">
        <span>{original.width} × {original.height} → {size.width || "–"} × {size.height || "–"} px</span>
        {kind === "canvas" && <span className="text-[#F38990]">빨강 · 잘림</span>}
      </figcaption>
    </figure>
  );
}

export function SpriteResizeDialog({ kind, original, source, onApply, onCancel }) {
  const imageMode = kind === "image";
  const title = imageMode ? "이미지 크기" : "캔버스 크기";
  const [size, setSize] = useState(() => imageMode ? scaledSize(original, 1)
    : { width: dimension(original.width), height: dimension(original.height) });
  const [locked, setLocked] = useState(imageMode);
  const [method, setMethod] = useState("nearest");
  const [anchor, setAnchor] = useState("center");
  const [moveOrigin, setMoveOrigin] = useState(true);
  const widthField = useRef(null);
  useEffect(() => { widthField.current?.select(); }, []);

  function changeDimension(axis, raw) {
    if (!locked || raw === "" || !Number.isFinite(Number(raw))) {
      setSize((current) => ({ ...current, [axis]: raw === "" ? "" : Number(raw) }));
      return;
    }
    setSize(scaledSize(original, Math.max(1, Number(raw)) / original[axis]));
  }

  const valid = [size.width, size.height].every((value) => Number.isInteger(value) && value >= 1 && value <= maxResizeDimension);
  const unchanged = size.width === original.width && size.height === original.height;

  return (
    <form role="dialog" aria-label={title} onSubmit={(event) => {
      event.preventDefault();
      if (valid && !unchanged) onApply({ ...size, kind, method, anchor, moveOrigin });
    }} className="absolute right-2 top-[116px] z-50 flex max-h-[calc(100%-124px)] w-[292px] flex-col overflow-hidden rounded border border-[#505050] bg-[#282828] text-[11px] text-[#ECECEC] shadow-xl">
      <div className="shrink-0 border-b border-[#444] px-3 py-2 font-semibold">{title}</div>
      <div className="min-h-0 space-y-2 overflow-y-auto overscroll-contain px-3 py-2">
        <div className="grid grid-cols-2 gap-2">
          {[["width", "너비 (W)"], ["height", "높이 (H)"]].map(([key, label]) => (
            <label key={key} className="flex flex-col gap-1">
              {label}
              <DeferredInput ref={key === "width" ? widthField : undefined} className="compact-input h-7 w-full" numeric
                required min="1" max={maxResizeDimension} step="1" value={size[key]}
                onCommit={(rawValue) => changeDimension(key, rawValue)} />
            </label>
          ))}
        </div>
        <label className="flex items-center gap-2"><input type="checkbox" checked={locked}
          onChange={(event) => {
            setLocked(event.target.checked);
            if (event.target.checked && valid) setSize(scaledSize(original, size.width / original.width));
          }} /> 비율 유지</label>
        {imageMode ? (
          <>
            <div className="grid grid-cols-3 gap-1">
              {[50, 200, 400].map((scale) => <button key={scale} type="button" className={`${tile} py-1`}
                onClick={() => setSize(scaledSize(original, scale / 100))}>{scale}%</button>)}
            </div>
            <label className="flex items-center justify-between gap-2">보간 방식
              <select className="compact-input h-7" value={method} onChange={(event) => setMethod(event.target.value)}>
                <option value="nearest">Nearest Neighbor (도트 유지)</option>
                <option value="bilinear">Bilinear (부드럽게)</option>
              </select>
            </label>
          </>
        ) : (
          <>
            <fieldset className="flex items-start gap-2">
              <legend className="mb-1">앵커</legend>
              <div className="grid grid-cols-3 gap-0.5">
                {spriteAnchors.map(([id, label, icon]) => (
                  <label key={id} className="relative cursor-pointer">
                    <input type="radio" className="peer sr-only" name="sprite-canvas-anchor" checked={anchor === id}
                      onChange={() => setAnchor(id)} aria-label={label} />
                    <span title={label} className={`${tile} grid h-7 w-7 place-items-center text-sm peer-checked:border-[#5CD68D] peer-checked:bg-[#30533F] peer-checked:text-white peer-focus-visible:outline`}>{icon}</span>
                  </label>
                ))}
              </div>
              <label className="flex items-center gap-2"><input type="checkbox" checked={moveOrigin}
                onChange={(event) => setMoveOrigin(event.target.checked)} /> 원점 위치 함께 이동</label>
            </fieldset>
          </>
        )}
        <ResizePreview source={source} original={original} size={valid ? size : { width: 0, height: 0 }} kind={kind} anchor={anchor} method={method} />
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-t border-[#444] px-3 py-2">
        <button className="secondary-button !min-h-7" type="button" onClick={onCancel} title="취소 (Esc)">취소</button>
        <button className="primary-button !min-h-7" type="submit" disabled={!valid || unchanged}>적용</button>
      </div>
    </form>
  );
}
