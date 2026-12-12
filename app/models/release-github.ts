import { env } from "@blazetrails/ruby-compat";
import type { RunStep } from "./release.ts";

/**
 * What GitHub knows of a trails release that neither npm nor ringo's log says.
 * Read over the REST API, with `GH_TOKEN` when there is one. Without it GitHub
 * allows 60 requests an hour, so every read is kept for a minute.
 */
const REPO = "blazetrailsdev/trails";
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

async function github<T>(path: string, keepMs = GITHUB_CACHE_MS): Promise<T> {
  const url = `${String(env.GITHUB_API || "https://api.github.com").replace(/\/+$/, "")}/repos/${REPO}/${path}`;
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
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${path.split("?")[0]}`);
  return response.json();
}

export interface MainCi {
  state: "green" | "red" | "running" | "unknown";
  /** Finished runs in a row, newest first, that are red. `main` is red while this is above 0. */
  redStreak: number;
  url: string;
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
  return { state, redStreak, url: own?.html_url ?? `${WEB}/actions/workflows/ci.yml?query=branch%3Amain` };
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

export interface ReleasePlan {
  commits: Read<{ count: number; url: string }>;
  added: Read<string[]>;
  ci: Read<MainCi>;
}

/**
 * What a release started now would ship: the commits since `last`'s tag, the
 * public packages no release has carried (`released` is the ones some release
 * has, scope dropped), and `main` head's CI.
 */
export async function releasePlan(last: string | null, released: Set<string>): Promise<ReleasePlan> {
  const head = github<{ sha: string }>("commits/main").then((commit) => commit.sha);
  const commitsSince = async () => {
    if (last === null) throw new Error("no earlier release to count from");
    const compare = await github<{ total_commits: number }>(`compare/v${encodeURIComponent(last)}...${await head}?per_page=1`);
    return { count: compare.total_commits, url: `${WEB}/compare/v${encodeURIComponent(last)}...main` };
  };
  const mainCi = async () => {
    const runs = await github<{ workflow_runs: WorkflowRun[] }>("actions/workflows/ci.yml/runs?branch=main&per_page=50");
    return mainCiFrom(runs.workflow_runs, await head);
  };
  const [commits, added, ci] = await Promise.all([read(commitsSince()), read(head.then((sha) => newPackages(sha, released))), read(mainCi())]);
  return { commits, added, ci };
}

/** The public packages at `sha` that are not in `released`, by name, scope dropped. */
async function newPackages(sha: string, released: Set<string>): Promise<string[]> {
  const entries = await github<{ name: string; type: string }[]>(`contents/packages?ref=${sha}`);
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

/**
 * `steps` with what GitHub says of the steps ringo's log has no end for, once
 * ringo has stopped watching (at `endedAt`): the merge, from the PR; Tag, from
 * the release-tag.yml run on the merge commit; Publish, from the release.yml
 * run on the `v<version>` tag. A step the log ended is the log's.
 *
 * `going` is whether the release is still moving: a workflow is running, or the
 * next one is due and has not appeared within `WORKFLOW_WAIT_MS`.
 */
export async function followOnGithub(
  steps: RunStep[],
  version: string,
  known: { sha: string | null; pr: number | null; endedAt: number },
): Promise<{ steps: RunStep[]; going: boolean }> {
  const open = (key: string): boolean => steps.some((step) => step.key === key && !step.ended);
  const still = { steps, going: false };
  if (!open("release-tag") && !open("release")) return still;
  let { sha, endedAt: movedAt } = known;
  if (sha === null) {
    if (known.pr === null) return still;
    const pull = await github<{ merged: boolean; merge_commit_sha: string | null; merged_at: string | null }>(`pulls/${known.pr}`);
    if (!pull.merged || pull.merge_commit_sha === null) return still;
    sha = pull.merge_commit_sha;
    movedAt = Math.max(movedAt, Date.parse(pull.merged_at ?? "") || 0);
  }
  const runsOf = async (workflow: string, query: string): Promise<WorkflowRun | undefined> =>
    (await github<{ workflow_runs: WorkflowRun[] }>(`actions/workflows/${workflow}/runs?${query}&per_page=1`)).workflow_runs[0];
  const [tag, publish] = await Promise.all([
    open("release-tag") ? runsOf("release-tag.yml", `head_sha=${encodeURIComponent(sha)}`) : undefined,
    open("release") ? runsOf("release.yml", `branch=${encodeURIComponent(`v${version}`)}`) : undefined,
  ]);
  const followed = steps.map((step): RunStep => {
    if (step.ended) return step;
    if (step.key === "merge") return { ...step, state: "ok" };
    const run = step.key === "release-tag" ? tag : step.key === "release" ? publish : undefined;
    return run === undefined ? step : { ...step, state: stateOf(run), url: run.html_url };
  });
  if (tag !== undefined) movedAt = Math.max(movedAt, Date.parse(tag.updated_at) || 0);
  const running = [tag, publish].some((run) => run !== undefined && run.status !== "completed");
  const tagFailed = followed.some((step) => (step.key === "release-tag" || step.key === "tag") && step.state === "failed" && (step.ended || step.url !== undefined));
  const due = open("release") && publish === undefined && !tagFailed && Date.now() - movedAt < WORKFLOW_WAIT_MS;
  return { steps: followed, going: running || due };
}

/** The module's constant, as the autoloader names it from the file. */
export const ReleaseGithub = { mainCiFrom, releasePlan, followOnGithub };
