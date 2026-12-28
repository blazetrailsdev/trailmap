import { env, getFs, getOs, getPath } from "@blazetrails/ruby-compat";
import { Base, MigrationContext } from "@blazetrails/activerecord";
import { describe, expect, it } from "vitest";
import { STATS_SYNC_MIGRATIONS_PATH, statsSyncDatabaseConfig } from "../../config/database.ts";
import { TestCase } from "@blazetrails/activesupport/test-case";
import { withoutFixtures, withoutTransactionalTests } from "../support/transactional-tests.ts";

// Migrates its own stats-sync database, as stats-sync-package-summary.test.ts does.
withoutTransactionalTests(TestCase);
withoutFixtures(TestCase);

describe("AddRepositoryToStatsTables", () => {
  it("gives existing rows to trails, keeps their values, and keys by repository", async () => {
    const writable = env as Record<string, string | undefined>;
    const dir = getFs().mkdtempSync!(getPath().join(getOs().tmpdir!(), "stats-sync-repository-"));
    writable["STATS_SYNC_DB"] = getPath().join(dir, "stats.db");
    await Base.establishConnection(statsSyncDatabaseConfig());
    try {
      const context = new MigrationContext([getPath().resolve(STATS_SYNC_MIGRATIONS_PATH)]);
      await context.migrate(20261224000001);
      const adapter = await Base.leaseConnection();
      const q = async (sql: string) => (await adapter.selectAll(sql)).toArray();
      await adapter.execute(`INSERT INTO pull_requests (number, title, merged_at, additions, timeline_synced)
        VALUES (12, 'twelve', '2026-12-01', 3, 1), (13, 'thirteen', NULL, NULL, 0)`);
      await adapter.execute(`INSERT INTO checked_merge_commits (pr_number, merge_commit_sha, checked_at)
        VALUES (12, 'abc', '2026-12-02')`);
      await adapter.execute("INSERT INTO pr_files (pr_number, filename, changes) VALUES (12, 'a.ts', 3)");
      const [pullRequests, checked] = [
        await q("SELECT * FROM pull_requests ORDER BY number"),
        await q("SELECT * FROM checked_merge_commits"),
      ];

      await context.migrate(20261226000001);

      const repository = "blazetrailsdev/trails";
      const withRepository = (row: Record<string, unknown>) => ({ ...row, repository });
      expect(await q("SELECT * FROM pull_requests ORDER BY number")).toEqual(pullRequests.map(withRepository));
      expect(await q("SELECT * FROM checked_merge_commits")).toEqual(checked.map(withRepository));
      expect(await q("SELECT repository, changes FROM pr_files")).toEqual([{ repository, changes: 3 }]);

      const other = "blazetrailsdev/other";
      await adapter.execute(`INSERT INTO pull_requests (number, repository) VALUES (12, '${other}')`);
      await adapter.execute(`INSERT INTO pr_files (pr_number, repository, filename) VALUES (12, '${other}', 'a.ts')`);
      await expect(
        adapter.execute(`INSERT INTO pull_requests (number, repository) VALUES (12, '${other}')`),
      ).rejects.toThrow(/UNIQUE/);

      await expect(context.rollback()).rejects.toThrow(/not reversible/);
      expect(await q("SELECT COUNT(*) AS n FROM pull_requests")).toEqual([{ n: 3 }]);

      // AddCoverageToCompareStats: a stored row was read from a full run's log, and its population is not known.
      const insert = (scope = "") =>
        adapter.execute(`INSERT INTO api_calls_stats (merge_commit_sha, package${scope && ", scope"}) VALUES ('abc', 'all'${scope})`);
      await insert();
      await context.migrate(20261227000001);
      await expect(context.rollback()).rejects.toThrow(/not reversible/);
      expect(await q("SELECT scope, coverage_hash FROM api_calls_stats")).toEqual([{ scope: "full", coverage_hash: null }]);
      await insert(", 'scoped'");
      await expect(insert()).rejects.toThrow(/UNIQUE/);

      // AddMailedReasonToRunCoverage: an unread row from before it counts as not mailed.
      await adapter.execute(`INSERT INTO run_coverage (merge_commit_sha, scope, reason) VALUES ('abc', 'unread', 'gone')`);
      await context.migrate(20261227000002);
      expect(await q("SELECT reason, mailed_reason FROM run_coverage")).toEqual([{ reason: "gone", mailed_reason: null }]);
      await context.rollback();
      expect(await q("SELECT * FROM run_coverage")).toEqual([expect.not.objectContaining({ mailed_reason: null })]);

      // IndexStatsReads: a package's history, and a commit's PR, are read from an index, and it reverses.
      const plan = async (sql: string) => (await q(`EXPLAIN QUERY PLAN ${sql}`)).map((row) => row["detail"]).join("; ");
      const history = "SELECT matched FROM test_compare_stats WHERE scope = 'full' AND repository = 'r' AND package = 'p' ORDER BY pr_number";
      const marks = "SELECT total FROM package_mark_stats WHERE repository = 'r' AND package = 'p' AND mark = 'm' ORDER BY pr_number";
      const merged = "SELECT merged_at FROM pull_requests WHERE merge_commit_sha = 'abc'";
      const newest = "SELECT MAX(pr_number) FROM package_meta WHERE repository = 'r'";
      await context.migrate();
      expect(await plan(history)).toContain("idx_test_compare_stats_by_package");
      expect(await plan(history)).not.toContain("TEMP B-TREE");
      expect(await plan(marks)).toContain("idx_package_mark_stats_by_package");
      expect(await plan(merged)).toContain("COVERING INDEX idx_pull_requests_by_merge");
      expect(await plan(newest)).toContain("idx_package_meta_by_pr");
      await context.rollback();
      expect(await plan(history)).not.toContain("by_package");
    } finally {
      await Base.establishConnection();
      delete writable["STATS_SYNC_DB"];
      getFs().rmSync(dir, { recursive: true, force: true });
    }
  });

  it("gives every table with a PR number a repository", async () => {
    const dump = getFs().readFileSync(getPath().resolve("db/statsSync_schema.ts"), "utf-8");
    const tables = dump.split("createTable(").slice(1);
    const keyed = tables.filter((table) => table.startsWith('"pull_requests"') || table.includes('"pr_number"'));
    expect(keyed.length).toBeGreaterThan(20);
    expect(keyed.filter((table) => !table.includes('t.string("repository"'))).toEqual([]);
  });
});
