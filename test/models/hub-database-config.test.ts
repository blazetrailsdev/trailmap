import { describe, expect, it } from "vitest";
import { Base } from "@blazetrails/activerecord";
import { env } from "@blazetrails/ruby-compat";
import { Hub } from "../../app/models/hub.ts";
import databases, {
  HUB_MIGRATIONS_PATH,
  hasHubDatabase,
} from "../../config/database.ts";

/**
 * `config/database.ts`'s hub half — the twin of test/config/database.test.ts.
 *
 * The three-tier shape matters as much as the values: `trails db` fans out over
 * the entries of the current environment, so a `hub` key that went missing
 * from one of them would stop that environment migrating the hub at all, with
 * no error anywhere.
 */
describe("the database configuration", () => {
  it("names a primary, a hub and a stats in every environment", () => {
    const configs = databases as Record<string, Record<string, { adapter?: string }>>;

    expect(Object.keys(configs).sort()).toEqual(["development", "production", "test"]);
    for (const [name, entry] of Object.entries(configs)) {
      expect(Object.keys(entry).sort(), name).toEqual(
        name === "production" ? ["hub", "primary", "queue", "stats", "statsSync"] : ["hub", "primary", "stats"],
      );
      expect(entry.primary!.adapter, name).toBe("sqlite3");
      expect(entry.hub!.adapter, name).toBe("postgresql");
    }
  });

  it("points the hub's migrations away from the task domain's", () => {
    const configs = databases as Record<string, Record<string, { migrationsPaths?: string }>>;

    // Not `db/migrate`: that is the tasks CLI's shared history, and running it
    // against Postgres is what `--database hub` already does by accident.
    expect(HUB_MIGRATIONS_PATH).toBe("db/hub-migrate");
    expect(configs.development!.hub!.migrationsPaths).toBe(HUB_MIGRATIONS_PATH);
    expect(configs.development!.primary!.migrationsPaths).toBeUndefined();
  });

  it("agrees with hasHubDatabase", () => {
    expect(hasHubDatabase()).toBe(Boolean(env.HUB_DATABASE_URL));
  });

  it("is what Hub connects to, in a pool of its own", () => {
    expect(Hub.connectionSpecificationName).toBe("Hub");
    expect(Hub.connectionPool()).not.toBe(Base.connectionPool());
    expect(Hub.connectionPool().dbConfig.name).toBe("hub");
  });
});
