import { env, getFs, getOs, getPath } from "@blazetrails/ruby-compat";
import { Base, MigrationContext } from "@blazetrails/activerecord";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { STATS_SYNC_MIGRATIONS_PATH, statsSyncDatabaseConfig } from "../../config/database.ts";
import { ApiCompareStat } from "../../app/models/stats-sync/api-compare-stat.ts";
import { PackageMeta } from "../../app/models/stats-sync/package-meta.ts";
import { StatsSyncRecord } from "../../app/models/stats-sync/stats-sync-record.ts";
import { TestCompareStat } from "../../app/models/stats-sync/test-compare-stat.ts";
import { packagesMissingCompareData } from "../../lib/stats-sync/missing-compare-data.ts";
import { TestCase } from "@blazetrails/activesupport/test-case";
import { withoutFixtures, withoutTransactionalTests } from "../support/transactional-tests.ts";

const TRAILS = "blazetrailsdev/trails";

// Rails' `self.use_transactional_tests = false`: this file opens, migrates and
// deletes its own stats-sync database, which a test's fixture transaction
// would outlive. vitest isolates each file, so this reaches no other. It
// borrows `Base` to migrate that database, then hands `Base` back the suite's
// `primary` with `establishConnection()`, which fixture setup reads.
withoutTransactionalTests(TestCase);
withoutFixtures(TestCase);

interface Row {
  package: string;
  rails_counterpart: string | null;
  description: string | null;
  compare_keys: string | null;
}

const writable = env as Record<string, string | undefined>;
let dir: string;

const meta = (pkg: string, attributes: Partial<Row> = {}): Row => ({
  package: pkg,
  rails_counterpart: pkg,
  description: null,
  compare_keys: null,
  ...attributes,
});

async function seed(metas: Row[], apiKeys: string[], testKeys: string[], sha = "new", pr = 2, repository = TRAILS): Promise<void> {
  const key = { merge_commit_sha: sha, pr_number: pr, repository };
  await PackageMeta.insertAll(metas.map((m) => ({ ...key, ...m })));
  if (apiKeys.length > 0) await ApiCompareStat.insertAll(apiKeys.map((p) => ({ ...key, package: p })));
  if (testKeys.length > 0) await TestCompareStat.insertAll(testKeys.map((p) => ({ ...key, package: p })));
}

describe("packagesMissingCompareData", () => {
  beforeAll(async () => {
    dir = getFs().mkdtempSync!(getPath().join(getOs().tmpdir!(), "missing-compare-data-"));
    writable["STATS_SYNC_DB"] = getPath().join(dir, "stats.db");
    await StatsSyncRecord.establishConnection(statsSyncDatabaseConfig());
    await Base.establishConnection(statsSyncDatabaseConfig());
    try {
      await new MigrationContext([getPath().resolve(STATS_SYNC_MIGRATIONS_PATH)]).migrate();
    } finally {
      await Base.establishConnection();
    }
  });

  beforeEach(async () => {
    await PackageMeta.deleteAll();
    await ApiCompareStat.deleteAll();
    await TestCompareStat.deleteAll();
  });

  afterAll(async () => {
    try {
      await StatsSyncRecord.removeConnection();
    } finally {
      delete writable["STATS_SYNC_DB"];
      getFs().rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports only a package missing rows with no reason", async () => {
    await seed(
      [
        meta("complete"),
        meta("no-api"),
        meta("no-tests", { description: "No Tests (Not in parity:test: compareTests: false)" }),
        meta("solid-cache", {
          description: "Solid Cache (Not in parity:api: no package) (Not in parity:test: no package)",
        }),
      ],
      ["complete", "no-tests"],
      ["complete", "no-api"],
    );
    await ApiCompareStat.insertAll([{ merge_commit_sha: "new", pr_number: 2, package: "no-api", scope: "scoped" }]);
    await TestCompareStat.insertAll([{ merge_commit_sha: "new", pr_number: 2, package: "no-tests", scope: "scoped" }]);
    expect(await packagesMissingCompareData(TRAILS)).toEqual([{ package: "no-api", missing: ["api"] }]);
  });

  it("skips a trails-only package and reads every compare key", async () => {
    await seed(
      [meta("ruby-compat", { rails_counterpart: null }), meta("actionpack", { compare_keys: "actiondispatch,actioncontroller" })],
      ["actioncontroller"],
      ["actiondispatch"],
    );
    expect(await packagesMissingCompareData(TRAILS)).toEqual([]);
  });

  it("reads package_meta at the latest commit only", async () => {
    await seed([meta("gone")], [], [], "old", 1);
    await seed([meta("rack-test"), meta("rack")], ["rack"], ["rack", "rack-test"]);
    expect(await packagesMissingCompareData(TRAILS)).toEqual([{ package: "rack-test", missing: ["api"] }]);
  });

  it("reads each repository's own newest commit and compare keys", async () => {
    const other = "blazetrailsdev/other";
    await seed([meta("arel"), meta("rack")], ["arel"], ["arel", "rack"], "ours", 900);
    await seed([meta("arel"), meta("rack")], ["rack"], ["arel", "rack"], "theirs", 3, other);
    expect(await packagesMissingCompareData(TRAILS)).toEqual([{ package: "rack", missing: ["api"] }]);
    expect(await packagesMissingCompareData(other)).toEqual([{ package: "arel", missing: ["api"] }]);
  });

  it("reports the no-data packages of a real stats snapshot", async () => {
    const snapshot = JSON.parse(
      await getFs().readFile("test/fixtures/stats-sync/missing-compare-data-real-snapshot.json", "utf8"),
    ) as { merge_commit_sha: string; pr_number: number; package_meta: Row[]; api_compare_keys: string[]; test_compare_keys: string[] };
    await seed(snapshot.package_meta, snapshot.api_compare_keys, snapshot.test_compare_keys, snapshot.merge_commit_sha, snapshot.pr_number);
    const found = await packagesMissingCompareData(TRAILS);
    expect(found).toEqual([]);
  });
});
