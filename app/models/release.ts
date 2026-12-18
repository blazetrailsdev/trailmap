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
}

export const RELEASE_SCOPE = "@blazetrails";
/** The package whose versions ARE the releases: `release-tag.yml` reads its version. */
export const RELEASE_ANCHOR = "@blazetrails/trails";
/** How long one read of npm is reused. A page load costs ~75 registry requests. */
export const NPM_CACHE_MS = 5 * 60_000;
export const NPM_TIMEOUT_MS = 8_000;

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
  const rows = await PullRequest.where("title LIKE ?", "chore(release): v%").toArray();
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
  ["bootstrap", "Bootstrap", "publish the packages npm does not have yet; npm asks you to approve each"],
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
  /** The last `::release-error` ringo printed inside this step. */
  error?: string;
}

const STEP_TAIL = 30;
/** A marker anywhere in a line: ringo's own may be glued to the end of a spinner frame. */
const MARKER = /::release-step ([\w-]+) (start|ok|fail|skip)\b/;
/** Any ringo marker, which a step's log never shows. */
const ANY_MARKER = /::release-[\w-]+(?: \S+)*/g;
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
  const segments = raw.replace(ANSI, "").replace(SPINNER, "").split("\r").filter((segment) => segment.trim() !== "");
  return (segments.at(-1) ?? "").trimEnd();
}

/** ringo's own error, and not the pane's echo of its script (`echo "::release-error …"`). */
const ERROR = /(?<!")::release-error ([^\r]+)/;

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
  const lines = new Map<string, string[]>();
  const errors = new Map<string, string>();
  let current: string | null = null;
  const keep = (text: string): void => {
    const error = ERROR.exec(text);
    if (error !== null && current !== null) errors.set(current, error[1]!.trim());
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
    const error = errors.get(key);
    return { key, label, note, state, ended, tail: (lines.get(key) ?? []).join("\n").trim(), ...(error === undefined ? {} : { error }) };
  });
}

/**
 * What a run's log says it made: the PR, the merge commit, the panes of the
 * agents started on the PR and the heads they were started for, and
 * trailmap's bump PR (the last one named). A marker counts anywhere in a line,
 * since one can be glued to a spinner frame; the pane's echo of ringo's script
 * names a shell variable (`$pr`), never a URL or a pane, so it does not match.
 */
export function runFacts(log: string): { pr: number | null; sha: string | null; agents: string[]; agentHeads: string[]; consumer: number | null } {
  const text = log.replace(ANSI, "").replace(/\r/g, "\n");
  const pr = /::release-pr https:\/\/github\.com\/blazetrailsdev\/trails\/pull\/(\d+)\b/.exec(text);
  const sha = /::release-sha ([0-9a-f]{40})\b/.exec(text);
  const agents: string[] = [];
  const agentHeads: string[] = [];
  // An agent works the release branch's head when it started: the last rc
  // the log named before it (`-rc.g<sha7>`, the head it was cut from).
  let rc: string | null = null;
  for (const match of text.matchAll(/-rc\.g([0-9a-f]{7,40})\b|::release-agent (%\d+)\b/g)) {
    if (match[1] !== undefined) rc = match[1];
    else {
      agents.push(match[2]!);
      if (rc !== null) agentHeads.push(rc);
    }
  }
  const consumer = [...text.matchAll(/::release-consumer https:\/\/github\.com\/blazetrailsdev\/trailmap\/pull\/(\d+)\b/g)].at(-1);
  return { pr: pr ? Number(pr[1]) : null, sha: sha?.[1] ?? null, agents: [...new Set(agents)], agentHeads: [...new Set(agentHeads)], consumer: consumer ? Number(consumer[1]) : null };
}

/**
 * A run's badge. A step that failed fails the run, whatever ringo still calls
 * it, and is named; and the newest run of a version npm has is published,
 * however ringo's own watch of it ended: the operator can finish a release
 * ringo gave up on. An older run of that version did fail, and says so.
 */
export function runBadge(run: Pick<ReleaseRun, "status">, published: boolean, steps: RunStep[] = [], going = false): { status: string; text: string } {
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
  if (going) return { status: "running", text: "running" };
  // Once the release PR merged, a re-pin that failed before it no longer says how the run ended.
  const failedSteps = steps.filter((step) => step.state === "failed" && !(merged && (step.key === "rc-publish" || step.key === "bump")));
  const failed = failedSteps.at(-1);
  if (failed !== undefined && ["release-tag", "tag", "release"].includes(failed.key)) return { status: "failed", text: `needs attention: ${failed.label} failed` };
  if (failed !== undefined) return { status: "failed", text: `failed at ${failed.label}` };
  return { status: run.status, text: run.status };
}

/** A stack trace's frame, which never says why a step failed. */
const STACK_FRAME = /^\s+at\s|^\s*at .+:\d+:\d+\)?$/;

/**
 * Why a failed run failed, for its header: the `::release-error` ringo printed
 * inside the failed step; else, when the step's log holds a stack trace, the
 * error it traces (the message on or after its `Error:` line); else the step's
 * last line that is not a stack frame. Null for a run no step of which failed.
 */
export function failureCause(steps: RunStep[]): string | null {
  const failed = steps.filter((step) => step.state === "failed").at(-1);
  if (failed === undefined) return null;
  if (failed.error !== undefined) return failed.error;
  const lines = failed.tail.split("\n");
  // The last trace is the one that failed the step.
  let frame = lines.length;
  while (frame > 0 && !STACK_FRAME.test(lines[frame - 1]!)) frame--;
  for (let i = frame - 1; i >= 0; i--) {
    if (!/\bError:/.test(lines[i]!)) continue;
    const message = lines[i]!.replace(/^.*?\bError:\s*/, "").trim() || lines[i + 1]?.trim();
    if (message) return message;
  }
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
 * ringo's runner, apart from the PR it opened, from the log's own steps (not
 * GitHub's): null while it runs or once it succeeded, else where and when it
 * stopped. `exitCode` is the script's only on a `failed` run; a `timeout`
 * leaves the script possibly still running, and an `error` is ringo's own.
 */
export function runnerState(run: Pick<ReleaseRun, "status" | "exitCode" | "finished">, steps: RunStep[]): string | null {
  if (run.status === "running" || run.status === "success") return null;
  const last = steps.filter((step) => step.state === "running" || (step.ended && step.state !== "skipped")).at(-1);
  const at = last === undefined ? "" : ` at ${last.label}`;
  const when = run.finished === undefined ? "" : ` ${utcTime(run.finished)}`;
  if (run.status === "timeout") return `runner timed out${at}${when}; its script may still be running`;
  if (run.status === "failed") return `runner stopped${at}${when}${run.exitCode === undefined ? "" : ` (exit ${run.exitCode})`}`;
  return `runner ended${at}${when} (${run.status})`;
}

/** `iso` in UTC, to the minute: ringo sends its host's local time with an offset. */
export function utcTime(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : `${at.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

const LOGIN_URL = /https:\/\/www\.npmjs\.com\/(?:auth|login)\/[A-Za-z0-9/_?=&.%-]+/g;

/** Every npm login URL in `log`, first to last, each once. Given a step's tail, the ones it is waiting on. */
export function loginLinks(log: string): string[] {
  return [...new Set(log.replace(ANSI, "").match(LOGIN_URL) ?? [])];
}

/** The module's constant, as the autoloader names it from the file (`DeployLog` is deploy-log.ts's). */
export const Release = { failureCause, isSuperseded, runnerState, nextVersion, npmCatalog, releasePullRequests, releasesFrom, runSteps, runFacts, runBadge, utcTime, loginLinks };
