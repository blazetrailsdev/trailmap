/** `app/models/release-github.ts` against a stubbed fetch. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env, setEnv } from "@blazetrails/ruby-compat";
import { bumpPull, clearGithubCache, commitSummary, followOnGithub, mainCiFrom, releasePlan, strayPackages, tagCommit, tagRefusal, WORKFLOW_WAIT_MS } from "../../app/models/release-github.ts";
import { runBadge, runSteps } from "../../app/models/release.ts";

const run = (id: number, conclusion: string | null, head_sha = `sha${id}`, event = "push") =>
  ({ id, event, status: conclusion ? "completed" : "in_progress", conclusion, head_sha, html_url: `https://github.test/runs/${id}`, updated_at: new Date().toISOString() });

let answers: Record<string, unknown> = {};
let asked: { path: string; authorization: string | null }[] = [];
const token = env.GH_TOKEN;

beforeEach(() => {
  answers = {};
  asked = [];
  clearGithubCache();
  setEnv("GITHUB_API", "http://github.test");
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = url.replace("http://github.test/repos/blazetrailsdev/trails/", "").replace("http://github.test/repos/blazetrailsdev/", "");
    asked.push({ path, authorization: new Headers(init.headers).get("authorization") });
    return path in answers ? Response.json(answers[path]) : new Response("no", { status: 404 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  setEnv("GITHUB_API", undefined);
  setEnv("GH_TOKEN", token);
  clearGithubCache();
});

describe("mainCiFrom", () => {
  it("gives the head's own state, and the red streak of the runs that finished", () => {
    expect(mainCiFrom([run(3, "success", "head"), run(2, "failure")], "head")).toEqual({ state: "green", redStreak: 0, url: "https://github.test/runs/3" });
    expect(mainCiFrom([run(3, "failure", "head"), run(2, "cancelled"), run(1, "timed_out")], "head")).toMatchObject({ state: "red", redStreak: 2 });
    expect(mainCiFrom([run(3, null, "head"), run(2, "failure"), run(1, "success")], "head")).toMatchObject({
      state: "running",
      redStreak: 1,
      last: { state: "red", sha: "sha2", url: "https://github.test/runs/2" },
    });
    expect(mainCiFrom([run(3, "cancelled", "head"), run(2, "success")], "head")).toMatchObject({ state: "unknown", redStreak: 0 });
  });

  it("ignores a fork's pull_request run on a branch named main", () => {
    expect(mainCiFrom([run(3, "failure", "head", "pull_request"), run(2, "success")], "head")).toMatchObject({ state: "running", redStreak: 0 });
  });
});

describe("commitSummary", () => {
  it("counts feat and fix subjects, and lists the scopes that are packages by how many commits touched them", () => {
    expect(commitSummary(["feat(arel): a\n\nbody fix(x): no", "fix(pg,arel)!: b", "fix: c", "chore(ci): d", "Merge branch main"], new Set(["arel", "pg"]))).toEqual({
      feats: 1,
      fixes: 2,
      packages: ["arel", "pg"],
    });
  });
});

describe("releasePlan", () => {
  it("keeps the parts it could read when another fails", async () => {
    answers = {
      "commits/main": { sha: "head" },
      "compare/v1.0.0...head?per_page=100": { total_commits: 3 },
      "contents/packages?ref=head": Array.from({ length: 41 }, (_, i) => ({ name: `p${i}`, type: "dir" })),
    };
    const plan = await releasePlan("1.0.0", new Set());
    expect(plan.commits.value).toEqual({ count: 3, url: "https://github.com/blazetrailsdev/trails/compare/v1.0.0...main", read: 0, feats: 0, fixes: 0, packages: [] });
    // npm's list must be missing for that many to match nothing: not read one by one.
    expect(plan.added.problem).toBe("41 directories under packages/ match no released package");
    expect(plan.ci.problem).toBe("GitHub answered 404 for actions/workflows/ci.yml/runs");
    expect((await releasePlan(null, new Set())).commits.problem).toBe("no earlier release to count from");
  });
});

describe("followOnGithub", () => {
  const tagRuns = "actions/workflows/release-tag.yml/runs?head_sha=abc&per_page=1";
  const publishRuns = "actions/workflows/release.yml/runs?branch=v1.0.0&per_page=1";

  it("asks nothing when the log ended both steps well", async () => {
    const steps = runSteps("::release-step release-tag ok\n::release-step release ok\n", "failed");
    expect(await followOnGithub(steps, "1.0.0", { sha: "abc", pr: 1, endedAt: 0 })).toEqual({ steps, going: false, endedAt: null });
    expect(asked).toEqual([]);
  });

  it("keeps a step the log ended, and fails a publish whose workflow failed", async () => {
    answers = { [publishRuns]: { workflow_runs: [run(9, "failure")] } };
    const steps = runSteps("::release-step release-tag ok\n::release-step release start\n", "error");
    const { steps: followed, going } = await followOnGithub(steps, "1.0.0", { sha: "abc", pr: null, endedAt: Date.now() });
    expect(going).toBe(false);
    expect(followed.find((s) => s.key === "release-tag")).toMatchObject({ state: "ok", ended: true });
    expect(followed.find((s) => s.key === "release")).toMatchObject({ state: "failed", url: "https://github.test/runs/9" });
    expect(asked.map((a) => a.path)).toEqual([publishRuns]);
  });

  it("sees a failed Tag and Publish through once the version is tagged elsewhere, keeping the log's lines", async () => {
    answers = {
      "git/ref/tags/v1.0.0": { object: { sha: "f76b60a45768", type: "commit" } },
      [publishRuns]: { workflow_runs: [run(9, "success")] },
    };
    const steps = runSteps("::release-step release-tag start\nrefused\n::release-step release-tag fail\n", "failed");
    const { steps: followed, going } = await followOnGithub(steps, "1.0.0", { sha: "abc", pr: null, endedAt: 0 });
    expect(going).toBe(false);
    expect(followed.find((s) => s.key === "release-tag")).toMatchObject({ state: "ok", note: "v1.0.0 is on f76b60a", tail: "refused" });
    expect(followed.find((s) => s.key === "release")).toMatchObject({ state: "ok", url: "https://github.test/runs/9" });
    expect(runBadge({ status: "failed", failedStep: "release-tag" }, false, followed, going)).toEqual({ status: "success", text: "published" });
  });

  it("follows a re-run of a publish the log says failed, on a hand-tag run too", async () => {
    const steps = runSteps("::release-step tag ok\n::release-step release start\n::release-step release fail\n", "failed", "tag");
    const follow = () => followOnGithub(steps, "1.0.0", { sha: "abc", pr: null, endedAt: 0 });
    answers = { [publishRuns]: { workflow_runs: [run(9, null)] } };
    expect(await follow()).toMatchObject({ going: true, steps: [{ key: "tag", state: "ok" }, { key: "release", state: "running" }] });
    clearGithubCache();
    answers = { [publishRuns]: { workflow_runs: [run(9, "success")] } };
    expect(await follow()).toMatchObject({ going: false, steps: [{ key: "tag" }, { key: "release", state: "ok" }] });
  });

  it("waits for a run that has not appeared, but not forever, and not past a failed tag", async () => {
    answers = { [tagRuns]: { workflow_runs: [] }, [publishRuns]: { workflow_runs: [] } };
    const follow = (endedAt: number) => followOnGithub(runSteps("", "failed"), "1.0.0", { sha: "abc", pr: null, endedAt });
    const { steps: followed, going } = await follow(Date.now());
    expect(going).toBe(true);
    expect((await follow(Date.now() - WORKFLOW_WAIT_MS)).going).toBe(false);
    expect(followed.filter((s) => s.state === "pending").map((s) => s.key)).toEqual(expect.arrayContaining(["release-tag", "release"]));
    expect(followed.find((s) => s.key === "merge")!.state).toBe("ok");

    // Tag just finished: release.yml is due, however long ago ringo stopped.
    clearGithubCache();
    answers[tagRuns] = { workflow_runs: [run(1, "success")] };
    expect((await follow(0)).going).toBe(true);
    clearGithubCache();
    answers[tagRuns] = { workflow_runs: [run(1, "failure")] };
    expect((await follow(Date.now())).going).toBe(false);
  });
});

describe("clearGithubCache", () => {
  it("makes the next read ask again, with the token when there is one; until then a read, failed or not, is kept", async () => {
    answers = { "pulls/1": { state: "closed", merged: false, merge_commit_sha: null, closed_at: null, head: { sha: "h" } } };
    const ask = () => followOnGithub(runSteps("", "failed"), "1.0.0", { sha: null, pr: 1, endedAt: 0 });
    setEnv("GH_TOKEN", undefined);
    await ask();
    await ask();
    expect(asked).toEqual([{ path: "pulls/1", authorization: null }]);
    setEnv("GH_TOKEN", "t0k");
    clearGithubCache();
    await ask();
    expect(asked[1]).toEqual({ path: "pulls/1", authorization: "Bearer t0k" });

    // A page polling through a rate limit must not spend the next one.
    answers = {};
    clearGithubCache();
    await expect(ask()).rejects.toThrow(/404/);
    await expect(ask()).rejects.toThrow(/404/);
    expect(asked).toHaveLength(3);
  });
});

describe("followOnGithub on the release PR", () => {
  const pull = (state: string, merged: boolean) => ({ state, merged, merge_commit_sha: merged ? "abc" : null, merged_at: merged ? new Date().toISOString() : null, closed_at: state === "closed" ? new Date(1000).toISOString() : null, head: { sha: "head" } });
  const checkRuns = "commits/head/check-runs?per_page=100";
  const tagRuns = "actions/workflows/release-tag.yml/runs?head_sha=abc&per_page=1";
  const publishRuns = "actions/workflows/release.yml/runs?branch=v1.0.0&per_page=1";
  const redLog = "::release-step pr ok\n::release-step checks start\nred\n::release-step checks fail\n";
  const follow = () => followOnGithub(runSteps(redLog, "failed"), "1.0.0", { sha: null, pr: 7, endedAt: 0 });
  const badgeOf = async () => {
    const { steps, going } = await follow();
    return runBadge({ status: "failed" }, false, steps, going);
  };

  it("keeps an open PR with red checks running, the log's red still readable", async () => {
    answers = { "pulls/7": pull("open", false), [checkRuns]: { check_runs: [run(1, "failure")] } };
    const { steps, going, endedAt } = await follow();
    expect([going, endedAt]).toEqual([true, null]);
    expect(steps.find((s) => s.key === "checks")).toMatchObject({ state: "running", note: "red, being worked", tail: expect.stringContaining("red") });
    expect(await badgeOf()).toEqual({ status: "running", text: "runner stopped; the PR is still open" });
  });

  it("says no agent is on a red the log names none for", async () => {
    answers = { "pulls/7": pull("open", false), [checkRuns]: { check_runs: [run(1, "failure")] } };
    const { steps, head } = await followOnGithub(runSteps(redLog, "failed"), "1.0.0", { sha: null, pr: 7, endedAt: 0, worked: false });
    expect(steps.find((s) => s.key === "checks")!.note).toBe("red, no agent is on it");
    expect(head).toBe("head");
  });

  it("shows an open PR's green checks as ok", async () => {
    answers = { "pulls/7": pull("open", false), [checkRuns]: { check_runs: [run(1, "success")] } };
    const { steps, going } = await follow();
    expect(going).toBe(true);
    expect(steps.find((s) => s.key === "checks")!.state).toBe("ok");
  });

  it("keeps a merged, publishing release running", async () => {
    answers = { "pulls/7": pull("closed", true), [tagRuns]: { workflow_runs: [run(1, "success")] }, [publishRuns]: { workflow_runs: [run(2, null)] } };
    const { steps, going, endedAt } = await follow();
    expect([going, endedAt]).toEqual([true, null]);
    expect(steps.find((s) => s.key === "checks")!.state).toBe("ok");
    expect(await badgeOf()).toEqual({ status: "running", text: "running" });
  });

  it("reads published once release.yml succeeds, and ends the clock there", async () => {
    answers = { "pulls/7": pull("closed", true), [tagRuns]: { workflow_runs: [run(1, "success")] }, [publishRuns]: { workflow_runs: [run(2, "success")] } };
    const { going, endedAt } = await follow();
    expect(going).toBe(false);
    expect(endedAt).not.toBeNull();
    expect(await badgeOf()).toEqual({ status: "success", text: "published" });
  });

  it("says a failed publish needs attention", async () => {
    answers = { "pulls/7": pull("closed", true), [tagRuns]: { workflow_runs: [run(1, "success")] }, [publishRuns]: { workflow_runs: [run(2, "failure")] } };
    expect(await badgeOf()).toEqual({ status: "failed", text: "needs attention: Publish failed" });
  });

  it("fails a run whose PR closed unmerged", async () => {
    answers = { "pulls/7": pull("closed", false) };
    const { going, endedAt } = await follow();
    expect([going, endedAt]).toEqual([false, 1000]);
    expect(await badgeOf()).toEqual({ status: "failed", text: "failed at Merge" });
  });

  it("keeps a run that failed before any PR failed", async () => {
    const steps = runSteps("::release-step install fail\n", "failed");
    const { steps: followed, going } = await followOnGithub(steps, "1.0.0", { sha: null, pr: null, endedAt: 0 });
    expect(runBadge({ status: "failed" }, false, followed, going)).toEqual({ status: "failed", text: "failed at Install" });
    expect(asked).toEqual([]);
  });
});

describe("tagCommit", () => {
  it("reads the commit a tag names, through an annotated tag, and null for no tag", async () => {
    answers = { "git/ref/tags/v1.0.0": { object: { sha: "c0", type: "commit" } }, "git/ref/tags/v2.0.0": { object: { sha: "t0", type: "tag" } }, "git/tags/t0": { object: { sha: "c1" } } };
    expect([await tagCommit("1.0.0"), await tagCommit("2.0.0"), await tagCommit("3.0.0")]).toEqual(["c0", "c1", null]);
  });
});

describe("tagRefusal", () => {
  const tagRuns = "actions/workflows/release-tag.yml/runs?head_sha=abc&per_page=1";

  it("names the packages release-tag.yml's error does, and nothing for another failure", async () => {
    answers = {
      [tagRuns]: { workflow_runs: [run(5, "failure")] },
      "actions/runs/5/jobs": { jobs: [{ id: 77, conclusion: "failure" }] },
      "check-runs/77/annotations": [{ message: "Process completed with exit code 1." }, { message: "not at 1.0.0, so not a lockstep release: packages/devise-security/package.json" }],
    };
    expect(await tagRefusal("abc")).toEqual(["devise-security"]);
    clearGithubCache();
    answers["check-runs/77/annotations"] = [{ message: "Process completed with exit code 1." }];
    expect(await tagRefusal("abc")).toBeNull();
    clearGithubCache();
    answers = { [tagRuns]: { workflow_runs: [run(5, "success")] } };
    expect(await tagRefusal("abc")).toBeNull();
  });

  it("reads several packages from ringo's own error", () => {
    expect(strayPackages("not at 1.0.0, so not a lockstep release: packages/a/package.json packages/b/package.json")).toEqual(["a", "b"]);
    expect(strayPackages("main stayed red")).toBeNull();
  });
});

describe("bumpPull", () => {
  const pulls = "trailmap/pulls?state=open&head=blazetrailsdev:bump/v1.0.0";

  it("reads trailmap's bump PR, the rc it pins and its checks", async () => {
    answers = { [pulls]: [{ number: 287, title: "chore(deps): bump @blazetrails/* to 1.0.0-rc.g4dc89a5", head: { sha: "h" } }], "trailmap/commits/h/check-runs?per_page=100": { check_runs: [run(1, "success"), run(2, "failure")] } };
    expect(await bumpPull("1.0.0")).toEqual({ number: 287, rc: "4dc89a5", checks: "red" });
    clearGithubCache();
    answers = { [pulls]: [{ number: 287, title: "chore(deps): bump @blazetrails/* to 1.0.0", head: { sha: "h" } }], "trailmap/commits/h/check-runs?per_page=100": { check_runs: [run(1, "success")] } };
    expect(await bumpPull("1.0.0")).toEqual({ number: 287, rc: null, checks: "green" });
    clearGithubCache();
    answers = { [pulls]: [] };
    expect(await bumpPull("1.0.0")).toBeNull();
  });
});
