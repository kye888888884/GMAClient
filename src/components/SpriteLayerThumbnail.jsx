import { memo, useEffect, useRef } from "react";

export function nextLayerName(layers) {
  const usedNumbers = new Set();
  for (const { name } of layers) {
    const match = /^Layer (\d+)$/.exec(name);
    if (match) usedNumbers.add(Number(match[1]));
  }
  let number = 1;
  while (usedNumbers.has(number)) number += 1;
  return `Layer ${number}`;
}

export const SpriteLayerThumbnail = memo(function SpriteLayerThumbnail({ imageData }) {
  const canvasRef = useRef(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas.getContext("2d");
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (!imageData) return;
    const source = document.createElement("canvas");
    source.width = imageData.width;
    source.height = imageData.height;
    source.getContext("2d").putImageData(imageData, 0, 0);
    const scale = Math.min(canvas.width / source.width, canvas.height / source.height);
    const width = Math.max(1, Math.round(source.width * scale));
    const height = Math.max(1, Math.round(source.height * scale));
    context.imageSmoothingEnabled = false;
    context.drawImage(source, Math.floor((canvas.width - width) / 2), Math.floor((canvas.height - height) / 2), width, height);
  }, [imageData]);

  return (
    <canvas ref={canvasRef} width={28} height={28} aria-hidden="true"
      className="box-content h-7 w-7 shrink-0 rounded-sm border border-[#545454] bg-[#262626] [image-rendering:pixelated]"
      style={{ backgroundImage: "conic-gradient(#343434 25%, #262626 0 50%, #343434 0 75%, #262626 0)", backgroundSize: "8px 8px" }} />
  );
});
