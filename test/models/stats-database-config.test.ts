import { describe, expect, it } from "vitest";
import { Base } from "@blazetrails/activerecord";
import { env, setEnv } from "@blazetrails/ruby-compat";
import databases, { hasStatsDatabase } from "../../config/database.ts";
import { Trailmap } from "../../config/application.ts";
import { warmStatsSchemas } from "../../config/initializers/stats-database.ts";
import { writeProtocol } from "../../config/write-protocol.ts";
import { ApiCompareStat } from "../../app/models/api-compare-stat.ts";
import { Stats } from "../../app/models/stats.ts";
import { createScratchStatsDatabase } from "./stats-schema.ts";

describe("the stats configuration", () => {
  it("agrees with hasStatsDatabase", () => {
    expect(hasStatsDatabase()).toBe(Boolean(env.STATS_DB));
  });

  it("is a read-only single-connection pool on the node-sqlite adapter, in every environment", () => {
    const configs = databases as Record<string, Record<string, Record<string, unknown>>>;
    for (const [name, entry] of Object.entries(configs)) {
      expect(entry.stats, name).toEqual({
        // A SECOND SQLite driver in this process: the task domain runs on
        // better-sqlite3 and this on Node's built-in node:sqlite.
        adapter: "node-sqlite",
        database: env.STATS_DB || "storage/stats.sqlite3",
        // Enforced by SQLite itself, not by convention — trailmap does not own
        // this schema and must never write it.
        readonly: true,
        pool: 1,
        timeout: writeProtocol.busyTimeoutMs,
        // `trails db` must never migrate or drop the sync's file.
        databaseTasks: false,
      });
    }
  });

  it("is what Stats connects to, in a pool of its own", () => {
    expect(Stats.connectionSpecificationName).toBe("Stats");
    expect(Stats.connectionPool()).not.toBe(Base.connectionPool());
    expect(Stats.connectionPool().dbConfig.name).toBe("stats");
  });
});

describe("warmStatsSchemas", () => {
  it("is registered as a server block", () => {
    expect(Trailmap.registeredBlocksFor("server")).toContain(warmStatsSchemas);
  });

  it("is a no-op without STATS_DB rather than a boot failure", async () => {
    if (hasStatsDatabase()) return;

    // The one place this initializer differs from the tasks database and
    // hub-database.ts, both of which refuse to boot. Those back every page; this backs
    // one, against a multi-gigabyte host file that most deployments do not
    // have. Demanding it would make trailmap undeployable to gain nothing.
    await expect(warmStatsSchemas()).resolves.toBeUndefined();
  });

  it("reflects the models' columns when STATS_DB names a database", async () => {
    const was = env.STATS_DB;
    await createScratchStatsDatabase();
    ApiCompareStat.resetColumnInformation();
    expect(ApiCompareStat.columnNames()).toEqual([]);

    setEnv("STATS_DB", ":memory:");
    try {
      await warmStatsSchemas();
      expect(ApiCompareStat.columnNames()).toContain("percent");
    } finally {
      setEnv("STATS_DB", was);
      await Stats.connectsTo({ database: { writing: ":stats", reading: ":stats" } });
    }
  });
});
