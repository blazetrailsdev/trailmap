import { env, getChildProcessAsync, getFs, getOsAsync, getPath } from "@blazetrails/ruby-compat";
import { StatsSyncRecord } from "../../app/models/stats-sync/stats-sync-record.ts";
import { PullRequest } from "../../app/models/stats-sync/pull-request.ts";
import { PrFile } from "../../app/models/stats-sync/pr-file.ts";
import { PrCommit } from "../../app/models/stats-sync/pr-commit.ts";
import { PrComment } from "../../app/models/stats-sync/pr-comment.ts";
import { PrReview } from "../../app/models/stats-sync/pr-review.ts";
import { PrRequestedReviewer } from "../../app/models/stats-sync/pr-requested-reviewer.ts";
import { PrLinkedIssue } from "../../app/models/stats-sync/pr-linked-issue.ts";
import { PrTimelineEvent } from "../../app/models/stats-sync/pr-timeline-event.ts";
import { PrReaction } from "../../app/models/stats-sync/pr-reaction.ts";
import { WorkflowRun } from "../../app/models/stats-sync/workflow-run.ts";
import { WorkflowJob } from "../../app/models/stats-sync/workflow-job.ts";
import { WorkflowStep } from "../../app/models/stats-sync/workflow-step.ts";
import { CheckAnnotation } from "../../app/models/stats-sync/check-annotation.ts";
import { RunCoverage } from "../../app/models/stats-sync/run-coverage.ts";
import { TestCompareStat } from "../../app/models/stats-sync/test-compare-stat.ts";
import { ApiCompareStat } from "../../app/models/stats-sync/api-compare-stat.ts";
import { ApiComparePrivatesStat } from "../../app/models/stats-sync/api-compare-privates-stat.ts";
import { ApiCallsStat } from "../../app/models/stats-sync/api-calls-stat.ts";
import { ApiCallArgsStat } from "../../app/models/stats-sync/api-call-args-stat.ts";
import { CompareLog } from "../../app/models/stats-sync/compare-log.ts";
import { RawJobLog } from "../../app/models/stats-sync/raw-job-log.ts";
import { ExpiredJobLog } from "../../app/models/stats-sync/expired-job-log.ts";
import { EmptyJobAnnotation } from "../../app/models/stats-sync/empty-job-annotation.ts";
import { CheckedMergeCommit } from "../../app/models/stats-sync/checked-merge-commit.ts";
import { SyncLog } from "../../app/models/stats-sync/sync-log.ts";
import { extractStepLogs } from "./extract-step-logs.ts";
import { MISSING_STATS_PREDICATE } from "./missing-stats-predicate.ts";
import { parseApiCompareFromLogs } from "./parse-api-compare.ts";
import { parseTestCompareFromLogs } from "./parse-test-compare.ts";
import { parseCallSummariesFromLogs } from "./parse-call-summaries.ts";
import { isTransientGhError } from "./gh-transient-error.ts";
import { isExpiredJobLogError } from "./expired-job-log.ts";
import { isSettledMerge } from "./settled-merge.ts";
import { storePackageSummary, type PackageSummaryJson } from "./package-summary.ts";
import { ParityStatsShapeError, parseParityStats, storeParityStats } from "./parity-stats.ts";
import { layoutOf } from "./repository-layout.ts";

/** The CI job that runs the whole comparison and uploads `parity-outputs-<sha>`. */
const FULL_JOB = "Rails API/Test Comparison";

// Throttle gh calls to stay under GitHub's secondary rate limit (~80 req/min
// for bursty patterns). Compute requests/minute from the interval so the
// comment can't drift.
const GH_MIN_INTERVAL_MS = 500;
const GH_REQ_PER_MIN = Math.floor(60_000 / GH_MIN_INTERVAL_MS); // 120/min at 500ms
const RATE_LIMIT_RESERVE = 1000;
const BUDGET_CHECK_EVERY = 100;

async function run(command: string): Promise<string> {
  const child = await getChildProcessAsync();
  const [stdout, stderr, status] = await child.capture3!(command, { ...env }, null, "");
  if (status.status !== 0) throw new GhCommandError(command, status.status, String(stderr));
  return String(stdout);
}

/** A failed command, with what `gh` said about it: the exit status and its stderr. */
export class GhCommandError extends Error {
  readonly command: string;
  readonly exitStatus: number | null;
  readonly stderr: string;

  constructor(command: string, exitStatus: number | null, stderr: string) {
    super(`Command failed: ${command}\n${stderr}`);
    this.command = command;
    this.exitStatus = exitStatus;
    this.stderr = stderr;
  }
}

/**
 * Every failed `gh` call goes to the job's log (STATS_SYNC_LOG), the one
 * btwhooks' watcher reads, retried or not: the worker's console is lost on a
 * restart, and an intermittent failure is only diagnosable from its stderr.
 */
export function logGhFailure(error: unknown): void {
  const log = env.STATS_SYNC_LOG;
  if (!log || !(error instanceof GhCommandError)) return;
  const stderr = error.stderr.trimEnd() || "(no stderr)";
  const line = `[gh] exit ${error.exitStatus ?? "?"}: ${error.command}\n${stderr}\n`;
  // A log that cannot be written must not replace gh's error or skip its retry.
  try {
    getFs().appendFileSync(log, line);
  } catch (writeError) {
    console.warn(`  [gh] could not write ${log}: ${writeError instanceof Error ? writeError.message : writeError}\n${line}`);
  }
}

/**
 * Every `--latest` work query takes at most this many rows. Each was kept, not
 * raised or paged: an hourly run drains 1,200 rows a day per queue and
 * repository, whatever the others have waiting, and the run
 * deadline (`syncLatest`) bounds a run's length better than a smaller cap could.
 * A run that fills a cap says so, so a backlog is visible in STATS_SYNC_LOG. A
 * queue of exactly 50 also fills it: the line says more rows may be waiting.
 */
export const LATEST_BATCH = 50;

function latestLimit(mode: string): string {
  return mode === "latest" ? `LIMIT ${LATEST_BATCH}` : "";
}

async function noteCap(repository: string, mode: string, queue: string, rows: number): Promise<void> {
  if (mode !== "latest" || rows < LATEST_BATCH) return;
  await note(`${repository} ${queue}: filled the ${LATEST_BATCH}-row cap; any rows left wait for the next run`);
}

/** One `[sync-stats]` line, on the console and in the job's log (STATS_SYNC_LOG). */
async function note(text: string): Promise<void> {
  const line = `[sync-stats] ${text}\n`;
  console.log(`  ${line.trimEnd()}`);
  const log = env.STATS_SYNC_LOG;
  if (!log) return;
  try {
    await getFs().writeFile!(log, line, { flag: "a" });
  } catch {
    // The console line above is the fallback.
  }
}

/** Raised by `gh` once the repository's share of `syncLatest`'s deadline has passed. */
export class SyncDeadlineExceededError extends Error {
  constructor(minutes: number) {
    super(`Stopping: the sync passed its ${Math.round(minutes)}-minute deadline`);
  }
}

// A per-item `catch` rethrows these: each ends the repository's sync, not one item.
function stopsTheRepository(err: unknown): boolean {
  return err instanceof RateLimitExhaustedError || err instanceof SyncDeadlineExceededError;
}

let deadlineAt: number | null = null;
let deadlineMinutes = 0;

function checkDeadline(): void {
  if (deadlineAt !== null && Date.now() >= deadlineAt) throw new SyncDeadlineExceededError(deadlineMinutes);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let lastGhCallAt = 0;
let rateLimitCooldownUntil = 0;
let ghCallCount = 0;
let lastBudgetCheckAt = 0; // ghCallCount value at last probe — prevents re-probing on the same call boundary

void GH_REQ_PER_MIN; // documented for future reference; intentionally unused

let stage = "startup";

function banner(name: string) {
  checkDeadline();
  stage = name;
  console.log(`\n=== ${name} ===`);
}

export function currentStage(): string {
  return stage;
}

/** What `gh` says when GitHub refuses a call for its rate. */
export const RATE_LIMIT_RE = /rate limit|secondary rate|abuse detection/i;

export class RateLimitExhaustedError extends Error {
  constructor(remaining: number) {
    super(`Stopping: only ${remaining} API calls remaining (reserve: ${RATE_LIMIT_RESERVE})`);
  }
}

class JobLogFetchFailedError extends Error {
  constructor(selected: number, expired: number, failed: number) {
    super(
      `Job log fetch failed: selected ${selected} jobs and fetched 0 ` +
        `(${failed} failed, ${expired} past GitHub's retention window). ` +
        `The compare-stats feed is stalled; see the per-job warnings above.`,
    );
  }
}

async function waitForCooldownAndInterval() {
  const cooldownRemaining = rateLimitCooldownUntil - Date.now();
  if (cooldownRemaining > 0) {
    await sleep(cooldownRemaining);
  }
  const elapsed = Date.now() - lastGhCallAt;
  if (elapsed < GH_MIN_INTERVAL_MS) {
    await sleep(GH_MIN_INTERVAL_MS - elapsed);
  }
}

async function checkRateLimitBudget() {
  if (
    ghCallCount > 0 &&
    ghCallCount % BUDGET_CHECK_EVERY === 0 &&
    ghCallCount !== lastBudgetCheckAt
  ) {
    lastBudgetCheckAt = ghCallCount;
    // Route the probe through the same throttle path so it doesn't burst
    // alongside the real call that triggered it.
    await waitForCooldownAndInterval();
    let out: string;
    try {
      out = (await run("timeout 10 gh api rate_limit --jq '.rate.remaining'")).trim();
    } catch (err) {
      console.warn(`  [budget check] probe failed: ${err instanceof Error ? err.message : err}`);
      return;
    } finally {
      lastGhCallAt = Date.now();
    }
    const remaining = parseInt(out, 10);
    if (Number.isNaN(remaining)) {
      console.warn(`  [budget check] unparseable response: ${JSON.stringify(out)}`);
      return;
    }
    if (remaining <= RATE_LIMIT_RESERVE) {
      throw new RateLimitExhaustedError(remaining);
    }
    console.log(`  [budget check] ${remaining} API calls remaining`);
  }
}

// Set when a rate-limit error fires; subsequent gh() calls block at the top
// of the loop until this time passes. Outlives a single gh() invocation so
// later calls inherit the cooldown without re-tripping the limit.
async function gh(args: string): Promise<string> {
  const MAX_RETRIES = 5;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    ghCallCount++;
    await checkRateLimitBudget();
    await waitForCooldownAndInterval();
    checkDeadline();
    // A hung call is killed at the deadline, so the run cannot outlive its lock.
    const timeout = deadlineAt === null ? "" : `timeout ${Math.max(1, Math.ceil((deadlineAt - Date.now()) / 1000))} `;
    try {
      const result = await run(`${timeout}gh ${args}`);
      lastGhCallAt = Date.now();
      return result;
    } catch (err) {
      lastGhCallAt = Date.now();
      logGhFailure(err);
      checkDeadline();
      const msg = err instanceof Error ? err.message : String(err);
      if (RATE_LIMIT_RE.test(msg) && attempt < MAX_RETRIES) {
        const backoffMs = Math.min(120_000, 5_000 * Math.pow(2, attempt));
        rateLimitCooldownUntil = Date.now() + backoffMs;
        console.warn(
          `  Rate limited, cooling down ${backoffMs / 1000}s (retry ${attempt + 1}/${MAX_RETRIES})...`,
        );
        continue;
      }
      if (isTransientGhError(msg) && attempt < MAX_RETRIES) {
        const backoffMs = Math.min(30_000, 2_000 * Math.pow(2, attempt));
        rateLimitCooldownUntil = Date.now() + backoffMs;
        console.warn(
          `  Transient gh transport error, retrying in ${backoffMs / 1000}s ` +
            `(retry ${attempt + 1}/${MAX_RETRIES}): ${msg.split("\n")[0]}`,
        );
        continue;
      }
      throw err;
    }
  }
  throw new Error("unreachable");
}

async function ghJson<T>(args: string): Promise<T> {
  return JSON.parse(await gh(args)) as T;
}

// ---------------------------------------------------------------------------
// GitHub API response types
// ---------------------------------------------------------------------------

interface GhPrData {
  number: number;
  title: string;
  author: { login: string } | null;
  createdAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  mergeCommit: { oid: string } | null;
  additions: number;
  deletions: number;
  changedFiles: number;
  labels: { name: string }[];
  headRefName: string;
  baseRefName: string;
  body: string;
  reviewDecision: string | null;
  isDraft: boolean;
}

interface GhPrFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch?: string;
}

interface GhPrCommit {
  sha: string;
  commit: { message: string; author: { name: string; date: string } };
}

interface GhIssueComment {
  id: number;
  user: { login: string } | null;
  body: string;
  created_at: string;
  updated_at: string;
}

interface GhReviewComment {
  id: number;
  user: { login: string } | null;
  body: string;
  created_at: string;
  updated_at: string;
  path: string;
  diff_hunk: string;
  in_reply_to_id?: number;
}

interface GhReview {
  id: number;
  user: { login: string } | null;
  state: string;
  body: string | null;
  submitted_at: string;
}

interface GhRequestedReviewers {
  users: { login: string }[];
  teams: { slug: string }[];
}

interface GhTimelineEvent {
  event: string;
  actor?: { login: string } | null;
  created_at?: string;
  label?: { name: string };
  body?: string;
}

// Shape of the GitHub reactions payload the #2433-removed sync consumed; kept
// alongside PrReaction so restoring that sync does not have to re-derive it.
interface GhReactionData {
  id: number;
  user: { login: string } | null;
  content: string;
  created_at: string;
}

interface GhCheckAnnotation {
  path: string;
  start_line: number;
  end_line: number;
  annotation_level: string;
  message: string;
  title: string | null;
}

interface GhWorkflowRun {
  id: number;
  head_sha: string;
  event: string;
  status: string;
  conclusion: string | null;
  created_at: string;
  updated_at: string;
  run_started_at: string;
  name: string;
  run_attempt: number;
}

interface GhWorkflowJobStep {
  name: string;
  status: string;
  conclusion: string | null;
  number: number;
  started_at: string | null;
  completed_at: string | null;
}

interface GhWorkflowJob {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  started_at: string;
  completed_at: string;
  steps?: GhWorkflowJobStep[];
}

// ---------------------------------------------------------------------------
// Sync functions
// ---------------------------------------------------------------------------

const PR_FIELDS = [
  "number",
  "title",
  "author",
  "createdAt",
  "mergedAt",
  "closedAt",
  "mergeCommit",
  "additions",
  "deletions",
  "changedFiles",
  "labels",
  "headRefName",
  "baseRefName",
  "body",
  "reviewDecision",
  "isDraft",
].join(",");

function mapPr(repository: string, pr: GhPrData) {
  const endDate = pr.mergedAt ?? pr.closedAt;
  const timeOpenMs =
    endDate && pr.createdAt ? new Date(endDate).getTime() - new Date(pr.createdAt).getTime() : null;
  return {
    number: pr.number,
    repository,
    title: pr.title,
    author: pr.author?.login ?? null,
    branch: pr.headRefName,
    base_branch: pr.baseRefName,
    body: pr.body,
    created_at: pr.createdAt,
    merged_at: pr.mergedAt,
    closed_at: pr.closedAt,
    merge_commit_sha: pr.mergeCommit?.oid ?? null,
    additions: pr.additions,
    deletions: pr.deletions,
    changed_files: pr.changedFiles,
    labels: JSON.stringify(pr.labels.map((l) => l.name)),
    review_count: -1,
    comment_count: -1,
    commit_count: 0,
    time_open_seconds: timeOpenMs !== null ? Math.round(timeOpenMs / 1000) : null,
    review_decision: pr.reviewDecision ?? null,
    state: pr.mergedAt ? "merged" : pr.closedAt ? "closed" : "open",
    is_draft: pr.isDraft ? 1 : 0,
  };
}




async function syncPullRequests(repository: string, mode: "latest" | "refresh"): Promise<number> {
  const rows = await PullRequest.findBySql(`SELECT MAX(number) as number FROM pull_requests WHERE repository = '${repository}'`);
  const lastSynced = (rows[0]?.readAttribute("number") as number) ?? 0;
  console.log(`Last synced PR: #${lastSynced}`);

  const fields = PR_FIELDS;

  const limit = mode === "latest" ? 1000 : 5000;
  const allPrs = await ghJson<GhPrData[]>(
    `pr list --repo ${repository} --state all --limit ${limit} --json ${fields} --jq '[.[] | select(.number > ${lastSynced})]'`,
  );

  console.log(`Found ${allPrs.length} new PRs to sync`);

  if (allPrs.length > 0) {
    await PullRequest.upsertAll(allPrs.map((pr) => mapPr(repository, pr)), { uniqueBy: ["number", "repository"] });
  }

  if (mode === "refresh") {
    const staleCount = (
      await (
        await StatsSyncRecord.leaseConnection()
      ).selectAll(`SELECT COUNT(*) as cnt FROM pull_requests WHERE repository = '${repository}' AND state IS NULL`)
    ).toArray();
    const cnt = (staleCount[0] as { cnt: number }).cnt;
    if (cnt > 0) {
      console.log(`Backfilling state for ${cnt} existing PRs from merged_at/closed_at...`);
      await (
        await StatsSyncRecord.leaseConnection()
      ).execute(
        `UPDATE pull_requests SET state = CASE
          WHEN merged_at IS NOT NULL THEN 'merged'
          WHEN closed_at IS NOT NULL THEN 'closed'
          ELSE 'open'
        END WHERE repository = '${repository}' AND state IS NULL`,
      );
      await (
        await StatsSyncRecord.leaseConnection()
      ).execute(`UPDATE pull_requests SET is_draft = 0 WHERE repository = '${repository}' AND is_draft IS NULL`);
    }
  }

  const openRows = await PullRequest.findBySql(
    `SELECT number FROM pull_requests WHERE repository = '${repository}' AND (state = 'open' OR state IS NULL) ORDER BY number DESC`,
  );
  if (openRows.length > 0) {
    console.log(`Re-fetching ${openRows.length} open PRs to check for state changes...`);
    for (const row of openRows) {
      const num = row.readAttribute("number") as number;
      try {
        const pr = await ghJson<GhPrData>(`pr view ${num} --repo ${repository} --json ${fields}`);
        await PullRequest.upsertAll([mapPr(repository, pr)], { uniqueBy: ["number", "repository"] });
      } catch (err) {
        if (stopsTheRepository(err)) throw err;
        console.warn(`  Failed to refresh PR #${num}: ${err instanceof Error ? err.message : err}`);
      }
    }
  }

  return allPrs.length;
}

async function syncPrFiles(repository: string) {
  const prsToSync = await PullRequest.findBySql(`
    SELECT p.number, p.changed_files FROM pull_requests p
    LEFT JOIN (SELECT pr_number, repository, COUNT(*) as cnt FROM pr_files GROUP BY pr_number, repository) f
      ON f.pr_number = p.number AND f.repository = p.repository
    WHERE p.repository = '${repository}' AND (f.cnt IS NULL OR f.cnt != p.changed_files)
    ORDER BY p.number
  `);

  if (prsToSync.length === 0) return;
  console.log(`Fetching file details for ${prsToSync.length} PRs...`);

  for (const pr of prsToSync) {
    const number = pr.readAttribute("number") as number;
    try {
      const files = await ghJson<GhPrFile[]>(`api repos/${repository}/pulls/${number}/files --paginate`);
      await (
        await PrFile.leaseConnection()
      ).execDelete(`DELETE FROM pr_files WHERE pr_number = ? AND repository = ?`, null, [number, repository]);
      if (files.length > 0) {
        await PrFile.insertAll(
          files.map((f) => ({
            pr_number: number,
            repository,
            filename: f.filename,
            status: f.status,
            additions: f.additions,
            deletions: f.deletions,
            changes: f.changes,
            patch: f.patch ?? null,
          })),
        );
      }
    } catch (err) {
      if (stopsTheRepository(err)) throw err;
      console.warn(
        `  Failed to fetch files for PR #${number}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }
}

async function syncPrCommits(repository: string) {
  const prsToSync = await PullRequest.findBySql(
    `SELECT number FROM pull_requests WHERE repository = '${repository}' AND commit_count = 0 ORDER BY number`,
  );

  if (prsToSync.length === 0) return;
  console.log(`Fetching commits for ${prsToSync.length} PRs...`);

  for (const pr of prsToSync) {
    const number = pr.readAttribute("number") as number;
    try {
      const commits = await ghJson<GhPrCommit[]>(`api repos/${repository}/pulls/${number}/commits --paginate`);
      await (
        await PrCommit.leaseConnection()
      ).execDelete(`DELETE FROM pr_commits WHERE pr_number = ? AND repository = ?`, null, [number, repository]);
      if (commits.length > 0) {
        await PrCommit.insertAll(
          commits.map((c) => ({
            pr_number: number,
            repository,
            sha: c.sha,
            message: c.commit.message,
            author: c.commit.author.name,
            authored_at: c.commit.author.date,
          })),
        );
      }
      await PullRequest.where({ number, repository }).updateAll({ commit_count: commits.length });
    } catch (err) {
      if (stopsTheRepository(err)) throw err;
      console.warn(
        `  Failed to fetch commits for PR #${number}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }
}

async function syncPrComments(repository: string) {
  const prsToSync = await PullRequest.findBySql(
    `SELECT number FROM pull_requests WHERE repository = '${repository}' AND review_count = -1 ORDER BY number`,
  );

  if (prsToSync.length === 0) return;
  console.log(`Fetching comments for ${prsToSync.length} PRs...`);

  for (const pr of prsToSync) {
    const number = pr.readAttribute("number") as number;
    let totalComments = 0;
    try {
      const issueComments = await ghJson<GhIssueComment[]>(
        `api repos/${repository}/issues/${number}/comments --paginate`,
      );
      if (issueComments.length > 0) {
        await PrComment.upsertAll(
          issueComments.map((c) => ({
            id: c.id,
            pr_number: number,
            repository,
            author: c.user?.login ?? null,
            body: c.body,
            created_at: c.created_at,
            updated_at: c.updated_at,
            comment_type: "issue",
            path: null,
            diff_hunk: null,
            in_reply_to_id: null,
          })),
          { uniqueBy: "id" },
        );
      }
      totalComments += issueComments.length;

      const reviewComments = await ghJson<GhReviewComment[]>(
        `api repos/${repository}/pulls/${number}/comments --paginate`,
      );
      if (reviewComments.length > 0) {
        await PrComment.upsertAll(
          reviewComments.map((c) => ({
            id: c.id,
            pr_number: number,
            repository,
            author: c.user?.login ?? null,
            body: c.body,
            created_at: c.created_at,
            updated_at: c.updated_at,
            comment_type: "review",
            path: c.path,
            diff_hunk: c.diff_hunk,
            in_reply_to_id: c.in_reply_to_id ?? null,
          })),
          { uniqueBy: "id" },
        );
      }
      totalComments += reviewComments.length;

      const reviews = await ghJson<GhReview[]>(`api repos/${repository}/pulls/${number}/reviews --paginate`);
      if (reviews.length > 0) {
        await PrReview.upsertAll(
          reviews.map((r) => ({
            id: r.id,
            pr_number: number,
            repository,
            author: r.user?.login ?? null,
            state: r.state,
            body: r.body,
            submitted_at: r.submitted_at,
          })),
          { uniqueBy: "id" },
        );
      }

      await PullRequest.where({ number, repository }).updateAll({
        comment_count: totalComments,
        review_count: reviews.length,
      });
    } catch (err) {
      if (stopsTheRepository(err)) throw err;
      console.warn(
        `  Failed to fetch comments for PR #${number}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }
}

// Stable, deterministic, collision-free synthetic id for a filesystem-sourced
// review. GitHub review ids are positive, so we return a NEGATIVE 52-bit value
// (within Number.MAX_SAFE_INTEGER) derived from the path — re-ingesting the same
// file upserts the same row by id rather than duplicating it.

// Reviews delivered via the /review-pr skill live only on the filesystem (see
// BTWHOOKS_REVIEWS_DIR) — they're never posted to GitHub, so the API-driven
// syncPrComments above misses them. Scan the btwhooks tree and upsert them into
// pr_reviews. Pure filesystem + DB; no GitHub API, so no rate-limit concerns.
//
// We deliberately do NOT touch pull_requests.review_count here: that column is
// the syncPrComments fetch sentinel (-1 = needs fetch) and reflects the GitHub
// review count only. Aggregate over pr_reviews rows when a local-inclusive count
// is needed.

async function syncPrRequestedReviewers(repository: string) {
  const prsToSync = await PullRequest.findBySql(
    `SELECT number FROM pull_requests WHERE repository = '${repository}' AND reviewers_synced = 0 ORDER BY number`,
  );

  if (prsToSync.length === 0) return;
  console.log(`Fetching requested reviewers for ${prsToSync.length} PRs...`);

  for (const pr of prsToSync) {
    const number = pr.readAttribute("number") as number;
    try {
      const resp = await ghJson<GhRequestedReviewers>(
        `api repos/${repository}/pulls/${number}/requested_reviewers`,
      );
      const records: { pr_number: number; repository: string; reviewer: string; reviewer_type: string }[] = [];
      for (const user of resp.users) {
        records.push({ pr_number: number, repository, reviewer: user.login, reviewer_type: "user" });
      }
      for (const team of resp.teams) {
        records.push({ pr_number: number, repository, reviewer: team.slug, reviewer_type: "team" });
      }
      if (records.length > 0) {
        await PrRequestedReviewer.upsertAll(records, {
          uniqueBy: ["pr_number", "repository", "reviewer", "reviewer_type"],
        });
      }
      await PullRequest.where({ number, repository }).updateAll({ reviewers_synced: 1 });
    } catch (err) {
      if (stopsTheRepository(err)) throw err;
      console.warn(
        `  Failed to fetch requested reviewers for PR #${number}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }
}

async function syncPrLinkedIssues(repository: string) {
  const [owner, name] = repository.split("/");
  const prsToSync = await PullRequest.findBySql(
    `SELECT number FROM pull_requests WHERE repository = '${repository}' AND linked_issues_synced = 0 ORDER BY number`,
  );

  if (prsToSync.length === 0) return;
  console.log(`Fetching linked issues for ${prsToSync.length} PRs...`);

  for (const pr of prsToSync) {
    const number = pr.readAttribute("number") as number;
    try {
      const nodes: { number: number; title: string; state: string }[] = [];
      let after: string | null = null;
      let hasNextPage = false;
      do {
        const afterArg: string = after ? `, after:"${after}"` : "";
        const resp = await ghJson<{
          data: {
            repository: {
              pullRequest: {
                closingIssuesReferences: {
                  nodes: { number: number; title: string; state: string }[];
                  pageInfo: { hasNextPage: boolean; endCursor: string | null };
                };
              };
            };
          };
        }>(
          `api graphql -f query='{ repository(owner:"${owner}", name:"${name}") { pullRequest(number: ${number}) { closingIssuesReferences(first:50${afterArg}) { nodes { number title state } pageInfo { hasNextPage endCursor } } } } }'`,
        );
        const connection = resp.data.repository.pullRequest.closingIssuesReferences;
        nodes.push(...connection.nodes);
        hasNextPage = connection.pageInfo.hasNextPage;
        after = connection.pageInfo.endCursor;
      } while (hasNextPage);

      if (nodes.length > 0) {
        await PrLinkedIssue.upsertAll(
          nodes.map((n) => ({
            pr_number: number,
            repository,
            issue_number: n.number,
            issue_title: n.title,
            issue_state: n.state,
          })),
          { uniqueBy: ["pr_number", "repository", "issue_number"] },
        );
      }
      await PullRequest.where({ number, repository }).updateAll({ linked_issues_synced: 1 });
    } catch (err) {
      if (stopsTheRepository(err)) throw err;
      console.warn(
        `  Failed to fetch linked issues for PR #${number}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }
}

async function syncPrTimelineEvents(repository: string) {
  const prsToSync = await PullRequest.findBySql(
    `SELECT number FROM pull_requests WHERE repository = '${repository}' AND timeline_synced = 0 ORDER BY number`,
  );

  if (prsToSync.length === 0) return;
  console.log(`Fetching timeline events for ${prsToSync.length} PRs...`);

  for (const pr of prsToSync) {
    const number = pr.readAttribute("number") as number;
    try {
      const events = await ghJson<GhTimelineEvent[]>(
        `api repos/${repository}/issues/${number}/timeline --paginate`,
      );
      await (
        await PrTimelineEvent.leaseConnection()
      ).execDelete(`DELETE FROM pr_timeline_events WHERE pr_number = ? AND repository = ?`, null, [number, repository]);
      if (events.length > 0) {
        await PrTimelineEvent.insertAll(
          events.map((e) => ({
            pr_number: number,
            repository,
            event_type: e.event,
            actor: e.actor?.login ?? null,
            created_at: e.created_at ?? null,
            label_name: e.label?.name ?? null,
            body: e.body ?? null,
          })),
        );
      }
      await PullRequest.where({ number, repository }).updateAll({ timeline_synced: 1 });
    } catch (err) {
      if (stopsTheRepository(err)) throw err;
      console.warn(
        `  Failed to fetch timeline events for PR #${number}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }
}

async function syncPrReactions() {
  // Skipped — no reactions on this repo, not worth the API calls. If reactions
  // become relevant, restore the prior implementation from git history
  // (#2433 removed it) and let the `reactions_synced=0` rows backfill.
}

/**
 * Store the runs, jobs and steps of merge commits that lack them. A commit with
 * no runs, or with a run cancelled before it had jobs, still lacks them after a
 * good answer, so a settled one is recorded in `checked_merge_commits` and not
 * asked about again. A failed call, an unfinished run or a recent merge is not.
 * A run stored before it finished is asked about until it has a conclusion.
 */
export async function syncWorkflowRuns(repository: string, mode: "latest" | "refresh" | "backfill"): Promise<number> {
  const limitClause = latestLimit(mode);
  const missingRuns = await PullRequest.findBySql(`
    SELECT DISTINCT merge_commit_sha, number, merged_at FROM pull_requests
    WHERE pull_requests.repository = '${repository}'
    AND merge_commit_sha IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM checked_merge_commits cmc
      WHERE cmc.pr_number = pull_requests.number AND cmc.repository = pull_requests.repository
    )
    AND (
      merge_commit_sha NOT IN (SELECT head_sha FROM workflow_runs)
      OR EXISTS (
        SELECT 1 FROM workflow_runs wr
        LEFT JOIN workflow_jobs wj ON wj.run_id = wr.id
        WHERE wr.head_sha = pull_requests.merge_commit_sha
        GROUP BY wr.id HAVING COUNT(wj.id) = 0 OR wr.conclusion IS NULL
      )
    )
    ORDER BY number DESC
    ${limitClause}
  `);

  await noteCap(repository, mode, "workflow runs", missingRuns.length);
  if (missingRuns.length === 0) {
    console.log("All workflow runs already synced");
    return 0;
  }

  console.log(`Fetching workflow runs for ${missingRuns.length} merge commits...`);
  let synced = 0;

  for (const row of missingRuns) {
    const sha = row.readAttribute("merge_commit_sha") as string;
    const number = row.readAttribute("number") as number;
    try {
      const resp = await ghJson<{ workflow_runs: GhWorkflowRun[] }>(
        `api repos/${repository}/actions/runs?head_sha=${sha}&per_page=100`,
      );

      // Every job list first: a run stored as finished without its jobs reads as one that had none.
      const jobsOf = new Map<number, GhWorkflowJob[]>();
      for (const { id } of resp.workflow_runs)
        jobsOf.set(id, (await ghJson<{ jobs: GhWorkflowJob[] }>(`api repos/${repository}/actions/runs/${id}/jobs?per_page=100`)).jobs);
      for (const run of resp.workflow_runs) {
        const duration =
          run.run_started_at && run.updated_at
            ? Math.round(
                (new Date(run.updated_at).getTime() - new Date(run.run_started_at).getTime()) /
                  1000,
              )
            : null;

        await WorkflowRun.upsertAll(
          [
            {
              id: run.id,
              head_sha: run.head_sha,
              pr_number: number,
              repository,
              event: run.event,
              status: run.status,
              conclusion: run.conclusion,
              created_at: run.created_at,
              updated_at: run.updated_at,
              run_started_at: run.run_started_at,
              duration_seconds: duration,
              workflow_name: run.name,
              run_attempt: run.run_attempt,
            },
          ],
          { uniqueBy: "id" },
        );

        const jobs = jobsOf.get(run.id)!;
        if (jobs.length > 0) {
          await WorkflowJob.upsertAll(
            jobs.map((job) => {
              const jobDuration =
                job.started_at && job.completed_at
                  ? Math.round(
                      (new Date(job.completed_at).getTime() - new Date(job.started_at).getTime()) /
                        1000,
                    )
                  : null;
              return {
                id: job.id,
                run_id: run.id,
                name: job.name,
                status: job.status,
                conclusion: job.conclusion,
                started_at: job.started_at,
                completed_at: job.completed_at,
                duration_seconds: jobDuration,
              };
            }),
            { uniqueBy: "id" },
          );

          for (const job of jobs) {
            if (job.steps && job.steps.length > 0) {
              await WorkflowStep.upsertAll(
                job.steps.map((step) => {
                  const stepDuration =
                    step.started_at && step.completed_at
                      ? Math.round(
                          (new Date(step.completed_at).getTime() -
                            new Date(step.started_at).getTime()) /
                            1000,
                        )
                      : null;
                  return {
                    job_id: job.id,
                    name: step.name,
                    status: step.status,
                    conclusion: step.conclusion,
                    number: step.number,
                    started_at: step.started_at,
                    completed_at: step.completed_at,
                    duration_seconds: stepDuration,
                  };
                }),
                { uniqueBy: ["job_id", "number"] },
              );
            }
          }
        }

        synced++;
      }

      if (isSettledMerge(row.readAttribute("merged_at") as string | null, resp.workflow_runs)) {
        await CheckedMergeCommit.upsertAll(
          [{ pr_number: number, repository, merge_commit_sha: sha, checked_at: new Date().toISOString() }],
          { uniqueBy: ["pr_number", "repository"] },
        );
      }
    } catch (err) {
      if (stopsTheRepository(err)) throw err;
      console.warn(
        `  Failed to fetch workflow runs for PR #${number} (${sha}): ${err instanceof Error ? err.message : err}`,
      );
    }
  }

  return synced;
}

/**
 * Store the annotations of finished jobs. A job with none is recorded in
 * `empty_job_annotations` and not asked about again; a failed call records
 * nothing. A skipped job never ran, so it has none and is never asked about.
 */
export async function syncCheckAnnotations(repository: string, mode: "latest" | "refresh" | "backfill") {
  const limitClause = latestLimit(mode);
  const jobsToSync = (
    await (
      await StatsSyncRecord.leaseConnection()
    ).selectAll(`
    SELECT wj.id as job_id, wr.id as run_id, wr.pr_number
    FROM workflow_jobs wj
    JOIN workflow_runs wr ON wr.id = wj.run_id
    WHERE wr.repository = '${repository}'
    AND wj.conclusion IS NOT NULL
    AND wj.conclusion <> 'skipped'
    AND NOT EXISTS (
      SELECT 1 FROM check_annotations ca WHERE ca.job_id = wj.id
    )
    AND NOT EXISTS (
      SELECT 1 FROM empty_job_annotations eja WHERE eja.job_id = wj.id
    )
    ORDER BY wr.pr_number DESC, wj.id
    ${limitClause}
  `)
  ).toArray();

  await noteCap(repository, mode, "check annotations", jobsToSync.length);
  if (jobsToSync.length === 0) return;
  console.log(`Backfilling annotations for ${jobsToSync.length} jobs...`);

  for (const row of jobsToSync) {
    const jobId = row.job_id as number;
    const runId = row.run_id as number;
    try {
      const annotations = await ghJson<GhCheckAnnotation[]>(
        `api repos/${repository}/check-runs/${jobId}/annotations --paginate`,
      );
      await (
        await CheckAnnotation.leaseConnection()
      ).execDelete(`DELETE FROM check_annotations WHERE job_id = ?`, null, [jobId]);
      if (annotations.length > 0) {
        await CheckAnnotation.insertAll(
          annotations.map((a) => ({
            run_id: runId,
            job_id: jobId,
            path: a.path,
            start_line: a.start_line,
            end_line: a.end_line,
            annotation_level: a.annotation_level,
            message: a.message,
            title: a.title ?? null,
          })),
        );
      } else {
        await EmptyJobAnnotation.upsertAll(
          [
            {
              job_id: jobId,
              pr_number: row.pr_number as number,
              repository,
              checked_at: new Date().toISOString(),
            },
          ],
          { uniqueBy: "job_id" },
        );
      }
    } catch (err) {
      if (stopsTheRepository(err)) throw err;
      console.warn(
        `  Failed to fetch annotations for job ${jobId}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }
}

async function syncJobLogs(repository: string, mode: "latest" | "refresh" | "backfill"): Promise<number> {
  const limitClause = latestLimit(mode);
  const jobsToFetch = (
    await (
      await StatsSyncRecord.leaseConnection()
    ).selectAll(`
    SELECT wj.id as job_id, wj.run_id, wj.name as job_name,
           wr.head_sha, wr.pr_number
    FROM workflow_jobs wj
    JOIN workflow_runs wr ON wr.id = wj.run_id
    WHERE wr.repository = '${repository}'
    AND wj.conclusion IS NOT NULL
    AND wj.name = 'Rails API/Test Comparison'
    AND NOT EXISTS (
      SELECT 1 FROM raw_job_logs rjl WHERE rjl.job_id = wj.id
    )
    AND NOT EXISTS (
      SELECT 1 FROM expired_job_logs ejl WHERE ejl.job_id = wj.id
    )
    ORDER BY wr.pr_number DESC, wj.run_id, wj.id
    ${limitClause}
  `)
  ).toArray();

  await noteCap(repository, mode, "job logs", jobsToFetch.length);
  if (jobsToFetch.length === 0) {
    console.log("All job logs already synced");
    return 0;
  }

  console.log(`Fetching logs for ${jobsToFetch.length} jobs...`);
  let fetched = 0;
  let expired = 0;
  let failed = 0;

  for (const job of jobsToFetch) {
    const jobId = job.job_id as number;
    const runId = job.run_id as number;
    const jobName = job.job_name as string;
    const headSha = job.head_sha as string;
    const prNumber = job.pr_number as number;

    try {
      const logs = await gh(`api --allow-escape-sequences repos/${repository}/actions/jobs/${jobId}/logs`);
      await RawJobLog.upsertAll(
        [
          {
            job_id: jobId,
            run_id: runId,
            job_name: jobName,
            merge_commit_sha: headSha,
            pr_number: prNumber,
            repository,
            log_output: logs,
          },
        ],
        { uniqueBy: "job_id" },
      );
      fetched++;
      if (fetched % 25 === 0) {
        console.log(`  Fetched ${fetched}/${jobsToFetch.length} job logs...`);
      }
    } catch (err) {
      if (stopsTheRepository(err)) throw err;
      const message = err instanceof Error ? err.message : String(err);
      if (isExpiredJobLogError(message)) {
        await ExpiredJobLog.upsertAll(
          [
            {
              job_id: jobId,
              job_name: jobName,
              pr_number: prNumber,
              repository,
              checked_at: new Date().toISOString(),
            },
          ],
          { uniqueBy: "job_id" },
        );
        expired++;
        continue;
      }
      failed++;
      console.warn(
        `  Failed to fetch logs for job ${jobId} "${jobName}" (PR #${prNumber}): ${message}`,
      );
    }
  }

  console.log(`  Fetched ${fetched} job logs`);
  if (expired > 0) {
    console.log(`  ${expired} job log(s) past GitHub's retention window — will not be retried`);
  }
  if (fetched === 0 && (failed > 0 || expired === 0)) {
    throw new JobLogFetchFailedError(jobsToFetch.length, expired, failed);
  }
  return fetched;
}

/** Reads job logs of commits older than `parity-stats.v1.json` only, in any mode; see `syncParityOutputs`. */
export async function syncCompareStats(
  repository: string,
  mode: "latest" | "refresh" | "backfill" | "reparse",
): Promise<number> {
  const limitClause = latestLimit(mode);
  const missingStatsClause = mode === "reparse" ? "" : `AND (${MISSING_STATS_PREDICATE})`;
  const runsToProcess = (
    await (
      await StatsSyncRecord.leaseConnection()
    ).selectAll(`
    SELECT rjl.job_id, rjl.merge_commit_sha, rjl.pr_number
    FROM raw_job_logs rjl
    JOIN workflow_jobs wj ON wj.id = rjl.job_id
    WHERE rjl.repository = '${repository}'
    AND NOT EXISTS (
      SELECT 1 FROM workflow_runs wr
      WHERE wr.id = rjl.run_id AND ${uploadsStats(repository, "wr.created_at")}
    )
    AND wj.name = 'Rails API/Test Comparison'
    AND wj.conclusion = 'success'
    AND rjl.job_id = (
      SELECT rjl2.job_id FROM raw_job_logs rjl2
      JOIN workflow_jobs wj2 ON wj2.id = rjl2.job_id
      WHERE rjl2.merge_commit_sha = rjl.merge_commit_sha
      AND wj2.name = 'Rails API/Test Comparison'
      AND wj2.conclusion = 'success'
      ORDER BY wj2.completed_at DESC
      LIMIT 1
    )
    ${missingStatsClause}
    ORDER BY rjl.pr_number DESC
    ${limitClause}
  `)
  ).toArray();

  await noteCap(repository, mode, "compare stats", runsToProcess.length);
  if (runsToProcess.length === 0) {
    console.log("All compare stats already synced");
    return 0;
  }

  console.log(`Parsing compare stats from ${runsToProcess.length} job logs...`);
  let parsed = 0;
  let zeroParseTestCompare = 0;
  let zeroParseApiCompare = 0;
  let zeroParseApiComparePrivates = 0;
  let noRecognisedStep = 0;

  for (const row of runsToProcess) {
    const jobId = row.job_id as number;
    const headSha = row.merge_commit_sha as string;
    const prNumber = row.pr_number as number;

    const logRows = (
      await (
        await StatsSyncRecord.leaseConnection()
      ).execQuery(`SELECT log_output FROM raw_job_logs WHERE job_id = ?`, "SQL", [jobId])
    ).toArray();
    if (logRows.length === 0) continue;
    const logs = logRows[0].log_output as string;

    const stepLogs = extractStepLogs(logs);
    if (stepLogs.size === 0) {
      noRecognisedStep++;
      console.warn(
        `  WARNING: PR #${prNumber} has a job log with no compare step the classifier recognises — step command drift?`,
      );
    }
    if (stepLogs.size > 0) {
      await CompareLog.upsertAll(
        [...stepLogs.entries()].map(([stepName, output]) => ({
          merge_commit_sha: headSha,
          pr_number: prNumber,
          repository,
          step_name: stepName,
          log_output: output,
        })),
        { uniqueBy: ["merge_commit_sha", "step_name"] },
      );
    }

    // Parse the test_compare step in isolation, as the public-API step is below:
    // a second step printing the same summary shape would overwrite its rows.
    const testStepLog = stepLogs.get("test_compare") ?? "";
    const testStats = testStepLog
      ? parseTestCompareFromLogs(testStepLog)
      : parseTestCompareFromLogs(logs);
    if (testStats.size === 0 && stepLogs.has("test_compare")) {
      zeroParseTestCompare++;
      console.warn(
        `  WARNING: PR #${prNumber} has a test_compare step log but 0 packages parsed — summary-line format drift?`,
      );
    }
    if (testStats.size > 0) {
      await TestCompareStat.upsertAll(
        [...testStats.entries()].map(([pkg, s]) => ({
          merge_commit_sha: headSha,
          pr_number: prNumber,
          repository,
          package: pkg,
          matched: s.matched,
          total: s.total,
          percent: s.percent,
          skipped: s.skipped,
          files_mapped: s.filesMapped,
          files_total: s.filesTotal,
          misplaced: s.misplaced,
          assertion_count_mismatch: s.assertionCountMismatch,
          assertion_kind_mismatch: s.assertionKindMismatch,
        })),
        { uniqueBy: ["merge_commit_sha", "package", "scope"] },
      );
    }

    // Parse the public-API step in isolation so the privates step (same log
    // format, appended below it) doesn't overwrite entries.
    const apiStepLog = stepLogs.get("api_compare") ?? "";
    const apiStats = apiStepLog
      ? parseApiCompareFromLogs(apiStepLog)
      : parseApiCompareFromLogs(logs);
    if (apiStats.size === 0 && stepLogs.has("api_compare")) {
      zeroParseApiCompare++;
      console.warn(
        `  WARNING: PR #${prNumber} has an api_compare step log but 0 packages parsed — summary-line format drift?`,
      );
    }
    if (apiStats.size > 0) {
      await ApiCompareStat.upsertAll(
        [...apiStats.entries()].map(([pkg, s]) => ({
          merge_commit_sha: headSha,
          pr_number: prNumber,
          repository,
          package: pkg,
          matched: s.matched,
          total: s.total,
          percent: s.percent,
          misplaced: s.misplaced,
          missing: s.missing,
        })),
        { uniqueBy: ["merge_commit_sha", "package", "scope"] },
      );
    }

    const apiPrivatesStepLog = stepLogs.get("api_compare_privates") ?? "";
    const apiPrivatesStats = apiPrivatesStepLog
      ? parseApiCompareFromLogs(apiPrivatesStepLog)
      : parseApiCompareFromLogs("");
    if (apiPrivatesStats.size === 0 && stepLogs.has("api_compare_privates")) {
      zeroParseApiComparePrivates++;
      console.warn(
        `  WARNING: PR #${prNumber} has an api_compare_privates step log but 0 packages parsed — summary-line format drift?`,
      );
    }
    if (apiPrivatesStats.size > 0) {
      await ApiComparePrivatesStat.upsertAll(
        [...apiPrivatesStats.entries()].map(([pkg, s]) => ({
          merge_commit_sha: headSha,
          pr_number: prNumber,
          repository,
          package: pkg,
          matched: s.matched,
          total: s.total,
          percent: s.percent,
          missing: s.missing,
        })),
        { uniqueBy: ["merge_commit_sha", "package", "scope"] },
      );
    }

    // Advisory call summaries. Whole-repo totals printed once by the --calls
    // run, so one row each, under package "all".
    const callsStepLog = stepLogs.get("api_calls") ?? "";
    const { calls, callArgs } = parseCallSummariesFromLogs(callsStepLog);
    if (calls) {
      await ApiCallsStat.upsertAll(
        [
          {
            merge_commit_sha: headSha,
            pr_number: prNumber,
            repository,
            package: "all",
            matched: calls.matched,
            total: calls.total,
            percent: calls.percent,
            mismatched: calls.mismatched,
          },
        ],
        { uniqueBy: ["merge_commit_sha", "package", "scope"] },
      );
    }
    if (callArgs) {
      await ApiCallArgsStat.upsertAll(
        [
          {
            merge_commit_sha: headSha,
            pr_number: prNumber,
            repository,
            package: "all",
            matched: callArgs.matched,
            total: callArgs.total,
            percent: callArgs.percent,
            mismatched: callArgs.mismatched,
          },
        ],
        { uniqueBy: ["merge_commit_sha", "package", "scope"] },
      );
    }

    if (stepLogs.size > 0 || testStats.size > 0 || apiStats.size > 0 || apiPrivatesStats.size > 0) {
      parsed++;
      const totalTests = [...testStats.values()].reduce((sum, s) => sum + s.matched, 0);
      const totalApi = [...apiStats.values()].reduce((sum, s) => sum + s.matched, 0);
      const totalApiPrivates = [...apiPrivatesStats.values()].reduce(
        (sum, s) => sum + s.matched,
        0,
      );
      const logSteps = [...stepLogs.keys()].join(", ");
      const callsNote = calls ? `, calls ${calls.matched}/${calls.total}` : "";
      const argsNote = callArgs ? `, call args ${callArgs.matched}/${callArgs.total}` : "";
      console.log(
        `  PR #${prNumber}: ${testStats.size} test packages (${totalTests} matched), ${apiStats.size} api packages (${totalApi} matched), ${apiPrivatesStats.size} api-privates packages (${totalApiPrivates} matched)${callsNote}${argsNote}, logs: [${logSteps}]`,
      );
    }
  }

  if (zeroParseTestCompare > 0) {
    console.warn(
      `\n  WARNING: ${zeroParseTestCompare} job log(s) had a test_compare step but produced no package rows. ` +
        `The test_compare_stats feed is going stale — check parseTestCompareFromLogs against the current summary format.`,
    );
  }
  if (zeroParseApiCompare > 0) {
    console.warn(
      `\n  WARNING: ${zeroParseApiCompare} job log(s) had an api_compare step but produced no package rows. ` +
        `The api_compare_stats feed is going stale — check parseApiCompareFromLogs against the current summary format.`,
    );
  }
  if (zeroParseApiComparePrivates > 0) {
    console.warn(
      `\n  WARNING: ${zeroParseApiComparePrivates} job log(s) had an api_compare_privates step but produced no package rows. ` +
        `The api_compare_privates_stats feed is going stale — check parseApiCompareFromLogs against the current summary format.`,
    );
  }
  if (noRecognisedStep > 0) {
    console.warn(
      `\n  WARNING: ${noRecognisedStep} successful job log(s) held no compare step the classifier recognises. ` +
        `The api and test rows were read from the whole log instead, where a later table of the same shape overwrites an earlier one, ` +
        `so those feeds may hold wrong numbers; the privates and calls feeds got no rows. ` +
        `Check classifyCompareStep against the job's step commands.`,
    );
  }

  return parsed;
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

// What `gh run download --name` prints when the run has no artifact by that
// name; gh lists only unexpired artifacts, so an aged-out one answers the same.
const MISSING_ARTIFACT_ERROR_RE =
  /no valid artifacts found to download|no artifact matches any of the names or patterns provided/;

// Run counters stay 0; nothing reads `sync_log` as "the last sync".
async function recordMissingArtifact(sha: string): Promise<void> {
  await SyncLog.create({ synced_at: new Date().toISOString(), missing_artifact: sha });
}

export interface SummarylessArtifact {
  repository: string;
  sha: string;
  prNumber: number;
  entries: string[];
}

// Pushed the moment a commit is recorded as missing, so a run that throws later
// still hands them to StatsSyncJob, which mails them.
const summaryless: SummarylessArtifact[] = [];

/**
 * The downloaded artifacts with no summary at any of their repository's
 * `summaryPaths`, from its `firstSummaryPr` on, since the last call. Those commits are never
 * retried, so StatsSyncJob reports them whether or not the run finished.
 */
export function takeSummarylessArtifacts(): SummarylessArtifact[] {
  return summaryless.splice(0);
}

/** SQL: a run created at `createdAt` should have uploaded `parity-stats.v1.json`. */
function uploadsStats(repository: string, createdAt: string): string {
  const { statsSince } = layoutOf(repository);
  return statsSince === null ? "FALSE" : `${createdAt} >= '${statsSince}'`;
}

/** SQL: the run's job list is known. A run with no stored jobs may only have had its jobs call fail. */
const jobsKnown = (runId: string, sha: string) =>
  `(EXISTS (SELECT 1 FROM workflow_jobs WHERE run_id = ${runId})
    OR EXISTS (SELECT 1 FROM checked_merge_commits WHERE merge_commit_sha = ${sha}))`;

/** Records why a commit has no compare stats: `not-run` settles it, `unread` puts it last in the queue. */
async function recordNoStats(repository: string, scope: "not-run" | "unread", sha: string, prNumber: number, reason: string): Promise<void> {
  if (scope === "unread") await note(`no compare stats for ${repository}#${prNumber} (${sha}), will be retried: ${reason}`);
  const key = { merge_commit_sha: sha, pr_number: prNumber, repository, scope };
  await RunCoverage.upsertAll([{ ...key, reason, recorded_at: new Date().toISOString() }], { uniqueBy: ["merge_commit_sha", "scope"] });
}

/** Settles the stats of a commit whose full job, or whole run, was skipped or cancelled, unless the job may have uploaded its file. */
async function recordSkippedRuns(repository: string): Promise<void> {
  const connection = await StatsSyncRecord.leaseConnection();
  await connection.execute(`
    INSERT INTO run_coverage (merge_commit_sha, pr_number, repository, scope, reason, recorded_at)
    SELECT wr.head_sha, wr.pr_number, wr.repository, 'not-run',
           CASE WHEN wj.id IS NULL THEN 'run ' || wr.conclusion ELSE 'job ' || wj.conclusion END,
           '${new Date().toISOString()}'
    FROM workflow_runs wr
    LEFT JOIN workflow_jobs wj ON wj.id = (
      SELECT MAX(id) FROM workflow_jobs WHERE run_id = wr.id AND name = '${FULL_JOB}'
    )
    WHERE wr.repository = '${repository}' AND wr.event = 'push' AND wr.workflow_name = 'CI'
    AND wr.id = (
      SELECT MAX(id) FROM workflow_runs
      WHERE head_sha = wr.head_sha AND event = 'push' AND workflow_name = 'CI'
    )
    AND wr.conclusion IS NOT NULL AND ${jobsKnown("wr.id", "wr.head_sha")}
    AND CASE WHEN wj.id IS NULL THEN wr.conclusion ELSE wj.conclusion END IN ('skipped', 'cancelled')
    AND NOT (wj.conclusion IS 'cancelled' AND ${uploadsStats(repository, "wr.created_at")})
    AND NOT EXISTS (SELECT 1 FROM run_coverage rc WHERE rc.merge_commit_sha = wr.head_sha)
    AND NOT EXISTS (SELECT 1 FROM api_compare_stats acs WHERE acs.merge_commit_sha = wr.head_sha)
  `);
}

async function readFirst(dir: string, paths: string[]): Promise<string | null> {
  for (const file of paths) {
    try {
      return await getFs().readFile(getPath().join(dir, file), "utf-8");
    } catch (err) {
      if ((err as { code?: string }).code !== "ENOENT") throw err;
    }
  }
  return null;
}

/**
 * Download each merged commit's `parity-outputs-<sha>` artifact, once, and
 * store what it is still missing: its package summary (RFC 0222) and, from
 * trails#11883 on, its compare stats (RFC 0423). Nothing is recomputed.
 * A commit with no artifact is recorded in `sync_log` and never retried,
 * unless its full job succeeded and should have uploaded the compare stats:
 * that commit is reported and retried, after every commit not tried yet. An
 * older one is in the compare tables from its log (`syncCompareStats`).
 */
export async function syncParityOutputs(
  repository: string,
  mode: "latest" | "refresh" | "backfill",
): Promise<{ summaries: number; stats: number }> {
  await recordSkippedRuns(repository);
  const connection = await StatsSyncRecord.leaseConnection();
  const commits = (
    await connection.selectAll(`
    SELECT c.*, (
      SELECT conclusion FROM workflow_jobs WHERE run_id = c.run_id AND name = '${FULL_JOB}' ORDER BY id DESC LIMIT 1
    ) AS job FROM (
      SELECT wr.head_sha AS merge_commit_sha, wr.pr_number, MAX(wr.id) AS run_id,
        NOT EXISTS (SELECT 1 FROM package_meta pm WHERE pm.merge_commit_sha = wr.head_sha)
          AND NOT EXISTS (SELECT 1 FROM sync_log sl WHERE sl.missing_artifact = wr.head_sha) AS needs_summary,
        ${uploadsStats(repository, "MAX(wr.created_at)")}
          AND NOT EXISTS (SELECT 1 FROM run_coverage rc WHERE rc.merge_commit_sha = wr.head_sha AND rc.scope != 'unread') AS needs_stats,
        (SELECT recorded_at FROM run_coverage WHERE merge_commit_sha = wr.head_sha AND scope = 'unread') AS tried_at
      FROM workflow_runs wr
      WHERE wr.repository = '${repository}' AND wr.event = 'push' AND wr.workflow_name = 'CI' AND wr.conclusion IS NOT NULL
      GROUP BY wr.head_sha, wr.pr_number
    ) c
    WHERE needs_stats AND ${jobsKnown("c.run_id", "c.merge_commit_sha")} OR needs_summary AND needs_stats IS NOT TRUE
    ORDER BY tried_at, pr_number DESC
    ${latestLimit(mode)}
  `)
  ).toArray();

  await noteCap(repository, mode, "parity outputs", commits.length);
  if (commits.length === 0) {
    console.log("All parity outputs already synced");
    return { summaries: 0, stats: 0 };
  }

  const newest = (
    await connection.selectAll(`SELECT MAX(pr_number) AS n FROM package_meta WHERE repository = '${repository}'`)
  ).toArray()[0] as { n: number | null } | undefined;
  let latestPr = newest?.n ?? -1;
  const layout = layoutOf(repository);
  const fs = getFs();
  const path = getPath();
  let summaries = 0;
  let stats = 0;
  let missing = 0;

  for (const commit of commits) {
    const sha = commit.merge_commit_sha as string;
    const prNumber = commit.pr_number as number;
    const needsSummary = Boolean(commit.needs_summary);
    const needsStats = Boolean(commit.needs_stats);
    /** Settles a commit with no stats file: true if it will not be retried. */
    const settleWithoutStats = async (what: string): Promise<boolean> => {
      if (commit.job === "success") {
        await recordNoStats(repository, "unread", sha, prNumber, `the full job succeeded, but there is ${what}`);
        return false;
      }
      const reason = commit.job ? `job ${commit.job}, with ${what}` : `the run has no "${FULL_JOB}" job`;
      await recordNoStats(repository, "not-run", sha, prNumber, reason);
      return true;
    };
    const dir = await fs.mkdtemp!(path.join((await getOsAsync()).tmpdir(), "parity-outputs-"));
    try {
      await gh(
        `run download ${commit.run_id} --repo ${repository} --name parity-outputs-${sha} --dir ${dir}`,
      );
      if (needsStats) {
        const file = await readFirst(dir, [layout.statsPath]);
        if (file === null) {
          await settleWithoutStats("no parity-stats.v1.json in its artifact");
        } else {
          try {
            await storeParityStats(parseParityStats(file, sha), repository, prNumber);
            stats++;
          } catch (err) {
            if (!(err instanceof ParityStatsShapeError)) throw err;
            await recordNoStats(repository, "unread", sha, prNumber, err.message);
          }
        }
      }
      if (!needsSummary) continue;
      const text = await readFirst(dir, layout.summaryPaths);
      if (text === null) {
        // A summary missing from `firstSummaryPr` on means the repository moved the
        // file: add the new path to its layout, since the commit is not retried.
        if (prNumber != null && prNumber >= layout.firstSummaryPr) {
          const entries = (await fs.readdir!(dir)).sort();
          console.warn(
            `  No package-summary.json in parity-outputs-${sha} (PR #${prNumber}); artifact holds: ${entries.join(", ")}`,
          );
          summaryless.push({ repository, sha, prNumber, entries });
        }
        await recordMissingArtifact(sha);
        missing++;
        continue;
      }
      const summary = JSON.parse(text) as PackageSummaryJson;
      if (summary.scope === "scoped") {
        console.warn(`  parity-outputs-${sha} (PR #${prNumber}) holds one package's scoped summary; not stored`);
        await recordMissingArtifact(sha);
        missing++;
        continue;
      }
      const isLatest = prNumber != null && prNumber >= latestPr;
      await storePackageSummary(summary, repository, sha, prNumber, isLatest);
      if (isLatest) latestPr = prNumber;
      summaries++;
    } catch (err) {
      if (stopsTheRepository(err)) throw err;
      const message = err instanceof Error ? err.message : String(err);
      if (MISSING_ARTIFACT_ERROR_RE.test(message)) {
        const settled = !needsStats || (await settleWithoutStats("no parity-outputs artifact"));
        if (settled && needsSummary) {
          await recordMissingArtifact(sha);
          missing++;
        }
        continue;
      }
      console.warn(`  Failed to sync parity outputs for ${sha} (PR #${prNumber}): ${message}`);
    } finally {
      await fs.rm!(dir, { recursive: true, force: true });
    }
  }

  console.log(`  Stored ${summaries} package summaries and ${stats} commits' compare stats`);
  if (missing > 0)
    console.log(`  ${missing} commit(s) had no full parity-outputs artifact — will not be retried`);
  return { summaries, stats };
}

async function printSummary(repositories: string[]) {
  const count = async (table: string) => {
    const rows = (
      await (await StatsSyncRecord.leaseConnection()).selectAll(`SELECT COUNT(*) as cnt FROM ${table}`)
    ).toArray();
    return (rows[0] as { cnt: number }).cnt;
  };
  const countDistinct = async (table: string, col: string) => {
    const rows = (
      await (
        await StatsSyncRecord.leaseConnection()
      ).selectAll(`SELECT COUNT(DISTINCT ${col}) as cnt FROM ${table}`)
    ).toArray();
    return (rows[0] as { cnt: number }).cnt;
  };

  const [
    prCount,
    runCount,
    jobCount,
    stepCount,
    testStatCount,
    apiStatCount,
    apiPrivatesStatCount,
    logCount,
    rawLogCount,
  ] = await Promise.all([
    count("pull_requests"),
    count("workflow_runs"),
    count("workflow_jobs"),
    count("workflow_steps"),
    countDistinct("test_compare_stats WHERE scope = 'full'", "merge_commit_sha"),
    countDistinct("api_compare_stats WHERE scope = 'full'", "merge_commit_sha"),
    countDistinct("api_compare_privates_stats WHERE scope = 'full'", "merge_commit_sha"),
    countDistinct("compare_logs", "merge_commit_sha"),
    count("raw_job_logs"),
  ]);

  const stateRows = (
    await (
      await StatsSyncRecord.leaseConnection()
    ).selectAll(`SELECT state, COUNT(*) as cnt FROM pull_requests GROUP BY state ORDER BY state`)
  ).toArray() as { cnt: number; state: string }[];
  const stateParts = stateRows.map((r) => `${r.cnt} ${r.state}`).join(", ");

  banner("Database Summary");
  console.log(`  PRs: ${prCount} (${stateParts})`);

  const [
    fileCount,
    commitCount,
    commentCount,
    reviewCount,
    requestedReviewerCount,
    linkedIssueCount,
    timelineEventCount,
    reactionCount,
    annotationCount,
  ] = await Promise.all([
    count("pr_files"),
    count("pr_commits"),
    count("pr_comments"),
    count("pr_reviews"),
    count("pr_requested_reviewers"),
    count("pr_linked_issues"),
    count("pr_timeline_events"),
    count("pr_reactions"),
    count("check_annotations"),
  ]);
  console.log(`  PR files: ${fileCount}`);
  console.log(`  PR commits: ${commitCount}`);
  console.log(`  PR comments: ${commentCount}`);
  console.log(`  PR reviews: ${reviewCount}`);
  console.log(`  PR requested reviewers: ${requestedReviewerCount}`);
  console.log(`  PR linked issues: ${linkedIssueCount}`);
  console.log(`  PR timeline events: ${timelineEventCount}`);
  console.log(`  PR reactions: ${reactionCount}`);
  console.log(`  Check annotations: ${annotationCount}`);

  console.log(`  Workflow runs: ${runCount}`);
  console.log(`  Workflow jobs: ${jobCount} (${rawLogCount} logs fetched)`);
  console.log(`  Workflow steps: ${stepCount}`);
  console.log(`  Commits with parity:test stats: ${testStatCount}`);
  console.log(`  Commits with parity:api stats: ${apiStatCount}`);
  console.log(`  Commits with parity:api --privates stats: ${apiPrivatesStatCount}`);
  console.log(`  Commits with compare logs: ${logCount}`);

  for (const repository of repositories) {
    await printLatest(repository, "parity:test", "test_compare_stats", "skipped");
    await printLatest(repository, "parity:api", "api_compare_stats", "missing");
    await printLatest(repository, "parity:api --privates", "api_compare_privates_stats", "missing");
  }
}

/**
 * The latest full run's rows, each with its change since the full run before
 * it. Only runs with the same `coverage_hash` are compared: another hash is a
 * change of coverage, and NULL, a run read from its log, is not known.
 */
export async function printLatest(repository: string, label: string, table: string, extra: string): Promise<void> {
  const connection = await StatsSyncRecord.leaseConnection();
  const [latest, previous] = (await connection.selectAll(`
    SELECT merge_commit_sha, pr_number, MAX(coverage_hash) AS coverage_hash FROM ${table}
    WHERE repository = '${repository}' AND scope = 'full'
    GROUP BY merge_commit_sha ORDER BY pr_number DESC LIMIT 2`)).toArray() as { merge_commit_sha: string; pr_number: number; coverage_hash: string | null }[];
  if (!latest) return;
  const rowsOf = async (sha: string) =>
    (await connection.execQuery(`SELECT package, matched, total, percent, ${extra} AS extra FROM ${table}
      WHERE merge_commit_sha = ? AND scope = 'full' ORDER BY package`, "SQL", [sha])).toArray() as { package: string; matched: number; total: number; percent: number; extra: number }[];

  console.log(`\n  Latest ${label} of ${repository}:`);
  let before = new Map<string, number>();
  if (previous) {
    if (latest.coverage_hash === null || previous.coverage_hash === null)
      console.log(`    not compared with PR #${previous.pr_number}: its coverage or this run's is not known`);
    else if (latest.coverage_hash !== previous.coverage_hash)
      console.log(`    coverage changed since PR #${previous.pr_number}: not compared`);
    else before = new Map((await rowsOf(previous.merge_commit_sha)).map((row) => [row.package, row.matched]));
  }
  for (const row of await rowsOf(latest.merge_commit_sha)) {
    const extraStr = row.extra > 0 ? ` (${row.extra} ${extra})` : "";
    const change = row.matched - (before.get(row.package) ?? row.matched);
    const changeStr = change === 0 ? "" : ` [${change > 0 ? "+" : ""}${change} since PR #${previous.pr_number}]`;
    console.log(`    ${row.package}: ${row.matched}/${row.total} (${row.percent}%)${extraStr}${changeStr}`);
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

/** One repository whose sync stopped, and where. */
export interface RepositoryFailure {
  repository: string;
  stage: string;
  error: Error;
}

/** Raised once every repository had its turn, when at least one of them stopped. */
export class StatsSyncError extends Error {
  readonly failures: RepositoryFailure[];

  constructor(failures: RepositoryFailure[]) {
    super(failures.map(({ repository, error }) => `${repository}: ${error.message}`).join("\n"));
    this.failures = failures;
  }
}

/** `repositories` rotated by the hour, so the same one is not always last when the API budget runs out. */
export function inTurn(repositories: string[], now = Date.now()): string[] {
  const first = Math.floor(now / 3_600_000) % (repositories.length || 1);
  return [...repositories.slice(first), ...repositories.slice(0, first)];
}

async function syncRepository(repository: string): Promise<void> {
  const begin = (name: string) => banner(`${name} (${repository})`);
  begin("Syncing PR data");
  const prsSynced = await syncPullRequests(repository, "latest");
  begin("Syncing PR files");
  await syncPrFiles(repository);
  begin("Syncing PR commits");
  await syncPrCommits(repository);
  begin("Syncing PR comments & reviews");
  await syncPrComments(repository);
  begin("Syncing PR requested reviewers");
  await syncPrRequestedReviewers(repository);
  begin("Syncing PR linked issues");
  await syncPrLinkedIssues(repository);
  begin("Syncing PR timeline events");
  await syncPrTimelineEvents(repository);
  await syncPrReactions();
  begin("Syncing workflow runs");
  const runsSynced = await syncWorkflowRuns(repository, "latest");
  begin("Syncing job logs");
  await syncJobLogs(repository, "latest");
  begin("Syncing compare stats from CI logs");
  const logsParsed = await syncCompareStats(repository, "latest");
  begin("Syncing check annotations");
  await syncCheckAnnotations(repository, "latest");
  begin("Syncing parity outputs");
  const { stats } = await syncParityOutputs(repository, "latest");
  await note(
    `${repository} compare stats: ${stats} commit(s) read from the parity-outputs artifact, ${logsParsed} from job logs`,
  );

  await SyncLog.create({
    synced_at: new Date().toISOString(),
    prs_synced: prsSynced,
    runs_synced: runsSynced,
    logs_parsed: logsParsed,
  });
}

/**
 * One `stats:sync --latest` run over `repositories`, one after another. Imported
 * only when a job runs: importing this module opens STATS_SYNC_DB on its own
 * connection, apart from the read-only `Stats` pool, because this one writes.
 *
 * Each repository gets an equal share of what is left of `deadlineMinutes`, and
 * a SyncDeadlineExceededError stops it at the first `gh` call past its share,
 * killing a call still running. An error stops only its own repository: the rest
 * still run, and a StatsSyncError then names every one that stopped. The rate
 * limit is the token's, so running out of it ends the whole run.
 */
export async function syncLatest(options: { repositories: string[]; deadlineMinutes?: number }): Promise<void> {
  stage = "startup";
  const endsAt = options.deadlineMinutes ? Date.now() + options.deadlineMinutes * 60_000 : null;
  const failures: RepositoryFailure[] = [];
  const waiting = inTurn(options.repositories);
  try {
    while (waiting.length > 0) {
      if (endsAt !== null) {
        const share = Math.max(0, endsAt - Date.now()) / waiting.length;
        deadlineAt = Date.now() + share;
        deadlineMinutes = share / 60_000;
      }
      const repository = waiting.shift()!;
      try {
        await syncRepository(repository);
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        const spent = error instanceof RateLimitExhaustedError;
        if (spent) console.warn(`\n${error.message}\nRun again later to continue syncing remaining data.`);
        else failures.push({ repository, stage, error });
        const outOfCalls = spent || RATE_LIMIT_RE.test(error.message);
        if (waiting.length > 0) {
          await note(
            `${repository} stopped at stage "${stage}": ${error.message.split("\n")[0]}; ` +
              (outOfCalls ? `not synced this run: ${waiting.join(", ")}` : `going on with ${waiting.join(", ")}`),
          );
        }
        if (outOfCalls) break;
      }
    }
  } finally {
    deadlineAt = null;
  }
  if (failures.length > 0) throw new StatsSyncError(failures);
  await printSummary(options.repositories);
}
