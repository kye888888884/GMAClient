import type { CurveAsset } from './resources.ts'

function cubic(a: number, b: number, c: number, d: number, t: number) {
  const s = 1 - t
  return s*s*s*a + 3*s*t*(s*b + t*c) + t*t*t*d
}

export function evaluateCurve(curve: CurveAsset, channel: number, x: number) {
  const points = curve.channels[channel]?.points
  if (!points?.length) throw new Error('애니메이션 커브 채널에 점이 없습니다.')
  let lo = 0, hi = points.length - 1
  if (x <= points[lo].x) return points[lo].y
  if (x >= points[hi].x) return points[hi].y
  while (hi-lo > 1) {
    const mid = (hi+lo) >>> 1
    if (x < points[mid].x) hi = mid
    else lo = mid
  }
  const a = points[lo], b = points[hi]
  if (x === a.x) return a.y
  const kind = curve.channels[channel].function ?? curve.function
  const t = (x-a.x)/(b.x-a.x)
  if (!kind) return a.y + (b.y-a.y)*t
  if (kind === 1) {
    const p = points[lo-1]?.y ?? a.y, q = points[hi+1]?.y ?? b.y
    return .5*(2*a.y + (b.y-p)*t + (2*p-5*a.y+4*b.y-q)*t*t + (3*(a.y-b.y)+q-p)*t*t*t)
  }
  if (kind !== 2) throw new Error('지원하지 않는 애니메이션 커브입니다.')
  // Tangents in a .yy file are relative to each anchor. Invert the time
  // component first because handle positions also change playback speed.
  lo = 0
  hi = 1
  for (let i = 0; i < 24; i++) {
    const t = (lo+hi)/2
    if (cubic(a.x, a.x+(a.th1??0), b.x+(b.th0??0), b.x, t) < x) lo = t
    else hi = t
  }
  return cubic(a.y, a.y+(a.tv1??0), b.y+(b.tv0??0), b.y, (lo+hi)/2)
}
