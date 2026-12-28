import { ApplicationController } from "./application-controller.ts";
import { hasStatsDatabase } from "../../config/database.ts";
import { PackageMeta } from "../models/package-meta.ts";
import { ApiCompareStat } from "../models/api-compare-stat.ts";
import { TestCompareStat } from "../models/test-compare-stat.ts";
import { CompareRun } from "../models/compare-run.ts";
import { ApiComparePrivatesStat } from "../models/api-compare-privates-stat.ts";
import { Event } from "../models/event.ts";
import { snapshot } from "../models/snapshot.ts";
import { Story } from "../models/story.ts";
import { TRAILS_REPOSITORY } from "../models/stats.ts";
import { Rfc } from "../models/rfc.ts";
import { StoryPath } from "../models/story-path.ts";
import { PackageTagStat } from "../models/package-tag-stat.ts";
import { PackageTagSite } from "../models/package-tag-site.ts";
import { PackageMarkStat } from "../models/package-mark-stat.ts";
import { PackageSkipTest } from "../models/package-skip-test.ts";
import { PackageFileStat } from "../models/package-file-stat.ts";
import { ClaudeMdSection } from "../models/claude-md-section.ts";
import { effectiveStoryStatus } from "../models/concerns/effective-status.ts";
import { claimableIn, OPEN_STORY_STATUSES, type RankedStory } from "../models/concerns/ranking.ts";
import type { SerializedStory } from "../serializers/story-json.ts";
import { RecordNotFound, type Relation } from "@blazetrails/activerecord";
import { lineChart } from "../../lib/package-chart.ts";
import { packageParityConfig } from "../../lib/package-parity-config.ts";

/** A comparison's latest result: matched of total, and CI's percent. */
export interface Ratio {
  matched: number;
  total: number;
  percent: number;
}

/** One row of the index: a package, its counterpart and its latest numbers. */
export interface PackageRow {
  name: string;
  railsCounterpart: string | null;
  api: Ratio | null;
  tests: Ratio | null;
  /** What stands in for a missing `api` or `tests` ratio, or null when the summary gives no reason. */
  apiNote?: string | null;
  testsNote?: string | null;
  /** api and tests pooled: matched over total, summed across both. */
  combined: Ratio | null;
  openStories: number;
  /** The merge date (`YYYY-MM-DD`) of the first PR that measured the package. */
  created: string | null;
}

/** The table's sortable columns: the header, the value it ranks by, and its natural direction. */
export const PACKAGE_SORTS: { key: string; label: string; dir: "asc" | "desc"; value: (row: PackageRow) => number | string | null }[] = [
  { key: "name", label: "Package", dir: "asc", value: (row) => row.name },
  { key: "combined", label: "Combined", dir: "desc", value: (row) => row.combined?.percent ?? null },
  { key: "api", label: "API", dir: "desc", value: (row) => row.api?.percent ?? null },
  { key: "tests", label: "Tests", dir: "desc", value: (row) => row.tests?.percent ?? null },
  { key: "ported", label: "Ported", dir: "desc", value: (row) => row.api?.matched ?? null },
  { key: "remaining", label: "Left", dir: "desc", value: (row) => (row.api ? row.api.total - row.api.matched : null) },
  { key: "stories", label: "Open", dir: "desc", value: (row) => row.openStories },
  { key: "created", label: "Created", dir: "desc", value: (row) => row.created },
];

/** The index's package filters, by `kind`. */
export const PACKAGE_KINDS: { key: string; label: string }[] = [
  { key: "all", label: "All" },
  { key: "rails", label: "Rails counterparts" },
  { key: "trails", label: "trails-only" },
];

/**
 * `rows` ordered by the sort named `key` in `dir`. A package with no value
 * for it (no comparison measured it) goes last either way, and ties fall back
 * to the name.
 */
export function sortPackages(rows: PackageRow[], key: string, dir: "asc" | "desc"): PackageRow[] {
  const sort = PACKAGE_SORTS.find((s) => s.key === key) ?? PACKAGE_SORTS[0];
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = sort.value(a);
    const vb = sort.value(b);
    if (va === null || vb === null) {
      if (va !== vb) return va === null ? 1 : -1;
    } else if (va !== vb) {
      return (va < vb ? -1 : 1) * sign;
    }
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
}

/** api and tests pooled into one ratio; a single measured side keeps CI's percent. */
export function combinedRatio(api: Ratio | null, tests: Ratio | null): Ratio | null {
  return sumRatios([api, tests].filter((r) => r !== null));
}

/** Where a synced commit's files are read on GitHub. */
function blobUrl(meta: PackageMeta): string {
  return `https://github.com/${meta.repository}/blob/${meta.merge_commit_sha}`;
}

/** The retired catch-all bucket, attributed per story by `touchingPackage`. */
const CATCH_ALL_BUCKET = "0023-surfaced-deviations";

/** A mark's latest value and its history, oldest first. */
export interface MarkRow {
  mark: string;
  latest: string;
  points: string;
}

/** One Rails file's row on the files page. */
export interface FileRow {
  railsFile: string;
  tsFile: string | null;
  matched: number;
  missing: number;
  testPercent: number | null;
  stories: string[];
}

/** A gate's latest ratio and its history, one point per merged PR, oldest first. */
export interface Gate {
  key: string;
  label: string;
  /** The gate its figures come from in the summary's `coverage`. */
  coverage: string;
  latest: Ratio | null;
  history: (Ratio & { pr: number })[];
}

/**
 * The overview's gates, in order; `mark` gates read `package_mark_stats`.
 * `slot` is the gate's colour on the charts. calls and call args are not
 * here: api:compare --calls and calls:args write only the synthetic `all`
 * key, so a package page could only ever say "no data" for them.
 */
const GATES: { key: string; label: string; coverage?: string; model?: typeof CompareRun; mark?: string; assertions?: boolean }[] = [
  { key: "api", label: "API surface", model: ApiCompareStat },
  { key: "tests", label: "Tests", model: TestCompareStat },
  { key: "privates", label: "Privates", coverage: "api", model: ApiComparePrivatesStat },
  { key: "assertions", label: "Assertion counts", coverage: "tests", model: TestCompareStat, assertions: true },
  { key: "params", label: "Param names", mark: "params" },
  { key: "predicates", label: "Predicates", mark: "predicates" },
];

/** One formatter for every tooltip: `toLocaleString` builds one per call, which was 2 s over a page's 14,000. */
const COUNT = new Intl.NumberFormat("en-US");

/** The gates drawn on the percent chart, with their slots. */
const CHARTED: Record<string, number> = { api: 1, tests: 2, privates: 3 };

/** One full run's figures for one compare key, as a gate's history reads them. */
interface GateRun {
  pr: number;
  matched: number;
  total: number;
  percent: number;
  /** `assertion_count_mismatch`; 0 where the table has none. */
  mismatched: number;
}

/**
 * Every full run of `keys`, oldest PR first. Plucked: a package has a row per
 * merged PR per gate, and building 9,000 records was most of its page.
 */
async function gateRuns(model: typeof CompareRun, repository: string, keys: string[]): Promise<GateRun[]> {
  const rows = (await model
    .fullRuns()
    .where({ repository, package: keys })
    .order("pr_number")
    .pluck("pr_number", "matched", "total", "percent", ...model.presentColumns(["assertion_count_mismatch"]))) as (number | null)[][];
  return rows.map(([pr, matched, total, percent, mismatched]) => ({
    pr: pr!,
    matched: matched!,
    total: total!,
    percent: percent!,
    mismatched: mismatched ?? 0,
  }));
}

/** The statuses the overview counts, and the work page's group order. */
const COUNTED_STATUSES = ["ready", "in-progress", "blocked", "done"];
const WORK_ORDER = ["ready", "in-progress", "blocked", "draft"];

/** Each story's effective status (`shared/_status-badge`'s rule), by id. */
async function effectiveStatuses(stories: RankedStory[]): Promise<Map<string, string>> {
  const rfcStatus = new Map<string, string>();
  for (const rfc of await Rfc.where({ id: [...new Set(stories.map((s) => s.rfc_id))] }).toArray()) {
    rfcStatus.set(rfc.id, rfc.status);
  }
  return new Map(stories.map((s) => [s.id, effectiveStoryStatus(rfcStatus.get(s.rfc_id), s.status) ?? s.status ?? ""]));
}

/** The Monday (UTC) of `at`'s week, as `YYYY-MM-DD`. */
function weekOf(at: string): string {
  const day = new Date(at);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

/** An SVG polyline's `points` for `values` in an 80×16 box. */
function sparkline(values: number[]): string {
  const min = Math.min(...values);
  const span = Math.max(...values) - min || 1;
  const step = values.length > 1 ? 80 / (values.length - 1) : 0;
  return values
    .map((v, i) => `${Math.round(i * step)},${Math.round(16 - ((v - min) * 16) / span)}`)
    .join(" ");
}

/**
 * Whether `STATS_DB` holds the package summaries. The tables are written by
 * trailmap's own stats-sync job (STATS_SYNC_DB, `db/stats-sync-migrate`), so a
 * `STATS_DB` filled by the trails cron has the compare tables and not these.
 */
async function hasPackageData(): Promise<boolean> {
  return hasStatsDatabase() && (await PackageMeta.tableExists());
}

/** A mark's latest value: its value, else matched of total (NULL matched as 0), else a dash. `note` replaces a 0 or a dash. */
function markLatest(
  row: { value: number | null; matched: number | null; total: number | null },
  note: string | null,
): string {
  if (note !== null && !row.value && row.total == null) return note;
  if (row.value != null) return String(row.value);
  if (row.total == null) return "—";
  return `${row.matched ?? 0} / ${row.total}`;
}

/**
 * One row per package name: the one `/packages/<name>` is about. Were two
 * repositories to list one name, it is trails' package, else the first
 * repository's by name; the index lists no other, as it would have no page.
 */
function pageMetas(metas: PackageMeta[]): PackageMeta[] {
  const rank = ({ repository }: PackageMeta): string => (repository === TRAILS_REPOSITORY ? "" : repository);
  const byName = new Map<string, PackageMeta>();
  for (const meta of metas) {
    const held = byName.get(meta.package!);
    if (held === undefined || rank(meta) < rank(held)) byName.set(meta.package!, meta);
  }
  return [...byName.values()];
}

/** The latest `package_meta` row naming `name`, or a 404. A package its repository has since dropped keeps its page. */
async function latestMeta(name: string): Promise<PackageMeta> {
  const find = async (metas: Relation<PackageMeta>): Promise<PackageMeta | undefined> =>
    pageMetas(await metas.where({ package: name }).order({ pr_number: "desc" }).toArray())[0];
  const meta = (await hasPackageData()) ? ((await find(PackageMeta.latest())) ?? (await find(PackageMeta.all()))) : undefined;
  if (meta === undefined) throw new RecordNotFound(`No package ${name}`);
  return meta;
}

/** A package or compare key as one repository's: the key of the maps below. */
function repoKey(repository: string, name: string): string {
  return `${repository} ${name}`;
}

/** Each compare key's (`repoKey`) result on the latest merge commit that measured it, with that commit's PR. */
async function latestRatios(
  model: typeof CompareRun,
): Promise<Map<string, Ratio & { pr: number }>> {
  const table = model.tableName;
  const rows = await model
    .fullRuns()
    .where(
      `(repository, package, pr_number) IN (SELECT repository, package, MAX(pr_number) FROM ${table} WHERE scope = 'full' GROUP BY repository, package)`,
    )
    .toArray();
  return new Map(
    rows.map((row) => [
      repoKey(row.repository, row.package),
      { matched: row.matched, total: row.total, percent: row.percent, pr: row.pr_number },
    ]),
  );
}

/** Each key's (`repoKey`) first merge date in `model`'s table, as `YYYY-MM-DD`. */
async function firstMerged(model: Relation<CompareRun> | Relation<PackageMeta>): Promise<Map<string, string>> {
  const table = model.tableName!;
  const firsts = (await model
    .joins(`JOIN pull_requests p ON p.merge_commit_sha = ${table}.merge_commit_sha`)
    .where("p.merged_at IS NOT NULL AND p.merged_at != ''")
    .group(`${table}.repository`, `${table}.package`)
    .minimum("p.merged_at")) as Map<[string, string], string>;
  return new Map([...firsts].map(([[repository, name], at]) => [repoKey(repository, name), String(at).slice(0, 10)]));
}

/**
 * What `/packages` reads of every compare row. Kept until the stats database
 * changes: finding each key's first merge joins every row to its PR.
 */
function packageFigures(): Promise<{
  api: Map<string, Ratio & { pr: number }>;
  tests: Map<string, Ratio & { pr: number }>;
  measured: [string, string][];
  listed: Map<string, string>;
}> {
  return snapshot(PackageMeta, "package figures", async () => ({
    api: await latestRatios(ApiCompareStat),
    tests: await latestRatios(TestCompareStat),
    measured: [...(await firstMerged(ApiCompareStat.fullRuns())), ...(await firstMerged(TestCompareStat.fullRuns()))],
    listed: await firstMerged(PackageMeta.all()),
  }));
}

/**
 * One ratio for a package whose rows sit under several compare keys
 * (`actionpack`): matched and total summed, the percent recomputed. A single
 * row keeps CI's own percent.
 */
export function sumRatios(ratios: Ratio[]): Ratio | null {
  if (ratios.length <= 1) return ratios[0] ?? null;
  const matched = ratios.reduce((n, r) => n + r.matched, 0);
  const total = ratios.reduce((n, r) => n + r.total, 0);
  return { matched, total, percent: total > 0 ? Math.round((matched * 1000) / total) / 10 : 0 };
}

/**
 * `ratios` for `keys`, summed over the keys measured on the newest of their
 * commits, so a key the latest run did not write never adds a stale total.
 */
function ratioFor(ratios: Map<string, Ratio & { pr: number }>, keys: string[]): Ratio | null {
  const found = keys.map((key) => ratios.get(key)).filter((r) => r != null);
  const pr = Math.max(...found.map((r) => r.pr));
  return sumRatios(
    found.filter((r) => r.pr === pr).map(({ matched, total, percent }) => ({ matched, total, percent })),
  );
}

/**
 * `/packages` — every synced repository's packages (RFC 0222), as cards by name
 * or as a table sorted by `?sort=` in `?dir=`, filtered by `?kind=` to Rails
 * counterparts or trails-only. The package list is each repository's latest
 * `package_meta` commit's, not the compare tables', so a package no comparison
 * measures is still listed and says "no data".
 */
export class PackagesController extends ApplicationController {
  async index(): Promise<void> {
    let rows: PackageRow[] = [];
    const { byPackage, unattributed } = await Story.openCountsByPackage();
    const packageData = await hasPackageData();
    if (packageData) {
      const metas = pageMetas(await PackageMeta.latest().order("package").toArray());
      const { api, tests, measured, listed } = await packageFigures();
      for (const meta of metas) {
        const name = String(meta.package);
        const keys = meta.compareKeys().map((key) => repoKey(meta.repository, key));
        const firsts = measured.filter(([key]) => keys.includes(key)).map(([, at]) => at).sort();
        const apiRatio = ratioFor(api, keys);
        const testsRatio = ratioFor(tests, keys);
        rows.push({
          name,
          railsCounterpart: meta.rails_counterpart ?? null,
          api: apiRatio,
          tests: testsRatio,
          apiNote: meta.gateNote("api"),
          testsNote: meta.gateNote("tests"),
          combined: combinedRatio(apiRatio, testsRatio),
          openStories: byPackage.get(name) ?? 0,
          created: firsts[0] ?? listed.get(repoKey(meta.repository, name)) ?? null,
        });
      }
    }
    const total = rows.length;
    const view = this.params.get("view") === "table" ? "table" : "grid";
    const sort = (view === "table" && PACKAGE_SORTS.find((s) => s.key === this.params.get("sort"))) || PACKAGE_SORTS[0];
    const requestedDir = this.params.get("dir");
    const dir = view === "table" && (requestedDir === "asc" || requestedDir === "desc") ? requestedDir : sort.dir;
    const kind = PACKAGE_KINDS.find((k) => k.key === this.params.get("kind"))?.key ?? "all";
    const kindCounts = {
      all: total,
      rails: rows.filter((row) => row.railsCounterpart !== null).length,
      trails: rows.filter((row) => row.railsCounterpart === null).length,
    } as Record<string, number>;
    if (kind !== "all") rows = rows.filter((row) => (row.railsCounterpart !== null) === (kind === "rails"));
    const state = { sort: sort.key, dir, kind, view };
    /** `/packages` with `changes` over the current state, defaults left out. */
    const link = (changes: Partial<typeof state>): string => {
      const next = { ...state, ...changes };
      const query = new URLSearchParams();
      if (next.sort !== "name") query.set("sort", next.sort);
      if (next.dir !== (PACKAGE_SORTS.find((s) => s.key === next.sort) ?? PACKAGE_SORTS[0]).dir) query.set("dir", next.dir);
      if (next.kind !== "all") query.set("kind", next.kind);
      if (next.view !== "grid") query.set("view", next.view);
      const qs = query.toString();
      return qs ? `${this.packagesPath()}?${qs}` : this.packagesPath();
    };
    await this.render({
      locals: {
        configured: hasStatsDatabase(),
        packageData,
        rows: sortPackages(rows, sort.key, dir),
        total,
        sorts: PACKAGE_SORTS,
        kinds: PACKAGE_KINDS,
        kindCounts,
        ...state,
        link,
        unattributed,
      },
    });
  }

  /**
   * `/packages/:name` — what the package is, where its gates stand and how
   * they got there (one line per gate over every merged PR), the
   * `parity.config.ts` it is measured under, the files missing most, and the
   * open work.
   */
  async show(): Promise<void> {
    const name = String(this.params.get("name") ?? "");
    const meta = await latestMeta(name);
    const { repository, merge_commit_sha: sha } = meta;
    const gates: Gate[] = [];
    const runs = new Map<typeof CompareRun, GateRun[]>();
    for (const gate of GATES) {
      let history: (Ratio & { pr: number })[];
      if (gate.mark) {
        const rows = (await PackageMarkStat.where({ repository, package: name, mark: gate.mark })
          .order("pr_number")
          .pluck("pr_number", "matched", "total")) as [number, number | null, number | null][];
        history = rows.flatMap(([pr, matched, total]) =>
          total === null
            ? []
            : [{ pr, matched: matched ?? 0, total, percent: total > 0 ? Math.round(((matched ?? 0) * 1000) / total) / 10 : 0 }],
        );
      } else {
        // Two gates read `test_compare_stats`, so a table is read once.
        const rows = runs.get(gate.model!) ?? (await gateRuns(gate.model!, repository, meta.compareKeys()));
        runs.set(gate.model!, rows);
        const byPr = new Map<number, Ratio[]>();
        for (const row of rows) {
          const matched = gate.assertions ? row.matched - row.mismatched : row.matched;
          const total = gate.assertions ? row.matched : row.total;
          const percent = gate.assertions ? (total > 0 ? Math.round((matched * 1000) / total) / 10 : 0) : row.percent;
          byPr.set(row.pr, [...(byPr.get(row.pr) ?? []), { matched, total, percent }]);
        }
        history = [...byPr].map(([pr, group]) => ({ pr, ...sumRatios(group)! }));
      }
      gates.push({ key: gate.key, label: gate.label, coverage: gate.coverage ?? gate.key, latest: history.at(-1) ?? null, history });
    }
    const measured = gates.flatMap((gate) =>
      gate.latest ? [{ label: gate.label, latest: gate.latest, tone: gate.latest.percent >= 90 ? "good" : gate.latest.percent >= 60 ? "fair" : "poor" }] : [],
    );
    const byKey = new Map(gates.map((gate) => [gate.key, gate]));
    const title = (label: string, p: Ratio & { pr: number }): string =>
      `${label} · #${p.pr} · ${p.percent.toFixed(1)}% (${COUNT.format(p.matched)} / ${COUNT.format(p.total)})`;

    const percentChart = lineChart(
      Object.entries(CHARTED).map(([key, slot]) => {
        const gate = byKey.get(key)!;
        return { label: gate.label, slot, points: gate.history.map((p) => ({ pr: p.pr, value: p.percent, title: title(gate.label, p) })) };
      }),
      true,
      (v) => `${v.toFixed(1)}%`,
    );
    const surfaceCharts = ["api", "tests"]
      .map((key) => {
        const gate = byKey.get(key)!;
        const chart = lineChart(
          [
            { label: "total", slot: CHARTED[key], dashed: true, points: gate.history.map((p) => ({ pr: p.pr, value: p.total, title: title(gate.label, p) })) },
            { label: "matched", slot: CHARTED[key], points: gate.history.map((p) => ({ pr: p.pr, value: p.matched, title: title(gate.label, p) })) },
          ],
          false,
          (v) => COUNT.format(v),
        );
        return { label: gate.label, chart };
      })
      .filter((panel) => panel.chart.series.length > 0);

    const stories = await Story.touchingPackage(name);
    const statuses = await effectiveStatuses(stories);
    const counts = COUNTED_STATUSES.map((status) => ({
      status,
      count: stories.filter((story) => statuses.get(story.id) === status).length,
    }));
    const rfcs = [
      ...new Set(stories.filter((story) => OPEN_STORY_STATUSES.includes(statuses.get(story.id)!)).map((story) => story.rfc_id)),
    ].sort();
    const ids = new Set(stories.map((story) => story.id));
    const ready = claimableIn(await Story.rankingRows()).filter((story) => ids.has(story.id)).slice(0, 5);
    const hotspots = await PackageFileStat.where({ merge_commit_sha: sha, package: name })
      .where("methods_missing > 0")
      .order({ methods_missing: "desc" }, "rails_file")
      .limit(5)
      .toArray();

    await this.render({
      locals: {
        name,
        meta,
        sha,
        blob: blobUrl(meta),
        measured,
        unmeasured: gates
          .filter((gate) => gate.latest === null)
          .map((gate) => {
            const note = meta.gateNote(gate.coverage);
            return note === null ? gate.label : `${gate.label} (${note})`;
          }),
        percentChart,
        surfaceCharts,
        inTrails: repository === TRAILS_REPOSITORY,
        parity: repository === TRAILS_REPOSITORY ? await packageParityConfig(name) : null,
        counts,
        rfcs,
        ready,
        hotspots,
      },
    });
  }

  /**
   * `/packages/:name/work` — the stories attributed to the package, grouped
   * by RFC, ready first, then in-progress, blocked and draft, done collapsed;
   * and a weekly count of their `done` events.
   */
  async work(): Promise<void> {
    const name = String(this.params.get("name") ?? "");
    await latestMeta(name);
    const stories = await Story.touchingPackage(name);
    const statuses = await effectiveStatuses(stories);
    const rank = (story: RankedStory): number => {
      const i = WORK_ORDER.indexOf(statuses.get(story.id)!);
      return i === -1 ? WORK_ORDER.length : i;
    };
    const groups = new Map<string, { open: SerializedStory[]; done: SerializedStory[] }>();
    for (const story of [...stories].sort((a, b) => rank(a) - rank(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
      const group = groups.get(story.rfc_id) ?? { open: [], done: [] };
      (["done", "closed"].includes(statuses.get(story.id)!) ? group.done : group.open).push(story);
      groups.set(story.rfc_id, group);
    }
    const sorted = new Map([...groups].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

    const weeks = new Map<string, number>();
    const events = await Event.where({ verb: "done", story_id: stories.map((story) => story.id) }).order("at").toArray();
    const seen = new Set<string>();
    for (const event of events) {
      const week = weekOf(String(event.at));
      if (seen.has(`${week} ${event.story_id}`)) continue;
      seen.add(`${week} ${event.story_id}`);
      weeks.set(week, (weeks.get(week) ?? 0) + 1);
    }
    const burndown = [...weeks].map(([week, count]) => ({ week, count }));
    const max = Math.max(1, ...burndown.map((row) => row.count));

    await this.render({ locals: { name, groups: sorted, statuses, burndown, max } });
  }

  /**
   * `/packages/:name/deviations` — where the package differs from Rails on
   * purpose: receipt counts drillable to their sites, marks with their trend,
   * parked tests by the section they cite, open stories from the package's
   * `backlog` RFC and its surfaced-deviations bucket, and the cited
   * `CLAUDE.md` sections.
   */
  async deviations(): Promise<void> {
    const name = String(this.params.get("name") ?? "");
    const meta = await latestMeta(name);
    const sha = meta.merge_commit_sha;
    const key = { merge_commit_sha: sha, package: name };
    const tags = await PackageTagStat.where(key).order("tag", "receipt").toArray();
    const sites = await PackageTagSite.where(key).order("file", "line").toArray();
    const sitesByTag = new Map<string, PackageTagSite[]>();
    for (const site of sites) {
      const tagKey = `${site.tag} ${site.receipt ?? ""}`;
      sitesByTag.set(tagKey, [...(sitesByTag.get(tagKey) ?? []), site]);
    }

    const history = new Map<string, PackageMarkStat[]>();
    for (const row of await PackageMarkStat.where({ repository: meta.repository, package: name }).order("pr_number").toArray()) {
      history.set(row.mark, [...(history.get(row.mark) ?? []), row]);
    }
    const marks: MarkRow[] = [...history].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([mark, rows]) => {
      const last = rows.at(-1)!;
      const values = rows.map((r) => r.value ?? r.matched ?? 0);
      return {
        mark,
        latest: markLatest(last, meta.gateNote(mark)),
        points: sparkline(values),
      };
    });

    const skips = new Map<string, PackageSkipTest[]>();
    for (const test of await PackageSkipTest.where(key).order("file", "test_name").toArray()) {
      const anchor = test.cited_anchor ?? "";
      skips.set(anchor, [...(skips.get(anchor) ?? []), test]);
    }
    const anchors = [...new Set([...sites.map((s) => s.cited_anchor), ...skips.keys()])].filter(
      (a): a is string => a != null && a !== "",
    );
    const sections = await ClaudeMdSection.where({ merge_commit_sha: sha, anchor: anchors })
      .order("file", "heading")
      .toArray();

    const bucket = `${name}-surfaced-deviations`;
    const buckets = (await Rfc.where("id LIKE ?", "%-surfaced-deviations").pluck("id"))
      .map(String)
      .filter((id) => /^\d{4}-/.test(id) && id.slice(5) === bucket);
    const packageRfcs = (await Rfc.where({ status: "backlog" }).pluck("id"))
      .map(String)
      .filter((id) => /^\d{4}-/.test(id) && id.slice(5) === name);
    const bucketStories = await Story.where({ rfc_id: [...buckets, ...packageRfcs], status: OPEN_STORY_STATUSES })
      .order("id")
      .toArray();
    const catchAll = (await Story.touchingPackage(name)).filter(
      (story) => story.rfc_id === CATCH_ALL_BUCKET && OPEN_STORY_STATUSES.includes(story.status ?? ""),
    );

    await this.render({
      locals: {
        name,
        repository: meta.repository,
        sha,
        blob: blobUrl(meta),
        tags,
        sitesByTag,
        marks,
        skips,
        sections,
        surfaced: [...bucketStories, ...catchAll],
      },
    });
  }

  /**
   * `/packages/:name/files` — every Rails file of the package: its TS port,
   * methods matched and missing, test match, and the open stories naming the
   * TS path. `?sort=missing` or `?sort=tests` orders the files before they
   * are grouped by directory.
   */
  async files(): Promise<void> {
    const name = String(this.params.get("name") ?? "");
    const meta = await latestMeta(name);
    const stats = await PackageFileStat.where({ merge_commit_sha: meta.merge_commit_sha, package: name })
      .order("rails_file")
      .toArray();
    const tsFiles = stats.map((row) => row.ts_file).filter((f): f is string => f != null);
    const paths = await StoryPath.where({ path: tsFiles }).toArray();
    const open = new Set(
      (await Story.where({ id: paths.map((p) => p.story_id), status: OPEN_STORY_STATUSES }).pluck("id")).map(String),
    );
    const storiesByPath = new Map<string, string[]>();
    for (const p of paths) {
      if (open.has(p.story_id)) storiesByPath.set(p.path, [...(storiesByPath.get(p.path) ?? []), p.story_id]);
    }

    const rows: FileRow[] = stats.map((row) => ({
      railsFile: row.rails_file,
      tsFile: row.ts_file,
      matched: row.methods_matched,
      missing: row.methods_missing,
      testPercent: row.tests_total > 0 ? Math.round((row.tests_matched * 100) / row.tests_total) : null,
      stories: (row.ts_file != null ? storiesByPath.get(row.ts_file) : undefined)?.sort() ?? [],
    }));
    const sort = String(this.params.get("sort") ?? "");
    if (sort === "missing") rows.sort((a, b) => b.missing - a.missing);
    if (sort === "tests") rows.sort((a, b) => (a.testPercent ?? 101) - (b.testPercent ?? 101));

    const groups = new Map<string, FileRow[]>();
    for (const row of rows) {
      const dir = row.railsFile.includes("/") ? row.railsFile.slice(0, row.railsFile.lastIndexOf("/")) : ".";
      groups.set(dir, [...(groups.get(dir) ?? []), row]);
    }
    await this.render({
      locals: { name, sort, groups, count: rows.length, trailsOnly: meta.rails_counterpart == null },
    });
  }
}
