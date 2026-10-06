/**
 * The line the canvas draws its charts with: lightly softened, then a
 * monotone cubic through the points, so it never overshoots between samples.
 * Points are [x, y] in SVG units, x increasing.
 */
export function smoothPath(points: readonly (readonly [number, number])[]) {
  if (points.length === 0) return null;
  if (points.length === 1) return `M${points[0]![0].toFixed(1)},${points[0]![1].toFixed(1)}`;
  const ys = points.map(([, y]) => y);
  const soft = ys.map((y, index) => (index === 0 || index === ys.length - 1 ? y : ys[index - 1]! * 0.25 + y * 0.5 + ys[index + 1]! * 0.25));
  const p = points.map(([x], index) => [x, soft[index]!] as const);
  const slopes: number[] = [];
  for (let index = 0; index < p.length - 1; index += 1) {
    const dx = p[index + 1]![0] - p[index]![0] || 1e-9;
    slopes.push((p[index + 1]![1] - p[index]![1]) / dx);
  }
  const tangents = p.map((_, index) =>
    index === 0
      ? slopes[0]!
      : index === p.length - 1
        ? slopes[slopes.length - 1]!
        : slopes[index - 1]! * slopes[index]! <= 0
          ? 0
          : (slopes[index - 1]! + slopes[index]!) / 2,
  );
  let path = `M${p[0]![0].toFixed(1)},${p[0]![1].toFixed(1)}`;
  for (let index = 0; index < p.length - 1; index += 1) {
    const [x0, y0] = p[index]!;
    const [x1, y1] = p[index + 1]!;
    const h = (x1 - x0) / 3;
    path += ` C${(x0 + h).toFixed(1)},${(y0 + tangents[index]! * h).toFixed(1)} ${(x1 - h).toFixed(1)},${(y1 - tangents[index + 1]! * h).toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`;
  }
  return path;
}
