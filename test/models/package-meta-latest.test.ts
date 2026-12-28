import { beforeAll, describe, expect, it } from "vitest";
import { PackageMeta } from "../../app/models/package-meta.ts";
import { Stats } from "../../app/models/stats.ts";
import { seriesNames } from "../../app/models/parity-day.ts";
import { createScratchStatsDatabase } from "./stats-schema.ts";

describe("PackageMeta.latest", () => {
  beforeAll(async () => {
    await createScratchStatsDatabase();
    const adapter = await Stats.connectionPool().leaseConnection();
    await adapter.execute(
      `INSERT INTO package_meta (repository, merge_commit_sha, pr_number, package) VALUES
         ('o/a', 'a8', 8, 'gone'), ('o/a', 'a9', 9, 'one'), ('o/a', 'a9', 9, 'two'), ('o/b', 'b1', 1, 'old'), ('o/b', 'b2', 2, 'three')`,
    );
  });

  it("is each repository's newest commit's packages, however the PR numbers compare", async () => {
    expect(await PackageMeta.latest().order("package").pluck("repository", "package")).toEqual([["o/a", "one"], ["o/b", "three"], ["o/a", "two"]]);
  });
});

describe("seriesNames", () => {
  const TRAILS = "blazetrailsdev/trails";
  const SIDEKIQ = "blazetrailsdev/sidekiq";

  it("keeps trails' names and a package named after its repository, and prefixes any other", () => {
    expect([...seriesNames([[TRAILS, "all"], [SIDEKIQ, "sidekiq"], [SIDEKIQ, "all"], [SIDEKIQ, "all"]]).values()]).toEqual(["all", "sidekiq", "sidekiq/all"]);
  });

  it("gives every repository but trails its full name where two would share one, in any order", () => {
    const packages: [string, string][] = [[SIDEKIQ, "sidekiq"], [TRAILS, "sidekiq"], ["a/x", "all"], ["b/x", "all"]];
    const names = seriesNames(packages);
    expect([...names.values()]).toEqual(["blazetrailsdev/sidekiq/sidekiq", "sidekiq", "a/x/all", "b/x/all"]);
    expect(new Map([...seriesNames([...packages].reverse())].reverse())).toEqual(names);
  });
});
