export type NumberRange = { min: number; max: number; random?: boolean }
export type NumberOrRange = number | NumberRange

export interface RangeRng {
  range(min: number, max: number): number
}

export function isNumberOrRange(value: unknown): value is NumberOrRange {
  return (typeof value === 'number' && Number.isFinite(value)) ||
    (typeof value === 'object' && value !== null && !Array.isArray(value) &&
      Number.isFinite((value as NumberRange).min) && Number.isFinite((value as NumberRange).max))
}

export function isNumberRange(value: NumberOrRange | undefined): value is NumberRange {
  return typeof value === 'object' && value !== null &&
    Number.isFinite(value.min) && Number.isFinite(value.max)
}

export function resolveNumberOrRange(
  value: NumberOrRange | undefined,
  fallback: number,
  rng: RangeRng,
): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (!isNumberRange(value)) return fallback
  const lo = Math.min(value.min, value.max)
  const hi = Math.max(value.min, value.max)
  return rng.range(lo, hi)
}

export function getPreviewNumber(value: NumberOrRange | undefined, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  return isNumberRange(value) ? (value.min + value.max) / 2 : fallback
}
