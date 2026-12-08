import { constantize } from "@blazetrails/activesupport";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { ApiCompareStat } from "../../app/models/api-compare-stat.ts";
import { prepareStatsConnection } from "../../config/initializers/stats-database.ts";
import { createScratchStatsDatabase, seedApiCompare } from "./stats-schema.ts";

const database = `tmp/stats-reload-${Date.now()}.db`;

beforeAll(async () => {
  await createScratchStatsDatabase(database);
  await seedApiCompare([{ pr: 7, mergedAt: "2026-05-01T09:00:00Z", package: "arel", matched: 1, total: 2, percent: 50 }]);
});

describe("Stats across a development reload", () => {
  it("the to_prepare block reconnects the reloaded models to the stats database", async () => {
    vi.resetModules();
    const { Stats: reloadedStats } = await import("../../app/models/stats.ts");
    const { ApiCompareStat: reloaded } = await import("../../app/models/api-compare-stat.ts");
    expect(reloaded).not.toBe(ApiCompareStat);
    expect(reloaded.connectionSpecificationName).toBe("ActiveRecord::Base");

    const reloadedByName: Record<string, unknown> = { Stats: reloadedStats, ApiCompareStat: reloaded };
    await prepareStatsConnection((name) => reloadedByName[name] ?? constantize(name), {
      adapter: "node-sqlite",
      database,
      pool: 1,
    });
    expect(reloaded.connectionSpecificationName).toBe("Stats");

    const rows = await reloaded.dailyRollup({ packages: ["arel"], columns: ["percent"] }).toArray();
    expect(rows.map((row) => [row.pr_number, Number(row.percent)])).toEqual([[7, 50]]);
  });
});
