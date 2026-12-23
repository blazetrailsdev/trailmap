import { env } from "@blazetrails/ruby-compat";
import type { RunStep } from "./release.ts";

/**
 * What GitHub knows of a trails release that neither npm nor ringo's log says.
 * Read over the REST API, with `GH_TOKEN` when there is one. Without it GitHub
 * allows 60 requests an hour, so every read is kept for a minute.
 */
const REPO = "blazetrailsdev/trails";
const TRAILMAP = "blazetrailsdev/trailmap";
const WEB = `https://github.com/${REPO}`;
export const GITHUB_CACHE_MS = 60_000;
export const GITHUB_TIMEOUT_MS = 8_000;
/** How long a merged release's next workflow run may take to appear before the page stops waiting for it. */
export const WORKFLOW_WAIT_MS = 15 * 60_000;
const MANIFESTS_MAX = 40;

interface WorkflowRun {
  id: number;
  event: string;
  status: string;
  conclusion: string | null;
  head_sha: string;
  html_url: string;
  updated_at: string;
}

let cache = new Map<string, { at: number; body?: unknown; problem?: Error }>();

/** Forget every cached read (tests). */
export function clearGithubCache(): void {
  cache = new Map();
}

async function github<T>(path: string, keepMs = GITHUB_CACHE_MS, repo = REPO): Promise<T> {
  const url = `${String(env.GITHUB_API || "https://api.github.com").replace(/\/+$/, "")}/repos/${repo}/${path}`;
  const kept = cache.get(url);
  // A failure is kept a minute too, or a page polling through a rate limit would spend the next one.
  if (kept && Date.now() - kept.at < (kept.problem ? GITHUB_CACHE_MS : keepMs)) {
    if (kept.problem) throw kept.problem;
    return kept.body as T;
  }
  if (cache.size > 500) cache.clear();
  try {
    const body = await ask(url, path);
    cache.set(url, { at: Date.now(), body });
    return body as T;
  } catch (error) {
    cache.set(url, { at: Date.now(), problem: error as Error });
    throw error;
  }
}

async function ask(url: string, path: string): Promise<unknown> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    headers: {
      accept: "application/vnd.github+json",
      "user-agent": "trailmap",
      ...(env.GH_TOKEN ? { authorization: `Bearer ${env.GH_TOKEN}` } : {}),
    },
  });
  if (!response.ok) throw Object.assign(new Error(`GitHub answered ${response.status} for ${path.split("?")[0]}`), { status: response.status });
  return response.json();
}

export interface MainCi {
  state: "green" | "red" | "running" | "unknown";
  /** Finished runs in a row, newest first, that are red. `main` is red while this is above 0. */
  redStreak: number;
  url: string;
  /** The newest finished run, which says more than "running" on a busy `main`. */
  last?: { state: "green" | "red"; sha: string; url: string; at: string } | null;
}

/** `main`'s CI from ci.yml's runs, newest first. A cancelled run says nothing either way, as in ringo's `main_run`. */
export function mainCiFrom(runs: WorkflowRun[], head: string): MainCi {
  const told = runs.filter((run) => run.event === "push" || run.event === "schedule");
  const finished = told.filter((run) => run.status === "completed" && run.conclusion !== "cancelled" && run.conclusion !== "skipped");
  const green = finished.findIndex((run) => run.conclusion === "success");
  const redStreak = green === -1 ? finished.length : green;
  const own = told.find((run) => run.head_sha === head);
  // A push whose run GitHub has not made yet is about to run.
  let state: MainCi["state"] = "running";
  if (own?.status === "completed") state = !finished.includes(own) ? "unknown" : own.conclusion === "success" ? "green" : "red";
  const url = own?.html_url ?? `${WEB}/actions/workflows/ci.yml?query=branch%3Amain`;
  if (state !== "running") return { state, redStreak, url };
  const done = finished[0];
  const last = done === undefined ? null : { state: done.conclusion === "success" ? ("green" as const) : ("red" as const), sha: done.head_sha, url: done.html_url, at: done.updated_at };
  return { state, redStreak, url, last };
}

/** One answer, or why GitHub did not give it. */
export type Read<T> = { value: T; problem: null } | { value: null; problem: string };

async function read<T>(ask: Promise<T>): Promise<Read<T>> {
  try {
    return { value: await ask, problem: null };
  } catch (error) {
    return { value: null, problem: (error as Error).message };
  }
}

export interface CommitSummary {
  count: number;
  url: string;
  /** How many of the commits the summary read: GitHub's compare gives at most a page of them. */
  read: number;
  feats: number;
  fixes: number;
  /** The conventional-commit scopes that name a package under packages/, most commits first. */
  packages: string[];
}

export interface ReleasePlan {
  commits: Read<CommitSummary>;
  added: Read<string[]>;
  ci: Read<MainCi>;
  /** Whether `v<version>` is already a tag; null when no version was asked about. */
  tagged: Read<boolean | null>;
}

const SUBJECT = /^(\w+)(?:\(([^)]+)\))?!?:/;

/** feat/fix counts and the scopes touched, from conventional-commit subjects. */
export function commitSummary(messages: string[], packageNames: Set<string>): Pick<CommitSummary, "feats" | "fixes" | "packages"> {
  const scopes = new Map<string, number>();
  let feats = 0;
  let fixes = 0;
  for (const message of messages) {
    const subject = SUBJECT.exec(message.split("\n")[0] ?? "");
    if (subject === null) continue;
    if (subject[1] === "feat") feats++;
    if (subject[1] === "fix") fixes++;
    for (const scope of (subject[2] ?? "").split(",").map((s) => s.trim()).filter((s) => packageNames.has(s))) scopes.set(scope, (scopes.get(scope) ?? 0) + 1);
  }
  const packages = [...scopes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([scope]) => scope);
  return { feats, fixes, packages };
}

/**
 * What a release started now would ship: the commits since `last`'s tag, the
 * public packages no release has carried (`released` is the ones some release
 * has, scope dropped), and `main` head's CI.
 */
export async function releasePlan(last: string | null, released: Set<string>, version: string | null = null): Promise<ReleasePlan> {
  const head = github<{ sha: string }>("commits/main").then((commit) => commit.sha);
  const dirs = head.then((sha) => github<{ name: string; type: string }[]>(`contents/packages?ref=${sha}`));
  const commitsSince = async () => {
    if (last === null) throw new Error("no earlier release to count from");
    const compare = await github<{ total_commits: number; commits?: { commit: { message: string } }[] }>(`compare/v${encodeURIComponent(last)}...${await head}?per_page=100`);
    const messages = (compare.commits ?? []).map((c) => c.commit.message);
    const names = await dirs.then((entries) => new Set(entries.filter((e) => e.type === "dir").map((e) => e.name))).catch(() => new Set<string>());
    return { count: compare.total_commits, url: `${WEB}/compare/v${encodeURIComponent(last)}...main`, read: messages.length, ...commitSummary(messages, names) };
  };
  const tagOf = async (): Promise<boolean | null> => (version === null ? null : (await tagCommit(version)) !== null);
  const mainCi = async () => {
    const runs = await github<{ workflow_runs: WorkflowRun[] }>("actions/workflows/ci.yml/runs?branch=main&per_page=50");
    return mainCiFrom(runs.workflow_runs, await head);
  };
  const [commits, added, ci, tagged] = await Promise.all([read(commitsSince()), read(Promise.all([head, dirs]).then(([sha, entries]) => newPackages(sha, entries, released))), read(mainCi()), read(tagOf())]);
  return { commits, added, ci, tagged };
}

/** The public packages at `sha` that are not in `released`, by name, scope dropped. */
async function newPackages(sha: string, entries: { name: string; type: string }[], released: Set<string>): Promise<string[]> {
  // A directory named as a released package is that package; only the others'
  // manifests are read, for their names and whether they are private.
  const unknown = entries.filter((entry) => entry.type === "dir" && !released.has(entry.name));
  if (unknown.length > MANIFESTS_MAX) throw new Error(`${unknown.length} directories under packages/ match no released package`);
  const names = await Promise.all(
    unknown.map(async ({ name: dir }) => {
      // A commit's file never changes, so it is kept for as long as the process runs.
      const file = await github<{ content: string }>(`contents/packages/${encodeURIComponent(dir)}/package.json?ref=${sha}`, Infinity);
      const bytes = Uint8Array.from(atob(file.content.replace(/\s/g, "")), (c) => c.charCodeAt(0));
      const manifest = JSON.parse(new TextDecoder().decode(bytes)) as { name: string; private?: boolean };
      return manifest.private === true ? null : manifest.name.replace(/^@blazetrails\//, "");
    }),
  );
  return names.filter((name): name is string => name !== null && !released.has(name)).sort();
}

/** A workflow run as a step state: cancelled and timed out are failures here, since nothing was tagged or published. */
function stateOf(run: WorkflowRun): RunStep["state"] {
  if (run.status !== "completed") return "running";
  return run.conclusion === "success" ? "ok" : "failed";
}

/** A commit's check runs as the CI step's state: running until every one finishes, then ok unless one failed. */
function checksOf(runs: WorkflowRun[]): { state: RunStep["state"]; red: boolean } {
  const red = runs.some((run) => run.status === "completed" && !["success", "skipped", "neutral"].includes(run.conclusion ?? ""));
  if (red) return { state: "running", red };
  return { state: runs.length > 0 && runs.every((run) => run.status === "completed") ? "ok" : "running", red };
}

/** The commit `v<version>` names now, or null when there is no such tag. A tag can move: v0.1.0-alpha0.17's did. */
export async function tagCommit(version: string): Promise<string | null> {
  try {
    const { object } = await github<{ object: { sha: string; type: string } }>(`git/ref/tags/v${encodeURIComponent(version)}`);
    if (object.type !== "tag") return object.sha;
    return (await github<{ object: { sha: string } }>(`git/tags/${object.sha}`)).object.sha;
  } catch (error) {
    if ((error as { status?: number }).status === 404) return null;
    throw error;
  }
}

/** The start of release-tag.yml's error for a commit on which a public package is not at the release version. */
const NOT_LOCKSTEP = /^not at (\S+), so not a lockstep release: (.+)$/m;

/**
 * Why release-tag.yml refused to tag `sha`: the packages that are not at the
 * release version, or null when that is not what stopped it. GitHub keeps only
 * the first line of a workflow's error, so the list can be short.
 */
export async function tagRefusal(sha: string): Promise<string[] | null> {
  const runs = await github<{ workflow_runs: WorkflowRun[] }>(`actions/workflows/release-tag.yml/runs?head_sha=${encodeURIComponent(sha)}&per_page=1`);
  const run = runs.workflow_runs[0];
  if (run === undefined || run.status !== "completed" || run.conclusion === "success") return null;
  const { jobs } = await github<{ jobs: { id: number; conclusion: string | null }[] }>(`actions/runs/${run.id}/jobs`);
  // A job's id is its check run's.
  const job = jobs.find((j) => j.conclusion === "failure");
  if (job === undefined) return null;
  const notes = await github<{ message: string }[]>(`check-runs/${job.id}/annotations`);
  return notes.map((note) => strayPackages(note.message)).find((names) => names !== null) ?? null;
}

/** The packages a lockstep refusal names, or null for any other text. */
export function strayPackages(text: string): string[] | null {
  const match = NOT_LOCKSTEP.exec(text);
  return match === null ? null : match[2]!.trim().split(/\s+/).map((file) => file.replace(/^packages\/|\/package\.json$/g, ""));
}

export interface BumpPull {
  number: number;
  /** The rc's commit the PR pins, from ringo's title for it; null once it pins the release. */
  rc: string | null;
  checks: "green" | "red" | "running";
}

/** trailmap's open bump PR for `version`, the smoke test of its release candidate, or null when none is open. */
export async function bumpPull(version: string): Promise<BumpPull | null> {
  const pulls = await github<{ number: number; title: string; head: { sha: string } }[]>(
    `pulls?state=open&head=blazetrailsdev:bump/v${encodeURIComponent(version)}`,
    GITHUB_CACHE_MS,
    TRAILMAP,
  );
  const pull = pulls[0];
  if (pull === undefined) return null;
  const { check_runs } = await github<{ check_runs: WorkflowRun[] }>(`commits/${pull.head.sha}/check-runs?per_page=100`, GITHUB_CACHE_MS, TRAILMAP);
  const { state, red } = checksOf(check_runs);
  return { number: pull.number, rc: /-rc\.g([0-9a-f]{7,40})\b/.exec(pull.title)?.[1] ?? null, checks: red ? "red" : state === "ok" ? "green" : "running" };
}

interface Pull {
  state: string;
  merged: boolean;
  merge_commit_sha: string | null;
  merged_at: string | null;
  closed_at: string | null;
  head: { sha: string };
}

const pullOf = (number: number): Promise<Pull> => github<Pull>(`pulls/${number}`);

const headChecks = async (sha: string): Promise<{ state: RunStep["state"]; red: boolean }> =>
  checksOf((await github<{ check_runs: WorkflowRun[] }>(`commits/${encodeURIComponent(sha)}/check-runs?per_page=100`)).check_runs);

/**
 * The release PR's head commit now and that commit's checks, or null once the
 * PR is not open. ringo's log is of the head it last watched, and a fix pushed
 * while the PR waits for its merge moves past it.
 */
export async function openPull(number: number): Promise<{ head: string; state: RunStep["state"]; red: boolean } | null> {
  const pull = await pullOf(number);
  return pull.state === "open" ? { head: pull.head.sha, ...(await headChecks(pull.head.sha)) } : null;
}

/**
 * `steps` with what GitHub says once ringo has stopped watching (at `endedAt`).
 * The release PR decides the status: open, its CI step is the head commit's
 * checks and the release is going; closed unmerged, the merge failed; merged,
 * CI is ok and Tag (release-tag.yml on the merge commit) and Publish
 * (release.yml on the `v<version>` tag) follow. A Tag or Publish the log ended
 * well is the log's; one it ended badly can have been finished since, by a
 * second PR or a re-run, so the tag itself and the tag's newest run decide.
 *
 * The CI step's red is "being worked" only when `known.worked`: the log
 * names an agent started on the PR. A runner that exited before it could start
 * one leaves the red to the operator, and says so.
 *
 * `going` is whether the release is still moving: the PR is open, a workflow is
 * running, or the next one is due and has not appeared within
 * `WORKFLOW_WAIT_MS`. `endedAt` is when it stopped: the PR closed, or publish
 * finished; null while it is going or when nothing says. `sha` is the merge
 * commit, which a log that ended before the merge does not have.
 */
export async function followOnGithub(
  steps: RunStep[],
  version: string,
  known: { sha: string | null; pr: number | null; endedAt: number; worked?: boolean },
): Promise<{ steps: RunStep[]; going: boolean; endedAt: number | null; head?: string; sha?: string }> {
  const open = (key: string): boolean => steps.some((step) => step.key === key && !step.ended);
  const set = (from: RunStep[], key: string, change: Partial<RunStep>): RunStep[] => from.map((step) => (step.key === key ? overridden(step, change) : step));
  const unfinished = (key: string): boolean => steps.some((step) => step.key === key && !(step.ended && step.state !== "failed"));
  const tagKey = steps.some((step) => step.key === "tag") ? "tag" : "release-tag";
  if (!unfinished(tagKey) && !unfinished("release")) return { steps, going: false, endedAt: null };
  let { sha, endedAt: movedAt } = known;
  if (known.pr !== null && (sha === null || steps.some((step) => step.key === "checks" && step.state !== "ok"))) {
    const pull = await pullOf(known.pr);
    if (!pull.merged) {
      if (pull.state === "closed") return { steps: set(steps, "merge", { state: "failed", note: "the PR was closed unmerged" }), going: false, endedAt: Date.parse(pull.closed_at ?? "") || null };
      const { state, red } = await headChecks(pull.head.sha);
      const note = !red ? "the release PR's checks" : known.worked === false ? "red, no agent is on it" : "red, being worked";
      const followed = set(steps, "checks", { state, note });
      return { steps: set(followed, "merge", { state: "pending" }), going: true, endedAt: null, head: pull.head.sha };
    }
    steps = set(steps, "checks", { state: "ok", note: "the release PR's checks" });
    steps = set(steps, "merge", { state: "ok" });
    sha ??= pull.merge_commit_sha;
    movedAt = Math.max(movedAt, Date.parse(pull.merged_at ?? "") || 0);
  }
  // A tag run that ended before it found the merge commit has no sha, but its version can have been tagged since.
  const tagged = unfinished(tagKey) && (sha !== null || tagKey === "tag") ? await tagCommit(version) : null;
  if (sha === null && tagged === null) return { steps, going: false, endedAt: null };
  const runsOf = async (workflow: string, query: string): Promise<WorkflowRun | undefined> =>
    (await github<{ workflow_runs: WorkflowRun[] }>(`actions/workflows/${workflow}/runs?${query}&per_page=1`)).workflow_runs[0];
  const [tag, publish] = await Promise.all([
    open("release-tag") && sha !== null ? runsOf("release-tag.yml", `head_sha=${encodeURIComponent(sha)}`) : undefined,
    unfinished("release") ? runsOf("release.yml", `branch=${encodeURIComponent(`v${version}`)}`) : undefined,
  ]);
  const followed = steps.map((step): RunStep => {
    if (step.key === tagKey && tagged !== null && step.state !== "ok") return overridden(step, { state: "ok", note: `v${version} is on ${tagged.slice(0, 7)}` });
    if (step.key === "release" && step.state === "failed" && publish !== undefined) return overridden(step, { state: stateOf(publish), url: publish.html_url });
    if (step.ended) return step;
    if (step.key === "merge") return overridden(step, { state: "ok" });
    const run = step.key === "release-tag" ? tag : step.key === "release" ? publish : undefined;
    return run === undefined ? step : overridden(step, { state: stateOf(run), url: run.html_url });
  });
  if (tag !== undefined) movedAt = Math.max(movedAt, Date.parse(tag.updated_at) || 0);
  const running = [tag, publish].some((run) => run !== undefined && run.status !== "completed");
  const tagFailed = followed.some((step) => (step.key === "release-tag" || step.key === "tag") && step.state === "failed" && (step.ended || step.url !== undefined));
  const due = open("release") && publish === undefined && !tagFailed && Date.now() - movedAt < WORKFLOW_WAIT_MS;
  const endedAt = publish?.status === "completed" ? Date.parse(publish.updated_at) || null : null;
  return { steps: followed, going: running || due, endedAt, ...(sha === null ? {} : { sha }) };
}

/** `step` with GitHub's `change`: a state GitHub replaced loses the log's times, which were the replaced state's. */
function overridden(step: RunStep, change: Partial<RunStep>): RunStep {
  const next = { ...step, ...change };
  if (next.state !== step.state) {
    delete next.startedAt;
    delete next.endedAt;
  }
  return next;
}

/**
 * The next release in a line: how many commits `main` has since `last`'s tag,
 * and `main` head's CI. `releasePlan`'s reads of the same, without the
 * package reads the line never shows.
 */
export async function nextRelease(last: string | null): Promise<Pick<ReleasePlan, "ci"> & { commits: Read<{ count: number; url: string }> }> {
  const head = github<{ sha: string }>("commits/main").then((commit) => commit.sha);
  const commitsSince = async () => {
    if (last === null) throw new Error("no earlier release to count from");
    const compare = await github<{ total_commits: number }>(`compare/v${encodeURIComponent(last)}...${await head}?per_page=1`);
    return { count: compare.total_commits, url: `${WEB}/compare/v${encodeURIComponent(last)}...main` };
  };
  const mainCi = async () => {
    const [runs, sha] = await Promise.all([github<{ workflow_runs: WorkflowRun[] }>("actions/workflows/ci.yml/runs?branch=main&per_page=50"), head]);
    return mainCiFrom(runs.workflow_runs, sha);
  };
  const [commits, ci] = await Promise.all([read(commitsSince()), read(mainCi())]);
  return { commits, ci };
}

/** The module's constant, as the autoloader names it from the file. */
export const ReleaseGithub = { bumpPull, commitSummary, followOnGithub, mainCiFrom, nextRelease, openPull, releasePlan, strayPackages, tagCommit, tagRefusal };
