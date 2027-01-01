export function formatTime(seconds: number, precision: 0 | 2 | 3 = 3): string {
  const unitsPerSecond = 10 ** precision
  const units = Math.max(0, Math.floor(seconds * unitsPerSecond))
  const minutes = Math.floor(units / (60 * unitsPerSecond))
  const wholeSeconds = Math.floor(units / unitsPerSecond) % 60
  const minuteText = precision === 0 ? String(minutes) : String(minutes).padStart(2, '0')
  const fraction = precision === 0 ? '' : `.${String(units % unitsPerSecond).padStart(precision, '0')}`
  return `${minuteText}:${String(wholeSeconds).padStart(2, '0')}${fraction}`
}
