/**
 * `snapshot` keeps a whole-table read until the file behind it changes. What
 * matters is when it must NOT answer from what it kept: another connection's
 * commit, this connection's own write, and anything read inside a transaction.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getFs, getOs, getPath } from "@blazetrails/ruby-compat";
import { Base } from "@blazetrails/activerecord";
import { TestCase } from "@blazetrails/activesupport/test-case";
import { snapshot } from "../../app/models/snapshot.ts";
import { withoutFixtures, withoutTransactionalTests } from "../support/transactional-tests.ts";

// Commits to a database of its own: inside the fixture transaction nothing is ever kept.
withoutTransactionalTests(TestCase);
withoutFixtures(TestCase);

/** @trails-typegen no-schema */
class Log extends Base {
  static {
    this.tableName = "logs";
  }
}
class OtherProcess extends Base {
  static {
    this.abstractClass = true;
  }
}

describe("snapshot", () => {
  let dir: string;
  let builds = 0;
  let name = "";
  const count = async (): Promise<number> =>
    snapshot(Log, name, async () => {
      builds++;
      return Number(await (await Log.leaseConnection()).selectValue("SELECT COUNT(*) FROM logs"));
    });

  beforeAll(async () => {
    dir = getFs().mkdtempSync!(getPath().join(getOs().tmpdir!(), "snapshot-"));
    const config = { adapter: "sqlite3", database: getPath().join(dir, "log.db"), pool: 1, pragmas: { journal_mode: "wal" } };
    await Log.establishConnection(config);
    await OtherProcess.establishConnection(config);
    await (await Log.leaseConnection()).execute("CREATE TABLE logs (id INTEGER PRIMARY KEY, at TEXT)");
  });
  afterAll(async () => {
    await Log.removeConnection();
    await OtherProcess.removeConnection();
    getFs().rmSync(dir, { recursive: true, force: true });
  });
  beforeEach((context) => {
    builds = 0;
    name = context.task.name;
  });

  const insert = async (model: typeof Base) =>
    (await model.leaseConnection()).execute("INSERT INTO logs (at) VALUES ('now')");

  it("builds once while nothing changes, for concurrent callers too", async () => {
    const [first, second] = await Promise.all([count(), count()]);
    expect([second, await count()]).toEqual([first, first]);
    expect(builds).toBe(1);
  });

  it("builds again after another connection commits", async () => {
    const before = await count();
    await insert(OtherProcess);
    expect(await count()).toBe(before + 1);
  });

  it("builds again after this connection writes", async () => {
    const before = await count();
    await insert(Log);
    expect(await count()).toBe(before + 1);
  });

  it("builds again after an update that adds no row", async () => {
    await count();
    await (await OtherProcess.leaseConnection()).execute("UPDATE logs SET at = 'later'");
    await count();
    expect(builds).toBe(2);
  });

  it("keeps nothing it read inside a transaction that rolls back", async () => {
    const before = await count();
    const connection = await Log.leaseConnection();
    await connection
      .transaction(async () => {
        await insert(Log);
        expect(await count()).toBe(before + 1);
        throw new Error("roll back");
      })
      .catch(() => {});
    expect(await count()).toBe(before);
  });

  // tasks.db has a pool of one: a request that kept the connection while it
  // awaited another request's build would hold what that build needs.
  it("gives its connection back before it builds", async () => {
    await Log.releaseConnection();
    let held: unknown;
    await snapshot(Log, name, async () => {
      held = Log.connectionPool().isActiveConnection();
    });
    expect(held).toBeFalsy();
  });

  it("keeps no failure", async () => {
    const fail = () => snapshot(Log, name, async () => { throw new Error("locked"); });
    await expect(fail()).rejects.toThrow("locked");
    expect(await count()).toBeGreaterThanOrEqual(0);
  });
});
