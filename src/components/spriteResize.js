export const maxResizeDimension = 2048;
export const spriteAnchors = [
  ["nw", "좌상", "↖", 0, 0], ["n", "상단 중앙", "↑", 1, 0], ["ne", "우상", "↗", 2, 0],
  ["w", "좌측 중앙", "←", 0, 1], ["center", "중앙", "•", 1, 1], ["e", "우측 중앙", "→", 2, 1],
  ["sw", "좌하", "↙", 0, 2], ["s", "하단 중앙", "↓", 1, 2], ["se", "우하", "↘", 2, 2]
];

export function canvasOffset(anchor, oldWidth, oldHeight, width, height) {
  const [, , , column, row] = spriteAnchors.find(([id]) => id === anchor) ?? spriteAnchors[4];
  const align = (delta, axis) => axis === 0 ? 0 : axis === 1 ? Math.floor(delta / 2) : delta;
  return { x: align(width - oldWidth, column), y: align(height - oldHeight, row) };
}

export function originCoordinates(preset, width, height, x, y) {
  if (preset === 9) return { preset, x: clamp(x, width), y: clamp(y, height) };
  return {
    preset, x: [0, Math.floor(width / 2), width][preset % 3],
    y: [0, Math.floor(height / 2), height][Math.floor(preset / 3)]
  };
}

function clamp(value, maximum) {
  return Math.max(0, Math.min(maximum, value));
}

export function resizePixels(source, oldWidth, oldHeight, width, height, method) {
  const target = new Uint8ClampedArray(width * height * 4);
  if (method === "nearest") {
    const columns = Array.from({ length: width }, (_, x) => Math.floor((x + 0.5) * oldWidth / width) * 4);
    for (let y = 0; y < height; y += 1) {
      const row = Math.floor((y + 0.5) * oldHeight / height) * oldWidth * 4;
      for (let x = 0; x < width; x += 1) {
        const from = row + columns[x];
        const to = (y * width + x) * 4;
        for (let c = 0; c < 4; c += 1) target[to + c] = source[from + c];
      }
    }
    return target;
  }

  const columns = Array.from({ length: width }, (_, x) => {
    const position = clamp((x + 0.5) * oldWidth / width - 0.5, oldWidth - 1);
    return { first: Math.floor(position), second: Math.ceil(position), fraction: position % 1 };
  });
  for (let y = 0; y < height; y += 1) {
    const position = clamp((y + 0.5) * oldHeight / height - 0.5, oldHeight - 1);
    const top = Math.floor(position) * oldWidth;
    const bottom = Math.ceil(position) * oldWidth;
    const dy = position % 1;
    for (let x = 0; x < width; x += 1) {
      const { first, second, fraction: dx } = columns[x];
      const a = (top + first) * 4;
      const b = (top + second) * 4;
      const c = (bottom + first) * 4;
      const d = (bottom + second) * 4;
      const aw = source[a + 3] * (1 - dx) * (1 - dy);
      const bw = source[b + 3] * dx * (1 - dy);
      const cw = source[c + 3] * (1 - dx) * dy;
      const dw = source[d + 3] * dx * dy;
      const alpha = aw + bw + cw + dw;
      const to = (y * width + x) * 4;
      target[to + 3] = alpha;
      if (!target[to + 3]) continue;
      for (let channel = 0; channel < 3; channel += 1) {
        target[to + channel] = (source[a + channel] * aw + source[b + channel] * bw +
          source[c + channel] * cw + source[d + channel] * dw) / alpha;
      }
    }
  }
  return target;
}

export function fitPixelsToCanvas(source, oldWidth, oldHeight, width, height, { x, y }) {
  const target = new Uint8ClampedArray(width * height * 4);
  const left = Math.max(x, 0);
  const top = Math.max(y, 0);
  const right = Math.min(x + oldWidth, width);
  const bottom = Math.min(y + oldHeight, height);
  if (right <= left || bottom <= top) return target;
  for (let row = top; row < bottom; row += 1) {
    const start = ((row - y) * oldWidth + left - x) * 4;
    target.set(source.subarray(start, start + (right - left) * 4), (row * width + left) * 4);
  }
  return target;
}

export function resizeSpriteGeometry(document, settings) {
  const { width: oldWidth, height: oldHeight } = document.frames[0];
  const { width, height, kind } = settings;
  const offset = canvasOffset(settings.anchor, oldWidth, oldHeight, width, height);
  const scaleImage = kind === "image";
  const transformX = (value) => scaleImage ? Math.round(value * width / oldWidth) : value + offset.x;
  const transformY = (value) => scaleImage ? Math.round(value * height / oldHeight) : value + offset.y;
  const { origin, collision } = document.properties;
  const moveOrigin = scaleImage || settings.moveOrigin;
  const nextOrigin = originCoordinates(9, width, height, moveOrigin ? transformX(origin.x) : origin.x,
    moveOrigin ? transformY(origin.y) : origin.y);
  if (origin.preset < 9) {
    const preset = originCoordinates(origin.preset, width, height);
    if (preset.x === nextOrigin.x && preset.y === nextOrigin.y) nextOrigin.preset = origin.preset;
  }
  const fullImage = collision.bboxMode === 1;
  const nextCollision = {
    ...collision,
    left: fullImage ? 0 : clamp(transformX(collision.left), width - 1),
    right: fullImage ? width - 1 : clamp(transformX(collision.right), width - 1),
    top: fullImage ? 0 : clamp(transformY(collision.top), height - 1),
    bottom: fullImage ? height - 1 : clamp(transformY(collision.bottom), height - 1)
  };
  const frames = document.frames.map((frame) => ({
    ...frame, width, height,
    layers: frame.layers.map((layer) => {
      const source = layer.imageData.data;
      const pixels = scaleImage ? resizePixels(source, frame.width, frame.height, width, height, settings.method)
        : fitPixelsToCanvas(source, frame.width, frame.height, width, height, offset);
      return { ...layer, imageData: new ImageData(pixels, width, height) };
    })
  }));
  return { ...document, frames, properties: { ...document.properties, origin: nextOrigin, collision: nextCollision }, dirty: true };
}

export function getPngExportLayout(frames, frameIndex, frameScope) {
  const chosen = frameScope === "all" ? frames : [frames[frameIndex]];
  let width = 0;
  let height = 0;
  for (const frame of chosen) {
    width += frame.width;
    height = Math.max(height, frame.height);
  }
  return { frames: chosen, width, height };
}

export function renderPngExport(layout, layerScope, layerId, composite, createCanvas) {
  const canvas = createCanvas(layout.width, layout.height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("브라우저에서 이 크기의 PNG를 만들 수 없습니다.");
  context.imageSmoothingEnabled = false;
  let offsetX = 0;
  for (const frame of layout.frames) {
    if (layerScope === "all") {
      context.drawImage(composite(frame), offsetX, 0);
    } else {
      const layer = frame.layers.find((item) => item.id === layerId);
      if (layer) context.putImageData(layer.imageData, offsetX, 0);
    }
    offsetX += frame.width;
  }
  return canvas;
}
