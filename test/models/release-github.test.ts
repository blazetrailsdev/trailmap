/** `app/models/release-github.ts` against a stubbed fetch. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env, setEnv } from "@blazetrails/ruby-compat";
import { clearGithubCache, followOnGithub, mainCiFrom, releasePlan, WORKFLOW_WAIT_MS } from "../../app/models/release-github.ts";
import { runSteps } from "../../app/models/release.ts";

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
    const path = url.replace("http://github.test/repos/blazetrailsdev/trails/", "");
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
    expect(mainCiFrom([run(3, null, "head"), run(2, "failure"), run(1, "success")], "head")).toMatchObject({ state: "running", redStreak: 1 });
    expect(mainCiFrom([run(3, "cancelled", "head"), run(2, "success")], "head")).toMatchObject({ state: "unknown", redStreak: 0 });
  });

  it("ignores a fork's pull_request run on a branch named main", () => {
    expect(mainCiFrom([run(3, "failure", "head", "pull_request"), run(2, "success")], "head")).toMatchObject({ state: "running", redStreak: 0 });
  });
});

describe("releasePlan", () => {
  it("keeps the parts it could read when another fails", async () => {
    answers = {
      "commits/main": { sha: "head" },
      "compare/v1.0.0...head?per_page=1": { total_commits: 3 },
      "contents/packages?ref=head": Array.from({ length: 41 }, (_, i) => ({ name: `p${i}`, type: "dir" })),
    };
    const plan = await releasePlan("1.0.0", new Set());
    expect(plan.commits.value).toEqual({ count: 3, url: "https://github.com/blazetrailsdev/trails/compare/v1.0.0...main" });
    // npm's list must be missing for that many to match nothing: not read one by one.
    expect(plan.added.problem).toBe("41 directories under packages/ match no released package");
    expect(plan.ci.problem).toBe("GitHub answered 404 for actions/workflows/ci.yml/runs");
    expect((await releasePlan(null, new Set())).commits.problem).toBe("no earlier release to count from");
  });
});

describe("followOnGithub", () => {
  const tagRuns = "actions/workflows/release-tag.yml/runs?head_sha=abc&per_page=1";
  const publishRuns = "actions/workflows/release.yml/runs?branch=v1.0.0&per_page=1";

  it("asks nothing when the log ended both steps", async () => {
    const steps = runSteps("::release-step release-tag ok\n::release-step release fail\n", "failed");
    expect(await followOnGithub(steps, "1.0.0", { sha: "abc", pr: 1, endedAt: 0 })).toEqual({ steps, going: false });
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
    answers = { "pulls/1": { merged: false, merge_commit_sha: null } };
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
