import { describe, expect, it } from "vitest";
import { ReleasesHelper } from "../../app/helpers/releases-helper.ts";

const h = ReleasesHelper;

describe("ReleasesHelper", () => {
  it("builds the release page, screen and log paths, encoded", () => {
    expect(h.releasePagePath("0.1.0-alpha0.9")).toBe("/releases/0.1.0-alpha0.9");
    expect(h.releaseScreenPath({ id: "a b" })).toBe("/releases/screen?id=a%20b");
    expect(h.releaseLogPath({ id: "a&b" })).toBe("/releases/log?id=a%26b");
  });

  it("gives each step state its own class", () => {
    expect(["ok", "running", "failed", "skipped", "pending"].map((s) => h.releaseStepClass(s as never))).toEqual([
      "rs-ok", "rs-run", "rs-fail", "rs-skip", "rs-wait",
    ]);
  });

  it("links trails PRs and commits on GitHub", () => {
    expect(h.trailsPrUrl(11126)).toBe("https://github.com/blazetrailsdev/trails/pull/11126");
    expect(h.trailsCommitUrl("87f7f0e")).toBe("https://github.com/blazetrailsdev/trails/commit/87f7f0e");
  });
});
