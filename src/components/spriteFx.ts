type RGB = [number, number, number];
type Pixels = Uint8ClampedArray;
export type GlowOptions = { color?: string; alpha?: number; radius?: number; intensity?: number; mode?: "outer" | "both" };
type Tiled = "off" | "x" | "y" | "xy";

export type HslOptions = { hue: number; saturation: number; lightness: number };
export type BrightnessContrastOptions = { brightness: number; contrast: number };
export type ColorizeOptions = { color: string; amount: number; preserveLuminance?: boolean };
export type ReplaceColorOptions = { fromColor: string; toColor: string; tolerance: number };
export type OutlineOptions = { color: string; connectivity: "4" | "8"; position: "outside" | "inside"; tiled?: Tiled };
export type BlurOptions = { radius: number; mode: "box" | "gaussian"; lockAlpha?: boolean };
export type SharpenOptions = { mode: "sharpen" | "despeckle"; strength: number };
export type ShadowOptions = { offsetX: number; offsetY: number; color: string; opacity: number; blur?: number };

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const unit = (number: number) => clamp(number, 0, 1);
const mix = (a: number, b: number, amount: number) => a + (b - a) * amount;
const luminance = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function parseColor(color: string): RGB {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return [0, 0, 0];
  const value = Number.parseInt(color.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function mapVisible(source: Pixels, width: number, height: number, visit: (target: Pixels, offset: number) => void): Pixels {
  const target = new Uint8ClampedArray(source);
  for (let offset = 0; offset < width * height * 4; offset += 4) {
    if (source[offset + 3] > 0) visit(target, offset);
  }
  return target;
}

function rgbToHsl(r: number, g: number, b: number): RGB {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const lightness = (max + min) / 2;
  if (!delta) return [0, 0, lightness];
  let sector;
  if (max === r) sector = (g - b) / delta + (g < b ? 6 : 0);
  else if (max === g) sector = (b - r) / delta + 2;
  else sector = (r - g) / delta + 4;
  return [sector / 6, delta / (1 - Math.abs(2 * lightness - 1)), lightness];
}

function hslToRgb(hue: number, saturation: number, lightness: number): RGB {
  const channel = (shift: number) => {
    const phase = (shift + 12 * hue) % 12;
    const chroma = saturation * Math.min(lightness, 1 - lightness);
    return lightness - chroma * Math.max(-1, Math.min(phase - 3, 9 - phase, 1));
  };
  return [channel(0), channel(8), channel(4)];
}

export function applyHsl(source: Pixels, width: number, height: number, options: HslOptions): Pixels {
  const hue = clamp(options.hue, -180, 180) / 360;
  const saturation = clamp(options.saturation, -100, 100) / 100;
  const lightness = clamp(options.lightness, -100, 100) / 100;
  if (!hue && !saturation && !lightness) return new Uint8ClampedArray(source);
  return mapVisible(source, width, height, (out, i) => {
    const [h, s, l] = rgbToHsl(source[i] / 255, source[i + 1] / 255, source[i + 2] / 255);
    const rgb = hslToRgb((h + hue + 1) % 1, unit(s + saturation), unit(l + lightness));
    for (let c = 0; c < 3; c += 1) out[i + c] = rgb[c] * 255;
  });
}

export function applyBrightnessContrast(source: Pixels, width: number, height: number, options: BrightnessContrastOptions): Pixels {
  const shift = clamp(options.brightness, -100, 100) * 255 / 100;
  const c = clamp(options.contrast, -100, 100);
  const factor = (259 * (c + 255)) / (255 * (259 - c));
  return mapVisible(source, width, height, (out, i) => {
    for (let channel = 0; channel < 3; channel += 1) {
      out[i + channel] = factor * (source[i + channel] - 128) + 128 + shift;
    }
  });
}

export function applyColorize(source: Pixels, width: number, height: number, options: ColorizeOptions): Pixels {
  const [r, g, b] = parseColor(options.color);
  const amount = unit(options.amount / 100);
  const tintLuma = luminance(r, g, b);
  return mapVisible(source, width, height, (out, i) => {
    const sourceR = source[i], sourceG = source[i + 1], sourceB = source[i + 2];
    if (!options.preserveLuminance) {
      out[i] = mix(sourceR, r, amount);
      out[i + 1] = mix(sourceG, g, amount);
      out[i + 2] = mix(sourceB, b, amount);
      return;
    }
    const luma = luminance(sourceR, sourceG, sourceB);
    const dr = mix(sourceR - luma, r - tintLuma, amount);
    const dg = mix(sourceG - luma, g - tintLuma, amount);
    const db = mix(sourceB - luma, b - tintLuma, amount);
    const low = Math.min(dr, dg, db);
    const high = Math.max(dr, dg, db);
    // Scale chroma into gamut around a fixed luma instead of clipping channels independently.
    const scale = Math.min(1, low < 0 ? luma / -low : 1, high > 0 ? (255 - luma) / high : 1);
    out[i] = luma + dr * scale;
    out[i + 1] = luma + dg * scale;
    out[i + 2] = luma + db * scale;
  });
}

export function applyReplaceColor(source: Pixels, width: number, height: number, options: ReplaceColorOptions): Pixels {
  const [r, g, b] = parseColor(options.fromColor);
  const replacement = parseColor(options.toColor);
  const tolerance = clamp(options.tolerance, 0, 100);
  return mapVisible(source, width, height, (out, i) => {
    if (Math.max(Math.abs(source[i] - r), Math.abs(source[i + 1] - g), Math.abs(source[i + 2] - b)) <= tolerance) {
      out.set(replacement, i);
    }
  });
}

export function applyInvert(source: Pixels, width: number, height: number): Pixels {
  return mapVisible(source, width, height, (out, i) => {
    for (let channel = 0; channel < 3; channel += 1) out[i + channel] = 255 - source[i + channel];
  });
}

export function applyGrayscale(source: Pixels, width: number, height: number): Pixels {
  return mapVisible(source, width, height, (out, i) => {
    const gray = Math.round(luminance(source[i], source[i + 1], source[i + 2]));
    out[i] = out[i + 1] = out[i + 2] = gray;
  });
}

const cross = [[0, -1], [-1, 0], [1, 0], [0, 1]];
const diagonals = [[-1, -1], [1, -1], [-1, 1], [1, 1]];

export function applyOutline(source: Pixels, width: number, height: number, options: OutlineOptions): Pixels {
  const out = new Uint8ClampedArray(source);
  const color = parseColor(options.color);
  const inside = options.position === "inside";
  const neighbors = options.connectivity === "8" ? [...cross, ...diagonals] : cross;
  const wrapX = options.tiled === "x" || options.tiled === "xy";
  const wrapY = options.tiled === "y" || options.tiled === "xy";
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      if ((source[i + 3] > 0) !== inside) continue;
      for (const [dx, dy] of neighbors) {
        let px = x + dx;
        let py = y + dy;
        if (wrapX) px = (px + width) % width;
        if (wrapY) py = (py + height) % height;
        const solid = px >= 0 && px < width && py >= 0 && py < height && source[(py * width + px) * 4 + 3] > 0;
        if (solid === inside) continue;
        out.set(color, i);
        if (!inside) out[i + 3] = 255;
        break;
      }
    }
  }
  return out;
}

function blurWeights(radius: number, mode: "box" | "gaussian") {
  const sigma = Math.max(0.5, radius / 2);
  const weights = Array.from({ length: radius * 2 + 1 }, (_, index) =>
    mode === "box" ? 1 : Math.exp(-((index - radius) ** 2) / (2 * sigma * sigma)));
  const total = weights.reduce((sum, value) => sum + value, 0);
  return weights.map((value) => value / total);
}

export function applyBlur(source: Pixels, width: number, height: number, options: BlurOptions): Pixels {
  const radius = Math.round(clamp(options.radius, 1, 5));
  const size = radius * 2 + 1;
  const weights = blurWeights(radius, options.mode);
  const out = new Uint8ClampedArray(source);

  // A rolling row buffer keeps the separable filter's memory proportional to width × radius.
  const rows = Array.from({ length: size }, () => new Float32Array(width * 4));
  function fillRow(y: number) {
    const row = rows[y % size];
    row.fill(0);
    for (let x = 0; x < width; x += 1) {
      const i = x * 4;
      let r = 0, g = 0, b = 0, alpha = 0;
      for (let k = 0; k < size; k += 1) {
        const xx = x + k - radius;
        if (xx < 0 || xx >= width) continue;
        const at = (y * width + xx) * 4;
        const weight = source[at + 3] * weights[k];
        alpha += weight;
        r += source[at] * weight;
        g += source[at + 1] * weight;
        b += source[at + 2] * weight;
      }
      row[i] = r;
      row[i + 1] = g;
      row[i + 2] = b;
      row[i + 3] = alpha;
    }
  }

  for (let y = 0; y < Math.min(radius, height); y += 1) fillRow(y);
  for (let y = 0; y < height; y += 1) {
    if (y + radius < height) fillRow(y + radius);
    for (let x = 0; x < width; x += 1) {
      const col = x * 4;
      const i = (y * width + x) * 4;
      if (options.lockAlpha && !source[i + 3]) continue;
      let r = 0, g = 0, b = 0, alpha = 0;
      for (let k = 0; k < size; k += 1) {
        const yy = y + k - radius;
        if (yy < 0 || yy >= height) continue;
        const row = rows[yy % size];
        const weight = weights[k];
        r += row[col] * weight;
        g += row[col + 1] * weight;
        b += row[col + 2] * weight;
        alpha += row[col + 3] * weight;
      }
      if (!options.lockAlpha) out[i + 3] = alpha;
      if (out[i + 3] && alpha > 0) {
        out[i] = r / alpha;
        out[i + 1] = g / alpha;
        out[i + 2] = b / alpha;
      } else if (!options.lockAlpha) {
        out[i] = 0;
        out[i + 1] = 0;
        out[i + 2] = 0;
      }
    }
  }
  return out;
}

export function applySharpenOrDespeckle(source: Pixels, width: number, height: number, options: SharpenOptions): Pixels {
  if (options.mode === "sharpen") {
    const smooth = applyBlur(source, width, height, { radius: 1, mode: "gaussian", lockAlpha: true });
    const strength = clamp(options.strength, 10, 100) / 100;
    return mapVisible(source, width, height, (out, i) => {
      for (let c = 0; c < 3; c += 1) out[i + c] = source[i + c] + strength * (source[i + c] - smooth[i + c]);
    });
  }
  const channels: number[][] = [[], [], []];
  return mapVisible(source, width, height, (out, i) => {
    const x = i / 4 % width;
    const y = Math.floor(i / 4 / width);
    channels.forEach((values) => { values.length = 0; });
    for (let dy = -1; dy <= 1; dy += 1) {
      const yy = clamp(y + dy, 0, height - 1);
      for (let dx = -1; dx <= 1; dx += 1) {
        const xx = clamp(x + dx, 0, width - 1);
        const at = (yy * width + xx) * 4;
        if (!source[at + 3]) continue;
        for (let c = 0; c < 3; c += 1) channels[c].push(source[at + c]);
      }
    }
    for (let c = 0; c < 3; c += 1) {
      const values = channels[c];
      values.sort((a, b) => a - b);
      out[i + c] = values[Math.floor(values.length / 2)];
    }
  });
}

export function applyDropShadow(source: Pixels, width: number, height: number, options: ShadowOptions): Pixels {
  const dx = Math.round(clamp(options.offsetX, -16, 16));
  const dy = Math.round(clamp(options.offsetY, -16, 16));
  const opacity = unit(options.opacity / 100);
  const color = parseColor(options.color);
  const out = new Uint8ClampedArray(source);
  if (!opacity) return out;
  const radius = Math.round(clamp(options.blur ?? 0, 0, 16));
  function shiftedAlpha(x: number, y: number) {
    const sx = x - dx;
    const sy = y - dy;
    return sx >= 0 && sx < width && sy >= 0 && sy < height ? source[(sy * width + sx) * 4 + 3] : 0;
  }
  function composite(i: number, mask: number) {
    const sourceAlpha = source[i + 3] / 255;
    const shadowAlpha = mask / 255 * opacity * (1 - sourceAlpha);
    if (!shadowAlpha) return;
    const alpha = sourceAlpha + shadowAlpha;
    out[i + 3] = alpha * 255;
    if (!out[i + 3]) return;
    for (let c = 0; c < 3; c += 1) out[i + c] = (source[i + c] * sourceAlpha + color[c] * shadowAlpha) / alpha;
  }
  if (radius) {
    gaussianAlpha(width, height, radius, shiftedAlpha, composite);
  } else {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) composite((y * width + x) * 4, shiftedAlpha(x, y));
    }
  }
  return out;
}


function gaussianAlpha(width: number, height: number, radius: number,
  sample: (x: number, y: number) => number, visit: (offset: number, alpha: number) => void) {
  const weights = blurWeights(radius, "gaussian");
  const rows = Array.from({ length: weights.length }, () => new Float32Array(width));

  function blurAlphaRow(y: number) {
    const row = rows[y % rows.length];
    for (let x = 0; x < width; x += 1) {
      let value = 0;
      for (let k = Math.max(-radius, -x); k <= Math.min(radius, width - 1 - x); k += 1) {
        value += sample(x + k, y) * weights[k + radius];
      }
      row[x] = value;
    }
  }

  for (let y = 0; y < Math.min(radius, height); y += 1) blurAlphaRow(y);
  for (let y = 0; y < height; y += 1) {
    if (y + radius < height) blurAlphaRow(y + radius);
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      let blurredAlpha = 0;
      for (let k = Math.max(-radius, -y); k <= Math.min(radius, height - 1 - y); k += 1) {
        blurredAlpha += rows[(y + k) % rows.length][x] * weights[k + radius];
      }
      visit(i, blurredAlpha);
    }
  }
}

export function applyGlow(source: Pixels, width: number, height: number, options: GlowOptions = {}): Pixels {
  const { color = "#FFFF80", alpha = 180, radius: requestedRadius = 4, intensity = 120, mode = "outer" } = options;
  const out = new Uint8ClampedArray(source);
  const strength = clamp(alpha, 0, 255) / 255 * clamp(intensity, 10, 300) / 100;
  if (!strength) return out;
  const rgb = parseColor(color);
  const radius = Math.round(clamp(requestedRadius, 1, 16));
  gaussianAlpha(width, height, radius, (x, y) => source[(y * width + x) * 4 + 3], (i, blurredAlpha) => {
    const originalAlpha = source[i + 3] / 255;
    if (originalAlpha === 1 && mode === "outer") return;
    const glow = unit(blurredAlpha / 255 * strength);
    if (!glow) return;
    const behind = glow * (1 - originalAlpha);
    const combinedAlpha = originalAlpha + behind;
    out[i + 3] = combinedAlpha * 255;
    if (!out[i + 3]) return;
    const inner = mode === "both" ? glow * originalAlpha * 0.5 : 0;
    for (let c = 0; c < 3; c += 1) {
      out[i + c] = (source[i + c] * originalAlpha + rgb[c] * (behind + inner)) / combinedAlpha;
    }
  });
  return out;
}
