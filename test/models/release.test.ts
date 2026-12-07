/** The pure half of `app/models/release.ts`: versions, titles, the timeline and login links. */
import { describe, expect, it } from "vitest";
import { loginLinks, nextVersion, releasesFrom, releaseTitleVersion, runSteps } from "../../app/models/release.ts";

describe("nextVersion", () => {
  it("bumps the last number, so an alpha stays an alpha", () => {
    expect(nextVersion("0.1.0-alpha0.8")).toBe("0.1.0-alpha0.9");
    expect(nextVersion("0.1.0-alpha0.9")).toBe("0.1.0-alpha0.10");
    expect(nextVersion("1.2.3")).toBe("1.2.4");
    expect(nextVersion(null)).toBe("0.1.0-alpha0.1");
  });
});

describe("releaseTitleVersion", () => {
  it("reads a release PR's title, with or without the squash suffix", () => {
    expect(releaseTitleVersion("chore(release): v0.1.0-alpha0.8")).toBe("0.1.0-alpha0.8");
    expect(releaseTitleVersion("chore(release): v0.1.0-alpha0.8 (#11126)")).toBe("0.1.0-alpha0.8");
    expect(releaseTitleVersion("chore(release): bump tooling")).toBeNull();
    expect(releaseTitleVersion(null)).toBeNull();
  });
});

describe("releasesFrom", () => {
  it("lists the anchor's versions newest first, each with its packages, the new ones, and its PR", () => {
    const catalog = {
      times: { "0.0.0-stage": "2026-11-27T00:00:00Z", "0.1.0-alpha0.1": "2026-11-28T00:00:00Z", "0.1.0-alpha0.2": "2026-11-29T00:00:00Z" },
      versions: new Map([
        ["trails", ["0.0.0-stage", "0.1.0-alpha0.1", "0.1.0-alpha0.2"]],
        ["arel", ["0.1.0-alpha0.1", "0.1.0-alpha0.2"]],
        ["kredis", ["0.0.0-stage", "0.1.0-alpha0.2"]],
      ]),
    };
    const prs = new Map([["0.1.0-alpha0.2", { pr: 12, sha: "abc123" }]]);

    const releases = releasesFrom(catalog, prs);

    expect(releases.map((r) => r.version)).toEqual(["0.1.0-alpha0.2", "0.1.0-alpha0.1"]);
    expect(releases[0]).toEqual({
      version: "0.1.0-alpha0.2",
      publishedAt: "2026-11-29T00:00:00Z",
      pr: 12,
      sha: "abc123",
      packages: ["arel", "kredis", "trails"],
      added: ["kredis"],
    });
    expect(releases[1]!.pr).toBeNull();
    expect(releases[1]!.added).toEqual(["arel", "trails"]);
  });
});

const LOG = [
  "::release-step preflight start",
  "Not on npm: @blazetrails/kredis",
  "::release-step preflight ok",
  "::release-step bootstrap start",
  "Publishing @blazetrails/kredis@0.1.0-alpha0.8",
  "Authenticate your account at:",
  "\x1b[36mhttps://www.npmjs.com/auth/cli/3b9e-77\x1b[0m",
  "",
].join("\r\n");

describe("runSteps", () => {
  it("builds the timeline from the markers, each step holding its own lines", () => {
    const steps = runSteps(LOG, "running");

    expect(steps.map((s) => [s.key, s.state])).toEqual([
      ["preflight", "ok"],
      ["bootstrap", "running"],
      ["pr", "pending"],
      ["ci", "pending"],
      ["merge", "pending"],
      ["tag", "pending"],
      ["publish", "pending"],
    ]);
    expect(steps[0]!.tail).toBe("Not on npm: @blazetrails/kredis");
    expect(steps[1]!.tail).toContain("https://www.npmjs.com/auth/cli/3b9e-77");
    expect(steps[1]!.tail).not.toContain("\x1b");
  });

  it("marks the step a finished run stopped in as failed, not running", () => {
    expect(runSteps(LOG, "failed")[1]!.state).toBe("failed");
  });

  it("reads skip and fail markers", () => {
    const steps = runSteps("::release-step bootstrap skip\n::release-step pr start\nboom\n::release-step pr fail\n", "failed");
    expect(steps[1]!.state).toBe("skipped");
    expect(steps[2]!.state).toBe("failed");
    expect(steps[2]!.tail).toBe("boom");
  });
});

describe("loginLinks", () => {
  it("finds each npm login URL once, without the terminal's colour codes", () => {
    expect(loginLinks(LOG + LOG)).toEqual(["https://www.npmjs.com/auth/cli/3b9e-77"]);
    expect(loginLinks("see https://evil.example/auth/cli/x")).toEqual([]);
  });
});

describe("npmRegistry", () => {
  it("defaults to the public registry and drops a trailing slash", async () => {
    const { npmRegistry } = await import("../../app/models/release.ts");
    const { setEnv } = await import("@blazetrails/ruby-compat");
    expect(npmRegistry()).toBe("https://registry.npmjs.org");
    setEnv("NPM_REGISTRY", "http://mirror.test/npm/");
    expect(npmRegistry()).toBe("http://mirror.test/npm");
    setEnv("NPM_REGISTRY", undefined);
  });
});
