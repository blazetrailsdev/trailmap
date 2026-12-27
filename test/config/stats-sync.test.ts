import { afterEach, describe, expect, it } from "vitest";
import { setX } from "../support/config-x.ts";
import { statsSyncRepositories } from "../../config/stats-sync.ts";

afterEach(() => setX("statsSync", "repositories", undefined));

describe("statsSyncRepositories", () => {
  it("is trails alone when unset or empty", () => {
    expect(statsSyncRepositories()).toEqual(["blazetrailsdev/trails"]);
    setX("statsSync", "repositories", " , ");
    expect(statsSyncRepositories()).toEqual(["blazetrailsdev/trails"]);
  });

  it("lists each name once, in order, and does not add trails to a list without it", () => {
    setX("statsSync", "repositories", "a/b, c.d/e_f ,a/b");
    expect(statsSyncRepositories()).toEqual(["a/b", "c.d/e_f"]);
  });

  it.each(["trails", "a/b/c", "a/b'; DROP TABLE x", "a/$(id)", "-R/x"])("refuses %s", (name) => {
    setX("statsSync", "repositories", `a/b,${name}`);
    expect(() => statsSyncRepositories()).toThrow("is not an owner/repo name");
  });
});
