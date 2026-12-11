import { describe, expect, it } from "vitest";
import { combinedRatio, sortPackages, sumRatios, type PackageRow } from "../../app/controllers/packages-controller.ts";

describe("sumRatios", () => {
  it("answers null for no rows", () => {
    expect(sumRatios([])).toBeNull();
  });

  it("keeps a single row's own percent", () => {
    expect(sumRatios([{ matched: 5, total: 6, percent: 83.3 }])).toEqual({ matched: 5, total: 6, percent: 83.3 });
  });

  it("sums matched and total and recomputes the percent", () => {
    expect(
      sumRatios([
        { matched: 3, total: 4, percent: 75 },
        { matched: 5, total: 6, percent: 83.3 },
      ]),
    ).toEqual({ matched: 8, total: 10, percent: 80 });
  });
});

describe("combinedRatio", () => {
  it("pools api and tests, matched over total", () => {
    expect(combinedRatio({ matched: 9, total: 10, percent: 90 }, { matched: 3, total: 4, percent: 75 })).toEqual({ matched: 12, total: 14, percent: 85.7 });
  });
  it("keeps the one measured side, and is null when neither was measured", () => {
    expect(combinedRatio(null, { matched: 7, total: 8, percent: 87.5 })).toEqual({ matched: 7, total: 8, percent: 87.5 });
    expect(combinedRatio(null, null)).toBeNull();
    expect(combinedRatio({ matched: 1, total: 3, percent: 33.4 }, null)?.percent).toBe(33.4);
  });
});

describe("sortPackages", () => {
  const row = (name: string, api: number | null): PackageRow => ({
    name, railsCounterpart: null, tests: null, combined: null, openStories: 0, created: null,
    api: api === null ? null : { matched: api, total: 100, percent: api },
  });
  const rows = [row("b", 50), row("a", null), row("c", 50), row("d", 90)];
  it("orders by the key in either direction, nulls last, ties by name", () => {
    expect(sortPackages(rows, "api", "desc").map((r) => r.name)).toEqual(["d", "b", "c", "a"]);
    expect(sortPackages(rows, "api", "asc").map((r) => r.name)).toEqual(["b", "c", "d", "a"]);
  });
  it("falls back to name for an unknown key", () => {
    expect(sortPackages(rows, "bogus", "asc").map((r) => r.name)).toEqual(["a", "b", "c", "d"]);
  });
});
