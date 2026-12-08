import { describe, expect, it } from "vitest";
import { lineChart, niceMax, thin } from "../../lib/package-chart.ts";

const pts = (values: [number, number][]) => values.map(([pr, value]) => ({ pr, value, title: `#${pr}` }));

describe("package chart", () => {
  it("rounds a ceiling up to 1, 2, 2.5 or 5 times a power of ten", () => {
    expect([niceMax(0), niceMax(7), niceMax(3684), niceMax(2001), niceMax(100)]).toEqual([1, 10, 5000, 2500, 100]);
  });

  it("thins a long history to every stride-th point, keeping the latest", () => {
    const kept = thin(Array.from({ length: 400 }, (_, i) => i));
    expect(kept.at(-1)).toBe(399);
    expect(kept.length).toBeLessThanOrEqual(180);
  });

  it("lays percent lines on a 0–100 scale across the PR range", () => {
    const chart = lineChart([{ label: "API", slot: 1, points: pts([[10, 0], [20, 100]]) }], true, (v) => `${v}%`);
    expect(chart.series[0].path).toBe("M52.0 212.0 L564.0 12.0");
    expect(chart.series[0].endText).toBe("API 100%");
    expect(chart.yTicks.map((t) => t.label)).toEqual(["0%", "25%", "50%", "75%", "100%"]);
    expect(chart.xTicks.map((t) => t.label)).toEqual(["#10", "#13", "#15", "#18", "#20"]);
  });

  it("draws nothing for a series with one point", () => {
    expect(lineChart([{ label: "API", slot: 1, points: pts([[1, 5]]) }], true, String).series).toEqual([]);
  });

  it("nudges colliding end labels apart", () => {
    const chart = lineChart(
      [{ label: "a", slot: 1, points: pts([[1, 0], [2, 100]]) }, { label: "b", slot: 2, points: pts([[1, 0], [2, 99]]) }],
      true,
      String,
    );
    expect(Number(chart.series[1].endY) - Number(chart.series[0].endY)).toBeCloseTo(14, 0);
  });
});
