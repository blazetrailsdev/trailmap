/** The pure half of `app/models/release.ts`: versions, titles, the timeline and login links. */
import { describe, expect, it } from "vitest";
import { setEnv } from "@blazetrails/ruby-compat";
import { Stats } from "../../app/models/stats.ts";
import { createScratchStatsDatabase } from "./stats-schema.ts";
import { clearNpmCache, loginLinks, npmCatalog, releasePullRequests, nextVersion, releasesFrom, releaseTitleVersion, runSteps } from "../../app/models/release.ts";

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
    expect(npmRegistry()).toBe("https://registry.npmjs.org");
    setEnv("NPM_REGISTRY", "http://mirror.test/npm/");
    expect(npmRegistry()).toBe("http://mirror.test/npm");
    setEnv("NPM_REGISTRY", undefined);
  });
});

describe("runSteps on a long log", () => {
  it("keeps the last lines of each step and stays linear", () => {
    const body = Array.from({ length: 200_000 }, (_, i) => `build line ${i}`).join("\n");
    const started = performance.now();
    const steps = runSteps(`::release-step bootstrap start\n${body}`, "running");
    expect(performance.now() - started).toBeLessThan(2_000);
    const tail = steps[1]!.tail.split("\n");
    expect(tail).toHaveLength(30);
    expect(tail.at(-1)).toBe("build line 199999");
  });

  it("does not let an unterminated OSC sequence swallow the markers after it", () => {
    const log = "::release-step preflight start\n\x1b]0;title\n::release-step preflight ok\n::release-step pr start\nbell\x07\n";
    const steps = runSteps(log, "running");
    expect(steps[0]!.state).toBe("ok");
    expect(steps[2]!.state).toBe("running");
  });
});

describe("releasePullRequests", () => {
  it("reads merged release PRs, by version, with their merge commits", async () => {
    await createScratchStatsDatabase();
    setEnv("STATS_DB", ":memory:");
    try {
      const adapter = await Stats.connectionPool().leaseConnection();
      await adapter.execute(
        `INSERT INTO pull_requests (number, title, merge_commit_sha, merged_at) VALUES
           (11126, 'chore(release): v0.1.0-alpha0.8', '87f7f0e', '2026-12-05T01:07:16Z'),
           (11127, 'chore(release): v0.1.0-alpha0.9', 'abc', ''),
           (11128, 'fix(arel): chore(release): v1', 'def', '2026-12-05T02:00:00Z')`,
      );
      const prs = await releasePullRequests();
      expect([...prs]).toEqual([["0.1.0-alpha0.8", { pr: 11126, sha: "87f7f0e" }]]);
    } finally {
      setEnv("STATS_DB", undefined);
    }
  });
});

describe("npmCatalog", () => {
  it("leaves out a package npm will not give, and serves the last read when npm is down", async () => {
    const { getHttpAsync } = await import("@blazetrails/ruby-compat");
    let down = false;
    const http = await getHttpAsync();
    const server = http.createServer((req, res) => {
      const name = decodeURIComponent((req.url ?? "").slice(1));
      const json = (body: unknown) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (down) {
        res.writeHead(503);
        return res.end();
      }
      if (name === "-/org/blazetrails/package") return json({ "@blazetrails/trails": "write", "@blazetrails/arel": "write" });
      if (name === "@blazetrails/trails") return json({ versions: { "0.1.0-alpha0.1": {} }, time: { "0.1.0-alpha0.1": "2026-11-27T00:00:00Z" } });
      res.writeHead(429);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    setEnv("NPM_REGISTRY", `http://127.0.0.1:${address && typeof address === "object" ? address.port : 0}`);
    try {
      clearNpmCache();
      const fresh = await npmCatalog();
      expect([...fresh.versions.keys()]).toEqual(["trails"]);
      expect(fresh.unread).toEqual(["arel"]);
      expect(fresh.staleSince).toBeNull();

      // Past the cache's life, with npm down: the last read, marked stale.
      down = true;
      const now = Date.now;
      Date.now = () => now() + 10 * 60_000;
      try {
        const stale = await npmCatalog();
        expect([...stale.versions.keys()]).toEqual(["trails"]);
        expect(stale.staleSince).not.toBeNull();
      } finally {
        Date.now = now;
      }

      // With no read to fall back on, the failure is the caller's.
      clearNpmCache();
      await expect(npmCatalog()).rejects.toThrow(/npm answered 503/);
    } finally {
      clearNpmCache();
      setEnv("NPM_REGISTRY", undefined);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("npmCatalog(wanted)", () => {
  it("re-reads a fresh cache that lacks a just-published version, and keeps the old read if npm is down", async () => {
    let onCleanup = () => {};
    const { getHttpAsync } = await import("@blazetrails/ruby-compat");
    let versions = ["0.1.0-alpha0.8"];
    let down = false;
    let reads = 0;
    const server = (await getHttpAsync()).createServer((req, res) => {
      const name = decodeURIComponent((req.url ?? "").slice(1));
      if (down) {
        res.writeHead(503);
        return res.end();
      }
      if (name === "-/org/blazetrails/package") reads++;
      res.writeHead(200, { "content-type": "application/json" });
      if (name === "-/org/blazetrails/package") return res.end(JSON.stringify({ "@blazetrails/trails": "write" }));
      res.end(JSON.stringify({ versions: Object.fromEntries(versions.map((v) => [v, {}])), time: {} }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    setEnv("NPM_REGISTRY", `http://127.0.0.1:${address && typeof address === "object" ? address.port : 0}`);
    try {
      clearNpmCache();
      await npmCatalog();
      // A version the cache has, or none asked for, costs no read.
      await npmCatalog("0.1.0-alpha0.8");
      await npmCatalog();
      expect(reads).toBe(1);

      // npm down when a run says it published alpha0.9: the old read, marked stale, not a blank history.
      down = true;
      const stale = await npmCatalog("0.1.0-alpha0.9");
      expect(stale.versions.get("trails")).toEqual(["0.1.0-alpha0.8"]);
      expect(stale.staleSince).not.toBeNull();

      // The failed re-read used up this cache life's one: npm is not asked again until it expires.
      down = false;
      versions = ["0.1.0-alpha0.8", "0.1.0-alpha0.9"];
      expect((await npmCatalog("0.1.0-alpha0.9")).versions.get("trails")).toEqual(["0.1.0-alpha0.8"]);
      expect(reads).toBe(1);

      // Past the cache's life, npm back with the version: read once more, and it is there.
      const now = Date.now;
      Date.now = () => now() + 10 * 60_000;
      onCleanup = () => (Date.now = now);
      const fresh = await npmCatalog("0.1.0-alpha0.9");
      expect(fresh.versions.get("trails")).toContain("0.1.0-alpha0.9");
      expect(reads).toBe(2);
      await npmCatalog("0.1.0-alpha0.9");
      expect(reads).toBe(2);

      // A version npm still lacks after its re-read (registry lag) is re-read for
      // once per cache life, not on every view.
      await npmCatalog("0.1.0-alpha0.10");
      await npmCatalog("0.1.0-alpha0.10");
      await npmCatalog("0.1.0-alpha0.10");
      expect(reads).toBe(3);
    } finally {
      onCleanup();
      clearNpmCache();
      setEnv("NPM_REGISTRY", undefined);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
