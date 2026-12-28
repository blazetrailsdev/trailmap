import { beforeEach, describe, expect, it } from "vitest";
import { getFs, getOs, getPath, setEnv } from "@blazetrails/ruby-compat";
import { Trails } from "@blazetrails/trailties";
import { createScratchStatsDatabase } from "../models/stats-schema.ts";
import { Stats } from "../../app/models/stats.ts";
import { Rfc } from "../../app/models/rfc.ts";
import { Story } from "../../app/models/story.ts";
import { StoryPackage } from "../../app/models/story-package.ts";
import { StoryPath } from "../../app/models/story-path.ts";
import { Event } from "../../app/models/event.ts";
import { PackagesController } from "../../app/controllers/packages-controller.ts";
import { controllerTestCase } from "../support/controller-test-case.ts";

async function stats(sql: string): Promise<void> {
  const adapter = await Stats.connectionPool().leaseConnection();
  await adapter.execute(sql);
}

async function page(action: string, params: Record<string, string>): Promise<string> {
  const tc = await controllerTestCase(PackagesController);
  await tc.get(action, { params });
  expect(tc.response.status).toBe(200);
  return String(tc.response.body);
}

beforeEach(async () => {
  await createScratchStatsDatabase();
  setEnv("STATS_DB", ":memory:");
  await stats(`INSERT INTO package_meta (merge_commit_sha, pr_number, package) VALUES ('sha1', 1, 'arel'), ('sha2', 2, 'arel')`);

  for (const sql of [
    `INSERT INTO package_tag_stats (merge_commit_sha, pr_number, package, tag, receipt, count) VALUES
       ('sha2', 2, 'arel', '@noRailsEquivalent', 'PERMANENT', 1), ('sha2', 2, 'arel', '@perf', 'none', 0)`,
    `INSERT INTO package_tag_sites (merge_commit_sha, pr_number, package, tag, receipt, file, line, declaration, cited_anchor) VALUES
       ('sha2', 2, 'arel', '@noRailsEquivalent', 'PERMANENT', 'packages/arel/src/a.ts', 12, 'visit', 'fidelity-is-the-job')`,
    `INSERT INTO package_mark_stats (merge_commit_sha, pr_number, package, mark, value, matched, total) VALUES
       ('sha1', 1, 'arel', 'sends', 5, NULL, NULL), ('sha2', 2, 'arel', 'sends', 3, NULL, NULL),
       ('sha2', 2, 'arel', 'params', NULL, 9, 10), ('sha2', 2, 'arel', 'predicates', NULL, 0, 0),
       ('sha2', 2, 'arel', 'unmatched', NULL, NULL, 0), ('sha2', 2, 'arel', 'empty', NULL, NULL, NULL),
       ('sha1', 1, 'arel', 'boundary', 0, NULL, NULL), ('sha2', 2, 'arel', 'boundary', 1, NULL, NULL),
       ('sha3', 3, 'arel', 'boundary', 32, NULL, NULL)`,
    `INSERT INTO package_tag_sites (merge_commit_sha, pr_number, package, tag, receipt, file, line, declaration, cited_anchor) VALUES
       ('sha2', 2, 'arel', '@noRailsEquivalent', 'PERMANENT', 'packages/arel/src/b.ts', 5, NULL, 'runtime-facts')`,
    `INSERT INTO package_meta (merge_commit_sha, pr_number, package) VALUES ('sha2', 2, 'a_el')`,
    `INSERT INTO package_skip_tests (merge_commit_sha, pr_number, package, file, test_name, cited_anchor) VALUES
       ('sha2', 2, 'arel', 'packages/arel/src/a.test.ts', 'forks', 'runtime-facts')`,
    `INSERT INTO claude_md_sections (merge_commit_sha, pr_number, file, heading, anchor, lede) VALUES
       ('sha2', 2, 'CLAUDE.md', 'Fidelity is the job', 'fidelity-is-the-job', 'trails is a re-implementation'),
       ('sha2', 2, 'CLAUDE.md', 'Runtime facts', 'runtime-facts', 'Node has no fork'),
       ('sha2', 2, 'CLAUDE.md', 'Uncited', 'uncited', 'nobody cites this'),
       ('sha2', 2, 'packages/arel/CLAUDE.md', 'Runtime facts in arel', 'runtime-facts', NULL)`,
    `INSERT INTO package_file_stats (merge_commit_sha, pr_number, package, rails_file, ts_file, methods_matched, methods_missing, tests_matched, tests_total) VALUES
       ('sha2', 2, 'arel', 'arel/nodes/node.rb', 'packages/arel/src/nodes/node.ts', 5, 1, 7, 40),
       ('sha2', 2, 'arel', 'arel/nodes/binary.rb', NULL, 0, 7, 0, 0),
       ('sha2', 2, 'arel', 'arel/table.rb', 'packages/arel/src/table.ts', 9, 0, 3, 3)`,
    `UPDATE package_meta SET rails_counterpart = 'arel', description = 'SQL AST', claude_md = 'packages/arel/CLAUDE.md' WHERE merge_commit_sha = 'sha2' AND package = 'arel'`,
    `INSERT INTO api_compare_stats (merge_commit_sha, pr_number, package, matched, total, percent) VALUES
       ('sha1', 1, 'arel', 40, 100, 40.0), ('sha2', 2, 'arel', 50, 100, 50.0)`,
    // A scoped run's row on the same commit changes nothing below.
    `INSERT INTO api_compare_stats (merge_commit_sha, pr_number, package, matched, total, percent, scope) VALUES
       ('sha2', 2, 'arel', 111, 999, 11.1, 'scoped')`,
    `INSERT INTO test_compare_stats (merge_commit_sha, pr_number, package, matched, total, percent, assertion_count_mismatch) VALUES
       ('sha2', 2, 'arel', 20, 80, 25.0, 5)`,
  ]) {
    await stats(sql);
  }
  await Rfc.create({ id: "0124-arel-surfaced-deviations", status: "active" });
  await Rfc.create({ id: "0023-surfaced-deviations", status: "active", packages: ["arel", "activerecord"] });
  await Rfc.create({ id: "0301-arel", status: "backlog" });
  await Rfc.create({ id: "0125-arel", status: "active" });
  for (const [id, rfc, status, pkg] of [
    ["arel-package-draft", "0301-arel", "draft", null],
    ["arel-package-done", "0301-arel", "done", null],
    ["arel-named-active", "0125-arel", "ready", null],
    ["arel-bucket-open", "0124-arel-surfaced-deviations", "ready", null],
    ["arel-bucket-done", "0124-arel-surfaced-deviations", "done", null],
    ["catch-all-arel", "0023-surfaced-deviations", "ready", "arel"],
    ["catch-all-ar", "0023-surfaced-deviations", "ready", "activerecord"],
  ] as const) {
    await Story.create({ id, rfc_id: rfc, status });
    if (pkg) await StoryPackage.create({ story_id: id, package: pkg });
  }
  await Rfc.create({ id: "0001-wide", status: "active", packages: ["arel", "activerecord"] });
  for (const id of ["open-arel", "done-arel"]) {
    await Story.create({ id, rfc_id: "0001-wide", status: id === "open-arel" ? "ready" : "done" });
  }
  await StoryPath.create({ story_id: "open-arel", path: "packages/arel/src/nodes/node.ts" });
  await StoryPath.create({ story_id: "done-arel", path: "packages/arel/src/nodes/node.ts" });
  await Rfc.create({ id: "0002-arel-only", status: "active", packages: ["arel"] });
  for (const [id, status] of [["arel-ready-b", "ready"], ["arel-ready-a", "ready"], ["arel-blocked", "blocked"], ["arel-wip", "in-progress"], ["arel-shipped", "done"]]) {
    await Story.create({ id, rfc_id: "0002-arel-only", status, title: id });
  }
  await Event.create({ at: "2026-11-03T10:00:00Z", verb: "done", story_id: "arel-shipped" });
  await Event.create({ at: "2026-11-04T10:00:00Z", verb: "done", story_id: "arel-shipped" });
  await Event.create({ at: "2026-11-08T10:00:00Z", verb: "done", story_id: "done-arel" });
  await Event.create({ at: "2026-11-10T10:00:00Z", verb: "done", story_id: "catch-all-ar" });
});

describe("PackagesController#deviations", () => {
  it("counts receipts and links each site at the synced commit", async () => {
    const body = await page("deviations", { name: "arel" });
    expect(body).toContain("<code>@noRailsEquivalent</code> <span class=\"tag\">PERMANENT</span> <strong>1</strong>");
    expect(body).toContain("<code>@perf</code> <strong>0</strong>");
    expect(body).toContain(
      'href="https://github.com/blazetrailsdev/trails/blob/sha2/packages/arel/src/a.ts#L12"><code>packages/arel/src/a.ts:12</code>',
    );
  });

  it("shows each mark's latest value with a sparkline", async () => {
    const body = await page("deviations", { name: "arel" });
    expect(body).toContain('<code>sends</code></td><td><strong>3</strong></td><td><svg class="sparkline"');
    expect(body).toContain('points="0,0 80,16"');
    expect(body).toContain("<code>params</code></td><td><strong>9 / 10</strong>");
  });

  it("renders a NULL matched as 0 and a mark with no value as a dash", async () => {
    const body = await page("deviations", { name: "arel" });
    expect(body).toContain("<code>unmatched</code></td><td><strong>0 / 0</strong>");
    expect(body).toContain("<code>empty</code></td><td><strong>—</strong>");
  });

  it("groups permanent skips by cited section and lists only cited sections", async () => {
    const body = await page("deviations", { name: "arel" });
    expect(body).toContain('<a href="#runtime-facts">runtime-facts</a> <span class="muted">1</span>');
    expect(body).toContain("<code>packages/arel/src/a.test.ts</code> forks");
    expect(body).toContain('href="https://github.com/blazetrailsdev/trails/blob/sha2/CLAUDE.md#fidelity-is-the-job">Fidelity is the job</a>');
    expect(body).toContain("Node has no fork");
    expect(body).not.toContain("nobody cites this");
  });

  it("lists the open stories of the bucket and the catch-all attributed to the package", async () => {
    const body = await page("deviations", { name: "arel" });
    expect(body).toContain('href="/story/arel-bucket-open"');
    expect(body).toContain('href="/story/catch-all-arel"');
    expect(body).not.toContain("arel-bucket-done");
    expect(body).not.toContain("catch-all-ar\"");
  });

  it("lists the open stories of the package's backlog RFC beside the bucket's", async () => {
    const body = await page("deviations", { name: "arel" });
    expect(body).toContain('href="/story/arel-package-draft"');
    expect(body).toContain('href="/story/arel-bucket-open"');
    expect(body).not.toContain("arel-package-done");
    expect(body).not.toContain("arel-named-active");
  });

  it("rounds a sparkline's half-pixel boundary the same way", async () => {
    expect(await page("deviations", { name: "arel" })).toContain('points="0,16 40,16 80,0"');
  });

  it("renders a NULL declaration and lede as nothing", async () => {
    const body = await page("deviations", { name: "arel" });
    expect(body).toContain('<code>packages/arel/src/b.ts:5</code></a></li>');
    expect(body).toContain('<div class="field-note"></div>');
    expect(body).not.toContain("null");
  });

  it("gives a shared anchor's id to its first section only", async () => {
    const body = await page("deviations", { name: "arel" });
    expect(body.split('id="runtime-facts"')).toHaveLength(2);
    expect(body).toContain("Runtime facts in arel");
  });

  it("treats _ in a package name literally when matching its bucket", async () => {
    expect(await page("deviations", { name: "a_el" })).not.toContain("arel-bucket-open");
  });

  it("answers 404 for an unknown package", async () => {
    const tc = await controllerTestCase(PackagesController);
    await expect(tc.get("deviations", { params: { name: "nope" } })).rejects.toThrow("No package nope");
  });
});

describe("PackagesController#files", () => {
  it("groups Rails files by directory with port, methods, tests and open stories", async () => {
    const body = await page("files", { name: "arel" });
    expect(body).toContain('<h2 class="section-title">arel/nodes <span class="muted">2</span>');
    expect(body).toContain('<span class="muted">unported</span>');
    expect(body).toContain("<td>5</td>\n        <td>1</td>\n        <td>18%</td>");
    expect(body).toContain("<td>—</td>");
    expect(body).toContain('<summary>1</summary><a href="/story/open-arel">open-arel</a>');
    expect(body).not.toContain("done-arel");
  });

  it("sorts by missing methods or by test match", async () => {
    const byMissing = await page("files", { name: "arel", sort: "missing" });
    expect(byMissing.indexOf("binary.rb")).toBeLessThan(byMissing.indexOf("node.rb"));
    expect(byMissing.indexOf("node.rb")).toBeLessThan(byMissing.indexOf("table.rb"));
    const byTests = await page("files", { name: "arel", sort: "tests" });
    expect(byTests.indexOf("table.rb")).toBeGreaterThan(byTests.indexOf("node.rb"));
    expect(byTests.indexOf("<h2", byTests.indexOf("node.rb"))).toBeGreaterThan(byTests.indexOf("binary.rb"));
  });
});

describe("PackagesController#show", () => {
  it("shows counterpart, description and a stat per measured gate", async () => {
    const body = await page("show", { name: "arel" });
    expect(body).toContain("port of <code>arel</code>");
    expect(body).toContain("SQL AST");
    expect(body).toMatch(/API surface<\/div>\s*<div class="pkg-stat-value">50\.0%<\/div>/);
    expect(body).toContain('<div class="pkg-stat-sub muted">50 / 100</div>');
    expect(body).toMatch(/Param names<\/div>\s*<div class="pkg-stat-value">90\.0%/);
    expect(body).toMatch(/Assertion counts<\/div>\s*<div class="pkg-stat-value">75\.0%/);
    expect(body).toContain("Not measured for this package: Privates.");
    expect(body).not.toContain("call args");
  });

  it("charts each gate's history for this package alone, by PR", async () => {
    const body = await page("show", { name: "arel" });
    expect(body).toContain("Parity over time");
    expect(body).toContain("<title>API surface · #1 · 40.0% (40 / 100)</title>");
    expect(body).toContain("<title>API surface · #2 · 50.0% (50 / 100)</title>");
    expect(body).toContain('style="stroke: var(--s1)"');
    expect(body).not.toContain("metricChips");
  });

  it("reads the package's parity.config.ts from the local trails checkout", async () => {
    const dir = getFs().mkdtempSync!(getPath().join(getOs().tmpdir!(), "trails-checkout-"));
    Trails.application!.config.x.trails.dir = dir;
    try {
      expect(await page("show", { name: "arel" })).toContain("No <code>packages/arel/parity.config.ts</code> in the local trails checkout.");
      getFs().mkdirSync(`${dir}/packages/arel`, { recursive: true });
      getFs().writeFileSync(
        `${dir}/packages/arel/parity.config.ts`,
        `import type { PackageParityConfig } from "../parity/lib/config.js";
export default {
  units: [{ name: "arel", tsRoot: "packages/arel/src", testRoot: "packages/arel/test/", privates: true }],
  unportedFiles: [
    { pattern: "nodes/x.rb", testFile: "nodes/x_test.rb", reason: "needs a live server" },
    { testFile: "nodes/y_test.rb", className: "YTest", tests: ["test_forks", "test_threads"], reason: "GVL" },
  ],
  conventions: { scopedSkipGroups: [{}, {}] },
} satisfies PackageParityConfig;
`,
      );
      const body = await page("show", { name: "arel" });
      expect(body).toContain("<td><code>packages/arel/src</code></td>");
      expect(body).toContain("1 whole file, 2 single tests");
      expect(body).toContain("source <code>nodes/x.rb</code> test <code>nodes/x_test.rb</code>");
      expect(body).toContain('test <code>nodes/y_test.rb</code> <span class="muted">class</span> <code>YTest</code>');
      expect(body).toContain("2 tests: test_forks, test_threads");
      expect(body).toContain(`<code class="muted">${dir}/packages/arel/parity.config.ts</code>`);
      expect(body).toContain("<code>scopedSkipGroups</code> <strong>2</strong>");
      getFs().writeFileSync(`${dir}/packages/arel/parity.config.ts`, "export default {;\n");
      getFs().utimesSync!(`${dir}/packages/arel/parity.config.ts`, new Date(), new Date(Date.now() + 5000));
      expect(await page("show", { name: "arel" })).toContain(`Couldn't read <code>${dir}/packages/arel/parity.config.ts</code>:`);
    } finally {
      Trails.application!.config.x.trails.dir = undefined;
      getFs().rmSync!(dir, { recursive: true, force: true });
    }
  });

  it("counts stories by status and lists the RFCs touching the package", async () => {
    const body = await page("show", { name: "arel" });
    expect(body).toContain("ready <strong>4</strong>");
    expect(body).toContain("in-progress <strong>1</strong>");
    expect(body).toContain("blocked <strong>1</strong>");
    expect(body).toContain("done <strong>2</strong>");
    expect(body).toContain('href="/rfc/0002-arel-only"');
    expect(body).toContain('href="/rfc/0023-surfaced-deviations"');
    expect(body).not.toContain('href="/rfc/0124-arel-surfaced-deviations"');
  });

  it("lists ready stories, the CLAUDE.md and the files missing most", async () => {
    const body = await page("show", { name: "arel" });
    expect(body).toContain('href="https://github.com/blazetrailsdev/trails/blob/sha2/packages/arel/CLAUDE.md"');
    const files = body.slice(body.indexOf("Missing most"));
    expect(files.indexOf("arel/nodes/binary.rb")).toBeLessThan(files.indexOf("arel/nodes/node.rb"));
    expect(files).toContain("<code>arel/nodes/binary.rb</code> <span class=\"muted\">7 missing</span>");
    expect(files).not.toContain("arel/table.rb");
  });

  it("answers 404 for an unknown package", async () => {
    const tc = await controllerTestCase(PackagesController);
    await expect(tc.get("show", { params: { name: "nope" } })).rejects.toThrow("No package nope");
  });
});

describe("a package of another repository", () => {
  const SIDEKIQ = "'blazetrailsdev/sidekiq'";

  beforeEach(async () => {
    for (const sql of [
      `INSERT INTO package_meta (repository, merge_commit_sha, pr_number, package, rails_counterpart, claude_md) VALUES
         (${SIDEKIQ}, 'side1', 1, 'sidekiq', 'sidekiq', 'CLAUDE.md'), (${SIDEKIQ}, 'side1', 1, 'arel', NULL, NULL),
         (${SIDEKIQ}, 'side0', 0, 'retired', NULL, NULL)`,
      `INSERT INTO api_compare_stats (repository, merge_commit_sha, pr_number, package, matched, total, percent) VALUES
         (${SIDEKIQ}, 'side0', 0, 'sidekiq', 40, 50, 80.0), (${SIDEKIQ}, 'side1', 1, 'sidekiq', 45, 50, 90.0), (${SIDEKIQ}, 'side1', 900, 'arel', 1, 1000, 0.1),
         ('blazetrailsdev/trails', 'sha2', 2, 'sidekiq', 1, 1000, 0.1)`,
      `INSERT INTO package_mark_stats (repository, merge_commit_sha, pr_number, package, mark, value, matched, total) VALUES
         (${SIDEKIQ}, 'side1', 1, 'sidekiq', 'params', NULL, 31, 32), (${SIDEKIQ}, 'side1', 900, 'arel', 'params', NULL, 1, 1000),
         ('blazetrailsdev/trails', 'sha2', 2, 'sidekiq', 'params', NULL, 1, 1000)`,
      `INSERT INTO package_tag_stats (repository, merge_commit_sha, pr_number, package, tag, receipt, count) VALUES
         (${SIDEKIQ}, 'side1', 1, 'sidekiq', '@noRailsEquivalent', 'PERMANENT', 1)`,
      `INSERT INTO package_tag_sites (repository, merge_commit_sha, pr_number, package, tag, receipt, file, line) VALUES
         (${SIDEKIQ}, 'side1', 1, 'sidekiq', '@noRailsEquivalent', 'PERMANENT', 'lib/a.ts', 12)`,
      `INSERT INTO package_skip_tests (repository, merge_commit_sha, pr_number, package, file, test_name, cited_anchor) VALUES
         (${SIDEKIQ}, 'side1', 1, 'sidekiq', 'test/csv.test.ts', 'can be resumed', 'async')`,
      `INSERT INTO claude_md_sections (repository, merge_commit_sha, pr_number, file, heading, anchor, lede) VALUES
         (${SIDEKIQ}, 'side1', 1, 'CLAUDE.md', 'Async', 'async', 'Every promise is owned')`,
      `INSERT INTO package_file_stats (repository, merge_commit_sha, pr_number, package, rails_file, ts_file, methods_matched, methods_missing, tests_matched, tests_total) VALUES
         (${SIDEKIQ}, 'side1', 1, 'sidekiq', 'sidekiq/job.rb', 'sidekiq/job.ts', 5, 4, 0, 0)`,
    ])
      await stats(sql);
  });

  it("shows its own gates and links its own repository's PR, files and parity config", async () => {
    const body = await page("show", { name: "sidekiq" });
    expect(body).toContain('as of <a href="https://github.com/blazetrailsdev/sidekiq/pull/1">sidekiq#1</a>');
    expect(body).toContain('href="https://github.com/blazetrailsdev/sidekiq/blob/side1/CLAUDE.md"');
    expect(body).toContain('<a href="https://github.com/blazetrailsdev/sidekiq/blob/side1/parity.config.ts"><code>parity.config.ts</code></a> in blazetrailsdev/sidekiq.');
    expect(body).toContain("by merged sidekiq PR");
    expect(body).toContain("45 / 50");
    expect(body).toContain("31 / 32");
    expect(body).toContain("<code>sidekiq/job.rb</code>");
    expect(body).not.toContain("1 / 1,000");
    expect(body).not.toContain("github.com/blazetrailsdev/trails/");
  });

  it("shows its receipts, marks, skips and sections, linked to its own repository", async () => {
    const body = await page("deviations", { name: "sidekiq" });
    expect(body).toContain('at <a href="https://github.com/blazetrailsdev/sidekiq/commit/side1">');
    expect(body).toContain('href="https://github.com/blazetrailsdev/sidekiq/blob/side1/lib/a.ts#L12"');
    expect(body).toContain('href="https://github.com/blazetrailsdev/sidekiq/blob/side1/CLAUDE.md#async">Async</a>');
    expect(body).toContain("<code>params</code></td><td><strong>31 / 32</strong>");
    expect(body).toContain("can be resumed");
    expect(body).not.toContain("github.com/blazetrailsdev/trails/");
  });

  it("changes nothing on a trails package's pages, even one of the same name", async () => {
    const show = await page("show", { name: "arel" });
    expect(show).toContain('as of <a href="https://github.com/blazetrailsdev/trails/pull/2">trails#2</a>');
    expect(show).toContain("50 / 100");
    expect(show).toContain("9 / 10");
    expect(show).not.toContain("1 / 1,000");
    expect(await page("deviations", { name: "arel" })).toContain("<code>params</code></td><td><strong>9 / 10</strong>");
  });

  it("keeps the page of a package its repository has dropped", async () => {
    expect(await page("show", { name: "retired" })).toContain("sidekiq#0</a>");
  });
});

describe("PackagesController#work", () => {
  it("groups stories by RFC, ready first, done collapsed", async () => {
    const body = await page("work", { name: "arel" });
    const group = body.slice(body.indexOf('href="/rfc/0002-arel-only"'), body.indexOf('href="/rfc/0023'));
    const order = ["arel-ready-a", "arel-ready-b", "arel-wip", "arel-blocked", "1 done or closed", "arel-shipped"];
    const positions = order.map((id) => group.indexOf(id));
    expect(positions.every((p) => p > -1)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it("counts done events per week", async () => {
    const body = await page("work", { name: "arel" });
    expect(body).toContain("<code>2026-11-02</code></td><td><strong>2</strong>");
    expect(body).not.toContain("2026-11-09");
  });

  it("answers 404 for an unknown package", async () => {
    const tc = await controllerTestCase(PackagesController);
    await expect(tc.get("work", { params: { name: "nope" } })).rejects.toThrow("No package nope");
  });
});

describe("a gate's coverage", () => {
  const COVERAGE = {
    params: { state: "not-enrolled", enrollment: "paramNames" },
    predicates: { state: "not-run", enrollment: "compareApi" },
    api: { state: "not-enrolled", enrollment: "compareApi" },
    tests: { state: "not-run", enrollment: null },
    callMismatchesExclude: { state: "not-enrolled", enrollment: "compareApi" },
    rubyCompatBaseline: { state: "not-run", enrollment: "compareApi" },
    callArgsBaseline: { state: "enrolled", enrollment: "compareApi" },
    extraSurface: { state: "enrolled", enrollment: "compareApi" },
    sends: { state: "enrolled", enrollment: null },
  };

  /** `racc`, on the newest commit, with no ratio in any gate. */
  async function racc(coverage: unknown): Promise<void> {
    await stats(`INSERT INTO package_meta (merge_commit_sha, pr_number, package, rails_counterpart, coverage) VALUES
      ('sha4', 4, 'racc', 'racc', ${coverage === null ? "NULL" : `'${JSON.stringify(coverage)}'`})`);
    await stats(`INSERT INTO package_mark_stats (merge_commit_sha, pr_number, package, mark, value) VALUES
      ('sha4', 4, 'racc', 'callMismatchesExclude', 0), ('sha4', 4, 'racc', 'rubyCompatBaseline', 0),
      ('sha4', 4, 'racc', 'callArgsBaseline', 0), ('sha4', 4, 'racc', 'extraSurfaceNovel', NULL), ('sha4', 4, 'racc', 'sends', 7)`);
  }
  const mark = (body: string, name: string) => new RegExp(`<code>${name}</code></td><td><strong>(.*?)</strong>`).exec(body)?.[1];

  it("says not enrolled or not run in place of a 0 or a blank, and keeps every other figure", async () => {
    await racc(COVERAGE);
    const body = await page("deviations", { name: "racc" });
    expect(mark(body, "callMismatchesExclude")).toBe("not enrolled");
    expect(mark(body, "rubyCompatBaseline")).toBe("not run");
    expect(mark(body, "callArgsBaseline")).toBe("0");
    expect(mark(body, "extraSurfaceNovel")).toBe("0");
    expect(mark(body, "sends")).toBe("7");
    expect(await page("show", { name: "racc" })).toContain(
      "Not measured for this package: API surface (not enrolled), Tests (not run), Privates (not enrolled), Assertion counts (not run), Param names (not enrolled), Predicates (not run).",
    );
    for (const view of ["grid", "table"]) {
      const index = await page("index", { view });
      expect(index).toContain('<span class="muted">not enrolled</span>');
      expect(index).toContain('<span class="muted">not run</span>');
    }
    const table = await page("index", { view: "table" });
    expect(table.split('<td class="num">not enrolled</td>')).toHaveLength(3);
  });

  it("renders a summary without coverage as before", async () => {
    await racc(null);
    const body = await page("deviations", { name: "racc" });
    expect(mark(body, "callMismatchesExclude")).toBe("0");
    expect(mark(body, "extraSurfaceNovel")).toBe("—");
    expect(await page("show", { name: "racc" })).toContain("Not measured for this package: API surface, Tests, Privates,");
    expect(await page("index", {})).toContain('<span class="muted">no data</span>');
  });
});
