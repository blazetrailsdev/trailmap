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
  { id: "release-9", version: "0.1.0-alpha0.9", status: "running", started: "2026-12-07T14:02:00Z", seconds: 260, pr: 11180 },
  { id: "release-8", version: "0.1.0-alpha0.8", status: "success", started: "2026-12-04T23:00:00Z", seconds: 9000 },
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
    expect(body).toContain('new: </span><span class="release-pkg">kredis</span>');
    expect(body).toContain('href="/releases/0.1.0-alpha0.8"');
    // A run is in flight, so it is linked and no second one is offered.
    expect(body).toContain("v0.1.0-alpha0.9 in progress");
    expect(body).not.toContain('id="newRelease"');
  });

  it("offers a new release at the next alpha when nothing runs", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);
    setEnv("RINGO_BASE", `${base}/nowhere`);

    const body = (await get("index")).body;
    expect(body).toContain('id="newRelease" data-version="0.1.0-alpha0.9"');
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

  it("says npm is unreadable rather than showing an empty history", async () => {
    setEnv("NPM_REGISTRY", await closedRingoBase());

    const body = (await get("index")).body;
    expect(body).toContain("npm is unreadable");
    expect(body).toContain("no ringo origin is configured");
  });
});

describe("ReleasesController#show", () => {
  it("draws a running release's timeline, the npm login link, and its log, escaped", async () => {
    setEnv("NPM_REGISTRY", `${base}/npm`);
    setEnv("RINGO_BASE", `${base}/ringo`);

    const response = await get("show", { version: "0.1.0-alpha0.9" });

    expect(response.status).toBe(200);
    const body = response.body;
    expect(body).toContain('<li class="rs-ok">');
    expect(body).toContain('<li class="rs-run">');
    expect(body).toContain('href="https://www.npmjs.com/auth/cli/3b9e-77"');
    expect(body).toContain("Open npm login");
    expect(body).toContain('data-src="/releases/screen?id=release-9"');
    expect(body).toContain('<div id="releaseConfig" hidden data-refresh-ms="3000"></div>');
    expect(body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(body).not.toContain("<script>alert(1)</script>");
    expect(body).toContain("trails#11180");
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

  it("answers 404 when ringo cannot list the run", async () => {
    setEnv("RINGO_BASE", await closedRingoBase());

    expect((await get("screen", { id: "release-9" })).status).toBe(404);
  });
});
