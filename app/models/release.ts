import { env } from "@blazetrails/ruby-compat";
import { hasStatsDatabase } from "../../config/database.ts";
import { PullRequest } from "./pull-request.ts";

/**
 * A trails release, as `/releases` shows it: one lockstep npm version of every
 * public `@blazetrails/*` package.
 *
 * Three sources, none of them trailmap's own:
 *
 * - **npm** is the record of what was released. The `blazetrails` org lists
 *   every package; each package's abbreviated packument lists its versions;
 *   `@blazetrails/trails`' full packument dates each version. A release is a
 *   version `@blazetrails/trails` has.
 * - **The stats database** (`STATS_DB`, optional) holds every merged trails
 *   PR. A release PR is titled `chore(release): v<version>`, and its merge
 *   commit is the commit `release-tag.yml` tags, so it gives the PR and sha.
 * - **ringo** runs a release in a tmux window, as it runs a deploy, and keeps
 *   its runs (`/api/releases`, `ReleaseRun`); the run page reads its log.
 */
export interface Release {
  version: string;
  /** When npm published `@blazetrails/trails` at this version. */
  publishedAt: string | null;
  pr: number | null;
  /** The release PR's merge commit, which the `v<version>` tag names. */
  sha: string | null;
  /** Every package npm has at this version, scope dropped, sorted. */
  packages: string[];
  /** Of `packages`, those whose first npm version this is. */
  added: string[];
}

/** One row of ringo's `/api/releases`, as `/api/deploys` is one of a deploy. */
export interface ReleaseRun {
  id: string;
  /** `release`, or `tag` for a "Tag & push by hand" run. */
  kind?: string;
  version: string;
  status: string;
  started: string;
  seconds: number;
  logFile?: string;
  /** ringo sends the PR's URL; `withPrNumber` makes it the number. */
  pr?: string | number;
  error?: string;
  /** The run's tmux pane while it runs, which the page drives as a terminal. */
  pane?: string;
  /** How ringo's runner exited, once it has. */
  exitCode?: number;
  finished?: string;
  /** The step a failed run's log says failed, as ringo recorded it. */
  failedStep?: string;
  /** Whether ringo will resume this run from the step after the last that succeeded. */
  resumable?: boolean;
}

/** Whether a row is a day ringo's daily release ran nothing, skipped or refused a start: it has no pane, log or steps, and `error` says why. */
export function isSkip(run: Pick<ReleaseRun, "status">): boolean {
  return run.status === "skipped" || run.status === "start-failed";
}

/**
 * The rows `/releases` lists, in ringo's order: the newest `limit` runs but for
 * `active`, and the newest `limit` skipped days among them. Each is counted
 * apart, so a week of skips hides no run that needs resuming.
 */
export function recentRuns<T extends Pick<ReleaseRun, "status">>(listed: T[], active: T | null, limit = 5): T[] {
  const rest = listed.filter((run) => run !== active);
  const shown = new Set([...rest.filter((run) => !isSkip(run)).slice(0, limit), ...rest.filter(isSkip).slice(0, limit)]);
  return rest.filter((run) => shown.has(run));
}

export const RELEASE_SCOPE = "@blazetrails";
/** The package whose versions ARE the releases: `release-tag.yml` reads its version. */
export const RELEASE_ANCHOR = "@blazetrails/trails";
/** How long one read of npm is reused. A page load costs ~75 registry requests. */
export const NPM_CACHE_MS = 5 * 60_000;
export const NPM_TIMEOUT_MS = 8_000;
/** How long an npm login or 2FA link lasts once issued. */
export const NPM_LINK_MS = 5 * 60_000;

/** A version `release:version` accepts: `major.minor.patch[-pre]`. */
export const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;

export function npmRegistry(): string {
  return String(env.NPM_REGISTRY || "https://registry.npmjs.org").replace(/\/+$/, "");
}

/**
 * The version after `version`: its last number plus one, so
 * `0.1.0-alpha0.8` gives `0.1.0-alpha0.9` and `1.2.3` gives `1.2.4`.
 */
export function nextVersion(version: string | null): string {
  if (version === null) return "0.1.0-alpha0.1";
  const match = /^(.*?)(\d+)$/.exec(version);
  return match ? `${match[1]}${Number(match[2]) + 1}` : version;
}

/** `chore(release): v0.1.0-alpha0.8` → `0.1.0-alpha0.8`, or null for any other title. */
export function releaseTitleVersion(title: string | null): string | null {
  const match = /^chore\(release\): v(\S+?)(?: \(#\d+\))?$/.exec(title ?? "");
  return match && VERSION_RE.test(match[1]!) ? match[1]! : null;
}

interface Catalog {
  /** Version → publish time, from the anchor package. */
  times: Record<string, string>;
  /** Package (scope dropped) → its versions in publish order. */
  versions: Map<string, string[]>;
  /** Packages whose versions npm did not give on this read: they are missing from every count. */
  unread: string[];
  /** Set when npm could not be read and this is an older read, kept: when that read was taken. */
  staleSince: string | null;
}

/** The last good read, and the versions it was already re-read for (`npmCatalog`'s `wanted`). */
let cached: { registry: string; at: number; catalog: Catalog; soughtFor: Set<string> } | null = null;

/** Forget the cached npm read, so the next one asks the registry (tests). */
export function clearNpmCache(): void {
  cached = null;
}

async function getJson(url: string, accept?: string): Promise<unknown> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(NPM_TIMEOUT_MS),
    ...(accept ? { headers: { accept } } : {}),
  });
  if (!response.ok) throw new Error(`npm answered ${response.status} for ${new URL(url).pathname}`);
  return response.json();
}

/**
 * Every package in the scope and its versions, read from npm and kept for
 * `NPM_CACHE_MS`. One package npm will not give (a 404, a 429, a timeout) is
 * left out and named in `unread`, not allowed to blank the history; when the
 * org list or the anchor cannot be read, the last good read is served, marked
 * stale, and only with none does this throw. `wanted` re-reads a fresh cache
 * that lacks that version, at most once per cache life.
 */
export async function npmCatalog(wanted?: string): Promise<Catalog> {
  const registry = npmRegistry();
  const kept = cached && cached.registry === registry ? cached : null;
  // `wanted` is a version a run says it just published: a fresh read that
  // lacks it may be from before the publish, so it is read again. Once per
  // cache life: a read made for that version and still without it (registry
  // lag, the anchor unread) is kept until it expires like any other, so a
  // page polled every few seconds does not re-read npm on every view.
  const anchor = RELEASE_ANCHOR.slice(RELEASE_SCOPE.length + 1);
  const satisfied =
    wanted === undefined ||
    (kept?.catalog.versions.get(anchor) ?? []).includes(wanted) ||
    kept?.soughtFor.has(wanted) === true;
  if (kept && satisfied && Date.now() - kept.at < NPM_CACHE_MS) return kept.catalog;
  try {
    const catalog = await readCatalog(registry);
    cached = { registry, at: Date.now(), catalog, soughtFor: new Set(wanted === undefined ? [] : [wanted]) };
    return catalog;
  } catch (error) {
    if (kept === null) throw error;
    // A failed re-read counts as the one this cache life allows, or a down npm
    // would cost every view a full timeout.
    if (wanted !== undefined) kept.soughtFor.add(wanted);
    return { ...kept.catalog, staleSince: new Date(kept.at).toISOString() };
  }
}

async function readCatalog(registry: string): Promise<Catalog> {
  const org = (await getJson(`${registry}/-/org/${RELEASE_SCOPE.slice(1)}/package`)) as Record<string, string>;
  const names = Object.keys(org).filter((name) => name.startsWith(`${RELEASE_SCOPE}/`));
  const anchor = (await getJson(`${registry}/${encodeURIComponent(RELEASE_ANCHOR)}`)) as { time?: Record<string, string> };
  const docs = await Promise.allSettled(
    names.map(async (name) => {
      const doc = (await getJson(
        `${registry}/${encodeURIComponent(name)}`,
        "application/vnd.npm.install-v1+json",
      )) as { versions?: Record<string, unknown> };
      return [name.slice(RELEASE_SCOPE.length + 1), Object.keys(doc.versions ?? {})] as const;
    }),
  );
  const times = { ...(anchor.time ?? {}) };
  delete times.created;
  delete times.modified;
  const versions = new Map<string, string[]>();
  const unread: string[] = [];
  docs.forEach((doc, i) => {
    if (doc.status === "fulfilled") versions.set(doc.value[0], doc.value[1]);
    else unread.push(names[i]!.slice(RELEASE_SCOPE.length + 1));
  });
  return { times, versions, unread: unread.sort(), staleSince: null };
}

/** Release PRs from the stats database, by version; empty without one (`hasStatsDatabase`). */
export async function releasePullRequests(): Promise<Map<string, { pr: number; sha: string | null }>> {
  const byVersion = new Map<string, { pr: number; sha: string | null }>();
  if (!hasStatsDatabase()) return byVersion;
  const rows = await PullRequest.where({ repository: "blazetrailsdev/trails" }).where("title LIKE ?", "chore(release): v%").toArray();
  for (const row of rows) {
    const version = releaseTitleVersion(row.title);
    if (version !== null && row.merged_at) byVersion.set(version, { pr: row.number, sha: row.merge_commit_sha });
  }
  return byVersion;
}

/** Every release npm has, newest first, with its PR and sha where the stats database knows them. */
export function releasesFrom(catalog: Pick<Catalog, "times" | "versions">, prs: Map<string, { pr: number; sha: string | null }>): Release[] {
  const anchorName = RELEASE_ANCHOR.slice(RELEASE_SCOPE.length + 1);
  const anchorVersions = (catalog.versions.get(anchorName) ?? Object.keys(catalog.times)).filter((v) =>
    VERSION_RE.test(v) && !v.startsWith("0.0.0"),
  );
  const released = new Set(anchorVersions);
  // A package's first RELEASE, not its first version: most were created by a
  // `0.0.0-stage` placeholder publish before any release carried them.
  const firstRelease = new Map([...catalog.versions].map(([name, vs]) => [name, vs.find((v) => released.has(v))]));
  return anchorVersions
    .map((version) => {
      const packages = [...catalog.versions].filter(([, vs]) => vs.includes(version)).map(([name]) => name).sort();
      const added = packages.filter((name) => firstRelease.get(name) === version);
      const pr = prs.get(version);
      return { version, publishedAt: catalog.times[version] ?? null, pr: pr?.pr ?? null, sha: pr?.sha ?? null, packages, added };
    })
    .sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));
}

/**
 * ringo's steps (btwebooks `webhook/releases.go`, `releaseScript`), by the
 * names its markers carry, in its script's order. The log decides the order a
 * run is drawn in; this says only what is still to come, and what to call it.
 */
export const RELEASE_STEPS = [
  ["checkout", "Checkout", "a clean worktree of origin/main"],
  ["install", "Install", "pnpm install"],
  ["bootstrap-dry-run", "Pre-flight", "release:bootstrap --dry-run on main: which packages npm does not have yet"],
  ["bootstrap", "Bootstrap", "publish the packages npm does not have yet; npm asks for your approval, and one can cover them all"],
  ["version", "Version", "release:version sets every package to the new version"],
  ["commit", "Commit", "the version commit"],
  ["push", "Push", "to the release/v<version> branch"],
  ["pr", "Release PR", "gh pr create"],
  ["rc-publish", "Release candidate", "release.yml publishes the release branch's head as an rc"],
  ["bump", "trailmap bump", "trailmap's draft bump PR, pinned to the rc"],
  ["checks", "CI", "the release PR's checks; red starts an agent on the PR, or waits for main when main is red too"],
  ["merge", "Merge", "you merge the PR on GitHub"],
  ["release-tag", "Tag", "release-tag.yml tags the merge commit"],
  ["release", "Publish", "release.yml publishes to npm"],
  ["consumer", "trailmap", "trailmap's bump PR re-pinned to the release, marked ready, and its checks"],
] as const;

/**
 * The steps only ringo's own script moves, which nothing follows on GitHub once
 * it ends, and which a run without a trailmap checkout (or from before ringo
 * had them) never logs.
 */
const RINGO_ONLY_STEPS = new Set(["rc-publish", "bump", "consumer"]);

/** A "Tag & push by hand" run's one step, and the publish its tag starts. */
export const TAG_STEPS = [
  ["tag", "Tag", "ringo tags the merge commit and pushes the tag"],
  ["release", "Publish", "release.yml publishes to npm"],
] as const;

export type StepState = "pending" | "running" | "ok" | "failed" | "skipped";

export interface RunStep {
  key: string;
  label: string;
  note: string;
  state: StepState;
  /** Whether the log says how the step ended (ok, fail or skip). */
  ended: boolean;
  /** The workflow run the state came from, when GitHub gave it (`followOnGithub`). */
  url?: string;
  /** The step's own lines of the log, the last `STEP_TAIL` of them. */
  tail: string;
  /** When the step started and ended, from the markers' times; absent from a log without them. */
  startedAt?: number;
  endedAt?: number;
}

const STEP_TAIL = 30;
/** A marker anywhere in a line: ringo's own may be glued to the end of a spinner frame. */
const MARKER = /::release-step ([\w-]+) (start|ok|fail|skip)\b(?: (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)\b)?/;
/** Any ringo marker, which a step's log never shows. */
const ANY_MARKER = /::release-[\w-]+(?: \S+)*/g;
/** Any marker but bootstrap-packages.sh's `::release-time`, which `npmPrompt` reads. */
const ANY_MARKER_BUT_TIME = /::release-(?!time\b)[\w-]+(?: \S+)*/g;
/** bootstrap-packages.sh's time of an npm approval it is about to ask for. */
const TIME_MARKER = /^::release-time (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)$/;
const STATE: Record<string, StepState> = { start: "running", ok: "ok", fail: "failed", skip: "skipped" };
// An OSC sequence ends at BEL or ST (ESC \\) and never runs past its line, so
// an unterminated one cannot swallow the markers after it.
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b\n]*(?:\x07|\x1b\\)?|\x1b[()#][0-9A-Za-z]|\x1b[=>78DEHMNOZc]/g;
/** npm's spinner: braille frames, which carry no text. */
const SPINNER = /[\u2800-\u28ff]/g;

/**
 * One line of the log as a terminal would leave it: escape sequences gone, a
 * `\r` redraw collapsed to its last segment, and spinner frames dropped.
 */
export function cleanLine(raw: string): string {
  const segments = raw.replace(ANSI, "").split("\r").filter((segment) => segment.trim() !== "");
  return (segments.at(-1) ?? "").replace(SPINNER, "").trimEnd();
}

/**
 * The timeline of a run from its log. ringo's script prints
 * `::release-step <step> <start|ok|fail|skip>` around each step; the lines
 * between a step's start and the next marker are that step's. A run that is
 * no longer running cannot have a step still running: it ended there. Steps are
 * in the order their first markers appear, then those still to come.
 *
 * One pass over the log, keeping at most `STEP_TAIL` lines a step, so the
 * work is linear in the log and the memory bounded however long it grows. The
 * log is not cut to its last bytes first, as the screen is: that would drop
 * the markers of the early steps, and with them their states.
 */
export function runSteps(log: string, runStatus: string, kind = "release"): RunStep[] {
  const states = new Map<string, StepState>();
  const times = new Map<string, { startedAt?: number; endedAt?: number }>();
  const lines = new Map<string, string[]>();
  let current: string | null = null;
  const keep = (text: string): void => {
    const line = cleanLine(text.replace(ANY_MARKER, ""));
    if (current === null || line.trim() === "") return;
    let tail = lines.get(current);
    if (tail === undefined) lines.set(current, (tail = []));
    tail.push(line);
    if (tail.length > STEP_TAIL) tail.shift();
  };
  for (const raw of log.replace(ANSI, "").split("\n")) {
    // A marker is read before the line's redraws collapse: a spinner frame
    // drawn over it after a `\r` does not hide it.
    let rest = raw;
    for (let marker = MARKER.exec(rest); marker !== null; marker = MARKER.exec(rest)) {
      keep(rest.slice(0, marker.index));
      states.set(marker[1]!, STATE[marker[2]!]!);
      if (marker[3] !== undefined) {
        const at = Date.parse(marker[3]);
        if (marker[2] === "start") times.set(marker[1]!, { startedAt: at });
        else times.set(marker[1]!, { ...times.get(marker[1]!), endedAt: at });
      }
      current = marker[2] === "start" ? marker[1]! : null;
      rest = rest.slice(marker.index + marker[0].length);
    }
    keep(rest);
  }
  const known = new Map<string, readonly [string, string, string]>((kind === "tag" ? TAG_STEPS : RELEASE_STEPS).map((step) => [step[0], step]));
  // A Map keeps its first insertion's place, so `states` is already in the log's order.
  // A ringo-only step not logged is not still to come once the run has ended,
  // or once the log has reached a step after it.
  const order = [...known.keys()];
  const reached = Math.max(-1, ...[...states.keys()].map((key) => order.indexOf(key)));
  // A run with no trailmap checkout skips the bump, and so never re-pins it.
  const noTrailmap = states.get("bump") === "skipped";
  const toCome = order.filter(
    (key, i) =>
      !states.has(key) && !(RINGO_ONLY_STEPS.has(key) && (runStatus !== "running" || i < reached || (key === "consumer" && noTrailmap))),
  );
  const keys = [...states.keys(), ...toCome];
  return keys.map((key) => {
    const [, label, note] = known.get(key) ?? [key, key, ""];
    const marked = states.get(key) ?? "pending";
    const ended = marked !== "pending" && marked !== "running";
    const state = marked === "running" && runStatus !== "running" ? "failed" : marked;
    return { key, label, note, state, ended, tail: (lines.get(key) ?? []).join("\n").trim(), ...times.get(key) };
  });
}

/**
 * What a run's log says it made: the PR, the merge commit, the panes of the
 * agents started on the PR, trailmap's bump PR (the last one named), and the
 * last `::release-error`. A marker counts anywhere in a line, since one can be
 * glued to a spinner frame; the pane's echo of ringo's script names a shell
 * variable (`$pr`), never a URL or a pane, so it does not match, and quotes an
 * error.
 */
export function runFacts(log: string): {
  pr: number | null;
  sha: string | null;
  agents: string[];
  consumer: number | null;
  error: string | null;
  /** The rc the Release candidate step waits for, and the release.yml run publishing it: the last ones named. */
  rc: string | null;
  rcRun: string | null;
  /** Where a failed run's checkout was kept. */
  worktree: string | null;
} {
  const text = log.replace(ANSI, "").replace(/\r/g, "\n");
  const pr = /::release-pr https:\/\/github\.com\/blazetrailsdev\/trails\/pull\/(\d+)\b/.exec(text);
  const sha = /::release-sha ([0-9a-f]{40})\b/.exec(text);
  const agents = [...text.matchAll(/::release-agent (%\d+)\b/g)].map((match) => match[1]!);
  const consumer = [...text.matchAll(/::release-consumer https:\/\/github\.com\/blazetrailsdev\/trailmap\/pull\/(\d+)\b/g)].at(-1);
  // The pane's echo of the script quotes its error: `echo "::release-error …"`.
  const error = [...text.matchAll(/(?<!")::release-error ([^\n]+)/g)].at(-1);
  const rc = [...text.matchAll(/::release-rc (\d[0-9A-Za-z.-]*-rc\.g[0-9a-f]{7})\b/g)].at(-1);
  // A run link named before the last rc is an earlier attempt's.
  const rcRun = [...text.matchAll(/::release-rc-run (https:\/\/github\.com\/blazetrailsdev\/trails\/actions\/runs\/\d+)\b/g)].filter((match) => rc === undefined || match.index > rc.index).at(-1);
  const worktree = [...text.matchAll(/^::release-worktree (\/\S+)/gm)].at(-1);
  return {
    pr: pr ? Number(pr[1]) : null,
    sha: sha?.[1] ?? null,
    agents: [...new Set(agents)],
    consumer: consumer ? Number(consumer[1]) : null,
    error: error ? error[1]!.trim() : null,
    rc: rc?.[1] ?? null,
    rcRun: rcRun?.[1] ?? null,
    worktree: worktree?.[1] ?? null,
  };
}

/**
 * A run's badge. A step that failed fails the run, whatever ringo still calls
 * it, and is named; and the newest run of a version npm has is published,
 * however ringo's own watch of it ended: the operator can finish a release
 * ringo gave up on. An older run of that version did fail, and says so, but it
 * needs nobody's attention: `newest` is false for it.
 */
export function runBadge(run: Pick<ReleaseRun, "status" | "failedStep" | "kind">, published: boolean, steps: RunStep[] = [], going = false, newest = true): { status: string; text: string } {
  // After the publish, the run still re-pins trailmap's bump PR: that step says
  // whether the release is done.
  const consumer = steps.find((step) => step.key === "consumer");
  if (consumer?.state === "failed") return { status: "failed", text: `published; needs attention: ${consumer.label} failed` };
  if (consumer?.state === "running") return { status: "running", text: `published; ${consumer.label} running` };
  if (published && run.status !== "running") return { status: "success", text: "published" };
  if (steps.some((step) => step.key === "release" && step.state === "ok")) return { status: "success", text: "published" };
  // ringo re-pins trailmap inside Merge, so a failed re-pin leaves Merge
  // started: the re-pin's own logged fail names the step. It ended the run,
  // though the release PR it left open still moves on GitHub, until that PR merges.
  const merged = steps.some((step) => step.key === "merge" && step.state === "ok");
  const repin = merged ? undefined : steps.find((step) => (step.key === "rc-publish" || step.key === "bump") && step.state === "failed" && step.ended);
  if (repin !== undefined) return { status: "failed", text: `failed at ${repin.label}` };
  // ringo is done, but the release is still moving on GitHub (`followOnGithub`).
  // ringo's row names the step it failed at, unless GitHub has since seen that step through.
  const named = run.status !== "running" && run.failedStep !== undefined && run.failedStep !== "" ? run.failedStep : null;
  // Once the release PR merged, a re-pin that failed before it no longer says how the run ended.
  const stopped =
    named === null || steps.some((step) => step.key === named && step.state === "ok") || (merged && (named === "rc-publish" || named === "bump")) ? null : stepLabel(named, run.kind);
  // A runner that was killed (ringo restarted, its pane went, it timed out) logged no fail: the step it was in did not end.
  const killed = run.status === "error" || run.status === "timeout";
  if (going && killed && stopped === null && !merged) {
    const at = steps.find((step) => step.state === "failed" && !step.ended);
    return { status: "running", text: `runner stopped${at === undefined ? "" : ` at ${at.label}`}; the PR is still open` };
  }
  if (going) return { status: "running", text: stopped === null || merged ? "running" : `runner failed at ${stopped}; the PR is still open` };
  // Once the release PR merged, a re-pin that failed before it no longer says how the run ended.
  const failedSteps = steps.filter((step) => step.state === "failed" && !(merged && (step.key === "rc-publish" || step.key === "bump")));
  const failed = failedSteps.at(-1);
  if (failed !== undefined && newest && ["release-tag", "tag", "release"].includes(failed.key)) return { status: "failed", text: `needs attention: ${failed.label} failed` };
  if (failed !== undefined) return { status: "failed", text: `failed at ${failed.label}` };
  // No step says it failed (the index reads no log): ringo's row names it.
  if (stopped !== null) return { status: "failed", text: `failed at ${stopped}` };
  return { status: run.status, text: run.status };
}

/** A step's label, by its key: the key itself for a step this app has no label for. */
export function stepLabel(key: string, kind = "release"): string {
  return (kind === "tag" ? TAG_STEPS : RELEASE_STEPS).find((step) => step[0] === key)?.[1] ?? key;
}

/** A stack trace's frame, which never says why a step failed. */
const STACK_FRAME = /^\s+at\s|^\s*at .+:\d+:\d+\)?$/;

/**
 * Why a failed run failed, for its header: the log's last `::release-error`,
 * else the failed step's last line that is not a stack frame. Null for a run
 * no step of which failed.
 */
export function failureCause(steps: RunStep[], error: string | null): string | null {
  const failed = steps.filter((step) => step.state === "failed").at(-1);
  if (failed === undefined) return null;
  if (error !== null) return error;
  return failed.tail.split("\n").filter((line) => line.trim() !== "" && !STACK_FRAME.test(line)).at(-1)?.trim() ?? null;
}

/**
 * Whether ringo's error is about a release candidate the release PR's head has
 * moved past: it names `-rc.g<sha>`, and the head is another commit.
 */
export function isSuperseded(error: string, head: string | null): boolean {
  const rc = /-rc\.g([0-9a-f]{7,40})\b/.exec(error);
  return rc !== null && head !== null && !head.startsWith(rc[1]!);
}

/**
 * ringo's runner, apart from the PR it opened: null while it runs, else where
 * and when it stopped and with what code.
 */
export function runnerState(run: Pick<ReleaseRun, "status" | "exitCode" | "finished">, steps: RunStep[]): string | null {
  if (run.status === "running") return null;
  const at = steps.filter((step) => step.state === "failed").at(-1) ?? steps.filter((step) => step.ended).at(-1);
  const when = run.finished === undefined ? "" : ` ${utcTime(run.finished)}`;
  // ringo sends 0 for a run it lost, which never exited.
  const code = run.exitCode === undefined || (run.exitCode === 0 && run.status !== "success") ? "" : ` (exit ${run.exitCode})`;
  return `runner stopped${at === undefined ? "" : ` at ${at.label}`}${when}${code}`;
}

/** trailmap's bump PR, as `bumpPull` reads it. */
type Bump = { number: number; rc: string | null; checks: "green" | "red" | "running" };

/** Whether trailmap's bump PR pins a candidate the release PR's head has moved past. */
const isStale = (bump: Bump, head: string | null): boolean => bump.rc !== null && head !== null && !head.startsWith(bump.rc);

/**
 * What stands between an open release PR and its merge, as short clauses; none
 * when it can be merged. The release candidate and trailmap's bump PR are the
 * release's smoke test, and GitHub does not hold the PR for either. `bump` is
 * null when no bump PR is open and undefined when GitHub could not say; `head`
 * is the release PR's commit, when known.
 */
export function mergeBlockers(steps: RunStep[], bump: Bump | null | undefined, head: string | null = null): string[] {
  const step = (key: string): RunStep | undefined => steps.find((s) => s.key === key);
  const blockers: string[] = [];
  const checks = step("checks");
  if (checks?.state !== "ok") blockers.push(checks?.note.startsWith("red") || checks?.state === "failed" ? "its CI is red" : "its CI has not finished");
  // A run with no trailmap checkout skips the bump, and has no smoke test to wait for.
  if (step("bump")?.state === "skipped") return blockers;
  if (bump === undefined) blockers.push("trailmap's bump PR could not be read");
  else if (bump === null) blockers.push(step("rc-publish")?.state === "ok" ? "trailmap has no bump PR for it" : "no release candidate was tested: trailmap has no bump PR for it");
  else if (isStale(bump, head)) blockers.push(`trailmap#${bump.number} tests an older release candidate`);
  else if (bump.checks !== "green") blockers.push(bump.checks === "red" ? `trailmap#${bump.number}, the release's smoke test, is red` : `trailmap#${bump.number}'s checks have not finished`);
  return blockers;
}

/**
 * Whether only another run gets a release PR to its merge once its runner is
 * gone. Checks still running finish on GitHub, an agent on a red PR pushes its
 * fix, and an answer GitHub did not give says nothing.
 */
export function needsAnotherRun(steps: RunStep[], bump: Bump | null | undefined, head: string | null, worked: boolean): boolean {
  const checks = steps.find((step) => step.key === "checks");
  if (!worked && (checks?.state === "failed" || checks?.note.startsWith("red"))) return true;
  if (bump === undefined || steps.some((step) => step.key === "bump" && step.state === "skipped")) return false;
  return bump === null || isStale(bump, head) || bump.checks === "red";
}

/** The new packages Bootstrap has still to publish: those Pre-flight found missing, less those npm has since taken. */
export function toPublish(log: string): string[] {
  const missing = stepLines(log, "bootstrap-dry-run").map((line) => /^Not on npm: (.+)$/.exec(line.trim())?.[1]).find((names) => names !== undefined);
  if (missing === undefined) return [];
  const done = new Set(stepLines(log, "bootstrap").map((line) => /^\+ (@blazetrails\/[\w-]+)@/.exec(line.trim())?.[1]));
  return missing.split(/\s+/).filter((name) => !done.has(name)).map((name) => name.replace(/^@blazetrails\//, ""));
}

/** `iso` in UTC, to the minute: ringo sends its host's local time with an offset. */
export function utcTime(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : `${at.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

const LOGIN_URL = /https:\/\/www\.npmjs\.com\/(?:auth\/|login[/?])[A-Za-z0-9/_?=&.%-]+/g;

/** Every npm login URL in `log`, first to last, each once. Given a step's tail, the ones it is waiting on. */
export function loginLinks(log: string): string[] {
  return [...new Set(log.replace(ANSI, "").match(LOGIN_URL) ?? [])];
}

export interface NpmPrompt {
  kind: "login" | "2fa";
  link: string;
  /** Which approval of the step's this is, from 1. */
  nth: number;
  /** The link before it was never answered: npm let it expire and printed this one. */
  replaced: boolean;
  /** The log has moved past it: npm took the approval. */
  approved: boolean;
  /** When bootstrap-packages.sh asked npm for it (`::release-time`); null for a log without times. */
  issuedAt: number | null;
}

/**
 * A line that does not say npm took the approval: npm's own output (an
 * `npm error` for the expired link's `404 … /-/v1/done`, an `EOTP`, a notice),
 * the prompt around the link, and bootstrap-packages.sh's `with_approval`
 * asking again.
 */
const NOT_ANSWERED = /^npm (?:ERR!|(?:error|notice|warn)\b)|^E[A-Z0-9]{2,}$|^E[A-Z0-9]{2,}\s|Press ENTER|^(?:Login at|Authenticate your account at):?$|^approval \d+ expired|^npm approval expired/;

/**
 * The lines of the log since `step`'s last start marker, as a terminal leaves
 * them: what `npmPrompt` reads, whole, where the step's tail keeps only the
 * last `STEP_TAIL` lines.
 */
export function stepLines(log: string, step: string): string[] {
  const start = log.lastIndexOf(`::release-step ${step} start`);
  if (start === -1) return [];
  const rest = log.slice(start).split("\n").slice(1);
  const end = rest.findIndex((line) => MARKER.test(line.replace(ANSI, "")));
  return (end === -1 ? rest : rest.slice(0, end)).map((line) => cleanLine(line.replace(ANY_MARKER_BUT_TIME, ""))).filter((line) => line.trim() !== "");
}

/**
 * What npm is asking of the operator in a step's lines: the newest login
 * (`/login/cli/`) or 2FA (`/auth/cli/`) link, which of the step's it is,
 * whether it replaced one npm let expire, and whether the log has gone past it.
 */
export function npmPrompt(lines: string[]): NpmPrompt | null {
  const prompts: { link: string; answered: boolean; issuedAt: number | null }[] = [];
  let asked: number | null = null;
  for (const line of lines) {
    const time = TIME_MARKER.exec(line.trim());
    if (time !== null) {
      asked = Date.parse(time[1]!);
      continue;
    }
    const link = line.match(LOGIN_URL)?.at(-1);
    if (link !== undefined) prompts.push({ link, answered: false, issuedAt: asked });
    else if (prompts.length > 0 && !NOT_ANSWERED.test(line.trim())) prompts.at(-1)!.answered = true;
  }
  const last = prompts.at(-1);
  if (last === undefined) return null;
  const before = prompts.at(-2);
  return {
    kind: /\/login\/cli\//.test(last.link) ? "login" : "2fa",
    link: last.link,
    nth: new Set(prompts.map((p) => p.link)).size,
    replaced: before !== undefined && !before.answered && before.link !== last.link,
    approved: last.answered,
    issuedAt: last.issuedAt,
  };
}

/** The module's constant, as the autoloader names it from the file (`DeployLog` is deploy-log.ts's). */
export const Release = { mergeBlockers, needsAnotherRun, toPublish, stepLabel, failureCause, isSuperseded, runnerState, nextVersion, npmCatalog, releasePullRequests, releasesFrom, runSteps, runFacts, runBadge, utcTime, loginLinks, npmPrompt, stepLines };
