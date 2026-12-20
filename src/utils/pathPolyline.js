export function buildSmoothPolyline(points, closed, precision) {
  if (points.length < 2) return points.map((point) => ({ ...point }));
  const output = [];
  const segmentCount = closed ? points.length : points.length - 1;
  const steps = 8 + precision * 8;

  for (let i = 0; i < segmentCount; i += 1) {
    const p1 = points[i];
    const p2 = points[(i + 1) % points.length];
    const p0 = closed
      ? points[(i - 1 + points.length) % points.length]
      : (points[i - 1] || p1);
    const p3 = closed
      ? points[(i + 2) % points.length]
      : (points[i + 2] || p2);

    if (i === 0) output.push({ x: p1.x, y: p1.y });
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps;
      const t2 = t * t;
      const t3 = t2 * t;
      output.push({
        x: 0.5 * (
          (2 * p1.x) +
          (-p0.x + p2.x) * t +
          (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
          (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3
        ),
        y: 0.5 * (
          (2 * p1.y) +
          (-p0.y + p2.y) * t +
          (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
          (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3
        )
      });
    }
  }
  if (!closed && output.length) {
    const last = points[points.length - 1];
    output[output.length - 1] = { x: last.x, y: last.y };
  }
  return output;
}
