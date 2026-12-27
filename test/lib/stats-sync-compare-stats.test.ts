import { env, getFs, getOs, getPath } from "@blazetrails/ruby-compat";
import { Base, MigrationContext } from "@blazetrails/activerecord";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StatsSyncRecord } from "../../app/models/stats-sync/stats-sync-record.ts";
import { STATS_SYNC_MIGRATIONS_PATH, statsSyncDatabaseConfig } from "../../config/database.ts";
import { syncCompareStats } from "../../lib/stats-sync/sync.ts";
import { TestCase } from "@blazetrails/activesupport/test-case";
import { withoutFixtures, withoutTransactionalTests } from "../support/transactional-tests.ts";

const TRAILS = "blazetrailsdev/trails";

// Rails' `self.use_transactional_tests = false`: this file opens, migrates and
// deletes its own stats-sync database, as test/lib/stats-sync.test.ts does.
withoutTransactionalTests(TestCase);
withoutFixtures(TestCase);

const API = "pnpm exec tsx packages/parity/lib/api-compare/compare.ts";
const TESTS = "pnpm exec tsx packages/parity/lib/test-compare/compare.ts";
const API_ROW = "  arel  —  335/442 methods (75.8%)  |  files: 50/80  |  2 misplaced";
const testRow = (matched: number) => `  arel  —  ${matched}/700 tests (90%)  |  40/41 files  |  3 misplaced`;
const step = (command: string, ...lines: string[]) =>
  [`##[group]Run ${command}`, "shell: bash", "##[endgroup]", ...lines].join("\n");
const GOOD = [step(API, API_ROW), step(`${API} --privates`, API_ROW), step(TESTS, testRow(630))];

const writable = env as Record<string, string | undefined>;
let dir: string;

beforeEach(async () => {
  dir = getFs().mkdtempSync!(getPath().join(getOs().tmpdir!(), "stats-sync-compare-"));
  writable["STATS_SYNC_DB"] = getPath().join(dir, "stats.db");
  await StatsSyncRecord.establishConnection(statsSyncDatabaseConfig());
  await Base.establishConnection(statsSyncDatabaseConfig());
  try {
    await new MigrationContext([getPath().resolve(STATS_SYNC_MIGRATIONS_PATH)]).migrate();
  } finally {
    await Base.establishConnection();
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  await StatsSyncRecord.removeConnection();
  delete writable["STATS_SYNC_DB"];
  getFs().rmSync(dir, { recursive: true, force: true });
});

const select = async (sql: string) => (await (await StatsSyncRecord.leaseConnection()).selectAll(sql)).toArray();

/** Syncs one stored log and answers the warnings printed. */
async function warningsOf(...steps: string[]): Promise<string[]> {
  const adapter = await StatsSyncRecord.leaseConnection();
  await adapter.execute(`INSERT INTO workflow_jobs (id, run_id, name, conclusion, completed_at)
    VALUES (1, 1, 'Rails API/Test Comparison', 'success', '2026-12-01T00:00:00Z')`);
  await adapter.execute(`INSERT INTO raw_job_logs (job_id, run_id, job_name, merge_commit_sha, pr_number, log_output)
    VALUES (1, 1, 'Rails API/Test Comparison', 'abc', 7, '${steps.join("\n")}')`);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await syncCompareStats(TRAILS, "latest");
  return warn.mock.calls.map(([line]) => String(line).trim());
}

describe("syncCompareStats", () => {
  it("stores each step's rows without a warning", async () => {
    expect(await warningsOf(...GOOD)).toEqual([]);
    expect(await select("SELECT package, matched, misplaced, missing FROM api_compare_stats")).toEqual([
      { package: "arel", matched: 335, misplaced: 2, missing: 107 },
    ]);
    expect(await select("SELECT matched FROM api_compare_privates_stats")).toEqual([{ matched: 335 }]);
  }, 60_000);

  it("warns per log and in the summary when an api step parses to no package", async () => {
    const drifted = "  arel  —  335 of 442 methods";
    const warnings = await warningsOf(step(API, drifted), step(`${API} --privates`, drifted), GOOD[2]);
    expect(warnings).toEqual([
      expect.stringMatching(/^WARNING: PR #7 has an api_compare step log but 0 packages parsed/),
      expect.stringMatching(/^WARNING: PR #7 has an api_compare_privates step log but 0 packages parsed/),
      expect.stringMatching(/^WARNING: 1 job log\(s\) had an api_compare step but produced no package rows/),
      expect.stringMatching(/^WARNING: 1 job log\(s\) had an api_compare_privates step but produced no package rows/),
    ]);
  }, 60_000);

  it("warns when a successful job's log holds no step the classifier recognises", async () => {
    expect(await warningsOf(step("pnpm exec parity comparison", API_ROW, testRow(630)))).toEqual([
      expect.stringMatching(/^WARNING: PR #7 has a job log with no compare step the classifier recognises/),
      expect.stringMatching(/^WARNING: 1 successful job log\(s\) held no compare step.*may hold wrong numbers/),
    ]);
    expect(await select("SELECT matched FROM test_compare_stats")).toEqual([{ matched: 630 }]);
  }, 60_000);

  it("reads the test_compare step over a later step printing the same shape", async () => {
    await warningsOf(...GOOD, step("pnpm exec tsx scripts/other.ts", testRow(1)));
    expect(await select("SELECT matched FROM test_compare_stats")).toEqual([{ matched: 630 }]);
  }, 60_000);

  it("reparses a log whose rows are already stored, which latest leaves alone", async () => {
    await warningsOf(...GOOD);
    const adapter = await StatsSyncRecord.leaseConnection();
    await adapter.execute("INSERT INTO api_calls_stats (merge_commit_sha, package) VALUES ('abc', 'all')");
    await adapter.execute("UPDATE api_compare_stats SET misplaced = 0");

    expect(await syncCompareStats(TRAILS, "latest")).toBe(0);
    expect(await select("SELECT misplaced FROM api_compare_stats")).toEqual([{ misplaced: 0 }]);
    expect(await syncCompareStats(TRAILS, "reparse")).toBe(1);
    expect(await select("SELECT misplaced FROM api_compare_stats")).toEqual([{ misplaced: 2 }]);
  }, 60_000);

  it("leaves another repository's log alone", async () => {
    await warningsOf(...GOOD);
    const adapter = await StatsSyncRecord.leaseConnection();
    await adapter.execute("UPDATE raw_job_logs SET repository = 'blazetrailsdev/other', merge_commit_sha = 'theirs'");

    expect(await syncCompareStats(TRAILS, "latest")).toBe(0);
    expect(await syncCompareStats(TRAILS, "reparse")).toBe(0);
    expect(await select("SELECT DISTINCT merge_commit_sha, repository FROM api_compare_stats")).toEqual([
      { merge_commit_sha: "abc", repository: "blazetrailsdev/trails" },
    ]);
  }, 60_000);
});
