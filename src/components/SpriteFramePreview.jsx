import { memo, useLayoutEffect, useRef, useState } from "react";

export const SpriteFramePreview = memo(function SpriteFramePreview({ canvasRef, width, height, gridSettings }) {
  const [zoom, setZoom] = useState("Fit");
  const viewportRef = useRef(null);
  const { checkerLight, checkerDark, checkerSize } = gridSettings;

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    viewport.scrollLeft = (viewport.scrollWidth - viewport.clientWidth) / 2;
    viewport.scrollTop = (viewport.scrollHeight - viewport.clientHeight) / 2;
  }, [zoom, width, height]);

  return (
    <section className="mt-2 flex h-[40%] max-h-[310px] min-h-28 shrink-0 flex-col gap-1.5 border-t border-[#424242] pt-2">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span className="text-[10px] font-bold text-[#9E9E9E]">미리보기</span>
        <div role="group" aria-label="미리보기 배율" className="flex gap-1">
          {["Fit", 1, 2, 4, 8].map((value) => (
            <button key={value} type="button" aria-pressed={zoom === value} onClick={() => setZoom(value)}
              className={`h-6 w-7 rounded-[3px] border text-[10px] ${zoom === value
                ? "border-[#5CD68D] bg-[#303D36] text-white"
                : "border-[#424242] bg-[#303030] hover:bg-[#3D3D3D]"}`}>
              {value === "Fit" ? value : `${value}x`}
            </button>
          ))}
        </div>
      </div>
      <div ref={viewportRef} className="flex min-h-0 flex-1 overflow-auto overscroll-contain rounded-[3px] border border-[#424242] bg-[#202020] [container-type:size]">
        <canvas ref={canvasRef} width={width} height={height} aria-label="현재 프레임 미리보기"
          className="m-auto shrink-0 [image-rendering:pixelated]"
          style={{
            width: zoom === "Fit" ? `min(100cqw, 100cqh * ${width / height})` : width * zoom,
            height: zoom === "Fit" ? "auto" : height * zoom,
            backgroundImage: `conic-gradient(${checkerLight} 25%, ${checkerDark} 0 50%, ${checkerLight} 0 75%, ${checkerDark} 0)`,
            backgroundSize: `${checkerSize * 2}px ${checkerSize * 2}px`
          }} />
      </div>
    </section>
  );
});
