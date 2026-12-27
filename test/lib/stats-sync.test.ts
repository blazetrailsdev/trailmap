import { env, getFs, getOs, getPath } from "@blazetrails/ruby-compat";
import { Base, MigrationContext } from "@blazetrails/activerecord";
import { describe, expect, it } from "vitest";
import { STATS_SYNC_MIGRATIONS_PATH, statsSyncDatabaseConfig } from "../../config/database.ts";
import { TestCase } from "@blazetrails/activesupport/test-case";
import { withoutFixtures, withoutTransactionalTests } from "../support/transactional-tests.ts";

const TRAILS = "blazetrailsdev/trails";

// Rails' `self.use_transactional_tests = false`: this file opens, migrates and
// deletes its own stats-sync database, which a test's fixture transaction
// would outlive. vitest isolates each file, so this reaches no other. It
// borrows `Base` to migrate that database, then hands `Base` back the suite's
// `primary` with `establishConnection()`, which fixture setup reads.
withoutTransactionalTests(TestCase);
withoutFixtures(TestCase);

const PULL_REQUEST = JSON.stringify([
  {
    number: 7,
    title: "feat: seven",
    author: { login: "dean" },
    createdAt: "2026-10-01T00:00:00Z",
    mergedAt: "2026-10-02T00:00:00Z",
    closedAt: "2026-10-02T00:00:00Z",
    mergeCommit: { oid: "abc" },
    additions: 1,
    deletions: 2,
    changedFiles: 3,
    labels: [],
    headRefName: "seven",
    baseRefName: "main",
    body: "",
    reviewDecision: "APPROVED",
    isDraft: false,
  },
]);
const FAKE_GH = `#!/bin/sh
echo "$*" >> "$(dirname "$0")/calls"
case "$*" in
  "pr list"*) echo '${PULL_REQUEST}' ;;
  *) echo '[]' ;;
esac
`;

describe("syncLatest", () => {
  it("creates the schema, runs every stage and records the run", async () => {
    const writable = env as Record<string, string | undefined>;
    const dir = getFs().mkdtempSync!(getPath().join(getOs().tmpdir!(), "stats-sync-"));
    getFs().writeFileSync(getPath().join(dir, "gh"), FAKE_GH);
    getFs().chmodSync!(getPath().join(dir, "gh"), 0o755);
    const path = writable["PATH"];
    writable["PATH"] = `${dir}:${path}`;
    writable["STATS_SYNC_DB"] = getPath().join(dir, "stats.db");
    writable["STATS_SYNC_LOG"] = getPath().join(dir, "sync.log");

    try {
      const { currentStage, syncLatest } = await import("../../lib/stats-sync/sync.ts");
      const { StatsSyncRecord } = await import("../../app/models/stats-sync/stats-sync-record.ts");
      // Point the writers at this test's scratch database, as the initializer does at boot.
      await StatsSyncRecord.establishConnection(statsSyncDatabaseConfig());
      // Migrations run on Base's connection, as `trails db` points it at each database.
      await Base.establishConnection(statsSyncDatabaseConfig());
      try {
        await new MigrationContext([getPath().resolve(STATS_SYNC_MIGRATIONS_PATH)]).migrate();
      } finally {
        await Base.establishConnection();
      }
      const adapter = await StatsSyncRecord.leaseConnection();
      // Another repository's #7, its files already complete, and one job at each later stage.
      const OTHER = "blazetrailsdev/other";
      await adapter.execute(`INSERT INTO pull_requests (number, repository, title, changed_files, merge_commit_sha)
        VALUES (7, '${OTHER}', 'theirs', 3, 'other-sha'), (8, '${OTHER}', 'theirs too', 3, 'other-sha-2')`);
      await adapter.execute(`INSERT INTO pr_files (pr_number, repository, filename)
        VALUES (7, '${OTHER}', 'a'), (7, '${OTHER}', 'b'), (7, '${OTHER}', 'c')`);
      await adapter.execute(`INSERT INTO workflow_runs (id, head_sha, pr_number, repository, event, conclusion, workflow_name)
        VALUES (900, 'other-sha', 7, '${OTHER}', 'push', 'success', 'CI')`);
      await adapter.execute(`INSERT INTO workflow_jobs (id, run_id, name, conclusion)
        VALUES (901, 900, 'Rails API/Test Comparison', 'success'), (902, 900, 'Rails API/Test Comparison', 'success')`);
      await adapter.execute(`INSERT INTO raw_job_logs (job_id, merge_commit_sha, pr_number, repository, log_output)
        VALUES (901, 'other-sha', 7, '${OTHER}', 'no compare output')`);

      await syncLatest({ repositories: [TRAILS] });

      const calls = getFs().readFileSync(getPath().join(dir, "calls"), "utf-8");
      expect(calls).toContain("api repos/blazetrailsdev/trails/pulls/7/files");
      expect(calls).not.toMatch(/pulls\/8|other-sha|90[012]/);
      expect(
        (await adapter.selectAll(`SELECT number, title, commit_count FROM pull_requests WHERE repository = '${OTHER}'`)).toArray(),
      ).toEqual([{ number: 7, title: "theirs", commit_count: 0 }, { number: 8, title: "theirs too", commit_count: 0 }]);
      for (const [table, n] of [["pr_files", 3], ["raw_job_logs", 1], ["compare_logs", 0], ["empty_job_annotations", 0], ["expired_job_logs", 0]] as const)
        expect((await adapter.selectAll(`SELECT COUNT(*) AS n FROM ${table}`)).toArray(), table).toEqual([{ n }]);
      expect((await adapter.selectAll("SELECT missing_artifact FROM sync_log WHERE missing_artifact IS NOT NULL")).toArray()).toEqual([]);

      expect(getFs().readFileSync(writable["STATS_SYNC_LOG"]!, "utf-8")).toContain(
        "[sync-stats] blazetrailsdev/trails compare stats: 0 commit(s) read from the parity-outputs artifact, 0 from job logs\n",
      );
      expect(currentStage()).toBe("Database Summary");
      const rows = (await adapter.selectAll("SELECT COUNT(*) AS n FROM sync_log")).toArray();
      expect(Number((rows[0] as { n: number }).n)).toBe(1);
      const prs = (
        await adapter.selectAll("SELECT number, author, state FROM pull_requests WHERE repository = 'blazetrailsdev/trails'")
      ).toArray();
      expect(prs).toEqual([{ number: 7, author: "dean", state: "merged" }]);
      await StatsSyncRecord.removeConnection();
    } finally {
      writable["PATH"] = path;
      delete writable["STATS_SYNC_DB"];
      delete writable["STATS_SYNC_LOG"];
      getFs().rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
