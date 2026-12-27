import { env, getFs, getOs, getPath } from "@blazetrails/ruby-compat";
import { Base, MigrationContext } from "@blazetrails/activerecord";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StatsSyncRecord } from "../../app/models/stats-sync/stats-sync-record.ts";
import { STATS_SYNC_MIGRATIONS_PATH, statsSyncDatabaseConfig } from "../../config/database.ts";
import { isSettledMerge, SETTLE_MS } from "../../lib/stats-sync/settled-merge.ts";
import { LATEST_BATCH, syncCheckAnnotations, syncWorkflowRuns } from "../../lib/stats-sync/sync.ts";
import { TestCase } from "@blazetrails/activesupport/test-case";
import { withoutFixtures, withoutTransactionalTests } from "../support/transactional-tests.ts";

const TRAILS = "blazetrailsdev/trails";

// Rails' `self.use_transactional_tests = false`: this file opens, migrates and
// deletes its own stats-sync database, as test/lib/stats-sync.test.ts does.
withoutTransactionalTests(TestCase);
withoutFixtures(TestCase);

// Answers with the file named after the API path's last id or sha, exits 1 when
// that file says FAIL, and otherwise answers the empty result. Logs each call.
const FAKE_GH = `#!/bin/sh
dir=$(dirname "$0")
echo "$2" >> "$dir/calls"
case "$2" in
  */annotations) key=$(echo "$2" | sed 's|.*/check-runs/||; s|/.*||'); empty='[]' ;;
  *head_sha=*) key=$(echo "$2" | sed 's|.*head_sha=||; s|&.*||'); empty='{"workflow_runs":[]}' ;;
  *) key=$(echo "$2" | sed 's|.*/runs/||; s|/.*||'); empty='{"jobs":[]}' ;;
esac
[ -f "$dir/answer-$key" ] || { echo "$empty"; exit 0; }
if [ "$(cat "$dir/answer-$key")" = FAIL ]; then echo "gh: Validation Failed (HTTP 422)" >&2; exit 1; fi
cat "$dir/answer-$key"
`;

const writable = env as Record<string, string | undefined>;
const OLD = "2026-10-02T00:00:00Z";
let dir: string;
let path: string | undefined;

const answer = (key: string | number, body: unknown) =>
  getFs().writeFileSync(
    getPath().join(dir, `answer-${key}`),
    typeof body === "string" ? body : JSON.stringify(body),
  );
const execute = async (sql: string) => (await StatsSyncRecord.leaseConnection()).execute(sql);
const values = async (sql: string) =>
  (await (await StatsSyncRecord.leaseConnection()).selectAll(sql)).toArray().map((r) => Object.values(r)[0]);
/** The API paths a sync asked for, in order. */
async function callsOf(sync: () => Promise<unknown>): Promise<string[]> {
  const log = getPath().join(dir, "calls");
  getFs().writeFileSync(log, "");
  await sync();
  return getFs().readFileSync(log, "utf-8").split("\n").filter(Boolean);
}

const run = (id: number, sha: string, status = "completed", updatedAt = OLD) => ({
  id,
  head_sha: sha,
  event: "push",
  status,
  conclusion: status === "completed" ? "cancelled" : null,
  created_at: OLD,
  updated_at: updatedAt,
  run_started_at: OLD,
  name: "CI",
  run_attempt: 1,
});

beforeEach(async () => {
  dir = getFs().mkdtempSync!(getPath().join(getOs().tmpdir!(), "stats-sync-empty-"));
  getFs().writeFileSync(getPath().join(dir, "gh"), FAKE_GH);
  getFs().chmodSync!(getPath().join(dir, "gh"), 0o755);
  path = writable["PATH"];
  writable["PATH"] = `${dir}:${path}`;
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
  await StatsSyncRecord.removeConnection();
  writable["PATH"] = path;
  delete writable["STATS_SYNC_DB"];
  getFs().rmSync(dir, { recursive: true, force: true });
});

describe("syncCheckAnnotations", () => {
  const asked = (sync: () => Promise<unknown>) =>
    callsOf(sync).then((calls) =>
      calls.flatMap((c) => /check-runs\/(\d+)\//.exec(c)?.[1] ?? []).map(Number),
    );

  it("drops a job with no annotations from the queue, and keeps one whose fetch failed", async () => {
    await execute("INSERT INTO workflow_runs (id, head_sha, pr_number) VALUES (1, 'abc', 7)");
    await execute(`INSERT INTO workflow_jobs (id, run_id, conclusion) VALUES
      (10, 1, 'success'), (11, 1, 'failure'), (12, 1, 'success'), (13, 1, 'success'),
      (14, 1, 'skipped'), (15, 1, NULL)`);
    await execute("INSERT INTO check_annotations (run_id, job_id, message) VALUES (1, 13, 'before')");
    answer(11, "FAIL");
    answer(12, [{ path: "a.ts", start_line: 1, end_line: 1, annotation_level: "warning", message: "m" }]);

    expect(await asked(() => syncCheckAnnotations(TRAILS, "latest"))).toEqual([10, 11, 12]);
    expect(await values("SELECT job_id FROM empty_job_annotations")).toEqual([10]);
    expect(await values("SELECT message FROM check_annotations ORDER BY job_id")).toEqual(["m", "before"]);

    expect(await asked(() => syncCheckAnnotations(TRAILS, "latest"))).toEqual([11]);
    expect(await asked(() => syncCheckAnnotations(TRAILS, "refresh"))).toEqual([11]);
    expect(await asked(() => syncCheckAnnotations(TRAILS, "backfill"))).toEqual([11]);
  }, 60_000);

  it("reaches an older job on the run after a full batch of empty ones", async () => {
    await execute("INSERT INTO workflow_runs (id, head_sha, pr_number) VALUES (1, 'old', 1), (2, 'new', 2)");
    const jobs = Array.from({ length: LATEST_BATCH }, (_, i) => `(${100 + i}, 2, 'success')`);
    await execute(`INSERT INTO workflow_jobs (id, run_id, conclusion) VALUES (1, 1, 'success'), ${jobs.join(", ")}`);

    expect(await asked(() => syncCheckAnnotations(TRAILS, "latest"))).not.toContain(1);
    expect(await asked(() => syncCheckAnnotations(TRAILS, "latest"))).toEqual([1]);
  }, 120_000);
});

describe("syncWorkflowRuns", () => {
  it("asks again about a run stored before it finished, and stores its conclusion once its jobs are listed", async () => {
    await merge(9, "abc");
    await execute("INSERT INTO workflow_runs (id, head_sha, pr_number, status) VALUES (1, 'abc', 9, 'in_progress')");
    await execute("INSERT INTO workflow_jobs (id, run_id) VALUES (10, 1)");
    answer("abc", { workflow_runs: [run(1, "abc")] });
    answer(1, "FAIL");
    expect(await asked(() => syncWorkflowRuns(TRAILS, "latest"))).toEqual(["abc"]);
    expect(await values("SELECT conclusion FROM workflow_runs")).toEqual([null]);
    answer(1, { jobs: [] });
    expect(await asked(() => syncWorkflowRuns(TRAILS, "latest"))).toEqual(["abc"]);
    expect(await values("SELECT conclusion FROM workflow_runs")).toEqual(["cancelled"]);
    expect(await asked(() => syncWorkflowRuns(TRAILS, "latest"))).toEqual([]);
  }, 60_000);

  const asked = (sync: () => Promise<unknown>) =>
    callsOf(sync).then((calls) => calls.flatMap((c) => /head_sha=(\w+)/.exec(c)?.[1] ?? []));
  const merge = (number: number, sha: string, mergedAt = OLD) =>
    execute(`INSERT INTO pull_requests (number, merge_commit_sha, merged_at) VALUES (${number}, '${sha}', '${mergedAt}')`);

  it("drops only commits whose empty answer is final", async () => {
    const now = new Date().toISOString();
    await merge(9, "noruns");
    await merge(8, "nojobs");
    await merge(7, "runsfail");
    await merge(6, "jobsfail");
    await merge(5, "queued");
    await merge(4, "recent", now);
    await merge(3, "justdone");
    answer("nojobs", { workflow_runs: [run(80, "nojobs")] });
    answer("runsfail", "FAIL");
    answer("jobsfail", { workflow_runs: [run(60, "jobsfail")] });
    answer(60, "FAIL");
    answer("queued", { workflow_runs: [run(50, "queued", "queued")] });
    answer("justdone", { workflow_runs: [run(30, "justdone", "completed", now)] });

    const all = ["noruns", "nojobs", "runsfail", "jobsfail", "queued", "recent", "justdone"];
    expect(await asked(() => syncWorkflowRuns(TRAILS, "latest"))).toEqual(all);
    expect(
      await values("SELECT merge_commit_sha FROM checked_merge_commits ORDER BY pr_number DESC"),
    ).toEqual(["noruns", "nojobs"]);
    expect(await asked(() => syncWorkflowRuns(TRAILS, "latest"))).toEqual(all.slice(2));
    expect(await asked(() => syncWorkflowRuns(TRAILS, "refresh"))).toEqual(all.slice(2));
    expect(await asked(() => syncWorkflowRuns(TRAILS, "backfill"))).toEqual(all.slice(2));
  }, 120_000);

  it("reaches an older commit on the run after a full batch of empty ones", async () => {
    await merge(1, "old");
    for (let i = 0; i < LATEST_BATCH; i++) await merge(100 + i, `new${i}`);
    answer("old", { workflow_runs: [run(5, "old")] });
    answer(5, { jobs: [{ id: 55, name: "Lint", status: "completed", conclusion: "success" }] });

    expect(await asked(() => syncWorkflowRuns(TRAILS, "latest"))).not.toContain("old");
    expect(await asked(() => syncWorkflowRuns(TRAILS, "latest"))).toEqual(["old"]);
    expect(await values("SELECT id FROM workflow_jobs")).toEqual([55]);
  }, 120_000);
});

describe("with another repository's rows", () => {
  const OTHER = "blazetrailsdev/other";

  it("asks for a commit whose number only the other repository has settled", async () => {
    await execute(`INSERT INTO pull_requests (number, repository, merge_commit_sha, merged_at) VALUES
      (12, 'blazetrailsdev/trails', 'ours', '${OLD}'), (12, '${OTHER}', 'theirs', '${OLD}'), (13, '${OTHER}', 'theirs13', '${OLD}')`);
    await execute(`INSERT INTO checked_merge_commits (pr_number, repository) VALUES (12, '${OTHER}')`);

    const calls = await callsOf(() => syncWorkflowRuns(TRAILS, "latest"));
    expect(calls.flatMap((c) => /head_sha=(\w+)/.exec(c)?.[1] ?? [])).toEqual(["ours"]);
    expect(await values("SELECT repository FROM checked_merge_commits ORDER BY repository")).toEqual([
      OTHER,
      "blazetrailsdev/trails",
    ]);
  }, 120_000);

  it("asks for no annotations of the other repository's jobs", async () => {
    await execute(`INSERT INTO workflow_runs (id, head_sha, pr_number, repository) VALUES
      (1, 'ours', 12, 'blazetrailsdev/trails'), (2, 'theirs', 12, '${OTHER}')`);
    await execute(`INSERT INTO workflow_jobs (id, run_id, name, conclusion) VALUES (10, 1, 'Lint', 'success'), (20, 2, 'Lint', 'success')`);

    const calls = await callsOf(() => syncCheckAnnotations(TRAILS, "latest"));
    expect(calls.flatMap((c) => /check-runs\/(\d+)/.exec(c)?.[1] ?? [])).toEqual(["10"]);
  }, 120_000);
});

describe("isSettledMerge", () => {
  const now = Date.parse("2026-12-14T12:00:00Z");
  const ago = (ms: number) => new Date(now - ms).toISOString();

  it("waits SETTLE_MS after the merge and after each run finished", () => {
    expect(isSettledMerge(ago(SETTLE_MS), [], now)).toBe(true);
    expect(isSettledMerge(ago(SETTLE_MS - 1), [], now)).toBe(false);
    const done = { status: "completed", updated_at: ago(SETTLE_MS) };
    expect(isSettledMerge(OLD, [done], now)).toBe(true);
    expect(isSettledMerge(OLD, [done, { status: "completed", updated_at: ago(1) }], now)).toBe(false);
    expect(isSettledMerge(OLD, [done, { status: "in_progress", updated_at: OLD }], now)).toBe(false);
  });

  it("never settles on a missing or unreadable date", () => {
    expect(isSettledMerge(null, [], now)).toBe(false);
    expect(isSettledMerge("soon", [], now)).toBe(false);
  });
});
