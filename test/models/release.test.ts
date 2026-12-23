/** The pure half of `app/models/release.ts`: versions, titles, the timeline and login links. */
import { describe, expect, it } from "vitest";
import { env, getFs, setEnv } from "@blazetrails/ruby-compat";
import { Stats } from "../../app/models/stats.ts";
import { createScratchStatsDatabase } from "./stats-schema.ts";
import { type StepState, cleanLine, clearNpmCache, failureCause, isSuperseded, runnerState, loginLinks, mergeBlockers, needsAnotherRun, toPublish, npmCatalog, releasePullRequests, nextVersion, releasesFrom, releaseTitleVersion, runBadge, runFacts, runSteps, utcTime, npmPrompt, stepLines, stepLabel } from "../../app/models/release.ts";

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
  "::release-step bootstrap-dry-run start",
  "Not on npm: @blazetrails/kredis",
  "::release-step bootstrap-dry-run ok",
  "::release-step bootstrap start",
  "Publishing @blazetrails/kredis@0.1.0-alpha0.8",
  "Authenticate your account at:",
  "\x1b[36mhttps://www.npmjs.com/auth/cli/3b9e-77\x1b[0m",
  "",
].join("\r\n");
const stepOf = (steps: ReturnType<typeof runSteps>, key: string) => steps.find((step) => step.key === key)!;
/** The markers of the run that released trails#11360: red checks ended it. */
const alpha11 = (): Promise<string> => getFs().readFile("test/fixtures/release-0.1.0-alpha0.11.markers.log", "utf8") as Promise<string>;

describe("runSteps", () => {
  it("draws a real run's steps in the order its log gives them, then those still to come", async () => {
    const steps = runSteps(await alpha11(), "failed");

    const of = (state: string) => steps.filter((s) => s.state === state).map((s) => s.label);
    expect(steps.map((s) => s.label)).toEqual([...of("ok"), ...of("failed"), ...of("pending")]);
    expect(of("ok")).toEqual(["Checkout", "Install", "Pre-flight", "Bootstrap", "Version", "Commit", "Push", "Release PR"]);
    expect(of("failed")).toEqual(["CI"]);
    expect(of("pending")).toEqual(["Merge", "Tag", "Publish"]);
  });

  it("follows the log when its order is not the script's, and draws a step it has no label for", () => {
    const steps = runSteps("::release-step merge start\n::release-step merge ok\n::release-step branch start\n::release-step bootstrap start\n", "running");
    expect(steps.map((s) => s.key).slice(0, 4)).toEqual(["merge", "branch", "bootstrap", "checkout"]);
    expect(steps[1]!.label).toBe("branch");
  });

  it("gives a tag run its own steps", () => {
    expect(runSteps("::release-step tag start\n::release-step tag ok\n", "success", "tag").map((s) => `${s.key} ${s.state}`)).toEqual(["tag ok", "release pending"]);
  });

  it("builds the timeline from the markers, each step holding its own lines", () => {
    const steps = runSteps(LOG, "running");

    expect(steps.slice(0, 3).map((s) => [s.key, s.state])).toEqual([
      ["bootstrap-dry-run", "ok"],
      ["bootstrap", "running"],
      ["checkout", "pending"],
    ]);
    expect(steps[0]!.tail).toBe("Not on npm: @blazetrails/kredis");
    expect(steps[1]!.tail).toContain("https://www.npmjs.com/auth/cli/3b9e-77");
    expect(steps[1]!.tail).not.toContain("\x1b");
  });

  it("marks the step a finished run stopped in as failed, not running", () => {
    expect(stepOf(runSteps(LOG, "failed"), "bootstrap").state).toBe("failed");
  });

  it("draws no ringo-only step a complete old-style run never logged", () => {
    const keys = ["checkout", "install", "bootstrap-dry-run", "bootstrap", "version", "commit", "push", "pr", "checks", "merge", "release-tag", "release"];
    const log = keys.map((k) => `::release-step ${k} start\n::release-step ${k} ok\n`).join("");
    const steps = runSteps(log, "success");
    expect(steps.map((s) => s.key)).toEqual(keys);
    expect(steps.every((s) => s.state === "ok")).toBe(true);
  });

  it("drops an unlogged ringo-only step a running run has passed, and keeps one still ahead", () => {
    const steps = runSteps("::release-step pr start\n::release-step pr ok\n::release-step bump skip\n::release-step checks start\n", "running");
    // bump skipped: no trailmap checkout, so no re-pin is still to come either.
    expect(steps.map((s) => s.key)).toEqual(["pr", "bump", "checks", "checkout", "install", "bootstrap-dry-run", "bootstrap", "version", "commit", "push", "merge", "release-tag", "release"]);
    expect(runSteps("::release-step pr ok\n::release-step rc-publish start\n", "running").at(-1)!.key).toBe("consumer");
  });

  it("reads skip and fail markers", () => {
    const steps = runSteps("::release-step bootstrap skip\n::release-step pr start\nboom\n::release-step pr fail\n", "failed");
    expect(stepOf(steps, "bootstrap").state).toBe("skipped");
    expect(stepOf(steps, "pr").state).toBe("failed");
    expect(stepOf(steps, "pr").tail).toBe("boom");
  });
});

describe("runFacts", () => {
  it("reads the PR, the merge commit and the agents, and not the script the pane echoes", async () => {
    expect(runFacts(await alpha11())).toEqual({ pr: 11360, sha: null, agents: [], consumer: null, error: null, rc: null, rcRun: null, worktree: null });
    const sha = "b9eae38f3d1c66862206cf3b5b5ef88231d9266f";
    const echoed = 'echo "::release-pr $pr"\n    echo "::release-agent ${pane}"\n';
    expect(runFacts(`${echoed}::release-agent %77\r\n::release-agent %77\r\n::release-sha ${sha}\r\n`)).toEqual({ pr: null, sha, agents: ["%77"], consumer: null, error: null, rc: null, rcRun: null, worktree: null });
  });

  it("reads trailmap's bump PR, the last one named", () => {
    const bump = (n: number) => `::release-consumer https://github.com/blazetrailsdev/trailmap/pull/${n}\r\n`;
    expect(runFacts(`    echo "::release-consumer $bump"\n${bump(7)}${bump(8)}`).consumer).toBe(8);
  });
});

/** alpha0.14's first run: Bootstrap's `ok` glued to npm's spinner, then Commit failed. */
const alpha14Commit = (): Promise<string> => getFs().readFile("test/fixtures/release-0.1.0-alpha0.14-commit.log", "utf8") as Promise<string>;
/** alpha0.14's third run: git's progress redraws in Push, then the trailmap bump failed. */
const alpha14Bump = (): Promise<string> => getFs().readFile("test/fixtures/release-0.1.0-alpha0.14-bump.log", "utf8") as Promise<string>;

describe("cleanLine", () => {
  it("keeps a redraw's last segment and drops escapes and spinner frames", () => {
    expect(cleanLine("Compressing objects:   0% (1/175)\rCompressing objects: 100% (175/175), done.\r")).toBe("Compressing objects: 100% (175/175), done.");
    expect(cleanLine("\u2819\x1b[1G\x1b[0K\u2839\x1b[1G\x1b[0K")).toBe("");
    expect(cleanLine("\x1b]133;A;click_events=1\x07\x1b[32mok\x1b[39m")).toBe("ok");
  });
});

describe("runSteps on alpha0.14's logs", () => {
  it("reads a marker glued to a spinner frame, so Bootstrap is ok and Commit failed", async () => {
    const steps = runSteps(await alpha14Commit(), "failed");
    expect(stepOf(steps, "bootstrap").state).toBe("ok");
    expect(stepOf(steps, "commit").state).toBe("failed");
    for (const step of steps) {
      expect(step.tail).not.toMatch(/::release-|[\u2800-\u28ff]|\x1b|\r/);
    }
  });

  it("collapses git's progress to its last redraw, and leaves the Release PR step no log", async () => {
    const steps = runSteps(await alpha14Bump(), "failed");
    const push = stepOf(steps, "push").tail;
    expect(push).toMatch(/^Compressing objects: 100% \(175\/175\), done\.$/m);
    expect(push).not.toMatch(/Compressing objects: +0%/);
    expect(stepOf(steps, "pr").tail).toBe("");
    expect(stepOf(steps, "bump").state).toBe("failed");
    for (const step of steps) expect(step.tail).not.toMatch(/::release-|[\u2800-\u28ff]|\x1b|\r/);
  });

  it("names the failure from ::release-error, and not from the script the pane echoes", async () => {
    const log = await alpha14Bump();
    const { error } = runFacts(log);
    expect(error).toBe("trailmap could not install or generate under 0.1.0-alpha0.14-rc.g12e7c23");
    expect(failureCause(runSteps(log, "failed"), error)).toBe(error);
  });

  it("falls back to the failed step's last line that is not a stack frame", () => {
    const steps = runSteps("::release-step commit start\nstaged: this commit changes a generated file\n    at main (x.ts:1:2)\n::release-step commit fail\n", "failed");
    expect(failureCause(steps, null)).toBe("staged: this commit changes a generated file");
    expect(failureCause(runSteps("::release-step commit ok\n", "success"), null)).toBeNull();
  });
});

describe("runnerState", () => {
  it("says where and when the runner stopped, apart from the PR", () => {
    const steps = runSteps("::release-step bump start\n::release-step bump fail\n", "failed");
    expect(runnerState({ status: "running" }, steps)).toBeNull();
    expect(runnerState({ status: "failed", exitCode: 1, finished: "2026-12-16T11:54:37-05:00" }, steps)).toBe("runner stopped at trailmap bump 2026-12-16 16:54 UTC (exit 1)");
  });
});

describe("isSuperseded", () => {
  it("is true once the PR head is past the rc the error names", () => {
    const error = "trailmap could not install or generate under 0.1.0-alpha0.14-rc.g12e7c23";
    expect(isSuperseded(error, "12e7c23aa")).toBe(false);
    expect(isSuperseded(error, "16ebd7d00")).toBe(true);
    expect(isSuperseded(error, null)).toBe(false);
    expect(isSuperseded("main stayed red", "16ebd7d00")).toBe(false);
  });
});

describe("runBadge", () => {
  it("fails the run at its failed step, though ringo still calls it running", () => {
    const steps = runSteps("::release-step bootstrap start\n::release-step bootstrap fail\n", "running");
    expect(runBadge({ status: "running" }, false, steps)).toEqual({ status: "failed", text: "failed at Bootstrap" });
  });

  it("fails the run at a re-pin that failed inside Merge, not at Merge", () => {
    const log = ["checks start", "checks ok", "merge start", "rc-publish start", "rc-publish fail"].map((m) => `::release-step ${m}\n`).join("");
    expect(runBadge({ status: "failed" }, false, runSteps(log, "failed"))).toEqual({ status: "failed", text: "failed at Release candidate" });
    // ringo has ended, and the release PR it left open is still going on GitHub.
    expect(runBadge({ status: "failed" }, false, runSteps(log, "failed"), true)).toEqual({ status: "failed", text: "failed at Release candidate" });
    expect(runBadge({ status: "failed" }, false, runSteps("::release-step checks start\n", "failed"), true)).toEqual({ status: "running", text: "runner stopped at CI; the PR is still open" });
    // Once the release PR merges, the re-pin no longer says how the release ends.
    const merged = (tag: StepState, release: StepState) =>
      runSteps(log, "failed").map((step) =>
        step.key === "merge" ? { ...step, state: "ok" as const } : step.key === "release-tag" ? { ...step, state: tag } : step.key === "release" ? { ...step, state: release } : step,
      );
    expect(runBadge({ status: "failed" }, false, merged("ok", "running"), true)).toEqual({ status: "running", text: "running" });
    expect(runBadge({ status: "failed" }, false, merged("failed", "pending"))).toEqual({ status: "failed", text: "needs attention: Tag failed" });
  });

  it("follows trailmap's re-pin after the publish", () => {
    const log = (end: string) => `::release-step release start\n::release-step release ok\n::release-step consumer start\n${end}`;
    expect(runBadge({ status: "running" }, true, runSteps(log(""), "running"))).toEqual({ status: "running", text: "published; trailmap running" });
    expect(runBadge({ status: "failed" }, true, runSteps(log("::release-step consumer fail\n"), "failed"))).toEqual({ status: "failed", text: "published; needs attention: trailmap failed" });
    expect(runBadge({ status: "success" }, true, runSteps(log("::release-step consumer ok\n"), "success"))).toEqual({ status: "success", text: "published" });
  });

  it("calls a run published once npm has its version, however ringo's watch ended", () => {
    expect(runBadge({ status: "error" }, true)).toEqual({ status: "success", text: "published" });
    expect(runBadge({ status: "failed" }, false)).toEqual({ status: "failed", text: "failed" });
    expect(runBadge({ status: "running" }, true)).toEqual({ status: "running", text: "running" });
  });
});

describe("utcTime", () => {
  it("converts ringo's local time to UTC, whatever zone this process runs in", () => {
    const zone = env.TZ;
    setEnv("TZ", "America/New_York");
    try {
      expect(new Date(2026, 11, 11, 12).getTimezoneOffset()).toBe(300);
      expect(utcTime("2026-12-11T12:47:00-05:00")).toBe("2026-12-11 17:47 UTC");
      expect(utcTime("2026-12-11T21:30:00-05:00")).toBe("2026-12-12 02:30 UTC");
    } finally {
      setEnv("TZ", zone);
    }
  });
});

describe("loginLinks", () => {
  it("finds each npm login URL once, without the terminal's colour codes", () => {
    expect(loginLinks(LOG + LOG)).toEqual(["https://www.npmjs.com/auth/cli/3b9e-77"]);
    expect(loginLinks("see https://evil.example/auth/cli/x")).toEqual([]);
  });
});

describe("npmPrompt", () => {
  // The alpha0.14 run's bootstrap step, cut where the page would have polled it.
  const bootstrapTo = async (lines: number): Promise<string[]> => {
    const log = (await alpha14Commit()).split("\n").slice(0, lines).join("\n");
    return stepLines(log, "bootstrap");
  };

  it("reads alpha0.14's npm login link as soon as it is printed, then its approval", async () => {
    expect(npmPrompt(await bootstrapTo(93))).toEqual({
      kind: "login",
      link: "https://www.npmjs.com/login?next=/login/cli/15117aa6-d90f-4497-9aa2-3fab121e748d",
      nth: 1,
      replaced: false,
      approved: false,
      issuedAt: null,
    });
    expect(npmPrompt(await bootstrapTo(97))).toMatchObject({ kind: "login", approved: true });
  });

  it("reads alpha0.14's 2FA link as the step's second approval, not a replacement", async () => {
    expect(npmPrompt(await bootstrapTo(101))).toEqual({
      kind: "2fa",
      link: "https://www.npmjs.com/auth/cli/6140147c-37e2-4b71-8b12-90c97c6a032f",
      nth: 2,
      replaced: false,
      approved: false,
      issuedAt: null,
    });
  });

  it("reads with_approval's expiry, npm's 404 on /-/v1/done and all, as a replaced link, never as an approval", () => {
    const log = [
      "::release-step bootstrap start",
      "Publishing @blazetrails/pagy@1.0.0 (npm asks for 2FA: a code, or a browser link for a passkey).",
      "Authenticate your account at:",
      "https://www.npmjs.com/auth/cli/a-1",
      "Press ENTER to open in the browser...",
      "npm error code E404",
      "npm error 404 Not Found - GET https://registry.npmjs.org/-/v1/done?authId=a-1",
      "npm notice see the log",
      "EOTP",
      "approval 1 expired; asking again",
    ];
    expect(npmPrompt(stepLines(log.join("\n"), "bootstrap"))).toMatchObject({ link: "https://www.npmjs.com/auth/cli/a-1", approved: false });
    log.push("Authenticate your account at:", "https://www.npmjs.com/auth/cli/b-2");
    expect(npmPrompt(stepLines(log.join("\n"), "bootstrap"))).toMatchObject({ link: "https://www.npmjs.com/auth/cli/b-2", nth: 2, replaced: true, approved: false });
    log.push("+ @blazetrails/pagy@1.0.0");
    expect(npmPrompt(stepLines(log.join("\n"), "bootstrap"))).toMatchObject({ approved: true });
    expect(npmPrompt(["no links here"])).toBeNull();
    // npm's older error prefix, and a bare code, are not answers either.
    expect(npmPrompt(["https://www.npmjs.com/auth/cli/c-3", "npm ERR! code E404", "EOTP"])).toMatchObject({ approved: false });
  });

  it("reads trust-dist-tags' line after the 2FA approval as the answer it is", () => {
    expect(npmPrompt(["https://www.npmjs.com/auth/cli/c-3", "Every package's Trusted Publisher may move dist-tags."])).toMatchObject({ approved: true });
  });

  it("reads the whole step, so links past the step's tail still count and an approval lasts until the next marker", () => {
    const filler = Array.from({ length: 40 }, (_, i) => `building ${i}`);
    const log = ["::release-step bootstrap start", "https://www.npmjs.com/auth/cli/a-1", ...filler, "https://www.npmjs.com/auth/cli/b-2", ...filler].join("\n");
    expect(npmPrompt(stepLines(log, "bootstrap"))).toMatchObject({ link: "https://www.npmjs.com/auth/cli/b-2", nth: 2, approved: true });
    expect(stepLines(log + "\n::release-step bootstrap ok\nlater", "bootstrap").at(-1)).toBe("building 39");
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
    const tail = stepOf(steps, "bootstrap").tail.split("\n");
    expect(tail).toHaveLength(30);
    expect(tail.at(-1)).toBe("build line 199999");
  });

  it("does not let an unterminated OSC sequence swallow the markers after it", () => {
    const log = "::release-step bootstrap-dry-run start\n\x1b]0;title\n::release-step bootstrap-dry-run ok\n::release-step pr start\nbell\x07\n";
    const steps = runSteps(log, "running");
    expect(stepOf(steps, "bootstrap-dry-run").state).toBe("ok");
    expect(stepOf(steps, "pr").state).toBe("running");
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

const timed = (): Promise<string> => getFs().readFile("test/fixtures/release-timed.log", "utf8") as Promise<string>;
const timedRc = (): Promise<string> => getFs().readFile("test/fixtures/release-timed-rc.log", "utf8") as Promise<string>;

describe("runSteps on a log whose markers carry times", () => {
  it("gives each finished step its times, and the running one its start", async () => {
    const steps = runSteps(await timed(), "running");
    const install = steps.find((step) => step.key === "install")!;
    expect((install.endedAt! - install.startedAt!) / 1000).toBe(42);
    const bootstrap = steps.find((step) => step.key === "bootstrap")!;
    expect(bootstrap).toMatchObject({ state: "running", startedAt: Date.parse("2026-12-19T10:00:46Z") });
    expect(bootstrap.endedAt).toBeUndefined();
    expect(bootstrap.tail).not.toContain("::release-time");
    expect(steps.find((step) => step.key === "commit")!.startedAt).toBeUndefined();
  });
});

describe("npmPrompt on a log with times", () => {
  it("dates the link by with_approval's ::release-time, never as its answer", async () => {
    expect(npmPrompt(stepLines(await timed(), "bootstrap"))).toMatchObject({ kind: "2fa", approved: false, issuedAt: Date.parse("2026-12-19T10:03:10Z") });
  });
});

describe("runFacts on a run at its release candidate", () => {
  it("reads the rc the step waits for and its release.yml run, and not the script the pane echoes", async () => {
    const echoed = 'echo "::release-rc $rc"\n  [ -n "$id" ] && echo "::release-rc-run https://github.com/blazetrailsdev/trails/actions/runs/$id"\n';
    expect(runFacts(echoed + (await timedRc()))).toMatchObject({
      pr: 11580,
      rc: "0.1.0-alpha0.15-rc.g1a2b3c4",
      rcRun: "https://github.com/blazetrailsdev/trails/actions/runs/20412345678",
    });
    expect(runFacts(echoed)).toMatchObject({ rc: null, rcRun: null });
  });

  it("drops the run link of an earlier rc once a re-pin names a new one", async () => {
    const repinned = `${await timedRc()}::release-step rc-publish ok 2026-12-19T10:20:00Z\n::release-step rc-publish start 2026-12-19T11:00:00Z\n::release-rc 0.1.0-alpha0.15-rc.g9f8e7d6\n`;
    expect(runFacts(repinned)).toMatchObject({ rc: "0.1.0-alpha0.15-rc.g9f8e7d6", rcRun: null });
  });

  it("reads where a failed run kept its worktree", () => {
    expect(runFacts("The worktree is kept for 24 hours, for a look or a resume:\n::release-worktree /srv/wt/trails-release-v1.2.3-17\n").worktree).toBe("/srv/wt/trails-release-v1.2.3-17");
  });
});

describe("runBadge without the log", () => {
  it("names the step ringo's row says failed", () => {
    expect(runBadge({ status: "failed", failedStep: "bootstrap" }, false)).toEqual({ status: "failed", text: "failed at Bootstrap" });
    expect(runBadge({ status: "failed", failedStep: "tag", kind: "tag" }, false).text).toBe("failed at Tag");
    expect(stepLabel("mystery")).toBe("mystery");
    const merged = [{ key: "merge", label: "Merge", note: "", state: "ok" as const, ended: true, tail: "" }];
    expect(runBadge({ status: "failed", failedStep: "rc-publish" }, false, merged).text).toBe("failed");
  });
});

describe("mergeBlockers", () => {
  const steps = (log: string) => runSteps(log, "running");
  const tested = "::release-step rc-publish ok\n::release-step bump ok\n::release-step checks ok\n::release-step merge start\n";
  const bump = { number: 287, rc: "4dc89a5", checks: "green" as const };

  it("clears a release PR whose CI and smoke test are green", () => {
    expect(mergeBlockers(steps(tested), bump, "4dc89a537b")).toEqual([]);
  });

  it("holds it for trailmap's bump PR: red, unfinished, missing, unread or of an older candidate", () => {
    expect(mergeBlockers(steps(tested), { ...bump, checks: "red" }, "4dc89a537b")).toEqual(["trailmap#287, the release's smoke test, is red"]);
    expect(mergeBlockers(steps(tested), { ...bump, checks: "running" }, "4dc89a537b")).toEqual(["trailmap#287's checks have not finished"]);
    expect(mergeBlockers(steps(tested), null, "4dc89a537b")).toEqual(["trailmap has no bump PR for it"]);
    expect(mergeBlockers(steps(tested), undefined, "4dc89a537b")).toEqual(["trailmap's bump PR could not be read"]);
    expect(mergeBlockers(steps(tested), bump, "aaaaaaa")).toEqual(["trailmap#287 tests an older release candidate"]);
  });

  it("does not clear a PR whose head could not be read", () => {
    expect(mergeBlockers(steps(tested), bump, null)).toEqual(["its head commit and CI could not be read"]);
  });

  it("names both what a run killed at its release candidate lacks", () => {
    expect(mergeBlockers(runSteps("::release-step rc-publish start\n", "error"), null, "4dc89a537b")).toEqual(["its CI has not finished", "no release candidate was tested: trailmap has no bump PR for it"]);
  });

  it("waits for no smoke test in a run that skipped it", () => {
    expect(mergeBlockers(steps("::release-step bump skip\n::release-step checks ok\n::release-step merge start\n"), null, "4dc89a537b")).toEqual([]);
  });
});

describe("needsAnotherRun", () => {
  const steps = (checks: string) => runSteps(`::release-step rc-publish ok\n::release-step bump ok\n::release-step checks ${checks}\n`, "error");
  const bump = { number: 287, rc: "4dc89a5", checks: "green" as const };

  it("is so for a smoke test that is missing, red or of an older candidate", () => {
    expect(needsAnotherRun(steps("ok"), null, "4dc89a537b", false)).toBe(true);
    expect(needsAnotherRun(steps("ok"), { ...bump, checks: "red" }, "4dc89a537b", false)).toBe(true);
    expect(needsAnotherRun(steps("ok"), bump, "aaaaaaa", false)).toBe(true);
  });

  it("is so for red CI, unless an agent is on it", () => {
    expect(needsAnotherRun(steps("fail"), bump, "4dc89a537b", false)).toBe(true);
    expect(needsAnotherRun(steps("fail"), bump, "4dc89a537b", true)).toBe(false);
  });

  it("is not so for checks that will finish, an unread answer, or a skipped smoke test", () => {
    expect(needsAnotherRun(steps("ok"), { ...bump, checks: "running" }, "4dc89a537b", false)).toBe(false);
    expect(needsAnotherRun(steps("ok"), undefined, "4dc89a537b", false)).toBe(false);
    expect(needsAnotherRun(runSteps("::release-step bump skip\n::release-step checks ok\n", "error"), null, "4dc89a537b", false)).toBe(false);
  });
});

describe("toPublish", () => {
  const log = "::release-step bootstrap-dry-run start\nNot on npm: @blazetrails/a @blazetrails/b\n::release-step bootstrap-dry-run ok\n::release-step bootstrap start\n";

  it("lists Pre-flight's missing packages until npm takes each", () => {
    expect(toPublish(log)).toEqual(["a", "b"]);
    expect(toPublish(log + "+ @blazetrails/a@1.0.0\n")).toEqual(["b"]);
    expect(toPublish("::release-step bootstrap-dry-run start\nEvery public package has 1.0.0 on npm.\n")).toEqual([]);
  });
});

describe("runBadge for a runner that was killed", () => {
  it("says where it stopped while its PR is open, with no failed step from ringo", () => {
    const steps = runSteps("::release-step pr ok\n::release-step rc-publish start\n", "error");
    expect(runBadge({ status: "error" }, false, steps, true)).toEqual({ status: "running", text: "runner stopped at Release candidate; the PR is still open" });
    expect(runBadge({ status: "error" }, false, [], true).text).toBe("runner stopped; the PR is still open");
  });

  it("reports no exit code for it", () => {
    expect(runnerState({ status: "error", exitCode: 0 }, [])).toBe("runner stopped");
  });

  it("asks for no attention on a run a newer one replaced", () => {
    const steps = runSteps("::release-step release-tag fail\n", "failed");
    expect(runBadge({ status: "failed" }, false, steps, false, false).text).toBe("failed at Tag");
  });
});

describe("runBadge while GitHub goes on after the runner", () => {
  const tagSteps = (log: string) => runSteps(log, "failed", "tag");

  it("says no PR is open for a tag run, which starts after the merge", () => {
    const steps = tagSteps("::release-step tag ok\n::release-step release start\n");
    expect(runBadge({ status: "failed", failedStep: "release", kind: "tag" }, false, steps, true)).toEqual({ status: "running", text: "running" });
    expect(runBadge({ status: "error", kind: "tag" }, false, steps, true)).toEqual({ status: "running", text: "running" });
  });

  it("says the runner stopped for a run that failed with no step named", () => {
    const steps = runSteps("::release-step pr ok\n::release-step rc-publish start\n", "failed");
    expect(runBadge({ status: "failed" }, false, steps, true).text).toBe("runner stopped at Release candidate; the PR is still open");
  });
});
