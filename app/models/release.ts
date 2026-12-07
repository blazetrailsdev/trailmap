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
  version: string;
  status: string;
  started: string;
  seconds: number;
  logFile?: string;
  pr?: number;
  error?: string;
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
}

let cached: { registry: string; at: number; catalog: Catalog } | null = null;

/** Forget the cached npm read (tests, and a page asked to re-read). */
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

/** Every package in the scope and its versions, read from npm and kept for `NPM_CACHE_MS`. */
export async function npmCatalog(): Promise<Catalog> {
  const registry = npmRegistry();
  if (cached && cached.registry === registry && Date.now() - cached.at < NPM_CACHE_MS) return cached.catalog;
  const org = (await getJson(`${registry}/-/org/${RELEASE_SCOPE.slice(1)}/package`)) as Record<string, string>;
  const names = Object.keys(org).filter((name) => name.startsWith(`${RELEASE_SCOPE}/`));
  const anchor = (await getJson(`${registry}/${encodeURIComponent(RELEASE_ANCHOR)}`)) as { time?: Record<string, string> };
  const docs = await Promise.all(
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
  const catalog = { times, versions: new Map(docs) };
  cached = { registry, at: Date.now(), catalog };
  return catalog;
}

/** Release PRs from the stats database, by version; empty without one. */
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
export function releasesFrom(catalog: Catalog, prs: Map<string, { pr: number; sha: string | null }>): Release[] {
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

/** The steps a run passes through, in order, as ringo's script names them in its markers. */
export const RELEASE_STEPS = [
  ["preflight", "Pre-flight", "release:bootstrap --dry-run"],
  ["bootstrap", "Bootstrap", "publish packages npm does not have yet"],
  ["pr", "Release PR", "release:version and gh pr create"],
  ["ci", "CI", "the release PR's checks"],
  ["merge", "Merge", "you merge the PR on GitHub"],
  ["tag", "Tag", "release-tag.yml tags the merge commit"],
  ["publish", "Publish", "release.yml publishes to npm"],
] as const;

export type StepState = "pending" | "running" | "ok" | "failed" | "skipped";

export interface RunStep {
  key: string;
  label: string;
  note: string;
  state: StepState;
  /** The step's own lines of the log, the last `STEP_TAIL` of them. */
  tail: string;
}

const STEP_TAIL = 30;
const MARKER = /^::release-step (\w+) (start|ok|fail|skip)\b/;
const STATE: Record<string, StepState> = { start: "running", ok: "ok", fail: "failed", skip: "skipped" };
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07|\r/g;

/**
 * The timeline of a run from its log. ringo's script prints
 * `::release-step <step> <start|ok|fail|skip>` around each step; the lines
 * between a step's start and the next marker are that step's. A run that is
 * no longer running cannot have a step still running: it ended there.
 */
export function runSteps(log: string, runStatus: string): RunStep[] {
  const states = new Map<string, StepState>();
  const lines = new Map<string, string[]>();
  let current: string | null = null;
  for (const raw of log.replace(ANSI, "").split("\n")) {
    const marker = MARKER.exec(raw.trim());
    if (marker) {
      states.set(marker[1]!, STATE[marker[2]!]!);
      current = marker[2] === "start" ? marker[1]! : null;
      continue;
    }
    if (current !== null) lines.set(current, [...(lines.get(current) ?? []), raw]);
  }
  return RELEASE_STEPS.map(([key, label, note]) => {
    let state = states.get(key) ?? "pending";
    if (state === "running" && runStatus !== "running") state = "failed";
    return { key, label, note, state, tail: (lines.get(key) ?? []).slice(-STEP_TAIL).join("\n").trim() };
  });
}

const LOGIN_URL = /https:\/\/www\.npmjs\.com\/(?:auth|login)\/[A-Za-z0-9/_?=&.%-]+/g;

/** Every npm login URL the log printed, first to last, each once. */
export function loginLinks(log: string): string[] {
  return [...new Set(log.replace(ANSI, "").match(LOGIN_URL) ?? [])];
}

/** The module's constant, as the autoloader names it from the file (`DeployLog` is deploy-log.ts's). */
export const Release = { nextVersion, npmCatalog, releasePullRequests, releasesFrom, runSteps, loginLinks };
