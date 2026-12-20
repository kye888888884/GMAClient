import { DeferredInput } from "./DeferredInput";
import { memo, useEffect, useRef } from "react";
import { SpriteEditorIcon } from "./SpriteEditorIcon";

const controlClass = "h-7 shrink-0 rounded border border-[#464646] bg-[#303030] px-2 text-[10px] hover:bg-[#3A3A3A] disabled:opacity-40";
const fieldClass = "min-w-0 rounded border border-[#464646] bg-[#202020] px-1 py-0.5 text-[11px] text-[#ECECEC]";
const originLabels = ["좌상", "상단 중앙", "우상", "좌측 중앙", "중앙", "우측 중앙", "좌하", "하단 중앙", "우하"];
const originArrows = ["↖", "↑", "↗", "←", "•", "→", "↙", "↓", "↘"];
const bboxModes = ["Automatic", "Full Image", "Manual"];
const collisionKinds = ["Precise", "Rectangle", "Ellipse", "Diamond", "Precise per frame", "Rotated Rectangle"];
const bboxFields = [["left", "왼쪽"], ["right", "오른쪽"], ["top", "위쪽"], ["bottom", "아래쪽"]];

const FrameThumbnail = memo(function FrameThumbnail({ frame, getComposite }) {
  const thumbnail = useRef(null);
  useEffect(() => {
    const canvas = thumbnail.current;
    const ctx = canvas.getContext("2d");
    const scale = Math.min(canvas.width / frame.width, canvas.height / frame.height);
    const width = Math.max(1, Math.round(frame.width * scale));
    const height = Math.max(1, Math.round(frame.height * scale));
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(getComposite(frame), Math.floor((canvas.width - width) / 2),
      Math.floor((canvas.height - height) / 2), width, height);
  }, [frame, getComposite]);
  return <canvas ref={thumbnail} width={32} height={24} className="h-6 w-8 [image-rendering:pixelated]" />;
});

export function SpriteEditorTimeline({ frames, index, fps, playing, onSelect, onAction, onPlay, onFps, getComposite }) {
  const current = useRef(null);
  useEffect(() => {
    current.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [index]);

  return (
    <div className="shrink-0 border-t border-[#424242] bg-[#282828]">
      <div className="flex h-11 items-center gap-1 overflow-x-auto overscroll-contain px-2" aria-label="프레임 타임라인">
        {frames.map((frame, frameIndex) => (
          <button key={frame.frameId} type="button" ref={frameIndex === index ? current : null}
            onClick={() => onSelect(frameIndex)} title={`프레임 ${frameIndex}`} aria-label={`프레임 ${frameIndex}`} aria-pressed={frameIndex === index}
            className={`flex h-8 w-14 shrink-0 items-center justify-center gap-1 rounded border text-[10px] ${frameIndex === index
              ? "border-[#5CD68D] bg-[#303D36] text-white" : "border-[#424242] bg-[#202020] text-[#AFAFAF]"}`}>
            <FrameThumbnail frame={frame} getComposite={getComposite} />
            <span>{frameIndex}</span>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-1 px-2 pb-1">
        <button type="button" className={controlClass} onClick={() => onAction("add")} title="빈 프레임 추가" aria-label="빈 프레임 추가"><SpriteEditorIcon name="plus" /></button>
        <button type="button" className={controlClass} onClick={() => onAction("duplicate")} title="프레임 복제" aria-label="프레임 복제"><SpriteEditorIcon name="copy" /></button>
        <button type="button" className={controlClass} onClick={() => onAction("delete")} disabled={frames.length < 2} title="프레임 삭제" aria-label="프레임 삭제"><SpriteEditorIcon name="trash" /></button>
        <button type="button" className={controlClass} onClick={() => onAction("left")} disabled={index === 0} title="왼쪽 이동" aria-label="프레임 왼쪽 이동"><SpriteEditorIcon name="left" /></button>
        <button type="button" className={controlClass} onClick={() => onAction("right")} disabled={index >= frames.length - 1} title="오른쪽 이동" aria-label="프레임 오른쪽 이동"><SpriteEditorIcon name="right" /></button>
        <button type="button" className={`${controlClass} ml-2`} onClick={onPlay} disabled={frames.length < 2} aria-label={playing ? "일시정지" : "재생"} title={playing ? "일시정지 (Enter)" : "재생 (Enter)"}>
          {playing ? <SpriteEditorIcon name="pause" /> : <SpriteEditorIcon name="play" />}
        </button>
        <label className="ml-1 flex items-center gap-1 text-[10px] text-[#B8B8B8]">
          FPS <DeferredInput numeric min="0" max="10000" step="any" value={fps} onCommit={(rawValue) => {
            if (rawValue !== "" && Number.isFinite(Number(rawValue))) onFps(Number(rawValue));
          }} className={`${fieldClass} w-14`} />
        </label>
      </div>
    </div>
  );
}

export function SpriteEditorProperties({ origin, collision, width, height, onOrigin, onCollision,
  showOrigin, onShowOrigin, pickOrigin, onPickOrigin, showBounds, onShowBounds,
  strip, onStripFile, onStripCount, onImportStrip }) {
  return (
    <div className="space-y-3 text-[11px] text-[#DCDCDC]">
      <fieldset className="min-w-0 space-y-1.5">
        <legend className="mb-1 font-semibold">원점</legend>
        <div className="grid grid-cols-3 gap-1">
          {originLabels.map((label, index) => (
            <button key={label} type="button" className={`${controlClass} ${origin.preset === index ? "!border-[#5CD68D] !bg-[#303D36]" : ""}`}
              title={label} aria-label={label} aria-pressed={origin.preset === index} onClick={() => onOrigin(index, origin.x, origin.y)}>{originArrows[index]}</button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-1">
          {[["x", width], ["y", height]].map(([axis, limit]) => (
            <label key={axis} className="flex items-center gap-1">{axis} <DeferredInput aria-label={`${axis}origin`} numeric min="0" max={limit}
              value={origin[axis]} className={`${fieldClass} min-w-0 w-full`} onCommit={(rawValue) => {
                const value = Number(rawValue);
                if (Number.isFinite(value)) onOrigin(9, axis === "x" ? value : origin.x, axis === "y" ? value : origin.y);
              }} /></label>
          ))}
        </div>
        <label className="flex items-center gap-1"><input type="checkbox" checked={showOrigin} onChange={(event) => onShowOrigin(event.target.checked)} /> 원점 표시</label>
        <button type="button" className={`${controlClass} w-full ${pickOrigin ? "!border-[#5CD68D]" : ""}`} aria-pressed={pickOrigin} onClick={onPickOrigin}>원점 클릭 지정</button>
      </fieldset>
      <fieldset className="min-w-0 space-y-1.5 border-t border-[#424242] pt-1">
        <legend className="mb-1 font-semibold">충돌 마스크</legend>
        <label className="flex items-center justify-between gap-1">BBox <select className={fieldClass} value={collision.bboxMode}
          onChange={(event) => onCollision("bboxMode", Number(event.target.value))}>{bboxModes.map((label, index) => <option key={label} value={index}>{label}</option>)}</select></label>
        <label className="flex items-center justify-between gap-1">형태 <select className={`${fieldClass} max-w-[115px]`} value={collision.collisionKind}
          onChange={(event) => onCollision("collisionKind", Number(event.target.value))}>{collisionKinds.map((label, index) => <option key={label} value={index}>{label}</option>)}</select></label>
        <div className="grid grid-cols-2 gap-1">
          {bboxFields.map(([key, label]) => <label key={key} className="flex items-center gap-1 whitespace-nowrap">{label} <DeferredInput numeric min="0"
            max={(key === "left" || key === "right" ? width : height) - 1} disabled={collision.bboxMode !== 2} value={collision[key]}
            className={`${fieldClass} min-w-0 w-full disabled:opacity-40`} onCommit={(rawValue) => {
              if (Number.isFinite(Number(rawValue))) onCollision(key, Number(rawValue));
            }} /></label>)}
        </div>
        <label className="flex items-center gap-1"><input type="checkbox" checked={showBounds} onChange={(event) => onShowBounds(event.target.checked)} /> 충돌 영역 표시</label>
      </fieldset>
      <fieldset className="min-w-0 space-y-1.5 border-t border-[#424242] pt-1">
        <legend className="mb-1 font-semibold">PNG 스트립</legend>
        <input type="file" accept="image/png,.png" aria-label="PNG 스트립 파일" className="block w-full text-[10px]"
          onChange={(event) => onStripFile(event.target.files?.[0] ?? null)} />
        {strip && <label className="flex items-center gap-2">프레임 수 <DeferredInput numeric min="1" step="1" value={strip.count}
          className={`${fieldClass} w-16`} onCommit={(rawValue) => onStripCount(rawValue)} /></label>}
        <button type="button" className={`${controlClass} w-full`} disabled={!strip} onClick={onImportStrip}>가져오기 (프레임 교체)</button>
      </fieldset>
    </div>
  );
}
