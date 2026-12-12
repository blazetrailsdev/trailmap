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

  it("links a release's tag and its release.yml runs", () => {
    expect(h.trailsTagUrl("0.1.0-alpha0.8")).toBe("https://github.com/blazetrailsdev/trails/tree/v0.1.0-alpha0.8");
    expect(h.releaseWorkflowUrl("0.1.0-alpha0.8")).toBe(
      "https://github.com/blazetrailsdev/trails/actions/workflows/release.yml?query=branch%3Av0.1.0-alpha0.8",
    );
  });

  it("links a tmux pane's page and its screen relay, and no other pane", () => {
    expect(h.paneLink("%77")).toBe("/panes/77");
    expect(h.paneLink("%7/../x")).toBe("#");
    expect(h.paneScreenPath("%41")).toBe("/fleet/pane/41/screen");
    expect(h.releaseRunPath({ id: "tag v1", version: "0.1.0-alpha0.9" })).toBe("/releases/0.1.0-alpha0.9?run=tag%20v1");
  });

  it("links trails PRs and commits on GitHub", () => {
    expect(h.trailsPrUrl(11126)).toBe("https://github.com/blazetrailsdev/trails/pull/11126");
    expect(h.trailsCommitUrl("87f7f0e")).toBe("https://github.com/blazetrailsdev/trails/commit/87f7f0e");
  });

  it("writes a time in UTC, whatever offset it came with", () => {
    expect(h.releaseTime("2026-12-11T12:47:00-05:00")).toBe("2026-12-11 17:47 UTC");
  });
});
