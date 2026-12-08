/**
 * The geometry of a package page's line charts, computed here and drawn as
 * inline SVG by the view, so the page needs no script and the Rails twin
 * (rails/lib/package_chart.rb) can produce the same markup.
 *
 * The x axis is the merged trails PR number, the axis the compare tables are
 * keyed by.
 */

export const WIDTH = 720;
export const HEIGHT = 240;
const PAD = { l: 52, r: 156, t: 12, b: 28 };
/** The most points one line draws; a longer history keeps every stride-th, anchored at the latest. */
const MAX_POINTS = 180;

export interface ChartPoint {
  pr: number;
  value: number;
  title: string;
}

export interface ChartSeriesInput {
  label: string;
  /** The categorical slot (`--s<slot>`), fixed per gate so a gate keeps its colour. */
  slot: number;
  dashed?: boolean;
  points: ChartPoint[];
}

export interface ChartSeries {
  label: string;
  slot: number;
  dashed: boolean;
  path: string;
  endX: string;
  endY: string;
  endText: string;
  dots: { x: string; y: string; title: string }[];
}

export interface Chart {
  series: ChartSeries[];
  yTicks: { y: string; label: string }[];
  xTicks: { x: string; label: string }[];
  plot: { left: number; right: number; top: number; bottom: number };
}

function f(n: number): string {
  return n.toFixed(1);
}

/** The points a line keeps: all of them, or every stride-th counted back from the last. */
export function thin<T>(points: T[]): T[] {
  if (points.length <= MAX_POINTS) return points;
  const stride = Math.ceil(points.length / MAX_POINTS);
  const last = points.length - 1;
  return points.filter((_, i) => (last - i) % stride === 0);
}

/** The smallest 1, 2, 2.5 or 5 × 10^k at or above `max`. */
export function niceMax(max: number): number {
  if (max <= 0) return 1;
  const step = 10 ** Math.floor(Math.log10(max));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * step >= max) return m * step;
  return 10 * step;
}

/**
 * Lay out `inputs` on one shared y scale: 0–100 when `percent`, else 0 up to
 * the nice ceiling of the largest value. A series with fewer than two points
 * draws no line and is dropped; with none left the chart has no series.
 */
export function lineChart(inputs: ChartSeriesInput[], percent: boolean, format: (v: number) => string): Chart {
  const used = inputs.filter((s) => s.points.length >= 2).map((s) => ({ ...s, points: thin(s.points) }));
  if (used.length === 0) return { series: [], yTicks: [], xTicks: [], plot: { left: PAD.l, right: WIDTH - PAD.r, top: PAD.t, bottom: HEIGHT - PAD.b } };
  const prs = used.flatMap((s) => s.points.map((p) => p.pr));
  const x0 = Math.min(...prs);
  const x1 = Math.max(...prs) === x0 ? x0 + 1 : Math.max(...prs);
  const yMax = percent ? 100 : niceMax(Math.max(...used.flatMap((s) => s.points.map((p) => p.value))));
  const left = PAD.l;
  const right = WIDTH - PAD.r;
  const top = PAD.t;
  const bottom = HEIGHT - PAD.b;
  const X = (pr: number): number => left + ((pr - x0) / (x1 - x0)) * (right - left);
  const Y = (v: number): number => bottom - (v / yMax) * (bottom - top);

  const placed: number[] = [];
  const series = used
    .map((s) => ({ s, last: s.points.at(-1)! }))
    .sort((a, b) => Y(a.last.value) - Y(b.last.value) || a.s.slot - b.s.slot)
    .map(({ s, last }) => {
      let ly = Y(last.value);
      for (const p of [...placed].sort((a, b) => a - b)) if (Math.abs(ly - p) < 14) ly = p + 14;
      placed.push(ly);
      return {
        label: s.label,
        slot: s.slot,
        dashed: s.dashed ?? false,
        path: s.points.map((p, i) => `${i ? "L" : "M"}${f(X(p.pr))} ${f(Y(p.value))}`).join(" "),
        endX: f(right + 6),
        endY: f(ly + 4),
        endText: `${s.label} ${format(last.value)}`,
        dots: s.points.map((p) => ({ x: f(X(p.pr)), y: f(Y(p.value)), title: p.title })),
      };
    })
    .sort((a, b) => a.slot - b.slot);

  const yTicks = [0, 1, 2, 3, 4].map((i) => {
    const v = (yMax * i) / 4;
    return { y: f(Y(v)), label: percent ? `${v}%` : v.toLocaleString("en-US") };
  });
  const xTicks = [0, 1, 2, 3, 4].map((i) => {
    const pr = Math.round(x0 + ((x1 - x0) * i) / 4);
    return { x: f(X(pr)), label: `#${pr}` };
  });
  return { series, yTicks, xTicks, plot: { left, right, top, bottom } };
}
