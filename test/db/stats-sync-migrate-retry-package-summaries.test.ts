import { env, getFs, getOs, getPath } from "@blazetrails/ruby-compat";
import { Base, MigrationContext } from "@blazetrails/activerecord";
import { describe, expect, it } from "vitest";
import { STATS_SYNC_MIGRATIONS_PATH, statsSyncDatabaseConfig } from "../../config/database.ts";
import { TestCase } from "@blazetrails/activesupport/test-case";
import { withoutFixtures, withoutTransactionalTests } from "../support/transactional-tests.ts";

// Migrates its own stats-sync database, as stats-sync-package-summary.test.ts does.
withoutTransactionalTests(TestCase);
withoutFixtures(TestCase);

describe("RetryPackageSummariesAfterParityMove", () => {
  it("clears sync_log rows for commits from trails#11028 on and keeps older ones", async () => {
    const writable = env as Record<string, string | undefined>;
    const dir = getFs().mkdtempSync!(getPath().join(getOs().tmpdir!(), "stats-sync-retry-"));
    writable["STATS_SYNC_DB"] = getPath().join(dir, "stats.db");
    await Base.establishConnection(statsSyncDatabaseConfig());
    try {
      const context = new MigrationContext([getPath().resolve(STATS_SYNC_MIGRATIONS_PATH)]);
      await context.migrate(20261106000001);
      const adapter = await Base.leaseConnection();
      await adapter.execute(`INSERT INTO workflow_runs (id, head_sha, pr_number, event, conclusion, workflow_name)
        VALUES (1, 'before', 11027, 'push', 'success', 'CI'), (2, 'moved', 11028, 'push', 'success', 'CI'),
        (3, 'later', 11160, 'push', 'success', 'CI')`);
      await adapter.execute(`INSERT INTO sync_log (synced_at, missing_artifact)
        VALUES ('2026-12-03', 'before'), ('2026-12-03', 'moved'), ('2026-12-05', 'later')`);

      await context.migrate();

      expect((await adapter.selectAll("SELECT missing_artifact FROM sync_log")).toArray()).toEqual([
        { missing_artifact: "before" },
      ]);
    } finally {
      await Base.establishConnection();
    }
  });
});
