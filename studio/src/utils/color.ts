export interface Rgba {
  r: number
  g: number
  b: number
  a: number
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

export function parseRgba(value: string): Rgba | null {
  const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(value.trim())
  if (hex) {
    const rgb = hex[1]
    return {
      r: Number.parseInt(rgb.slice(0, 2), 16),
      g: Number.parseInt(rgb.slice(2, 4), 16),
      b: Number.parseInt(rgb.slice(4, 6), 16),
      a: hex[2] ? Number.parseInt(hex[2], 16) / 255 : 1,
    }
  }
  const rgba = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+)\s*)?\)$/i.exec(value.trim())
  if (!rgba) return null
  const channels = rgba.slice(1, 4).map(Number)
  const alpha = rgba[4] === undefined ? 1 : Number(rgba[4])
  if (channels.some(channel => !Number.isFinite(channel) || channel < 0 || channel > 255) ||
      !Number.isFinite(alpha) || alpha < 0 || alpha > 1) return null
  return { r: channels[0], g: channels[1], b: channels[2], a: alpha }
}

export function toRgbaString(color: Rgba): string {
  const r = Math.round(clamp(color.r, 0, 255))
  const g = Math.round(clamp(color.g, 0, 255))
  const b = Math.round(clamp(color.b, 0, 255))
  const a = clamp(color.a, 0, 1)
  return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`
}

export function toHexColor(color: Rgba): string {
  return `#${[color.r, color.g, color.b].map(channel =>
    Math.round(clamp(channel, 0, 255)).toString(16).padStart(2, '0')).join('')}`
}
