import { beforeAll, describe, expect, it, vi } from "vitest";
import { ApiCompareStat } from "../../app/models/api-compare-stat.ts";
import { createScratchStatsDatabase, seedApiCompare } from "./stats-schema.ts";

beforeAll(async () => {
  await createScratchStatsDatabase();
  await seedApiCompare([{ pr: 7, mergedAt: "2026-05-01T09:00:00Z", package: "arel", matched: 1, total: 2, percent: 50 }]);
});

describe("Stats across a development reload", () => {
  it("re-evaluated models still read the stats database", async () => {
    vi.resetModules();
    const { ApiCompareStat: reloaded } = await import("../../app/models/api-compare-stat.ts");

    expect(reloaded).not.toBe(ApiCompareStat);
    expect(reloaded.connectionSpecificationName).toBe("Stats");
    expect(reloaded.connectionPool()).toBe(ApiCompareStat.connectionPool());

    const rows = await reloaded.dailyRollup({ packages: ["arel"], columns: ["percent"] }).toArray();
    expect(rows.map((row) => row.pr_number)).toEqual([7]);
  });
});
