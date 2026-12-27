import { env, getFs, getOs, getPath } from "@blazetrails/ruby-compat";
import { Base, MigrationContext } from "@blazetrails/activerecord";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PullRequest } from "../../app/models/stats-sync/pull-request.ts";
import { StatsSyncRecord } from "../../app/models/stats-sync/stats-sync-record.ts";
import { STATS_SYNC_MIGRATIONS_PATH, statsSyncDatabaseConfig } from "../../config/database.ts";
import { layoutOf } from "../../lib/stats-sync/repository-layout.ts";
import {
  inTurn, LATEST_BATCH, RateLimitExhaustedError, StatsSyncError, SyncDeadlineExceededError, syncLatest, syncParityOutputs, syncWorkflowRuns,
} from "../../lib/stats-sync/sync.ts";
import { TestCase } from "@blazetrails/activesupport/test-case";
import { withoutFixtures, withoutTransactionalTests } from "../support/transactional-tests.ts";

// Migrates its own stats-sync database, as test/lib/stats-sync.test.ts does.
withoutTransactionalTests(TestCase);
withoutFixtures(TestCase);

const TRAILS = "blazetrailsdev/trails";
const OTHER = "blazetrailsdev/other";
const writable = env as Record<string, string | undefined>;
const join = (...parts: string[]) => getPath().join(...parts);
let dir: string;
let path: string | undefined;

const write = (name: string, text: string) => {
  getFs().mkdirSync(getPath().dirname(join(dir, name)), { recursive: true });
  getFs().writeFileSync(join(dir, name), text);
};
const read = (name: string) => (getFs().existsSync(join(dir, name)) ? (getFs().readFileSync(join(dir, name), "utf-8") as string) : "");
const select = async (sql: string) => (await (await StatsSyncRecord.leaseConnection()).selectAll(sql)).toArray();
const execute = async (sql: string) => (await StatsSyncRecord.leaseConnection()).execute(sql);

// Answers from the directory named after the call's repository: `<owner>/<repo>/<key>`,
// or exits 1 with what `fail` there says, or sleeps when it holds `hang`.
const FAKE_GH = `#!/bin/sh
dir=$(dirname "$0")
all="$*"
case "$all" in
  *"--repo "*) repo=$(echo "$all" | sed 's|.*--repo \\([^ ]*\\).*|\\1|') ;;
  *"owner:"*) repo=$(echo "$all" | sed 's|.*owner:"\\([^"]*\\)", name:"\\([^"]*\\)".*|\\1/\\2|') ;;
  *) repo=$(echo "$all" | sed 's|.*repos/\\([^/]*/[^/]*\\)/.*|\\1|') ;;
esac
echo "$repo $all" >> "$dir/calls"
here="$dir/$repo"
[ -f "$here/hang" ] && exec sleep 60
[ -f "$here/fail" ] && { cat "$here/fail" >&2; exit 1; }
case "$all" in
  "pr list"*"> 0)"*) key=prs ;;
  "api graphql"*) echo '{"data":{"repository":{"pullRequest":{"closingIssuesReferences":{"nodes":[{"number":3,"title":"i","state":"OPEN"}],"pageInfo":{"hasNextPage":false,"endCursor":null}}}}}}'; exit ;;
  *requested_reviewers*) echo '{"users":[{"login":"r"}],"teams":[]}'; exit ;;
  *"/files "*) key=files ;;
  *"/commits "*) key=commits ;;
  *head_sha=*) key=runs ;;
  *"/jobs?"*) key=jobs ;;
  *"/logs") key=log ;;
  "run download"*) for last; do :; done; cp -r "$here/artifact/." "$last"; exit ;;
  *) key=none ;;
esac
if [ -f "$here/$key" ]; then cat "$here/$key"; else echo '[]'; fi
`;

/** A repository whose PR #7 merged as `sha`, its one run comparing a package named arel. */
function serve(repository: string, sha: string, id: number, matched: number): void {
  const at = "2026-12-27T00:00:00Z";
  const { statsPath, summaryPaths, statsSince } = layoutOf(repository);
  const put = (name: string, body: unknown) => write(`${repository}/${name}`, typeof body === "string" ? body : JSON.stringify(body));
  put("prs", [{
    number: 7, title: sha, author: { login: "dean" }, createdAt: at, mergedAt: at, closedAt: at, mergeCommit: { oid: sha },
    additions: 1, deletions: 2, changedFiles: 1, labels: [], headRefName: "b", baseRefName: "main", body: "", reviewDecision: null, isDraft: false,
  }]);
  put("files", [{ filename: "a.ts", status: "added", additions: matched, deletions: 0, changes: matched }]);
  put("commits", [{ sha, commit: { message: sha, author: { name: "dean", date: at } } }]);
  put("runs", { workflow_runs: [{
    id, head_sha: sha, event: "push", status: "completed", conclusion: "success", created_at: at, updated_at: at, run_started_at: at, name: "CI", run_attempt: 1,
  }] });
  put("jobs", { jobs: [{ id: id + 1, name: "Rails API/Test Comparison", status: "completed", conclusion: "success", started_at: at, completed_at: at }] });
  put("log", `##[group]compare\n  arel  —  ${matched}/10 methods (${matched * 10}%)  |  files: 1/1\n` +
    `  arel  —  ${matched}/10 tests (${matched * 10}%)  |  1/1 files  |  0 misplaced\n`);
  const text = getFs().readFileSync("test/fixtures/stats-sync/package-summary.json", "utf-8") as string;
  const summary = JSON.parse(text) as { packages: { name: string; description: string }[] };
  for (const pkg of summary.packages) pkg.description = `${pkg.name} of ${sha}`;
  put(`artifact/${summaryPaths[0]}`, summary);
  if (statsSince === null) return;
  const gate = { packages: ["arel"], enrollment: "compareApi", enrollmentHash: "a".repeat(64) };
  const figures = { matched, total: 10, percent: matched * 10, misplaced: 0, missing: 10 - matched };
  const tests = { ...figures, skipped: 0, filesMapped: 1, filesTotal: 1, assertionCountMismatch: 0, assertionKindMismatch: 0 };
  const gates = ["parity:api", "parity:api:privates", "parity:test", "parity:api:calls", "parity:api:calls:args"];
  put(`artifact/${statsPath}`, {
    version: 1, sha,
    coverage: { scope: "full", packages: ["arel"], excluded: [], gates: Object.fromEntries(gates.map((g) => [g, gate])) },
    gates: {
      "parity:api": { packages: { arel: figures } }, "parity:api:privates": { packages: { arel: figures } },
      "parity:test": { packages: { arel: tests } }, "parity:api:calls": { total: null }, "parity:api:calls:args": { total: null },
    },
  });
}

/** Every row of `repository`, by table, over each table that carries one. */
async function rowsOf(repository: string): Promise<Record<string, unknown[]>> {
  const tables = (await select(`SELECT m.name FROM sqlite_master m, pragma_table_info(m.name) c
    WHERE m.type = 'table' AND c.name = 'repository' ORDER BY m.name`)).map((r) => String(r.name));
  const rows: Record<string, unknown[]> = {};
  for (const table of tables) rows[table] = await select(`SELECT * FROM ${table} WHERE repository = '${repository}' ORDER BY rowid`);
  return rows;
}

beforeEach(async () => {
  dir = getFs().mkdtempSync!(join(getOs().tmpdir!(), "stats-sync-repositories-"));
  write("gh", FAKE_GH);
  getFs().chmodSync!(join(dir, "gh"), 0o755);
  path = writable["PATH"];
  writable["PATH"] = `${dir}:${path}`;
  writable["STATS_SYNC_DB"] = join(dir, "stats.db");
  writable["STATS_SYNC_LOG"] = join(dir, "sync.log");
  for (const repository of [TRAILS, OTHER]) getFs().mkdirSync(join(dir, repository), { recursive: true });
  await StatsSyncRecord.establishConnection(statsSyncDatabaseConfig());
  await Base.establishConnection(statsSyncDatabaseConfig());
  await new MigrationContext([getPath().resolve(STATS_SYNC_MIGRATIONS_PATH)]).migrate().finally(() => Base.establishConnection());
});

afterEach(async () => {
  vi.restoreAllMocks();
  await StatsSyncRecord.removeConnection();
  writable["PATH"] = path;
  delete writable["STATS_SYNC_DB"];
  delete writable["STATS_SYNC_LOG"];
  getFs().rmSync(dir, { recursive: true, force: true });
});

describe("syncLatest over two repositories", () => {
  it("syncs two that share a PR number and package names, neither changing the other's rows", async () => {
    serve(TRAILS, "a".repeat(40), 100, 9);
    serve(OTHER, "b".repeat(40), 200, 4);

    await syncLatest({ repositories: [TRAILS] });
    const ours = await rowsOf(TRAILS);
    expect(Object.values(await rowsOf(OTHER)).flat()).toEqual([]);

    await syncLatest({ repositories: [OTHER] });
    expect(await rowsOf(TRAILS)).toEqual(ours);
    const theirs = await rowsOf(OTHER);

    // Everything one repository stored, the other stored too, and as its own.
    const filled = (rows: Record<string, unknown[]>) => Object.keys(rows).filter((table) => rows[table]!.length > 0);
    expect(filled(ours)).toEqual(expect.arrayContaining([
      "api_compare_stats", "claude_md_sections", "empty_job_annotations", "package_file_stats", "package_mark_stats", "package_meta",
      "package_skip_tests", "package_tag_sites", "package_tag_stats", "pr_commits", "pr_files", "pr_linked_issues",
      "pr_requested_reviewers", "pull_requests", "raw_job_logs", "run_coverage", "test_compare_stats", "workflow_runs",
    ]));
    // `run_coverage` and the privates come with parity-stats.v1.json, which OTHER does not upload.
    expect(filled(theirs)).toEqual(filled(ours).filter((t) => t !== "run_coverage" && t !== "api_compare_privates_stats"));
    for (const table of ["api_compare_stats", "test_compare_stats"])
      expect(await select(`SELECT repository, pr_number, package, matched FROM ${table} ORDER BY repository`)).toEqual([
        { repository: OTHER, pr_number: 7, package: "arel", matched: 4 },
        { repository: TRAILS, pr_number: 7, package: "arel", matched: 9 },
      ]);

    await syncLatest({ repositories: [TRAILS, OTHER] });
    expect(await rowsOf(TRAILS)).toEqual(ours);
    expect(await rowsOf(OTHER)).toEqual(theirs);
  }, 120_000);

  it("goes on after one repository's error, then names it", async () => {
    const [first, second] = inTurn([TRAILS, OTHER]) as [string, string];
    write(`${first}/fail`, "gh: Not Found (HTTP 404)");
    serve(second, "c".repeat(40), 300, 5);

    const error = (await syncLatest({ repositories: [TRAILS, OTHER] }).catch((e: unknown) => e)) as StatsSyncError;
    expect(error).toBeInstanceOf(StatsSyncError);
    expect(error.failures.map((f) => [f.repository, f.stage])).toEqual([[first, `Syncing PR data (${first})`]]);
    expect(error.message).toContain("HTTP 404");
    expect((await select("SELECT repository, number FROM pull_requests"))).toEqual([{ repository: second, number: 7 }]);
    expect(await select(`SELECT repository FROM package_meta GROUP BY repository`)).toEqual([{ repository: second }]);
    expect(read("sync.log")).toMatch(new RegExp(`\\[sync-stats\\] ${first} stopped at stage "[^"]+": .*; going on with ${second}\\n`));
  }, 120_000);

  it("stops a repository at its share of the deadline, and gives the next one the rest", async () => {
    const [first, second] = inTurn([TRAILS, OTHER]) as [string, string];
    write(`${first}/hang`, "");
    const started = Date.now();
    const error = (await syncLatest({ repositories: [TRAILS, OTHER], deadlineMinutes: 20 / 60 }).catch((e: unknown) => e)) as StatsSyncError;
    expect(error.failures.map((f) => f.repository)).toEqual([first]);
    expect(error.failures[0]!.error).toBeInstanceOf(SyncDeadlineExceededError);
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(read("calls")).toContain(`${second} pr list`);
  }, 60_000);

  it("ends the whole run once the API budget is spent, and says who was not synced", async () => {
    const [first, second] = inTurn([TRAILS, OTHER]) as [string, string];
    vi.spyOn(PullRequest, "findBySql").mockRejectedValueOnce(new RateLimitExhaustedError(5));
    await syncLatest({ repositories: [TRAILS, OTHER] });
    expect(read("calls")).toBe("");
    expect(read("sync.log")).toContain(`${first} stopped at stage`);
    expect(read("sync.log")).toContain(`not synced this run: ${second}\n`);
  }, 60_000);

  it("ends the whole run when GitHub refuses a call for its rate, and fails it", async () => {
    const [first, second] = inTurn([TRAILS, OTHER]) as [string, string];
    vi.spyOn(PullRequest, "findBySql").mockRejectedValueOnce(new Error("gh: You have exceeded a secondary rate limit"));
    const error = (await syncLatest({ repositories: [TRAILS, OTHER] }).catch((e: unknown) => e)) as StatsSyncError;
    expect(error.failures.map((f) => f.repository)).toEqual([first]);
    expect(read("calls")).toBe("");
    expect(read("sync.log")).toContain(`not synced this run: ${second}\n`);
  }, 60_000);

  it("gives each repository its own batch, whatever the other has waiting", async () => {
    const waiting = Array.from({ length: LATEST_BATCH + 1 }, (_, i) => `(${100 + i}, '${TRAILS}', 'ours${i}')`);
    await execute(`INSERT INTO pull_requests (number, repository, merge_commit_sha) VALUES ${waiting.join(", ")}, (1, '${OTHER}', 'theirs')`);
    await syncWorkflowRuns(OTHER, "latest");
    expect(read("calls").match(/head_sha=\w+/g)).toEqual(["head_sha=theirs"]);
  }, 60_000);
});

describe("layoutOf", () => {
  it("gives trails its own layout and any other repository the published one", () => {
    expect(layoutOf(TRAILS)).toMatchObject({ firstSummaryPr: 9743, statsSince: "2026-12-26T13:39:36Z" });
    expect(layoutOf(OTHER)).toMatchObject({ firstSummaryPr: 1, statsSince: null });
  });

  it("finds a summary uploaded without its parity/output prefix", async () => {
    const [full, stripped] = layoutOf(OTHER).summaryPaths as [string, string];
    serve(OTHER, "d".repeat(40), 400, 5);
    write(`${OTHER}/artifact/${stripped}`, read(`${OTHER}/artifact/${full}`));
    getFs().rmSync(join(dir, OTHER, "artifact", full));
    await execute(`INSERT INTO pull_requests (number, repository, merge_commit_sha) VALUES (7, '${OTHER}', '${"d".repeat(40)}')`);
    await syncWorkflowRuns(OTHER, "latest");
    expect((await syncParityOutputs(OTHER, "latest")).summaries).toBe(1);
  }, 60_000);
});

describe("inTurn", () => {
  it("starts with another repository each hour, and keeps them all", () => {
    const hour = 3_600_000;
    expect([0, 1, 2, 3].map((h) => inTurn(["a", "b", "c"], h * hour).join(""))).toEqual(["abc", "bca", "cab", "abc"]);
    expect(inTurn([TRAILS], 5 * hour)).toEqual([TRAILS]);
  });
});
