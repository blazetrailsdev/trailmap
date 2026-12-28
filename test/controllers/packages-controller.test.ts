import { beforeEach, describe, expect, it } from "vitest";
import { setEnv } from "@blazetrails/ruby-compat";
import {
  createScratchStatsDatabase,
  seedApiCompare,
} from "../models/stats-schema.ts";
import { Stats } from "../../app/models/stats.ts";
import { Rfc } from "../../app/models/rfc.ts";
import { Story } from "../../app/models/story.ts";
import { StoryPackage } from "../../app/models/story-package.ts";
import { PackagesController } from "../../app/controllers/packages-controller.ts";
import { controllerTestCase } from "../support/controller-test-case.ts";

async function stats(sql: string): Promise<void> {
  const adapter = await Stats.connectionPool().leaseConnection();
  await adapter.execute(sql);
}

async function index(params: Record<string, string> = {}): Promise<string> {
  const tc = await controllerTestCase(PackagesController);
  await tc.get("index", { params });
  expect(tc.response.status).toBe(200);
  return String(tc.response.body);
}

/** The package names the page lists, in order (cards or table rows). */
function listed(body: string): string[] {
  return [...body.matchAll(/class="pkg-(?:card|name)" href="\/packages\/([^"]+)"/g)].map((m) => m[1]);
}

beforeEach(async () => {
  await createScratchStatsDatabase();
  setEnv("STATS_DB", ":memory:");

  // An older commit listed a package since removed; only the latest counts.
  for (const [sha, pr, pkg, counterpart] of [
    ["sha1", 1, "removed", "null"],
    ["sha2", 2, "arel", "'arel'"],
    ["sha2", 2, "activerecord", "'activerecord'"],
    ["sha2", 2, "ruby-compat", "null"],
    ["sha2", 2, "actionpack", "'actionpack'"],
  ] as const) {
    await stats(
      `INSERT INTO package_meta (merge_commit_sha, pr_number, package, rails_counterpart)
       VALUES ('${sha}', ${pr}, '${pkg}', ${counterpart})`,
    );
  }
  await seedApiCompare([
    {
      pr: 1,
      mergedAt: "2026-11-01",
      package: "arel",
      matched: 1,
      total: 2,
      percent: 50,
    },
    {
      pr: 2,
      mergedAt: "2026-11-02",
      package: "arel",
      matched: 9,
      total: 10,
      percent: 90,
    },
  ]);
  await stats(
    `INSERT INTO test_compare_stats (merge_commit_sha, pr_number, package, matched, total, percent)
     VALUES ('sha2', 2, 'arel', 3, 4, 75), ('sha2', 2, 'actiondispatch', 1, 2, 50),
       ('sha2', 2, 'actioncontroller', 1, 2, 50), ('sha2', 2, 'ruby-compat', 7, 8, 87.5)`,
  );
  await stats(
    `INSERT INTO api_compare_stats (merge_commit_sha, pr_number, package, matched, total, percent)
     VALUES ('sha2', 2, 'actiondispatch', 3, 4, 75), ('sha2', 2, 'actioncontroller', 5, 6, 83.3),
       ('sha1', 1, 'abstractcontroller', 1, 100, 1)`,
  );
  // A scoped run's rows, on a full run's commit and on a newer one of its own, change nothing below.
  await stats("INSERT INTO pull_requests (number, merge_commit_sha, merged_at) VALUES (3, 'sha3', '2026-11-03'), (0, 'sha0', '2020-01-01')");
  for (const table of ["api_compare_stats", "test_compare_stats"])
    await stats(
      `INSERT INTO ${table} (merge_commit_sha, pr_number, package, matched, total, percent, scope)
       VALUES ('sha2', 2, 'arel', 111, 999, 11.1, 'scoped'), ('sha3', 3, 'arel', 111, 999, 11.1, 'scoped'),
         ('sha0', 0, 'arel', 111, 999, 11.1, 'changed'), ('sha3', 3, 'activerecord', 111, 999, 11.1, 'scoped')`,
    );
  await stats(
    `UPDATE package_meta SET compare_keys = 'actiondispatch,actioncontroller,abstractcontroller' WHERE package = 'actionpack'`,
  );

  await Rfc.create({
    id: "0001-wide",
    status: "active",
    packages: ["arel", "activerecord"],
  });
  for (const [id, status, pkg] of [
    ["open-arel", "ready", "arel"],
    ["done-arel", "done", "arel"],
    ["orphan", "ready", null],
  ] as const) {
    await Story.create({ id, rfc_id: "0001-wide", status });
    if (pkg) await StoryPackage.create({ story_id: id, package: pkg });
  }
});

describe("PackagesController", () => {
  it("lists the latest package_meta commit by name, and filters by Rails counterpart", async () => {
    const all = await index();
    expect(listed(all)).toEqual(["actionpack", "activerecord", "arel", "ruby-compat"]);
    expect(all).not.toContain("removed");
    expect(all).toMatch(/Rails counterparts <span class="pkg-pill-n">3<\/span>/);
    expect(listed(await index({ kind: "rails" }))).toEqual(["actionpack", "activerecord", "arel"]);
    expect(listed(await index({ kind: "trails" }))).toEqual(["ruby-compat"]);
    expect(listed(await index({ kind: "bogus" }))).toHaveLength(4);
  });

  it("lists the packages of every repository's newest commit, each with its own repository's numbers", async () => {
    // Sidekiq's PR numbers are lower than trails' for `sidekiq`, and higher for a key both measure.
    await stats(
      `INSERT INTO package_meta (repository, merge_commit_sha, pr_number, package, rails_counterpart)
       VALUES ('blazetrailsdev/sidekiq', 'side1', 1, 'sidekiq', 'sidekiq'), ('blazetrailsdev/sidekiq', 'side0', 0, 'retired', NULL)`,
    );
    await stats("INSERT INTO pull_requests (repository, number, merge_commit_sha, merged_at) VALUES ('blazetrailsdev/sidekiq', 1, 'side1', '2025-01-01')");
    await stats(
      `INSERT INTO api_compare_stats (repository, merge_commit_sha, pr_number, package, matched, total, percent)
       VALUES ('blazetrailsdev/sidekiq', 'side1', 1, 'sidekiq', 45, 50, 90), ('blazetrailsdev/sidekiq', 'side1', 900, 'arel', 1, 1000, 0.1)`,
    );
    const body = await index();
    expect(listed(body)).toEqual(["actionpack", "activerecord", "arel", "ruby-compat", "sidekiq"]);
    expect(body).toContain("45 / 50");
    expect(body).toContain("9 / 10");
    expect(body).not.toContain("1 / 1,000");
    expect(body.split("since 2025-01-01")).toHaveLength(2);
  });

  it("lists a name two repositories share once, as the package whose page it links to", async () => {
    await stats(
      `INSERT INTO package_meta (repository, merge_commit_sha, pr_number, package) VALUES
         ('blazetrailsdev/sidekiq', 'side1', 900, 'arel'), ('o/b', 'b1', 5, 'shared'), ('o/a', 'a1', 1, 'shared')`,
    );
    await stats(
      `INSERT INTO api_compare_stats (repository, merge_commit_sha, pr_number, package, matched, total, percent) VALUES
         ('blazetrailsdev/sidekiq', 'side1', 900, 'arel', 1, 1000, 0.1), ('o/a', 'a1', 1, 'shared', 3, 77, 3.9), ('o/b', 'b1', 5, 'shared', 4, 88, 4.5)`,
    );
    const body = await index();
    expect(listed(body)).toEqual(["actionpack", "activerecord", "arel", "ruby-compat", "shared"]);
    expect(body).toContain("9 / 10");
    expect(body).not.toContain("1 / 1,000");
    expect(body).toContain("3 / 77");
    expect(body).not.toContain("4 / 88");
  });

  it("sorts by each metric, unmeasured packages last in either direction", async () => {
    // combined: arel 12/14, actionpack 10/14, ruby-compat 7/8; activerecord none
    expect(listed(await index({ view: "table", sort: "combined" }))).toEqual(["ruby-compat", "arel", "actionpack", "activerecord"]);
    expect(listed(await index({ view: "table", sort: "combined", dir: "asc" }))).toEqual(["actionpack", "arel", "ruby-compat", "activerecord"]);
    expect(listed(await index({ view: "table", sort: "api" }))).toEqual(["arel", "actionpack", "activerecord", "ruby-compat"]);
    expect(listed(await index({ view: "table", sort: "tests" }))).toEqual(["ruby-compat", "arel", "actionpack", "activerecord"]);
    expect(listed(await index({ view: "table", sort: "ported" }))).toEqual(["arel", "actionpack", "activerecord", "ruby-compat"]);
    expect(listed(await index({ view: "table", sort: "remaining" }))).toEqual(["actionpack", "arel", "activerecord", "ruby-compat"]);
    expect(listed(await index({ view: "table", sort: "stories" }))).toEqual(["arel", "actionpack", "activerecord", "ruby-compat"]);
    expect(listed(await index({ view: "table", sort: "api", dir: "asc" }))).toEqual(["actionpack", "arel", "activerecord", "ruby-compat"]);
    expect(listed(await index({ view: "table", sort: "tests", dir: "asc" }))).toEqual(["actionpack", "arel", "ruby-compat", "activerecord"]);
    expect(listed(await index({ view: "table", sort: "ported", dir: "asc" }))).toEqual(["actionpack", "arel", "activerecord", "ruby-compat"]);
    expect(listed(await index({ view: "table", sort: "remaining", dir: "asc" }))).toEqual(["arel", "actionpack", "activerecord", "ruby-compat"]);
    expect(listed(await index({ view: "table", sort: "stories", dir: "asc" }))).toEqual(["actionpack", "activerecord", "ruby-compat", "arel"]);
    expect(listed(await index({ view: "table", sort: "name", dir: "desc" }))).toEqual(["ruby-compat", "arel", "activerecord", "actionpack"]);
  });

  it("dates a package by the first merged PR that measured it, else its first listing", async () => {
    // actionpack's abstractcontroller key and arel were measured on sha1;
    // activerecord was never measured, only listed on sha2.
    expect(listed(await index({ view: "table", sort: "created", dir: "asc" }))).toEqual(["actionpack", "arel", "activerecord", "ruby-compat"]);
    const body = await index();
    expect(body).toContain("since 2026-11-01");
    expect(body).toContain("since 2026-11-02");
    expect(listed(await index({ view: "table", sort: "created" }))).toEqual(["activerecord", "ruby-compat", "actionpack", "arel"]);
  });

  it("sorts only the table, by its headers; the grid stays by name", async () => {
    const grid = await index({ sort: "api" });
    expect(grid).not.toContain("pkg-sort");
    expect(listed(grid)).toEqual(["actionpack", "activerecord", "arel", "ruby-compat"]);
    expect(grid).toContain('class="pkg-view" href="/packages?view=table"');
    const api = await index({ view: "table", sort: "api" });
    expect(api).toContain('<th class="num on" aria-sort="descending"><a href="/packages?sort=api&amp;dir=asc&amp;view=table">API');
    expect(api).toContain('class="pkg-view" href="/packages"');
    const table = await index({ view: "table", sort: "tests", dir: "asc" });
    expect(table).toContain('<table class="pkg-index">');
    expect(table).toContain('aria-sort="ascending"');
    expect(table).toContain('href="/packages?sort=tests&amp;view=table"');
    expect(listed(table)).toEqual(["actionpack", "arel", "ruby-compat", "activerecord"]);
    expect(table).toMatch(/href="\/packages\/arel"[\s\S]*?<td class="num">9<\/td>\s*<td class="num">1<\/td>\s*<td class="num">1<\/td>\s*<td class="num muted">2026-11-01<\/td>/);
    expect(table).toMatch(/href="\/packages\/activerecord"[\s\S]*?<td class="num"><span class="muted">—<\/span><\/td>[\s\S]*?<td class="num">—<\/td>\s*<td class="num">—<\/td>\s*<td class="num">0<\/td>\s*<td class="num muted">2026-11-02<\/td>/);
  });

  it("shows each package's latest api and tests ratio, or no data", async () => {
    const body = await index();
    const card = (name: string) => {
      const start = body.indexOf(`href="/packages/${name}"`);
      return body.slice(start, body.indexOf("</a>", start));
    };
    const arel = card("arel");
    expect(arel).toContain('<strong>90%</strong> <span class="muted">9 / 10</span>');
    expect(arel).toContain('<strong>75%</strong> <span class="muted">3 / 4</span>');
    expect(arel).toContain('style="width:90%"');
    expect(arel).toContain("1 open story");
    const ar = card("activerecord");
    expect(ar.match(/no data/g)).toHaveLength(2);
    expect(ar).not.toContain("pkg-fill");
    expect(ar).toContain("0 open stories");
  });

  it("sums a package's api and tests ratios across its compare keys", async () => {
    const body = await index();
    const start = body.indexOf('href="/packages/actionpack"');
    const card = body.slice(start, body.indexOf("</a>", start));
    expect(card).toContain('<strong>80%</strong> <span class="muted">8 / 10</span>');
    expect(card).toContain('<strong>50%</strong> <span class="muted">2 / 4</span>');

    const tc = await controllerTestCase(PackagesController);
    await tc.get("show", { params: { name: "actionpack" } });
    expect(String(tc.response.body)).toMatch(/API surface<\/div>\s*<div class="pkg-stat-value">80\.0%[\s\S]*?8 \/ 10/);
  });

  it("says a trails-only package has no Rails counterpart, and keeps its test match", async () => {
    const body = await index();
    const start = body.indexOf('href="/packages/ruby-compat"');
    const card = body.slice(start, body.indexOf("</a>", start));
    expect(card).toContain("trails-only: no Rails counterpart");
    expect(card).toContain('<strong>87.5%</strong> <span class="muted">7 / 8</span>');
    expect(card).not.toContain("no data");

    const tc = await controllerTestCase(PackagesController);
    await tc.get("show", { params: { name: "ruby-compat" } });
    const show = String(tc.response.body);
    expect(show).toContain('<span class="tag">trails-only</span>');
    expect(show).toMatch(/Tests<\/div>\s*<div class="pkg-stat-value">87\.5%/);
    expect(show).toContain("trails-only: no Rails files to compare.");

    await stats(
      `INSERT INTO package_file_stats (merge_commit_sha, pr_number, package, rails_file, ts_file, methods_matched, methods_missing, tests_matched, tests_total)
       VALUES ('sha2', 2, 'ruby-compat', 'racc/parser.rb', NULL, 3, 2, 0, 0)`,
    );
    const withRacc = await controllerTestCase(PackagesController);
    await withRacc.get("show", { params: { name: "ruby-compat" } });
    const racc = String(withRacc.response.body);
    expect(racc).toContain('<code>racc/parser.rb</code> <span class="muted">2 missing</span>');
    expect(racc).not.toContain("no Rails files to compare");

    const files = await controllerTestCase(PackagesController);
    await files.get("files", { params: { name: "ruby-compat" } });
    expect(String(files.response.body)).toContain("trails-only: no Rails counterpart");
  });

  it("shows the open unattributed story count", async () => {
    expect(await index()).toContain("3 open stories attributed to no package");
  });
});
