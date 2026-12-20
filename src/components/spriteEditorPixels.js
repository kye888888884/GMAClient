export const neighbors4 = [[-1, 0], [1, 0], [0, -1], [0, 1]];

export function pixelIndexAt(x, y, width, height, tiled = "off") {
  if (x < 0 || x >= width) {
    if (tiled !== "x" && tiled !== "xy") return -1;
    x = ((x % width) + width) % width;
  }
  if (y < 0 || y >= height) {
    if (tiled !== "y" && tiled !== "xy") return -1;
    y = ((y % height) + height) % height;
  }
  return y * width + x;
}

export function tileOffsets(tiled) {
  const xs = tiled === "x" || tiled === "xy" ? [-1, 0, 1] : [0];
  const ys = tiled === "y" || tiled === "xy" ? [-1, 0, 1] : [0];
  return ys.flatMap((y) => xs.filter((x) => x || y).map((x) => [x, y]));
}

export function selectionFromMask(mask, width, height) {
  let x = width, y = height, right = -1, bottom = -1;
  for (let index = 0; index < mask.length; index += 1) {
    if (!mask[index]) continue;
    const px = index % width;
    const py = Math.floor(index / width);
    x = Math.min(x, px);
    y = Math.min(y, py);
    right = Math.max(right, px);
    bottom = py;
  }
  return right < 0 ? null : { mask, x, y, w: right - x + 1, h: bottom - y + 1 };
}

export function floatingSelectionMask(floating, width, height, tiled) {
  const mask = new Uint8Array(width * height);
  for (let index = 0; index < floating.mask.length; index += 1) {
    if (!floating.mask[index]) continue;
    const target = pixelIndexAt(floating.x + index % floating.w,
      floating.y + Math.floor(index / floating.w), width, height, tiled);
    if (target >= 0) mask[target] = 1;
  }
  return selectionFromMask(mask, width, height);
}

export function fillMaskPixels(data, mask, color, lockAlpha) {
  let changed = false;
  for (let index = 0; index < mask.length; index += 1) {
    if (!mask[index]) continue;
    const at = index * 4;
    if (lockAlpha && !data[at + 3]) continue;
    if (data[at] === color[0] && data[at + 1] === color[1]
      && data[at + 2] === color[2] && data[at + 3] === color[3]) continue;
    data.set(color, at);
    changed = true;
  }
  return changed;
}

export function rectangularMask(start, end, width, height) {
  const mask = new Uint8Array(width * height);
  const left = Math.max(0, Math.min(start.x, end.x));
  const right = Math.min(width - 1, Math.max(start.x, end.x));
  for (let y = Math.max(0, Math.min(start.y, end.y)); y <= Math.min(height - 1, Math.max(start.y, end.y)); y += 1) {
    if (left <= right) mask.fill(1, y * width + left, y * width + right + 1);
  }
  return mask;
}

export function polygonMask(points, width, height, tiled = "off") {
  const mask = new Uint8Array(width * height);
  if (!points.length) return mask;
  const wrapX = tiled === "x" || tiled === "xy";
  const wrapY = tiled === "y" || tiled === "xy";
  let top = Infinity, bottom = -Infinity;
  for (const point of points) {
    top = Math.min(top, point.y);
    bottom = Math.max(bottom, point.y);
  }
  const minX = wrapX ? -width : 0;
  const maxX = wrapX ? 2 * width - 1 : width - 1;
  const firstY = Math.max(wrapY ? -height : 0, top);
  const lastY = Math.min(wrapY ? 2 * height - 1 : height - 1, bottom);
  const intersections = [];
  for (let y = firstY; y <= lastY; y += 1) {
    const scanY = y + 0.5;
    intersections.length = 0;
    for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
      const a = points[j];
      const b = points[i];
      if ((a.y + 0.5 > scanY) !== (b.y + 0.5 > scanY)) {
        intersections.push(a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y));
      }
    }
    intersections.sort((a, b) => a - b);
    for (let i = 0; i + 1 < intersections.length; i += 2) {
      const left = Math.max(minX, Math.ceil(intersections[i]));
      const right = Math.min(maxX, Math.floor(intersections[i + 1]));
      for (let x = left; x <= right; x += 1) mask[pixelIndexAt(x, y, width, height, tiled)] = 1;
    }
  }
  // Include the discrete edge, including horizontal spans and thin polygons.
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const a = points[j];
    const b = points[i];
    const steps = Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), 1);
    for (let n = 0; n <= steps; n += 1) {
      const index = pixelIndexAt(Math.round(a.x + (b.x - a.x) * n / steps),
        Math.round(a.y + (b.y - a.y) * n / steps), width, height, tiled);
      if (index >= 0) mask[index] = 1;
    }
  }
  return mask;
}

export function matchingMask(image, x, y, tolerance, contiguous, tiled = "off", clip = null) {
  const { width, height, data } = image;
  const mask = new Uint8Array(width * height);
  const target = pixelIndexAt(x, y, width, height, tiled);
  if (target < 0 || (clip && !clip[target])) return mask;
  const matches = (index) => {
    if (clip && !clip[index]) return false;
    for (let c = 0; c < 4; c += 1) {
      if (Math.abs(data[index * 4 + c] - data[target * 4 + c]) > tolerance) return false;
    }
    return true;
  };
  if (!contiguous) {
    for (let i = 0; i < mask.length; i += 1) if (matches(i)) mask[i] = 1;
    return mask;
  }
  const seen = new Uint8Array(mask.length);
  const stack = [target];
  seen[target] = 1;
  while (stack.length) {
    const index = stack.pop();
    if (!matches(index)) continue;
    mask[index] = 1;
    for (const [dx, dy] of neighbors4) {
      const next = pixelIndexAt(index % width + dx, Math.floor(index / width) + dy, width, height, tiled);
      if (next >= 0 && !seen[next]) {
        seen[next] = 1;
        stack.push(next);
      }
    }
  }
  return mask;
}

export function forEachMaskEdge(mask, width, height, visit) {
  for (let index = 0; index < mask.length; index += 1) {
    if (!mask[index]) continue;
    const x = index % width;
    const y = Math.floor(index / width);
    if (!x || !mask[index - 1]) visit(x, y + 1, x, y);
    if (x === width - 1 || !mask[index + 1]) visit(x + 1, y, x + 1, y + 1);
    if (!y || !mask[index - width]) visit(x, y, x + 1, y);
    if (y === height - 1 || !mask[index + width]) visit(x + 1, y + 1, x, y + 1);
  }
}

export function forEachSelectionPixel(selection, width, visit) {
  for (let y = 0; y < selection.h; y += 1) {
    for (let x = 0; x < selection.w; x += 1) {
      const source = (selection.y + y) * width + selection.x + x;
      if (selection.mask[source]) visit(source, y * selection.w + x);
    }
  }
}

export function blendPixel(data, index, color, replace = false) {
  const p = index * 4;
  if (replace || color[3] === 255) {
    data[p] = color[0];
    data[p + 1] = color[1];
    data[p + 2] = color[2];
    data[p + 3] = color[3];
    return;
  }
  const alpha = color[3] / 255;
  const remaining = data[p + 3] / 255 * (1 - alpha);
  const total = alpha + remaining;
  if (!total) return;
  for (let channel = 0; channel < 3; channel += 1) {
    data[p + channel] = Math.round((color[channel] * alpha + data[p + channel] * remaining) / total);
  }
  data[p + 3] = Math.round(total * 255);
}

export function bayerMatrix(size) {
  if (!size) return null;
  let values = [[0]];
  while (values.length < size) {
    const previous = values;
    const n = previous.length;
    values = Array.from({ length: n * 2 }, (_, y) => Array.from({ length: n * 2 }, (_, x) =>
      previous[y % n][x % n] * 4 + (y < n ? (x < n ? 0 : 2) : (x < n ? 3 : 1))));
  }
  return values;
}

export function gradientPixels(target, original, start, end, foreground, background, matrix, clip, lockAlpha, replace) {
  const { width, height, data } = target;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  const size = matrix?.length;
  const color = [0, 0, 0, 0];
  data.set(original.data);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      if ((clip && !clip[index]) || (lockAlpha && !original.data[index * 4 + 3])) continue;
      const factor = lengthSquared ? Math.max(0, Math.min(1, ((x - start.x) * dx + (y - start.y) * dy) / lengthSquared)) : 0;
      if (size) {
        const threshold = (matrix[y % size][x % size] + 0.5) / (size * size);
        blendPixel(data, index, factor > threshold ? background : foreground, replace);
      } else {
        for (let c = 0; c < 4; c += 1) color[c] = Math.round(foreground[c] + (background[c] - foreground[c]) * factor);
        blendPixel(data, index, color, replace);
      }
    }
  }
}

export const rgbKey = (color, offset = 0) => (color[offset] << 16) | (color[offset + 1] << 8) | color[offset + 2];

export function shadingRamp(palette) {
  const unique = new Map();
  for (const color of palette) if (color[3]) unique.set(rgbKey(color), color);
  const luminance = ([r, g, b]) => r * 0.2126 + g * 0.7152 + b * 0.0722;
  const colors = [...unique.values()].sort((a, b) => luminance(b) - luminance(a));
  return { colors, indices: new Map(colors.map((color, index) => [rgbKey(color), index])) };
}

export function shadePixel(data, index, ramp, visited, direction) {
  if (visited.has(index) || !data[index * 4 + 3]) return;
  const colorIndex = ramp.indices.get(rgbKey(data, index * 4));
  if (colorIndex === undefined) return;
  visited.add(index);
  const shade = ramp.colors[colorIndex + direction];
  if (!shade) return;
  const p = index * 4;
  data[p] = shade[0];
  data[p + 1] = shade[1];
  data[p + 2] = shade[2];
}
