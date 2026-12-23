/**
 * `ReleasesController` against a stand-in npm registry and a stand-in ringo:
 * the history from npm, a run's timeline and login link from its log, and
 * what each page says when a source is missing.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getFs, getHttpAsync, setEnv, type HttpServer } from "@blazetrails/ruby-compat";
import { ReleasesController } from "../../app/controllers/releases-controller.ts";
import { clearGithubCache } from "../../app/models/release-github.ts";
import { clearNpmCache, NPM_CACHE_MS, type ReleaseRun } from "../../app/models/release.ts";
import { controllerTestCase } from "../support/controller-test-case.ts";
import { setX } from "../support/config-x.ts";
import { closedRingoBase } from "../support/closed-port.ts";

const PACKUMENTS: Record<string, string[]> = {
  "@blazetrails/trails": ["0.0.0-stage", "0.1.0-alpha0.7", "0.1.0-alpha0.8"],
  "@blazetrails/arel": ["0.1.0-alpha0.7", "0.1.0-alpha0.8"],
  "@blazetrails/kredis": ["0.1.0-alpha0.8"],
};

const RUNS: ReleaseRun[] = [
  {
    id: "release-9",
    version: "0.1.0-alpha0.9",
    status: "running",
    started: "2026-12-07T14:02:00Z",
    seconds: 260,
    pr: "https://github.com/blazetrailsdev/trails/pull/11180",
    pane: "%41",
  },
  { id: "release-8", version: "0.1.0-alpha0.8", status: "success", started: "2026-12-04T23:00:00Z", seconds: 9000 },
  { id: "tag-9", kind: "tag", version: "0.1.0-alpha0.9", status: "failed", started: "2026-12-07T13:00:00Z", seconds: 5 },
  { id: "release-10", version: "0.1.0-alpha0.10", status: "running", started: "2026-12-08T10:00:00-05:00", seconds: 4000, pr: 11200 },
  // A run ringo lost, of a version that was published.
  { id: "release-7", version: "0.1.0-alpha0.7", status: "error", started: "2026-12-03T10:00:00Z", seconds: 60 },
  // ringo stopped watching at red checks; the operator fixed and merged the PR.
  { id: "release-11", version: "0.1.0-alpha0.11", status: "failed", started: "2026-12-11T13:02:56-05:00", seconds: 4356, pr: 11360 },
  // Its first try, which failed on the same PR.
  { id: "release-11a", version: "0.1.0-alpha0.11", status: "failed", started: "2026-12-11T12:47:00-05:00", seconds: 809, pr: 11360 },
];

const MERGE_SHA = "b9eae38f3d1c66862206cf3b5b5ef88231d9266f";
/** The stand-in GitHub's answers, by path and query after the repo. */
let github: Record<string, unknown> = {};
let preflightLog = "";
let npmDown = false;
let oneRun: ReleaseRun[] = [];
let oneLog = "";
const workflowRun = { status: "completed", conclusion: "success", html_url: "https://github.com/blazetrailsdev/trails/actions/runs/48913744581", updated_at: new Date().toISOString() };
/** trails#11360 merged just now, with these workflow runs. */
const merged = (tag: unknown[], publish: unknown[]) => ({
  "pulls/11360": { merged: true, merge_commit_sha: MERGE_SHA, merged_at: new Date().toISOString() },
  [`actions/workflows/release-tag.yml/runs?head_sha=${MERGE_SHA}&per_page=1`]: { workflow_runs: tag },
  "actions/workflows/release.yml/runs?branch=v0.1.0-alpha0.11&per_page=1": { workflow_runs: publish },
});

const RUN_LOG = [
  "::release-consumer https://github.com/blazetrailsdev/trailmap/pull/7",
  "::release-step bootstrap-dry-run start",
  "Not on npm: @blazetrails/kredis",
  "::release-step bootstrap-dry-run ok",
  "::release-step bootstrap start",
  "Authenticate your account at:",
  "https://www.npmjs.com/auth/cli/3b9e-77",
  "<script>alert(1)</script>",
  "",
].join("\n");

let server: HttpServer;
let base = "";
let asked: string[] = [];

beforeAll(async () => {
  const http = await getHttpAsync();
  server = http.createServer((req, res) => {
    asked.push(req.url ?? "");
    const url = new URL(req.url ?? "/", "http://stand-in");
    const json = (body: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (npmDown && url.pathname.startsWith("/npm/")) {
      res.writeHead(503);
      return res.end("down");
    }
    // The same registry, refusing one package.
    if (url.pathname.startsWith("/npm-partial/") && !req.url!.includes("kredis")) {
      url.pathname = url.pathname.replace("/npm-partial/", "/npm/");
    }
    if (url.pathname === "/npm/-/org/blazetrails/package") {
      return json(Object.fromEntries(Object.keys(PACKUMENTS).map((name) => [name, "write"])));
    }
    const name = decodeURIComponent(url.pathname.replace(/^\/npm\//, ""));
    if (url.pathname.startsWith("/npm/") && PACKUMENTS[name]) {
      const versions = Object.fromEntries(PACKUMENTS[name]!.map((v) => [v, {}]));
      const time = { created: "x", modified: "y", "0.1.0-alpha0.7": "2026-12-03T21:06:12Z", "0.1.0-alpha0.8": "2026-12-05T01:32:19Z" };
      return json({ name, versions, time });
    }
    if (url.pathname.startsWith("/github/repos/blazetrailsdev/trailmap/")) {
      const path = (req.url ?? "").slice("/github/repos/blazetrailsdev/".length);
      if (path in github) return json(github[path]);
    }
    // One run, whatever the test makes of it, and its log.
    if (url.pathname === "/ringo-one/api/releases") return json(oneRun);
    if (url.pathname === "/ringo-one/releases/output") {
      res.writeHead(200, { "content-type": "text/plain" });
      return res.end(oneLog);
    }
    if (url.pathname.startsWith("/github/repos/blazetrailsdev/trails/")) {
      const path = (req.url ?? "").slice("/github/repos/blazetrailsdev/trails/".length);
      if (path in github) return json(github[path]);
    }
    if (url.pathname === "/ringo/api/releases") return json(RUNS);
    if (url.pathname === "/ringo-idle/api/releases") return json([RUNS[1]]);
    if (url.pathname === "/ringo/releases/output" && url.searchParams.get("id")?.startsWith("release-11")) {
      res.writeHead(200, { "content-type": "text/plain" });
      getFs().readFile("test/fixtures/release-0.1.0-alpha0.11.markers.log", "utf8").then((log) => res.end(log));
      return;
    }
    // A run past bootstrap: its login was answered hours ago, and CI is running.
    if (url.pathname === "/ringo/releases/output" && url.searchParams.get("id") === "release-10") {
      res.writeHead(200, { "content-type": "text/plain" });
      return res.end(
        "::release-step bootstrap start\nhttps://www.npmjs.com/auth/cli/old-1\n::release-step bootstrap ok\n::release-step checks start\nwaiting on checks\n::release-agent %77\n",
      );
    }
    // A try at the proposed version an hour ago, whose Pre-flight named an unconfirmed Trusted Publisher and whose Commit failed.
    if (url.pathname === "/ringo-failed/api/releases") {
      return json([{ id: "release-9f", version: "0.1.0-alpha0.9", status: "failed", started: new Date(Date.now() - 3_600_000).toISOString(), seconds: 300, error: "git commit failed" }, RUNS[1]]);
    }
    if (url.pathname === "/ringo-failed/releases/output") {
      res.writeHead(200, { "content-type": "text/plain" });
      return res.end(
        "::release-step bootstrap-dry-run start\nTrusted Publisher not yet confirmed for: @blazetrails/arel @blazetrails/pagy\n::release-step bootstrap-dry-run ok\n::release-step commit start\nnothing to commit\n::release-step commit fail\n",
      );
    }
    // A failed try two days ago, and one whose log is gone.
    if (url.pathname === "/ringo-failed-old/api/releases") {
      return json([{ id: "release-9o", version: "0.1.0-alpha0.9", status: "failed", started: new Date(Date.now() - 48 * 3_600_000).toISOString(), seconds: 30, error: "old failure" }]);
    }
    if (url.pathname === "/ringo-failed-nolog/api/releases") {
      return json([{ id: "release-9n", version: "0.1.0-alpha0.9", status: "failed", started: new Date(Date.now() - 3_600_000).toISOString(), seconds: 30, error: "push rejected" }]);
    }
    // The newest run's log is whatever the test sets.
    if (url.pathname === "/ringo-pf/api/releases") return json([{ id: "release-8p", version: "0.1.0-alpha0.8", status: "success", started: "2026-12-04T23:00:00Z", seconds: 60 }]);
    if (url.pathname === "/ringo-pf/releases/output") {
      res.writeHead(200, { "content-type": "text/plain" });
      return res.end(preflightLog);
    }
    if (url.pathname === "/ringo-two/api/releases") return json([RUNS[0]]);
    if (url.pathname === "/ringo-nolog/api/releases") return json([RUNS[0]]);
    // ringo's answer for a capture that is gone: 200, with the reason as the text.
    if (url.pathname === "/ringo-gone/api/releases") return json([{ ...RUNS[0], logFile: "/panes/release-gone.log" }]);
    if (url.pathname === "/ringo-gone/releases/output") {
      res.writeHead(200, { "content-type": "text/plain" });
      return res.end("(pane log unreadable: /panes/release-gone.log: no such file or directory)");
    }
    if (url.pathname === "/ringo-two/releases/output") {
      res.writeHead(200, { "content-type": "text/plain" });
      return res.end("::release-step bootstrap start\nhttps://www.npmjs.com/auth/cli/a-1\nhttps://www.npmjs.com/auth/cli/b-2\n");
    }
    if (url.pathname === "/ringo/releases/output" && url.searchParams.get("id") === "release-9") {
      res.writeHead(200, { "content-type": "text/plain" });
      return res.end(RUN_LOG);
    }
    // ringo's timed markers: a run waiting on an npm 2FA link, one at its rc, and a failed one it offers to resume.
    const timed = { "/ringo-timed": "release-timed.log", "/ringo-rc": "release-timed-rc.log" }[url.pathname.replace(/\/(api\/releases|releases\/output)$/, "")];
    if (timed !== undefined && url.pathname.endsWith("/api/releases")) {
      return json([{ id: "release-15", version: "0.1.0-alpha0.15", status: "running", started: "2026-12-19T10:00:00Z", seconds: 400, pane: "%41" }]);
    }
    if (timed !== undefined) {
      res.writeHead(200, { "content-type": "text/plain" });
      getFs().readFile(`test/fixtures/${timed}`, "utf8").then((log) => res.end(log));
      return;
    }
    if (url.pathname === "/ringo-resume/api/releases") {
      return json([{ id: "release-15r", version: "0.1.0-alpha0.15", status: "failed", started: "2026-12-19T10:00:00Z", seconds: 900, exitCode: 1, pr: "https://github.com/blazetrailsdev/trails/pull/11580", failedStep: "checks", resumable: true }]);
    }
    if (url.pathname === "/ringo-resume/releases/output") {
      res.writeHead(200, { "content-type": "text/plain" });
      return res.end("::release-step checks start 2026-12-19T10:10:00Z\nred\n::release-step checks fail 2026-12-19T10:15:00Z\n::release-worktree /srv/wt/trails-release-v0.1.0-alpha0.15-17\n");
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  base = `http://127.0.0.1:${address && typeof address === "object" ? address.port : 0}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => setEnv("GITHUB_API", `${base}/github`));

afterEach(() => {
  asked = [];
  github = {};
  clearNpmCache();
  clearGithubCache();
  setEnv("GITHUB_API", undefined);
  setEnv("RINGO_BASE", undefined);
  setEnv("NPM_REGISTRY", undefined);
  setEnv("STATS_DB", undefined);
});

/** Point npm and ringo at the stand-ins under these paths. */
function at(ringo: string, npm = "npm"): void {
  setEnv("NPM_REGISTRY", `${base}/${npm}`);
  setEnv("RINGO_BASE", `${base}/${ringo}`);
}

async function get(action: string, params: Record<string, string> = {}) {
  const tc = await controllerTestCase(ReleasesController);
  await tc.get(action, { params });
  return tc.response;
}

describe("ReleasesController#index", () => {
  it("gives Notify me the server's key, or says why there is none", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);
    setEnv("RINGO_BASE", `${base}/ringo`);
    const button = async () => /<button[^>]*id="notifyMe"[^>]*>/.exec((await get("index")).body)?.[0];
    try {
      setX("webPush", "publicKey", "PUBLICKEY");
      setX("webPush", "privateKey", "PRIVATEKEY");
      expect(await button()).toContain('data-public-key="" title="VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT are not all set"');
      setX("webPush", "subject", "mailto:ops@example.com");
      expect(await button()).toContain('data-path="/releases/subscription" data-public-key="PUBLICKEY">');
    } finally {
      for (const key of ["publicKey", "privateKey", "subject"]) setX("webPush", key, undefined);
    }
  });

  it("lists npm's releases newest first with their packages, and proposes the next alpha", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);
    setEnv("RINGO_BASE", `${base}/ringo`);

    const response = await get("index");

    expect(response.status).toBe(200);
    const body = response.body;
    expect(body.indexOf("v0.1.0-alpha0.8")).toBeLessThan(body.indexOf("v0.1.0-alpha0.7"));
    expect(body).not.toContain("0.0.0-stage");
    expect(body).toContain(">3 packages</a>");
    expect(body).toContain('href="https://github.com/blazetrailsdev/trails/tree/v0.1.0-alpha0.8"');
    expect(body).toContain("release.yml?query=branch%3Av0.1.0-alpha0.8");
    expect(body).toContain('new: </span><span class="release-pkg">kredis</span>');
    expect(body).toContain('href="/releases/0.1.0-alpha0.8"');
    // A run is in flight, so it is linked; the dialog's plan refuses a second.
    expect(body).toContain("v0.1.0-alpha0.9 in progress");
    expect(body).toContain('href="/releases/0.1.0-alpha0.9?run=release-9"');
    expect(body).toContain('id="releasePlan" data-src="/releases/plan"');
    // ringo lost alpha0.7's run, but npm has the version.
    expect(body).toContain('<span class="badge s-deploy-success">published</span> <a href="/releases/0.1.0-alpha0.7?run=release-7">');
    // ringo's host is five hours behind UTC.
    expect(body).toContain("started 2026-12-08 15:00 UTC");
    // Every other recent run links back to its page.
    expect(body).toContain('<span class="card-title">Recent runs</span>');
    expect(body).toContain('<a href="/releases/0.1.0-alpha0.10?run=release-10">v0.1.0-alpha0.10</a>');
  });

  it("offers a new release at the next alpha when nothing runs", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);
    setEnv("RINGO_BASE", `${base}/nowhere`);

    const body = (await get("index")).body;
    expect(body).toContain('value="0.1.0-alpha0.9"');
    // A ringo without the runner answers 404: the button stays, disabled, saying why.
    expect(body).toContain("ringo has no release runner yet");
    expect(body).toMatch(/id="newRelease"[^>]* disabled/);
  });

  it("keeps npm's history when the stats database cannot be read, and says which source failed", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);
    // Named but never connected: the query lands on a database without the table.
    setEnv("STATS_DB", "/nonexistent/stats.db");

    const body = (await get("index")).body;
    expect(body).toContain("v0.1.0-alpha0.8");
    expect(body).toContain("No PRs or commits: the stats database is unreadable");
    expect(body).not.toContain("npm is unreadable");
  });

  it("says npm is unreadable rather than showing an empty history, and proposes no version", async () => {
    setEnv("NPM_REGISTRY", await closedRingoBase());
    setEnv("RINGO_BASE", `${base}/nowhere`);

    const body = (await get("index")).body;
    expect(body).toContain("npm is unreadable");
    expect(body).toMatch(/id="newRelease"[^>]* disabled title="the release history is unreadable/);
    expect(body).toContain('id="releaseVersion" name="version" required pattern');
    expect(body).toContain('value=""');
  });

  it("says STATS_DB is not set rather than showing bare dashes", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);

    expect((await get("index")).body).toContain("No PRs or commits: STATS_DB is not set");
  });

  it("makes Start the dialog's default button, so Enter starts and does not cancel", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);
    setEnv("RINGO_BASE", `${base}/nowhere`);

    const body = (await get("index")).body;
    expect(body).toContain('<button type="button" class="btn" id="cancelRelease">Cancel</button>');
    expect(body).toContain('<button class="btn btn-primary" id="startRelease">Start release</button>');
  });

  it("names ringo's failure when ringo cannot be reached", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);
    setEnv("RINGO_BASE", await closedRingoBase());

    const body = (await get("index")).body;
    expect(body).toContain("ringo is unreachable");
  });
});

describe("ReleasesController#show", () => {
  it("draws a running release's timeline, the npm login link, and its log, escaped", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);
    setEnv("RINGO_BASE", `${base}/ringo`);

    const response = await get("show", { version: "0.1.0-alpha0.9" });

    expect(response.status).toBe(200);
    const body = response.body;
    expect(body).toContain('<li class="rs-ok" data-step="bootstrap-dry-run" data-state="ok">');
    expect(body).toContain('<li class="rs-run" data-step="bootstrap" data-state="running">');
    // The log went on past the link: npm took the approval, and the run continues.
    expect(body).toContain("npm took the 2FA approval, continuing…");
    expect(body).not.toContain('href="https://www.npmjs.com/auth/cli/3b9e-77"');
    expect(body).toContain("Now: <b>Bootstrap</b>");
    // A running run's log is its live pane; the replay is drawn once it has ended.
    expect(body).not.toContain('data-src="/releases/screen?id=release-9"');
    expect(body).toContain('<div id="releaseConfig" hidden data-refresh-ms="5000"');
    expect(body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(body).not.toContain("<script>alert(1)</script>");
    expect(body).toContain("trails#11180");
    // trailmap's bump PR, and its checks, on the bump and consumer steps.
    expect(body).toContain('<a href="https://github.com/blazetrailsdev/trailmap/pull/7/checks">checks</a>');
    expect(body.split("trailmap#7").length - 1).toBe(2);
    expect(body).toContain('<div class="release-live" data-run-status="running" data-shape=');
    // The run's own pane is a live terminal.
    expect(body).toContain('data-pane="%41" data-screen-path="/fleet/pane/41/screen"');
    // The terminal is the log, in one card, closed by default.
    expect(body).toContain('<details class="card release-termcard" id="releaseTerminal">');
    expect(body).not.toContain("release-logcard");
    // What a poll cannot patch in, which makes it reload when it changes.
    expect(body).toContain('data-shape="bootstrap-dry-run,bootstrap,checkout,install,version,commit,push,pr,rc-publish,bump,checks,merge,release-tag,release,consumer|%41|log|11180"');
  });

  it("draws no timeline from a log it could not read, and leaves the poll asking", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);
    setEnv("RINGO_BASE", `${base}/ringo-nolog`);

    const body = (await get("show", { version: "0.1.0-alpha0.9" })).body;
    expect(body).toContain("Log unreadable: ringo answered 404");
    expect(body).toContain('<div class="release-live" data-shape=');
    expect(body).not.toContain("data-run-status");
    expect(body).not.toContain('class="rs-wait"');
  });

  it("treats a missing capture as unreadable, locally and from ringo, not as a run with every step pending", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);
    setEnv("RINGO_BASE", `${base}/ringo-gone`);

    const { Trails } = await import("@blazetrails/trailties");
    const { getFs } = await import("@blazetrails/ruby-compat");
    const dir = await getFs().mkdtemp!("/tmp/releases-logs-");
    Trails.application!.config.x.deploys.logsDir = dir;
    try {
      const body = (await get("show", { version: "0.1.0-alpha0.9" })).body;
      expect(body).toContain("Log unreadable: (pane log unreadable:");
      expect(body).not.toContain("data-run-status");
      expect(body).not.toContain('class="rs-wait"');
      // The local miss fell back to asking ringo.
      expect(asked).toContain("/ringo-gone/releases/output?id=release-9");
    } finally {
      Trails.application!.config.x.deploys.logsDir = undefined;
    }
  });

  it("says the tag and the release.yml run are not there yet, until they are", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);
    setEnv("RINGO_BASE", `${base}/ringo`);

    const body = (await get("show", { version: "0.1.0-alpha0.9" })).body;
    expect(body).toContain("tag: not yet");
    expect(body).toContain("release.yml run: not yet");
    expect(body).not.toContain("trails/tree/v0.1.0-alpha0.9");
    const published = (await get("show", { version: "0.1.0-alpha0.8" })).body;
    expect(published).toContain('href="https://github.com/blazetrailsdev/trails/tree/v0.1.0-alpha0.8"');
    expect(published).toContain("release.yml?query=branch%3Av0.1.0-alpha0.8");
  });

  it("reads Merge, Tag and Publish from GitHub once ringo has stopped watching", async () => {
    at("ringo");
    github = merged([workflowRun], [{ ...workflowRun, status: "in_progress", conclusion: null }]);
    const going = (await get("show", { version: "0.1.0-alpha0.11" })).body;
    expect(going).toContain('data-step="checks" data-state="ok"');
    for (const step of ["merge", "release-tag"]) expect(going).toContain(`data-step="${step}" data-state="ok"`);
    expect(going).toContain('data-step="release" data-state="running"');
    expect(going).toContain('<span class="badge s-deploy-running">running</span>');
    expect(going).toContain('data-run-status="running"');
    expect(going).toContain('id="releaseConfig"');

    clearGithubCache();
    github = merged([workflowRun], [workflowRun]);
    const done = (await get("show", { version: "0.1.0-alpha0.11" })).body;
    expect(done).toContain('data-step="release" data-state="ok"');
    expect(done).toContain('<span class="badge s-deploy-success">published</span>');
    expect(done).toContain('<a href="https://github.com/blazetrailsdev/trails/actions/runs/48913744581">release.yml run</a>');
    expect(done).not.toContain('id="releaseConfig"');

    // The first try shares the PR, but what followed was the second's.
    const first = (await get("show", { version: "0.1.0-alpha0.11", run: "release-11a" })).body;
    expect(first).toContain('<span class="badge s-deploy-failed">failed at CI</span>');
    expect(first).not.toContain("data-release-retry");
    expect(first).toContain("runner stopped at CI");
    expect(first).toContain('data-step="release" data-state="pending"');
    expect(first).not.toContain('id="releaseConfig"');
  });

  it("keeps polling between the merge and the workflow run it starts", async () => {
    at("ringo");
    github = merged([], []);
    const body = (await get("show", { version: "0.1.0-alpha0.11" })).body;
    expect(body).toContain('data-run-status="running"');
    expect(body).toContain('id="releaseConfig"');
    expect(body).toContain('<span class="badge s-deploy-running">running</span>');
  });

  it("leaves the log's own states alone while the PR is not merged, and says when GitHub cannot be read", async () => {
    at("ringo");
    github = {
      "pulls/11360": { state: "open", merged: false, merge_commit_sha: null, head: { sha: "h" } },
      "commits/h/check-runs?per_page=100": { check_runs: [{ status: "completed", conclusion: "failure" }] },
    };

    const open = (await get("show", { version: "0.1.0-alpha0.11" })).body;
    expect(open).toContain('<span class="badge s-deploy-running">runner stopped; the PR is still open</span>');
    expect(open).toContain('data-step="checks" data-state="running"');
    expect(open).toContain("red, no agent is on it");
    expect(open).toContain('data-step="merge" data-state="pending"');
    expect(open).toContain('id="releaseConfig"');
    expect((await get("index")).body).toContain('<span class="badge s-deploy-running">runner stopped; the PR is still open</span> <a href="/releases/0.1.0-alpha0.11?run=release-11">');
    expect(open).toContain('<a href="https://github.com/blazetrailsdev/trails/pull/11360">trails#11360</a>');

    clearGithubCache();
    github = {};
    const unread = (await get("show", { version: "0.1.0-alpha0.11" })).body;
    expect(unread).toContain("Tag and Publish may be out of date: GitHub answered 404 for pulls/11360");
    expect(unread).toContain("tag: unknown");
    // No news, not an ended run: the poll keeps the page it has and asks again.
    expect(unread).not.toContain("data-run-status");
    expect(unread).toContain('id="releaseConfig"');
  });

  it("answers ringo's failure, not 404, for a version only ringo could know", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);
    setEnv("RINGO_BASE", await closedRingoBase());

    const response = await get("show", { version: "0.1.0-alpha0.9" });
    expect(response.status).toBe(502);
    expect(response.body).toContain("ringo is unreachable");
  });

  it("asks for a login only while the step that printed it is running, and links the agent red checks started", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);
    setEnv("RINGO_BASE", `${base}/ringo`);

    const body = (await get("show", { version: "0.1.0-alpha0.10" })).body;
    expect(body).not.toContain("release-auth");
    expect(body).not.toContain('href="https://www.npmjs.com/auth/cli/old-1"');
    expect(body).toContain('being worked by the agent in <a href="/panes/77">pane %77</a>');
  });

  it("announces a replaced link, and points the button at the newest", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);
    setEnv("RINGO_BASE", `${base}/ringo-two`);

    const body = (await get("show", { version: "0.1.0-alpha0.9" })).body;
    expect(body).not.toContain('href="https://www.npmjs.com/auth/cli/a-1"');
    expect(body).toContain('<a class="btn btn-primary" href="https://www.npmjs.com/auth/cli/b-2"');
    expect(body).toContain("Approval 2 of this step; <b>the previous link expired, this is a new one</b>");
    expect(body).toContain("npm wants you to approve with your passkey (2FA).");
    expect(body).toContain('Link first seen <span data-since="');
    expect(body).not.toContain("expires in");
  });

  it("shows a published release's packages, each linking npm at that version", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);
    setEnv("RINGO_BASE", `${base}/ringo`);

    const body = (await get("show", { version: "0.1.0-alpha0.7" })).body;
    expect(body).toContain('href="https://www.npmjs.com/package/@blazetrails/arel/v/0.1.0-alpha0.7"');
    expect(body).not.toContain("releaseConfig");
  });

  it("answers 404 for a version that is neither released nor running", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);
    setEnv("RINGO_BASE", `${base}/ringo`);

    expect((await get("show", { version: "9.9.9" })).status).toBe(404);
    // ...with no release runner on ringo too, which is production today.
    setEnv("RINGO_BASE", `${base}/nowhere`);
    const missing = await get("show", { version: "9.9.9" });
    expect(missing.status).toBe(404);
    expect(missing.body).toContain("ringo has no release runner yet");
    expect((await get("show", { version: "1.2" })).status).toBe(404);
  });
});

describe("ReleasesController#plan", () => {
  const SHA = "d".repeat(40);
  const ciRun = (id: number, conclusion: string, head_sha = `old${id}`) =>
    ({ event: "push", status: "completed", conclusion, head_sha, html_url: `https://github.com/blazetrailsdev/trails/actions/runs/${id}` });
  const manifest = (body: object) => ({ content: btoa(JSON.stringify(body)) });
  const world = (runs: unknown[]) => ({
    "commits/main": { sha: SHA },
    [`compare/v0.1.0-alpha0.8...${SHA}?per_page=100`]: {
      total_commits: 50,
      commits: ["feat(arel): a", "fix(arel): b", "fix(pagy,ci): c", "chore: d"].map((message) => ({ commit: { message } })),
    },
    [`contents/packages?ref=${SHA}`]: ["trails", "arel", "kredis", "pagy", "website"].map((name) => ({ name, type: "dir" })),
    [`contents/packages/pagy/package.json?ref=${SHA}`]: manifest({ name: "@blazetrails/pagy" }),
    [`contents/packages/website/package.json?ref=${SHA}`]: manifest({ name: "@blazetrails/website", private: true }),
    "actions/workflows/ci.yml/runs?branch=main&per_page=50": { workflow_runs: runs },
  });

  it("shows the commits, the new packages and main's green CI, and refuses nothing", async () => {
    at("ringo-idle");
    github = world([ciRun(9, "success", SHA), ciRun(8, "failure")]);

    const body = (await get("plan")).body;
    expect(body).toContain('href="https://github.com/blazetrailsdev/trails/compare/v0.1.0-alpha0.8...main"');
    expect(body).toContain(">50 commits</a> since v0.1.0-alpha0.8");
    expect(body).toContain("1 new package, published for the first time");
    expect(body).toContain('<span class="badge s-deploy-success">pagy</span>');
    expect(body).not.toContain("website");
    expect(body).toContain('<li class="rp-ok">');
    expect(body).toContain('<a href="https://github.com/blazetrailsdev/trails/actions/runs/9" target="_blank" rel="noopener">green</a>');
    expect(body).toContain('data-blocked=""');
    expect(body).not.toContain("<html");
    expect(body).toContain("1 feat · 2 fix");
    expect(body).toContain("(of the first 4)");
    expect(body).toContain('<span class="badge">arel</span> <span class="badge">pagy</span> </div>');
    expect(body).toContain("on npm to approve publishing 1 new package (a link on the run's page), then to merge the release PR");
  });

  it("names the last finished run while main's CI is running", async () => {
    at("ringo-idle");
    github = world([{ ...ciRun(9, "success", SHA), status: "in_progress", conclusion: null }, { ...ciRun(8, "success", "e".repeat(40)), updated_at: new Date(Date.now() - 153_000).toISOString() }]);

    const body = (await get("plan")).body;
    expect(body).toContain('<li class="rp-wait">');
    expect(body).toContain('<a href="https://github.com/blazetrailsdev/trails/actions/runs/9" target="_blank" rel="noopener">running</a>');
    expect(body).toContain('last completed <a href="https://github.com/blazetrailsdev/trails/actions/runs/8" target="_blank" rel="noopener">green at <code>eeeeeee</code></a>');
    // Its age, which the open dialog goes on counting.
    expect(body).toMatch(/<span data-since="\d+">2m 3\ds<\/span> ago/);
    expect(body).toContain('data-blocked=""');
  });

  it("asks npm for nothing when no package is new", async () => {
    at("ringo-idle");
    github = { ...world([ciRun(9, "success", SHA)]), [`contents/packages?ref=${SHA}`]: [{ name: "trails", type: "dir" }] };

    const body = (await get("plan")).body;
    expect(body).toContain("No new packages");
    expect(body).not.toContain("You will be needed</b> on npm");
    expect(body).toContain("whether npm will ask to check a Trusted Publisher is unknown");
  });

  it("shows a recent failed run of the version with its failing step, and the Trusted Publishers its Pre-flight left to check", async () => {
    at("ringo-failed");
    github = world([ciRun(9, "success", SHA)]);

    const body = (await get("plan")).body;
    expect(body).toContain('A run of v0.1.0-alpha0.9 <a href="/releases/0.1.0-alpha0.9?run=release-9f">failed');
    expect(body).toContain('at <b>Commit</b><span class="muted">: git commit failed');
    // pagy is new and named once; arel is the Trusted Publisher Pre-flight left unconfirmed.
    expect(body).toContain("to approve publishing 1 new package and checking 1 Trusted Publisher");
    expect(body).toContain('<span class="badge s-deploy-success">pagy</span>');
    expect(body).toContain('<span class="badge">arel</span>');
  });

  it("warns of no failed run older than a day, and names a recent one whose log is gone by its error", async () => {
    github = world([ciRun(9, "success", SHA)]);
    at("ringo-failed-old");
    expect((await get("plan")).body).not.toContain("A run of v0.1.0-alpha0.9");
    at("ringo-failed-nolog");
    const body = (await get("plan")).body;
    expect(body).toContain('A run of v0.1.0-alpha0.9 <a href="/releases/0.1.0-alpha0.9?run=release-9n">failed');
    expect(body).toContain(": push rejected");
  });

  it("reads Trusted Publishers only from a Pre-flight that finished, and clears them once that run's Bootstrap did", async () => {
    at("ringo-pf");
    github = { ...world([ciRun(9, "success", SHA)]), [`contents/packages?ref=${SHA}`]: [{ name: "trails", type: "dir" }] };
    const listed = "::release-step bootstrap-dry-run start\nTrusted Publisher not yet confirmed for: @blazetrails/arel\n::release-step bootstrap-dry-run ok\n";

    preflightLog = "::release-step bootstrap-dry-run start\nThe registry did not answer 200 or 404 for:\n::release-step bootstrap-dry-run fail\n";
    expect((await get("plan")).body).toContain("whether npm will ask to check a Trusted Publisher is unknown");
    preflightLog = listed;
    expect((await get("plan")).body).toContain("to approve checking 1 Trusted Publisher");
    preflightLog = listed + "::release-step bootstrap start\nChecking Trusted Publishers (npm asks for 2FA)...\n::release-step bootstrap ok\n";
    const cleared = (await get("plan")).body;
    expect(cleared).not.toContain("Trusted Publisher (a link");
    expect(cleared).not.toContain("is unknown");
  });

  it("does not call nothing new when the new packages could not be read", async () => {
    at("ringo-idle");
    github = { ...world([ciRun(9, "success", SHA)]), [`contents/packages?ref=${SHA}`]: undefined };
    const body = (await get("plan")).body;
    expect(body).toContain("New packages unknown");
    expect(body).not.toContain("No new packages");
  });

  it("calls a version free only when npm and the tags were both read", async () => {
    at("ringo-idle");
    github = world([ciRun(9, "success", SHA)]);
    expect((await get("plan")).body).toContain('<li class="rp-ok">\n      <span class="rp-dot" aria-hidden="true"></span><span class="rp-label">Version</span>');
    expect((await get("plan")).body).toContain("free on npm and tags");

    github = { ...world([ciRun(9, "success", SHA)]), "git/ref/tags/v0.1.0-alpha0.12": undefined };
    const tagUnknown = (await get("plan", { version: "0.1.0-alpha0.12" })).body;
    expect(tagUnknown).not.toContain("free on npm and tags");
    expect(tagUnknown).toContain("not on npm; tag unknown:");

    at("ringo-idle", "npm-none");
    github = world([ciRun(9, "success", SHA)]);
    const npmUnknown = (await get("plan", { version: "0.1.0-alpha0.12" })).body;
    expect(npmUnknown).not.toContain("free on npm and tags");
    expect(npmUnknown).toContain("npm unknown: npm is unreadable");
  });

  it("does not call a version free from a stale npm read", async () => {
    at("ringo-idle");
    github = world([ciRun(9, "success", SHA)]);
    expect((await get("plan", { version: "0.1.0-alpha0.12" })).body).toContain("free on npm and tags");
    npmDown = true;
    const later = Date.now() + NPM_CACHE_MS + 1000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(later);
    try {
      const body = (await get("plan", { version: "0.1.0-alpha0.12" })).body;
      expect(body).not.toContain("free on npm and tags");
      expect(body).toContain("not on npm as of its read of");
    } finally {
      clock.mockRestore();
      npmDown = false;
    }
  });

  it("says the Trusted Publisher checks are unknown beside new packages, when no Pre-flight has finished", async () => {
    at("ringo-idle");
    github = world([ciRun(9, "success", SHA)]);
    const body = (await get("plan")).body;
    expect(body).toContain("1 new package, published for the first time");
    expect(body).toContain(" · whether npm will ask to check a Trusted Publisher is unknown until Pre-flight runs");
  });

  it("folds the packages the commits touched", async () => {
    at("ringo-idle");
    github = world([ciRun(9, "success", SHA)]);
    expect((await get("plan")).body).toContain('<details class="rp-more"><summary>2 packages touched</summary>');
  });

  it("names the Trusted Publishers to check even when the new packages could not be read", async () => {
    at("ringo-pf");
    preflightLog = "::release-step bootstrap-dry-run start\nTrusted Publisher not yet confirmed for: @blazetrails/arel\n::release-step bootstrap-dry-run ok\n";
    github = { ...world([ciRun(9, "success", SHA)]), [`contents/packages?ref=${SHA}`]: undefined };
    const body = (await get("plan")).body;
    expect(body).toContain("New packages unknown");
    expect(body).toContain("1 Trusted Publisher to check");
    expect(body).toContain('<span class="badge">arel</span>');
    expect(body).toContain("v0.1.0-alpha0.8's Pre-flight</a>");
  });

  it("draws no npm row when Pre-flight would ask npm nothing", async () => {
    at("ringo-pf");
    preflightLog = "::release-step bootstrap-dry-run start\n::release-step bootstrap-dry-run ok\n";
    github = { ...world([ciRun(9, "success", SHA)]), [`contents/packages?ref=${SHA}`]: [{ name: "trails", type: "dir" }] };
    const body = (await get("plan")).body;
    expect(body).not.toContain('<span class="rp-label">npm</span>');
    expect(body).toContain("You will be needed</b> to merge the release PR");
  });

  it("refuses a version npm has, or that is already a tag", async () => {
    at("ringo-idle");
    github = world([ciRun(9, "success", SHA)]);
    const onNpm = (await get("plan", { version: "0.1.0-alpha0.8" })).body;
    expect(onNpm).toContain('data-blocked="v0.1.0-alpha0.8 is already on npm."');
    expect(onNpm).toContain('<span class="deploy-err">already on npm</span>');

    github = { ...world([ciRun(9, "success", SHA)]), "git/ref/tags/v0.1.0-alpha0.12": { ref: "refs/tags/v0.1.0-alpha0.12", object: { sha: "a".repeat(40), type: "commit" } } };
    const tagged = (await get("plan", { version: "0.1.0-alpha0.12" })).body;
    expect(tagged).toContain('data-blocked="v0.1.0-alpha0.12 is already a tag on trails."');
    expect(tagged).toContain('<span class="deploy-err">already a tag</span>');
  });

  it("refuses a start while main is red, with the streak's length", async () => {
    at("ringo-idle");
    github = world([ciRun(9, "failure", SHA), ciRun(8, "cancelled"), ciRun(7, "failure"), ciRun(6, "success"), ciRun(5, "failure")]);

    const red = (await get("plan")).body;
    expect(red).toContain('<li class="rp-bad">');
    expect(red).toContain("2 red in a row");
    expect(red).toContain('data-blocked="main is red');
  });

  it("does not call a package new because npm would not give it", async () => {
    at("ringo-idle", "npm-partial");
    github = world([ciRun(9, "success", SHA)]);

    const body = (await get("plan")).body;
    expect(body).toContain("1 new package, published");
    expect(body).not.toContain(">kredis<");
    expect(body).toContain("npm did not give kredis");
  });

  it("refuses a start while a run is in flight", async () => {
    at("ringo");
    github = world([ciRun(9, "success", SHA)]);

    expect((await get("plan")).body).toContain('data-blocked="v0.1.0-alpha0.9 is already in progress."');
  });

  it("says what it could not read, and leaves Start alone", async () => {
    at("ringo-idle");
    const body = (await get("plan")).body;
    expect(body).toContain("unknown: GitHub answered 404 for actions/workflows/ci.yml/runs");
    expect(body).toContain('data-blocked=""');
  });
});

describe("ReleasesController#log", () => {
  it("relays only a run ringo lists", async () => {
    setEnv("RINGO_BASE", `${base}/ringo`);

    const response = await get("log", { id: "release-9" });
    expect(response.status).toBe(200);
    expect(response.body).toContain("::release-step bootstrap-dry-run ok");
    expect((await get("log", { id: "../../etc/passwd" })).status).toBe(404);
  });
});

describe("ReleasesController#screen", () => {
  it("draws a listed run's log through the terminal emulator, escaped, and refuses any other id", async () => {
    setEnv("RINGO_BASE", `${base}/ringo`);

    const response = await get("screen", { id: "release-9" });
    expect(response.status).toBe(200);
    expect(response.body).toContain("::release-step bootstrap-dry-run ok");
    expect(response.body).not.toContain("<script>alert(1)</script>");
    expect((await get("screen", { id: "release-1" })).status).toBe(404);
  });

  it("answers ringo's failure, not a 404, when ringo cannot list the run", async () => {
    setEnv("RINGO_BASE", await closedRingoBase());

    const response = await get("screen", { id: "release-9" });
    expect(response.status).toBe(502);
    expect(response.body).toContain("ringo is unreachable");
  });
});

describe("ReleasesController#show ?run=", () => {
  it("shows the run it names, not the newest of the version", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);
    setEnv("RINGO_BASE", `${base}/ringo`);

    const named = (await get("show", { version: "0.1.0-alpha0.9", run: "tag-9" })).body;
    expect(named).toContain('href="/releases/log?id=tag-9"');
    const newest = (await get("show", { version: "0.1.0-alpha0.9", run: "nope" })).body;
    expect(newest).toContain('href="/releases/log?id=release-9"');
  });
});

describe("withPrNumber", () => {
  it("reads the PR number from ringo's PR URL, and drops a pr that is not one", async () => {
    const { withPrNumber } = await import("../../app/controllers/releases-controller.ts");
    const run = { id: "r", version: "1.0.0", status: "running", started: "", seconds: 0 };
    expect(withPrNumber({ ...run, pr: "https://github.com/blazetrailsdev/trails/pull/11290" }).pr).toBe(11290);
    expect(withPrNumber({ ...run, pr: 12 }).pr).toBe(12);
    expect("pr" in withPrNumber({ ...run, pr: '$pr"' })).toBe(false);
    expect("pr" in withPrNumber(run)).toBe(false);
  });
});

describe("seenAt", () => {
  it("dates a thing by the first time it was seen, and keeps that date", async () => {
    const { seenAt } = await import("../../app/controllers/releases-controller.ts");
    expect(seenAt("seen-at-test", 1000)).toBe(1000);
    expect(seenAt("seen-at-test", 5000)).toBe(1000);
  });
});

/** trails#11580, the resumable run's release PR, open with its checks running. */
const OPEN_11580 = {
  "pulls/11580": { state: "open", merged: false, merge_commit_sha: null, merged_at: null, closed_at: null, head: { sha: "c0ffee1" } },
  "commits/c0ffee1/check-runs?per_page=100": { check_runs: [{ status: "in_progress", conclusion: null, html_url: "x", updated_at: new Date().toISOString() }] },
};

describe("ReleasesController#show on a log with times", () => {
  it("dates the npm link from the log and counts down to its expiry, and dates the step from its marker", async () => {
    at("ringo-timed");
    const body = (await get("show", { version: "0.1.0-alpha0.15" })).body;
    expect(body).toContain("Link issued 2026-12-19 10:03 UTC");
    expect(body).toContain(`data-until="${Date.parse("2026-12-19T10:03:10Z") + 5 * 60_000}"`);
    expect(body).toContain(`Now: <b>Bootstrap</b> · started <span data-since="${Date.parse("2026-12-19T10:00:46Z")}">`);
    expect(body).not.toContain("first seen");
    // Install took 42 seconds, by its markers.
    expect(body).toMatch(/data-step="install"[\s\S]*?· ok · 42s/);
  });

  it("links the rc-publish step's release.yml run and names the rc it waits for", async () => {
    at("ringo-rc");
    const body = (await get("show", { version: "0.1.0-alpha0.15" })).body;
    expect(body).toContain("waits for <code>0.1.0-alpha0.15-rc.g1a2b3c4</code>");
    expect(body).toContain('<a href="https://github.com/blazetrailsdev/trails/actions/runs/20412345678">release.yml run</a>');
  });

  it("offers Resume run for a run ringo will resume, and says where its worktree is kept", async () => {
    at("ringo-resume");
    github = OPEN_11580;
    const body = (await get("show", { version: "0.1.0-alpha0.15" })).body;
    expect(body).toContain('data-release-resume="release-15r">Resume run</button>');
    expect(body).toContain("<code>/srv/wt/trails-release-v0.1.0-alpha0.15-17</code>");
    // GitHub has it running again: the log's time of ringo's failure is not this state's.
    expect(body).toMatch(/data-step="checks"[\s\S]*?· running<\/span>/);
  });

  it("offers no Resume run once the release PR is closed", async () => {
    at("ringo-resume");
    github = { "pulls/11580": { state: "closed", merged: false, merge_commit_sha: null, merged_at: null, closed_at: new Date().toISOString(), head: { sha: "c0ffee1" } } };
    expect((await get("show", { version: "0.1.0-alpha0.15" })).body).not.toContain("Resume run");
  });
});

describe("ReleasesController#index with ringo's failed step", () => {
  it("says where a failed run stopped, and the next release in a line", async () => {
    at("ringo-resume");
    github = OPEN_11580;
    const body = (await get("index")).body;
    expect(body).toContain("runner failed at CI; the PR is still open");
    expect(body).toContain("Next release:");
    expect(body).toContain("no run in flight");
  });

  it("names no step GitHub has since seen through, once the PR is merged", async () => {
    at("ringo-resume");
    github = {
      "pulls/11580": { state: "closed", merged: true, merge_commit_sha: MERGE_SHA, merged_at: "2026-12-19T11:00:00Z", closed_at: null, head: { sha: "c0ffee1" } },
      [`actions/workflows/release-tag.yml/runs?head_sha=${MERGE_SHA}&per_page=1`]: { workflow_runs: [] },
      "actions/workflows/release.yml/runs?branch=v0.1.0-alpha0.15&per_page=1": { workflow_runs: [] },
    };
    const body = (await get("index")).body;
    expect(body).not.toContain("failed at CI");
    expect(body).toContain(">failed</span>");
  });

  it("says failed at the step ringo names when GitHub cannot say more", async () => {
    at("ringo-resume");
    expect((await get("index")).body).toContain(">failed at CI</span>");
  });

  it("says running, not that the PR is open, while Tag and Publish follow the merge", async () => {
    at("ringo-resume");
    github = {
      "pulls/11580": { state: "closed", merged: true, merge_commit_sha: MERGE_SHA, merged_at: new Date().toISOString(), closed_at: null, head: { sha: "c0ffee1" } },
      [`actions/workflows/release-tag.yml/runs?head_sha=${MERGE_SHA}&per_page=1`]: { workflow_runs: [{ ...workflowRun, status: "in_progress", conclusion: null }] },
      "actions/workflows/release.yml/runs?branch=v0.1.0-alpha0.15&per_page=1": { workflow_runs: [] },
    };
    const body = (await get("index")).body;
    expect(body).toContain(">running</span>");
    expect(body).not.toContain("the PR is still open");
  });

  it("says runs are unknown, not that none is in flight, when ringo cannot be read", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);
    setEnv("RINGO_BASE", await closedRingoBase());
    const body = (await get("index")).body;
    expect(body).toContain("runs unknown");
    expect(body).not.toContain("no run in flight");
  });
});

describe("ReleasesController#show on a release its run did not finish", () => {
  const run = (over: Partial<ReleaseRun>): ReleaseRun => ({ id: "release-17", version: "0.1.0-alpha0.17", status: "failed", started: new Date(Date.now() - 600_000).toISOString(), seconds: 500, exitCode: 1, pr: "https://github.com/blazetrailsdev/trails/pull/11720", ...over });
  const page = async () => {
    at("ringo-one");
    return (await get("show", { version: "0.1.0-alpha0.17" })).body.replaceAll("&#39;", "'");
  };
  const tagRuns = `actions/workflows/release-tag.yml/runs?head_sha=${MERGE_SHA}&per_page=1`;
  const publishRuns = "actions/workflows/release.yml/runs?branch=v0.1.0-alpha0.17&per_page=1";
  const tagFailed = `::release-step checks ok\n::release-sha ${MERGE_SHA}\n::release-step merge ok\n::release-step release-tag start\n::release-step release-tag fail\n`;
  const openPr = { "pulls/11720": { state: "open", merged: false, merge_commit_sha: null, head: { sha: "4dc89a537b" } }, "commits/4dc89a537b/check-runs?per_page=100": { check_runs: [{ status: "completed", conclusion: "success" }] } };
  const noBump = { "trailmap/pulls?state=open&head=blazetrailsdev:bump/v0.1.0-alpha0.17": [] };
  const bumpPr = (conclusion: string) => ({
    "trailmap/pulls?state=open&head=blazetrailsdev:bump/v0.1.0-alpha0.17": [{ number: 287, title: "bump @blazetrails/* to 0.1.0-alpha0.17-rc.g4dc89a5", head: { sha: "b" } }],
    "trailmap/commits/b/check-runs?per_page=100": { check_runs: [{ status: "completed", conclusion }] },
  });

  it("says a killed runner stopped, what the PR lacks, and offers the version again", async () => {
    oneRun = [run({ status: "error", exitCode: 0, error: "btwhooks restarted while this release was running" })];
    oneLog = "::release-step pr ok\n::release-step rc-publish start\n";
    github = { ...openPr, ...noBump };
    const body = await page();
    expect(body).toContain("runner stopped at Release candidate; the PR is still open");
    expect(body).not.toContain("(exit 0)");
    expect(body).toContain("Don't merge");
    expect(body).toContain("no release candidate was tested");
    expect(body).not.toContain("trailmap's bump PR could not be read");
    expect(body).toContain('data-release-retry="0.1.0-alpha0.17">Run v0.1.0-alpha0.17 again</button>');
    expect(body).toContain("force-pushes the release branch");
  });

  it("offers no restart for checks that will finish by themselves", async () => {
    oneRun = [run({ status: "error", exitCode: 0 })];
    oneLog = "::release-step pr ok\n::release-step rc-publish ok\n::release-step bump ok\n::release-step checks start\n";
    github = { ...openPr, ...bumpPr("success"), "commits/4dc89a537b/check-runs?per_page=100": { check_runs: [{ status: "in_progress", conclusion: null }] } };
    const body = await page();
    expect(body).toContain("its CI has not finished");
    expect(body).not.toContain("data-release-retry");
    expect(body).not.toContain("The runner is gone");
  });

  it("shows trailmap's red smoke test beside CI, and clears the merge once it is green", async () => {
    oneRun = [run({ status: "running", exitCode: undefined, pane: "%41" })];
    oneLog = "::release-step rc-publish ok\n::release-step bump ok\n::release-step checks ok\n::release-step merge start\n";
    github = { ...openPr, ...bumpPr("failure") };
    const red = await page();
    expect(red).toMatch(/data-step="checks"[\s\S]*?trailmap#287<\/a> is <b>red<\/b>/);
    expect(red).toContain("trailmap#287, the release's smoke test, is red");
    clearGithubCache();
    github = { ...openPr, ...bumpPr("success") };
    const green = await page();
    expect(green).toContain("is ready to merge.");
    expect(green).not.toContain("Don't merge");
  });

  it("does not call a PR ready whose head moved, whose new CI runs or that GitHub would not show, while ringo waits", async () => {
    oneRun = [run({ status: "running", exitCode: undefined, pane: "%41" })];
    oneLog = "::release-step rc-publish ok\n::release-step bump ok\n::release-step checks ok\n::release-step merge start\n";
    const headAt = (sha: string, status: string) => ({
      "pulls/11720": { state: "open", merged: false, merge_commit_sha: null, head: { sha } },
      [`commits/${sha}/check-runs?per_page=100`]: { check_runs: [{ status, conclusion: status === "completed" ? "success" : null }] },
    });
    github = { ...headAt("f1xed00aaa", "completed"), ...bumpPr("success") };
    expect(await page()).toContain("trailmap#287 tests an older release candidate");
    clearGithubCache();
    github = { ...headAt("4dc89a537b", "in_progress"), ...bumpPr("success") };
    expect(await page()).toContain("its CI has not finished");
    clearGithubCache();
    github = bumpPr("success");
    const unread = await page();
    expect(unread).toContain("its head commit and CI could not be read");
    expect(unread).not.toContain("is ready to merge");
  });

  it("offers one way on after a failed release candidate, with its force-push warning", async () => {
    oneRun = [run({ failedStep: "rc-publish" })];
    oneLog = "::release-step pr ok\n::release-step rc-publish start\n::release-step rc-publish fail\n";
    github = { ...openPr, ...noBump };
    const body = await page();
    expect(body.match(/data-release-retry=/g)).toHaveLength(1);
    expect(body).toContain("Run v0.1.0-alpha0.17 again</button>");
    expect(body).toContain("force-pushes the release branch");
  });

  it("reads the refusal of a merge the dead runner never logged", async () => {
    oneRun = [run({ status: "error", exitCode: 0 })];
    oneLog = "::release-step pr ok\n::release-step rc-publish start\n";
    github = {
      "pulls/11720": { state: "closed", merged: true, merge_commit_sha: MERGE_SHA, merged_at: new Date(Date.now() - 300_000).toISOString(), closed_at: null, head: { sha: "4dc89a537b" } },
      [tagRuns]: { workflow_runs: [{ ...workflowRun, id: 5, conclusion: "failure" }] },
      [publishRuns]: { workflow_runs: [] },
      "actions/runs/5/jobs": { jobs: [{ id: 77, conclusion: "failure" }] },
      "check-runs/77/annotations": [{ message: "not at 0.1.0-alpha0.17, so not a lockstep release: packages/devise-security/package.json" }],
    };
    const body = await page();
    expect(body).toContain("<b>devise-security</b>");
    expect(body).not.toContain("data-release-tag");
  });

  it("follows the tag for a tag run that ended before it found the merge commit", async () => {
    oneRun = [run({ kind: "tag", failedStep: "tag", pr: undefined })];
    oneLog = "::release-step tag start\n::release-step tag fail\n";
    github = { "git/ref/tags/v0.1.0-alpha0.17": { object: { sha: "f76b60a457", type: "commit" } }, [publishRuns]: { workflow_runs: [{ ...workflowRun, status: "in_progress", conclusion: null }] } };
    const body = await page();
    expect(body).toContain("v0.1.0-alpha0.17 is on f76b60a");
    expect(body).not.toContain("the PR is still open");
    expect(body).not.toContain("data-release-tag");
  });

  it("offers no hand tag on a commit release-tag.yml refused, but the way to fix it", async () => {
    oneRun = [run({ failedStep: "release-tag" })];
    oneLog = tagFailed;
    github = {
      [tagRuns]: { workflow_runs: [{ ...workflowRun, id: 5, conclusion: "failure" }] },
      [publishRuns]: { workflow_runs: [] },
      "actions/runs/5/jobs": { jobs: [{ id: 77, conclusion: "failure" }] },
      "check-runs/77/annotations": [{ message: "not at 0.1.0-alpha0.17, so not a lockstep release: packages/devise-security/package.json" }],
    };
    const refused = await page();
    expect(refused).toContain("needs attention: Tag failed");
    expect(refused).not.toContain("data-release-tag");
    expect(refused).toContain("<b>devise-security</b>");
    expect(refused).toContain("pnpm release:version 0.1.0-alpha0.17");
    // Someone is finishing it elsewhere: the page asks again, slowly.
    expect(refused).toContain('data-refresh-ms="60000"');

    clearGithubCache();
    github = { [tagRuns]: { workflow_runs: [] }, [publishRuns]: { workflow_runs: [] } };
    expect(await page()).toContain('data-release-tag="0.1.0-alpha0.17">Tag &amp; push by hand</button>');
  });

  it("does not take GitHub's silence for no tag, or for no refusal", async () => {
    oneRun = [run({ failedStep: "release-tag" })];
    oneLog = tagFailed;
    // An answer with no body is a failed read, where a missing path is a 404.
    for (const unread of ["git/ref/tags/v0.1.0-alpha0.17", tagRuns]) {
      clearGithubCache();
      github = { [publishRuns]: { workflow_runs: [] }, [unread]: undefined };
      const body = await page();
      expect(body).toContain("tagging by hand is not offered yet");
      expect(body).not.toContain("data-release-tag");
    }
  });

  it("follows the version's tag and publish, whatever the log said", async () => {
    oneRun = [run({ failedStep: "release-tag" })];
    oneLog = tagFailed;
    github = { "git/ref/tags/v0.1.0-alpha0.17": { object: { sha: "f76b60a457", type: "commit" } }, [publishRuns]: { workflow_runs: [{ ...workflowRun, conclusion: "failure" }] } };
    const body = await page();
    expect(body).toContain('data-step="release-tag" data-state="ok"');
    expect(body).toContain("v0.1.0-alpha0.17 is on f76b60a");
    expect(body).toContain('data-step="release" data-state="failed"');
    expect(body).toContain("needs attention: Publish failed");
    for (const gone of ["data-release-tag", "data-release-retry", "tag: not yet"]) expect(body).not.toContain(gone);
  });

  it("links the commit the tag names, and a bump PR still on the rc", async () => {
    at("ringo-one");
    oneRun = [run({ id: "release-8", version: "0.1.0-alpha0.8", status: "success", exitCode: 0 })];
    oneLog = "::release-step release-tag ok\n::release-step release ok\n";
    github = { "git/ref/tags/v0.1.0-alpha0.8": { object: { sha: "f76b60a45768bde5", type: "commit" } }, "trailmap/pulls?state=open&head=blazetrailsdev:bump/v0.1.0-alpha0.8": [{ number: 9, title: "bump to 0.1.0-alpha0.8-rc.gabcdef0", head: { sha: "b" } }], "trailmap/commits/b/check-runs?per_page=100": { check_runs: [] } };
    const body = (await get("show", { version: "0.1.0-alpha0.8" })).body;
    expect(body).toContain('trails/commit/f76b60a45768bde5"><code>f76b60a457</code>');
    expect(body).toMatch(/trailmap#9<\/a> still pins the release candidate/);
  });

  it("points an earlier run at the newest, with nothing to do on it", async () => {
    at("ringo-one");
    oneRun = [run({ id: "tag-17", kind: "tag", status: "success", exitCode: 0 }), run({ failedStep: "release-tag" })];
    oneLog = tagFailed;
    const body = (await get("show", { version: "0.1.0-alpha0.17", run: "release-17" })).body;
    expect(body).toContain("failed at Tag");
    expect(body).toContain('href="/releases/0.1.0-alpha0.17?run=tag-17">See its newest run</a>');
    expect(body).not.toContain("data-release-tag");
  });
});

describe("ReleasesController#show in a run's first minutes", () => {
  it("says a run with no step yet is starting", async () => {
    at("ringo-one");
    oneRun = [{ id: "release-17", version: "0.1.0-alpha0.17", status: "running", started: new Date().toISOString(), seconds: 2 }];
    oneLog = "";
    expect((await get("show", { version: "0.1.0-alpha0.17" })).body).toContain("Now: <b>starting</b>");
    oneLog = "::release-step checkout start\n";
    const begun = (await get("show", { version: "0.1.0-alpha0.17" })).body;
    expect(begun).not.toContain("Now: <b>starting</b>");
    // No clock is drawn empty.
    expect(begun).toMatch(/first seen <span data-since="\d+">\d+s<\/span> ago/);
  });

  it("names what an approval publishes, and that one can cover it all", async () => {
    at("ringo-one");
    oneRun = [{ id: "release-17", version: "0.1.0-alpha0.17", status: "running", started: new Date().toISOString(), seconds: 90 }];
    oneLog = "::release-step bootstrap-dry-run start\nNot on npm: @blazetrails/dotenv @blazetrails/libxml2-wasm\n::release-step bootstrap-dry-run ok\n::release-step bootstrap start\nhttps://www.npmjs.com/auth/cli/a-1\n";
    const body = (await get("show", { version: "0.1.0-alpha0.17" })).body;
    expect(body).toContain("Still to publish: <b>dotenv, libxml2-wasm</b>.");
    expect(body).toContain("this one approval covers them all");
  });
});
