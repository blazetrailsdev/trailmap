import { env, getFs, getOs, getPath } from "@blazetrails/ruby-compat";
import { Base, MigrationContext } from "@blazetrails/activerecord";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StatsSyncRecord } from "../../app/models/stats-sync/stats-sync-record.ts";
import { STATS_SYNC_MIGRATIONS_PATH, statsSyncDatabaseConfig } from "../../config/database.ts";
import { parseParityStats } from "../../lib/stats-sync/parity-stats.ts";
import { layoutOf } from "../../lib/stats-sync/repository-layout.ts";
import { printLatest, syncCompareStats, syncParityOutputs } from "../../lib/stats-sync/sync.ts";
import { markUnreadStatsMailed, unmailedUnreadStats } from "../../lib/stats-sync/unread-stats.ts";
import { TestCase } from "@blazetrails/activesupport/test-case";
import { withoutFixtures, withoutTransactionalTests } from "../support/transactional-tests.ts";

const TRAILS = "blazetrailsdev/trails";
const { statsPath: PARITY_STATS_PATH, statsSince } = layoutOf(TRAILS);

// Migrates its own stats-sync database, as test/lib/stats-sync.test.ts does.
withoutTransactionalTests(TestCase);
withoutFixtures(TestCase);

const JOB = "Rails API/Test Comparison";
const SUMMARY = getPath().resolve("test/fixtures/stats-sync/package-summary.json");
const SUMMARY_PATH = "packages/parity/lib/output/package-summary.json";
const OLD = "2026-12-26T13:39:16Z";
const sha = (digit: number) => String(digit).repeat(40);
const HASH = "a".repeat(64);

/** A `parity-stats.v1.json` that measured arel, and mail, which its coverage does not list. */
function statsFile(commit: string, scope = "full", hash = HASH, matched = 9) {
  const api = { matched, total: 10, percent: 90, misplaced: 2, missing: 1 };
  const calls = { matched: 5, total: 6, percent: 83.3, mismatched: 1 };
  const files = { skipped: 1, filesMapped: 2, filesTotal: 5, misplaced: 6 };
  const tests = { matched: 3, total: 4, percent: 75, ...files, assertionCountMismatch: 7, assertionKindMismatch: 8 };
  const gate = (enrollment: string) => ({ packages: ["arel"], enrollment, enrollmentHash: hash });
  return {
    version: 1,
    sha: commit,
    coverage: {
      scope,
      packages: ["arel"],
      excluded: [{ package: "website", reason: "not-enrolled" }],
      gates: {
        ...Object.fromEntries(["", ":privates", ":calls", ":calls:args"].map((g) => [`parity:api${g}`, gate("compareApi")])),
        "parity:test": gate("compareTests"),
      } as Record<string, ReturnType<typeof gate>>,
    },
    gates: {
      "parity:api": { packages: { arel: api, mail: api } },
      "parity:api:privates": { packages: { arel: api } },
      "parity:api:calls": { total: calls },
      "parity:api:calls:args": { total: null },
      "parity:test": { packages: { arel: tests } },
    },
  };
}
const writable = env as Record<string, string | undefined>;
const join = (...parts: string[]) => getPath().join(...parts);
let dir: string;
let path: string | undefined;

/** Puts `files` in the artifact of run `id`; a run without one answers as gh does. */
function artifact(id: number, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    const file = join(dir, "artifacts", String(id), name);
    getFs().mkdirSync(getPath().dirname(file), { recursive: true });
    getFs().writeFileSync(file, text);
  }
}
const read = (name: string) => (getFs().existsSync(join(dir, name)) ? (getFs().readFileSync(join(dir, name), "utf-8") as string) : "");
const downloads = () => read("calls").split("\n").filter(Boolean);
/** Each `[sync-stats]` report of an unread commit since the last call: its PR and the problem. */
function reports(): string[] {
  const text = read("sync.log");
  getFs().writeFileSync(join(dir, "sync.log"), "");
  return [...text.matchAll(/^\[sync-stats\] no compare stats for blazetrailsdev\/trails#(\d+) \(\w{40}\), will be retried: (.*)$/gm)].map((m) => `${m[1]}: ${m[2]}`);
}
const summary = () => getFs().readFileSync(SUMMARY, "utf-8") as string;
const select = async (sql: string) => (await (await StatsSyncRecord.leaseConnection()).selectAll(sql)).toArray();
const execute = async (sql: string) => (await StatsSyncRecord.leaseConnection()).execute(sql);
/** Commit `sha(id)` of PR `id`: its CI run, and its full job unless `job` is null. */
async function commit(id: number, { run = "success", job = "success" as string | null, at = statsSince! } = {}) {
  await execute(`INSERT INTO workflow_runs (id, head_sha, pr_number, event, conclusion, workflow_name, created_at)
    VALUES (${id}, '${sha(id)}', ${id}, 'push', '${run}', 'CI', '${at}')`);
  if (job !== null)
    await execute(`INSERT INTO workflow_jobs (id, run_id, name, conclusion) VALUES (${id}, ${id}, '${JOB}', '${job}')`);
}
async function jobLog(id: number, log: string): Promise<void> {
  await execute(`INSERT INTO raw_job_logs (job_id, run_id, job_name, merge_commit_sha, pr_number, log_output)
    VALUES (${id}, ${id}, '${JOB}', '${sha(id)}', ${id}, '${log}')`);
}

beforeEach(async () => {
  dir = getFs().mkdtempSync!(join(getOs().tmpdir!(), "stats-sync-outputs-"));
  getFs().writeFileSync(
    join(dir, "gh"),
    `#!/bin/sh
echo "$3" >> "${dir}/calls"
for last; do :; done
[ -d "${dir}/artifacts/$3" ] || { echo "no valid artifacts found to download" >&2; exit 1; }
cp -r "${dir}/artifacts/$3/." "$last"
`,
  );
  getFs().chmodSync!(join(dir, "gh"), 0o755);
  path = writable["PATH"];
  writable["PATH"] = `${dir}:${path}`;
  writable["STATS_SYNC_DB"] = join(dir, "stats.db");
  await StatsSyncRecord.establishConnection(statsSyncDatabaseConfig());
  await Base.establishConnection(statsSyncDatabaseConfig());
  await new MigrationContext([getPath().resolve(STATS_SYNC_MIGRATIONS_PATH)]).migrate().finally(() => Base.establishConnection());
  writable["STATS_SYNC_LOG"] = join(dir, "sync.log");
});

afterEach(async () => {
  vi.restoreAllMocks();
  await StatsSyncRecord.removeConnection();
  writable["PATH"] = path;
  delete writable["STATS_SYNC_DB"];
  delete writable["STATS_SYNC_LOG"];
  getFs().rmSync(dir, { recursive: true, force: true });
});

describe("syncParityOutputs", () => {
  it("writes a commit's rows from its file, with one download for the summary too", async () => {
    await commit(1);
    await jobLog(1, "no compare step here");
    artifact(1, { [PARITY_STATS_PATH]: JSON.stringify(statsFile(sha(1))), [SUMMARY_PATH]: summary() });
    expect(await syncParityOutputs(TRAILS, "latest")).toEqual({ summaries: 1, stats: 1 });
    expect(downloads()).toEqual(["1"]);
    const rows = (table: string, columns: string) =>
      select(`SELECT merge_commit_sha, pr_number, package, scope, coverage_hash, matched, total, percent, ${columns} FROM ${table}`);
    const key = { merge_commit_sha: sha(1), pr_number: 1, package: "arel", scope: "full", coverage_hash: HASH };
    const api = { ...key, matched: 9, total: 10, percent: 90, missing: 1 };
    expect(await rows("api_compare_stats", "misplaced, missing")).toEqual([{ ...api, misplaced: 2 }]);
    expect(await rows("api_compare_privates_stats", "missing")).toEqual([api]);
    const tests = { skipped: 1, files_mapped: 2, files_total: 5, misplaced: 6, assertion_count_mismatch: 7, assertion_kind_mismatch: 8 };
    expect(await rows("test_compare_stats", Object.keys(tests).join(", "))).toEqual([{ ...key, matched: 3, total: 4, percent: 75, ...tests }]);
    const calls = { ...key, package: "all", matched: 5, total: 6, percent: 83.3, mismatched: 1 };
    expect(await rows("api_calls_stats", "mismatched")).toEqual([calls]);
    expect(await select("SELECT id FROM api_call_args_stats")).toEqual([]);
    const { packages, excluded, gates } = statsFile(sha(1)).coverage;
    const [coverage] = await select("SELECT packages, excluded, gates FROM run_coverage WHERE scope = 'full'");
    expect(Object.values(coverage).map((json) => JSON.parse(json as string))).toEqual([packages, excluded, gates]);
    // Neither path selects it again, though its log holds no compare step.
    expect(await syncParityOutputs(TRAILS, "latest")).toEqual({ summaries: 0, stats: 0 });
    expect(await syncCompareStats(TRAILS, "latest")).toBe(0);
    expect(await syncCompareStats(TRAILS, "reparse")).toBe(0);
    expect(downloads()).toEqual(["1"]);
  }, 60_000);

  it("leaves a commit older than the file to its log, and does not download it again", async () => {
    await commit(1, { at: OLD });
    await commit(2, { at: OLD });
    await jobLog(1, "##[group]Run pnpm exec tsx packages/parity/lib/api-compare/compare.ts\n  arel  —  335/442 methods (75.8%)  |  files: 50/80");
    artifact(1, { [SUMMARY_PATH]: summary() });
    expect(await syncCompareStats(TRAILS, "latest")).toBe(1);
    expect(await syncParityOutputs(TRAILS, "latest")).toEqual({ summaries: 1, stats: 0 });
    expect(await syncParityOutputs(TRAILS, "latest")).toEqual({ summaries: 0, stats: 0 });
    expect(downloads()).toEqual(["2", "1"]);
    const fromLog = { matched: 335, scope: "full", coverage_hash: null };
    expect(await select("SELECT matched, scope, coverage_hash FROM api_compare_stats")).toEqual([fromLog]);
    expect(reports()).toEqual([]);
  }, 60_000);

  it("reads the file of a newer commit whose summary is already stored, over its log's rows", async () => {
    await commit(1);
    await execute(`INSERT INTO package_meta (merge_commit_sha, pr_number, package) VALUES ('${sha(1)}', 1, 'arel')`);
    await execute(`INSERT INTO api_compare_stats (merge_commit_sha, pr_number, package, matched) VALUES
      ('${sha(1)}', 1, 'arel', 1), ('${sha(1)}', 1, 'gone', 1)`);
    artifact(1, { [PARITY_STATS_PATH]: JSON.stringify(statsFile(sha(1))) });
    expect(await syncParityOutputs(TRAILS, "latest")).toEqual({ summaries: 0, stats: 1 });
    expect(await select("SELECT package, matched FROM api_compare_stats")).toEqual([{ package: "arel", matched: 9 }]);
  }, 60_000);

  it("reports and retries a newer commit whose artifact or file is missing, and never reads its log", async () => {
    await commit(1);
    await commit(2);
    await jobLog(1, "  arel  —  335/442 methods (75.8%)  |  files: 50/80");
    artifact(2, { [SUMMARY_PATH]: summary() });
    expect(await syncParityOutputs(TRAILS, "latest")).toEqual({ summaries: 1, stats: 0 });
    const problems = [
      "2: the full job succeeded, but there is no parity-stats.v1.json in its artifact",
      "1: the full job succeeded, but there is no parity-outputs artifact",
    ];
    expect(reports()).toEqual(problems);
    const unmailed = async () => (await unmailedUnreadStats()).map((c) => `${c.prNumber}: ${c.problem}`);
    expect(await unmailed()).toEqual(problems);
    await markUnreadStatsMailed(await unmailedUnreadStats());
    expect(await syncCompareStats(TRAILS, "latest")).toBe(0);
    expect(await select("SELECT id FROM api_compare_stats")).toEqual([]);
    expect(await select("SELECT id FROM sync_log")).toEqual([]);
    artifact(1, { [PARITY_STATS_PATH]: JSON.stringify(statsFile(sha(1))), [SUMMARY_PATH]: summary() });
    expect(await syncParityOutputs(TRAILS, "latest")).toEqual({ summaries: 1, stats: 1 });
    expect(reports()).toEqual(problems.slice(0, 1));
    expect(await unmailed()).toEqual([]);
    artifact(2, { [PARITY_STATS_PATH]: "{" });
    await syncParityOutputs(TRAILS, "latest");
    expect(await unmailed()).toEqual(["2: parity-stats.v1.json: the file is not JSON"]);
    expect(await select("SELECT pr_number, scope FROM run_coverage ORDER BY 1")).toEqual([{ pr_number: 1, scope: "full" }, { pr_number: 2, scope: "unread" }]);
  }, 60_000);

  it("reports a file that is not v1, and stores nothing of it", async () => {
    await commit(2);
    await commit(3);
    artifact(2, { [PARITY_STATS_PATH]: JSON.stringify({ ...statsFile(sha(2)), version: 2 }), [SUMMARY_PATH]: summary() });
    artifact(3, { [PARITY_STATS_PATH]: "{", [SUMMARY_PATH]: summary() });
    expect(await syncParityOutputs(TRAILS, "latest")).toEqual({ summaries: 2, stats: 0 });
    expect(reports()).toEqual(["3: parity-stats.v1.json: the file is not JSON", "2: parity-stats.v1.json: unknown version 2"]);
    expect(await select("SELECT id FROM api_compare_stats")).toEqual([]);
    // One never tried goes first, then the one tried longest ago.
    await commit(1);
    await syncParityOutputs(TRAILS, "latest");
    expect(downloads()).toEqual(["3", "2", "1", "3", "2"]);
  }, 60_000);

  it("still retries the summary of a commit whose stats are settled", async () => {
    await commit(1, { run: "failure", job: "failure" });
    artifact(1, { [SUMMARY_PATH]: "{" });
    expect(await syncParityOutputs(TRAILS, "latest")).toEqual({ summaries: 0, stats: 0 });
    artifact(1, { [SUMMARY_PATH]: summary() });
    expect(await syncParityOutputs(TRAILS, "latest")).toEqual({ summaries: 1, stats: 0 });
  }, 60_000);
  it.each(["failure", "cancelled"])("stores the file of a full job that ended in %s as a full run", async (job) => {
    await commit(1, { run: job, job });
    artifact(1, { [PARITY_STATS_PATH]: JSON.stringify(statsFile(sha(1))) });
    expect(await syncParityOutputs(TRAILS, "latest")).toEqual({ summaries: 0, stats: 1 });
    expect(await select("SELECT matched, scope FROM api_compare_stats")).toEqual([{ matched: 9, scope: "full" }]);
  }, 60_000);

  it.each(["scoped", "changed"])("writes a %s file's covered packages under its own scope, and no total", async (scope) => {
    await commit(1);
    await execute(`INSERT INTO api_compare_stats (merge_commit_sha, pr_number, package, matched) VALUES ('${sha(1)}', 1, 'arel', 1)`);
    artifact(1, { [PARITY_STATS_PATH]: JSON.stringify(statsFile(sha(1), scope)) });
    expect(await syncParityOutputs(TRAILS, "latest")).toEqual({ summaries: 0, stats: 1 });
    expect(await select("SELECT package, matched, scope FROM api_compare_stats ORDER BY matched")).toEqual([
      { package: "arel", matched: 1, scope: "full" },
      { package: "arel", matched: 9, scope },
    ]);
    expect(await select("SELECT id FROM api_calls_stats")).toEqual([]);
    expect(await select("SELECT scope FROM run_coverage")).toEqual([{ scope }]);
  }, 60_000);

  it("records why a commit's full job did not run, and asks for its artifact once", async () => {
    await commit(1, { job: "skipped", at: OLD });
    await commit(2, { run: "cancelled", job: null });
    await commit(3, { run: "cancelled", job: "cancelled" });
    await commit(4, { run: "failure", job: "failure" });
    await commit(5, { job: null });
    await commit(6, { run: "cancelled", job: null });
    const checked = (id: number) =>
      execute(`INSERT INTO checked_merge_commits (pr_number, merge_commit_sha, checked_at) VALUES (${id}, '${sha(id)}', '${OLD}')`);
    await checked(2);
    expect(await syncParityOutputs(TRAILS, "latest")).toEqual({ summaries: 0, stats: 0 });
    expect(await select("SELECT pr_number FROM run_coverage WHERE pr_number > 4")).toEqual([]);
    for (const id of [5, 6]) await checked(id);
    for (let i = 0; i < 2; i++) expect(await syncParityOutputs(TRAILS, "latest")).toEqual({ summaries: 0, stats: 0 });
    expect(downloads()).toEqual(["4", "3", "2", "1", "6", "5"]);
    expect(await select("SELECT pr_number, scope, reason FROM run_coverage ORDER BY pr_number")).toEqual([
      { pr_number: 1, scope: "not-run", reason: "job skipped" },
      { pr_number: 2, scope: "not-run", reason: "run cancelled" },
      { pr_number: 3, scope: "not-run", reason: "job cancelled, with no parity-outputs artifact" },
      { pr_number: 4, scope: "not-run", reason: "job failure, with no parity-outputs artifact" },
      { pr_number: 5, scope: "not-run", reason: `the run has no "${JOB}" job` },
      { pr_number: 6, scope: "not-run", reason: "run cancelled" },
    ]);
    expect(reports()).toEqual([]);
  }, 60_000);
});

describe("parseParityStats", () => {
  const file = () => statsFile(sha(1)) as any;
  it.each([
    ["sha is", (f: any) => (f.sha = sha(2))],
    ["unknown scope", (f: any) => (f.coverage.scope = "partial")],
    ["coverage.packages is not", (f: any) => (f.coverage.packages = ["arel", "arel"])],
    ["unknown reason", (f: any) => (f.coverage.excluded[0].reason = "other")],
    ["coverage.gates has no parity:test", (f: any) => delete f.coverage.gates["parity:test"]],
    ["enrollmentHash is not", (f: any) => (f.coverage.gates["parity:api"].enrollmentHash = "abc")],
    ["gates has an unknown gate parity:new", (f: any) => (f.gates["parity:new"] = {})],
    ["parity:api arel.missing is not an integer", (f: any) => delete f.gates["parity:api"].packages.arel.missing],
    ["parity:api:calls.total is not an object", (f: any) => delete f.gates["parity:api:calls"].total],
  ])("refuses a file whose %s", (message, change) => {
    const changed = file();
    change(changed);
    expect(() => parseParityStats(JSON.stringify(changed), sha(1))).toThrow(message);
  });

  it("answers a v1 file, with or without the ledger", () => {
    expect(parseParityStats(JSON.stringify(file()), sha(1))).toEqual(file());
    const ledger = file();
    const row: Record<string, unknown> = { source: "rails", package: "all", kind: "none", rows: 0 };
    ledger.gates["parity:api:pins:ledger"] = { rows: [row] };
    ledger.coverage.gates["parity:api:pins:ledger"] = { packages: [], enrollment: "sources", enrollmentHash: HASH };
    expect(parseParityStats(JSON.stringify(ledger), sha(1))).toEqual(ledger);
    for (const key of Object.keys(row)) {
      ledger.gates["parity:api:pins:ledger"].rows = [{ ...row, [key]: null }];
      expect(() => parseParityStats(JSON.stringify(ledger), sha(1))).toThrow(`rows[].${key} is not`);
    }
  });
});

describe("printLatest", () => {
  it("compares runs of equal coverage only, and reports another hash as a change of coverage", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const run = (pr: number, matched: number, hash: string | null, scope = "full") =>
      execute(`INSERT INTO api_compare_stats (merge_commit_sha, pr_number, package, matched, total, percent, scope, coverage_hash)
        VALUES ('${sha(pr)}', ${pr}, 'arel', ${matched}, 10, 50, '${scope}', ${hash === null ? "NULL" : `'${hash}'`})`);
    const printed = async () => {
      log.mockClear();
      await printLatest(TRAILS, "parity:api", "api_compare_stats", "missing");
      return log.mock.calls.map(([line]) => String(line).trim());
    };
    await run(1, 4, null);
    await run(2, 5, "a");
    await run(2, 1, "a", "scoped");
    const unknown = "not compared with PR #1: its coverage or this run's is not known";
    expect(await printed()).toEqual(["Latest parity:api of blazetrailsdev/trails:", unknown, "arel: 5/10 (50%)"]);
    await run(3, 7, "a");
    expect(await printed()).toEqual(["Latest parity:api of blazetrailsdev/trails:", "arel: 7/10 (50%) [+2 since PR #2]"]);
    await run(4, 9, "b");
    expect(await printed()).toEqual(["Latest parity:api of blazetrailsdev/trails:", "coverage changed since PR #3: not compared", "arel: 9/10 (50%)"]);
  }, 60_000);
});
