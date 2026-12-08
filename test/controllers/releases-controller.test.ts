/**
 * `ReleasesController` against a stand-in npm registry and a stand-in ringo:
 * the history from npm, a run's timeline and login link from its log, and
 * what each page says when a source is missing.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { getHttpAsync, setEnv, type HttpServer } from "@blazetrails/ruby-compat";
import { ReleasesController } from "../../app/controllers/releases-controller.ts";
import { clearNpmCache, type ReleaseRun } from "../../app/models/release.ts";
import { controllerTestCase } from "../support/controller-test-case.ts";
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
    fixes: [{ sha: "a".repeat(40), pane: "%77", at: "2026-12-07T15:00:00Z" }],
  },
  { id: "release-8", version: "0.1.0-alpha0.8", status: "success", started: "2026-12-04T23:00:00Z", seconds: 9000 },
  { id: "tag-9", kind: "tag", version: "0.1.0-alpha0.9", status: "failed", started: "2026-12-07T13:00:00Z", seconds: 5 },
  { id: "release-10", version: "0.1.0-alpha0.10", status: "running", started: "2026-12-08T10:00:00Z", seconds: 4000, pr: 11200 },
];

const RUN_LOG = [
  "::release-step preflight start",
  "Not on npm: @blazetrails/kredis",
  "::release-step preflight ok",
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
    if (url.pathname === "/npm/-/org/blazetrails/package") {
      return json(Object.fromEntries(Object.keys(PACKUMENTS).map((name) => [name, "write"])));
    }
    const name = decodeURIComponent(url.pathname.replace(/^\/npm\//, ""));
    if (url.pathname.startsWith("/npm/") && PACKUMENTS[name]) {
      const versions = Object.fromEntries(PACKUMENTS[name]!.map((v) => [v, {}]));
      const time = { created: "x", modified: "y", "0.1.0-alpha0.7": "2026-12-03T21:06:12Z", "0.1.0-alpha0.8": "2026-12-05T01:32:19Z" };
      return json({ name, versions, time });
    }
    if (url.pathname === "/ringo/api/releases") return json(RUNS);
    // A run past bootstrap: its login was answered hours ago, and CI is running.
    if (url.pathname === "/ringo/releases/output" && url.searchParams.get("id") === "release-10") {
      res.writeHead(200, { "content-type": "text/plain" });
      return res.end(
        "::release-step bootstrap start\nhttps://www.npmjs.com/auth/cli/old-1\n::release-step bootstrap ok\n::release-step ci start\nwaiting on checks\n",
      );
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

afterEach(() => {
  asked = [];
  clearNpmCache();
  setEnv("RINGO_BASE", undefined);
  setEnv("NPM_REGISTRY", undefined);
  setEnv("STATS_DB", undefined);
});

async function get(action: string, params: Record<string, string> = {}) {
  const tc = await controllerTestCase(ReleasesController);
  await tc.get(action, { params });
  return tc.response;
}

describe("ReleasesController#index", () => {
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
    // A run is in flight, so it is linked and no second one is offered.
    expect(body).toContain("v0.1.0-alpha0.9 in progress");
    expect(body).toContain('href="/releases/0.1.0-alpha0.9?run=release-9"');
    expect(body).not.toContain('id="newRelease"');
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
    expect(body).toContain('<li class="rs-ok" data-step="preflight" data-state="ok">');
    expect(body).toContain('<li class="rs-run" data-step="bootstrap" data-state="running">');
    expect(body).toContain('href="https://www.npmjs.com/auth/cli/3b9e-77"');
    expect(body).toContain("Open npm login");
    // A running run's log is its live pane; the replay is drawn once it has ended.
    expect(body).not.toContain('data-src="/releases/screen?id=release-9"');
    expect(body).toContain('<div id="releaseConfig" hidden data-refresh-ms="5000"');
    expect(body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(body).not.toContain("<script>alert(1)</script>");
    expect(body).toContain("trails#11180");
    expect(body).toContain('<div class="release-live" data-run-status="running" data-shape=');
    // The run's own pane is a live terminal; a red head's agent is linked.
    expect(body).toContain('data-pane="%41" data-screen-path="/fleet/pane/41/screen"');
    expect(body).toContain('<a href="/panes/77">pane %77</a>');
    // The terminal is the log, in one card, closed by default.
    expect(body).toContain('<details class="card release-termcard" id="releaseTerminal">');
    expect(body).not.toContain("release-logcard");
    // What a poll cannot patch in, which makes it reload when it changes.
    expect(body).toContain('data-shape="pr,ci,merge,preflight,bootstrap,tag,publish|%41|log|11180"');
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

  it("links the tag and release.yml runs of a run npm does not have", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);
    setEnv("RINGO_BASE", `${base}/ringo`);

    const body = (await get("show", { version: "0.1.0-alpha0.9" })).body;
    expect(body).toContain('href="https://github.com/blazetrailsdev/trails/tree/v0.1.0-alpha0.9"');
    expect(body).toContain("release.yml?query=branch%3Av0.1.0-alpha0.9");
  });

  it("answers ringo's failure, not 404, for a version only ringo could know", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);
    setEnv("RINGO_BASE", await closedRingoBase());

    const response = await get("show", { version: "0.1.0-alpha0.9" });
    expect(response.status).toBe(502);
    expect(response.body).toContain("ringo is unreachable");
  });

  it("asks for a login only while the step that printed it is running", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);
    setEnv("RINGO_BASE", `${base}/ringo`);

    const body = (await get("show", { version: "0.1.0-alpha0.10" })).body;
    expect(body).not.toContain("release-auth");
    expect(body).not.toContain('href="https://www.npmjs.com/auth/cli/old-1"');
  });

  it("offers every login URL the running step is waiting on, the newest as the primary button", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);
    setEnv("RINGO_BASE", `${base}/ringo-two`);

    const body = (await get("show", { version: "0.1.0-alpha0.9" })).body;
    expect(body).toContain('<a class="btn" href="https://www.npmjs.com/auth/cli/a-1"');
    expect(body).toContain('<a class="btn btn-primary" href="https://www.npmjs.com/auth/cli/b-2"');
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

describe("ReleasesController#log", () => {
  it("relays only a run ringo lists", async () => {
    setEnv("RINGO_BASE", `${base}/ringo`);

    const response = await get("log", { id: "release-9" });
    expect(response.status).toBe(200);
    expect(response.body).toContain("::release-step preflight ok");
    expect((await get("log", { id: "../../etc/passwd" })).status).toBe(404);
  });
});

describe("ReleasesController#screen", () => {
  it("draws a listed run's log through the terminal emulator, escaped, and refuses any other id", async () => {
    setEnv("RINGO_BASE", `${base}/ringo`);

    const response = await get("screen", { id: "release-9" });
    expect(response.status).toBe(200);
    expect(response.body).toContain("::release-step preflight ok");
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
