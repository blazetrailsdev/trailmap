import { Trails } from "@blazetrails/trailties";
import { describe, expect, it } from "vitest";
import { Trailmap } from "../../config/application.ts";
import { primaryDatabaseConfig } from "../../config/database.ts";
import { checkTasksDatabase } from "../../config/initializers/tasks-database.ts";

describe("checkTasksDatabase", () => {
  it("is registered as a server block", () => {
    expect(Trailmap.registeredBlocksFor("server")).toContain(checkTasksDatabase);
  });

  it("accepts an environment that names a database", () => {
    expect(() => checkTasksDatabase()).not.toThrow();
  });

  it("refuses to serve production with no TASKS_DATABASE", () => {
    const trailsEnv = Trails.env;
    Trails.env = "production";
    try {
      // The suite's environment has no TASKS_DATABASE (test/support/test-env.ts).
      expect(primaryDatabaseConfig().database).toBeUndefined();
      expect(() => checkTasksDatabase()).toThrow(/TASKS_DATABASE is not set/);
    } finally {
      Trails.env = trailsEnv;
    }
  });
});
