/**
 * `FleetController`: the control proxy against a stand-in ringo, and the socket
 * endpoint's refusals.
 *
 * NOT here: forgery protection on the control route. Controller tests run with
 * it off, and it is switched on by the application's boot, which a test cannot
 * do in-process. `scripts/smoke-boot.sh` asserts it against a production boot. The relay behind a successful handshake is tested over a
 * real socket in `test/lib/fleet-relay.test.ts`; a controller test case has no
 * connection to hijack.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { clearRingoReadCache } from "../../lib/ringo-read-cache.ts";
import { getHttpAsync, setEnv, type HttpServer } from "@blazetrails/ruby-compat";
import {
  FleetController,
  MESSAGE_TIMEOUT_MS,
  REVIEWERS_TIMEOUT_MS,
  SCREEN_TIMEOUT_MS,
} from "../../app/controllers/fleet-controller.ts";
import { controllerTestCase } from "../support/controller-test-case.ts";
import { setX } from "../support/config-x.ts";
import { closedRingoBase } from "../support/closed-port.ts";

interface Received {
  url: string | undefined;
  contentType: string | undefined;
  body: string;
}

/** What the stand-in ringo says pane %42 shows. */
const SCREEN = {
  exists: true,
  status: "working",
  cwd: "/srv/worktrees/live-pane-view",
  html: '<span style="color:#3fb950">$ pnpm test</span>\n&lt;done&gt;',
  lines: 2,
  hash: "abc+/=1",
};

/** What the stand-in ringo says `/reviewer/list` holds. */
const REVIEWERS = [
  { owner: "blazetrailsdev", repo: "trailmap", pr: 47, agent: "claude", pane_id: "%215", pane_status: "working" },
];

let ringo: HttpServer;
let ringoBaseUrl = "";
let received: Received[] = [];
let hung: (() => void)[] = [];

beforeAll(async () => {
  const http = await getHttpAsync();
  ringo = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += new TextDecoder().decode(chunk);
    });
    req.on("end", () => {
      const contentType = req.headers["content-type"];
      received.push({
        url: req.url,
        contentType: typeof contentType === "string" ? contentType : undefined,
        body,
      });
      const url = new URL(req.url ?? "/", "http://ringo");
      if (url.pathname === "/reviewer/list") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(REVIEWERS));
        return;
      }
      const loopState = url.pathname === "/spawnloop/config" && req.method === "GET";
      if (url.pathname === "/usage-status" || url.pathname === "/reviewer/drain-status" || url.pathname === "/api/external-reviews" || url.pathname === "/api/pr-trust" || url.pathname === "/api/external-on-trusted" || loopState) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ asked: url.pathname + url.search }));
        return;
      }
      if (url.pathname === "/reviewer-down/reviewer/list") {
        res.writeHead(500);
        res.end("reviewer store is unavailable");
        return;
      }
      if (url.pathname === "/hung/reviewer/list") {
        hung.push(() => res.end());
        return;
      }
      if (url.pathname === "/pane/99/screen") {
        // A hung ringo: the request is taken and not answered while the test runs.
        hung.push(() => res.end());
        return;
      }
      if (url.pathname === "/pane/8/screen") {
        // A ringo that reports a gone pane under a 404 rather than the contract's 200.
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ exists: false }));
        return;
      }
      if (url.pathname === "/pane/9/screen") {
        // A ringo with no such endpoint: Go's own not-found, for every pane.
        res.writeHead(404);
        res.end("404 page not found\n");
        return;
      }
      if (url.pathname === "/pane/42/send") {
        res.writeHead(204);
        res.end();
        return;
      }
      if (url.pathname === "/pane/42/keys") {
        res.writeHead(204);
        res.end();
        return;
      }
      if (url.pathname === "/pane/7/send") {
        res.writeHead(410);
        res.end("pane %7 has exited; nothing was sent");
        return;
      }
      if (url.pathname === "/pane/99/send") {
        hung.push(() => res.end());
        return;
      }
      if (url.pathname.startsWith("/pane/")) {
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        if (url.pathname === "/pane/7/screen") {
          res.end(JSON.stringify({ exists: false }));
        } else if (url.searchParams.get("have") === SCREEN.hash) {
          res.end(JSON.stringify({ exists: true, status: "working", unchanged: true }));
        } else {
          res.end(JSON.stringify(SCREEN));
        }
        return;
      }
      if (body.includes("blocked")) {
        res.writeHead(409);
        res.end("blocked: CI is red");
      } else {
        res.writeHead(200);
        res.end("merged");
      }
    });
  });
  await new Promise<void>((resolve) => ringo.listen(0, "127.0.0.1", () => resolve()));
  const address = ringo.address();
  ringoBaseUrl = `http://127.0.0.1:${address && typeof address === "object" ? address.port : 0}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => ringo.close(() => resolve()));
});

afterEach(() => {
  clearRingoReadCache();
  for (const release of hung.splice(0)) release();
  received = [];
  setEnv("RINGO_BASE", undefined);
  setX("preview", "pr", undefined);
});

describe("FleetController in a preview", () => {
  it("refuses every control, message and key press without calling ringo", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);
    setX("preview", "pr", "160");

    expect(await control("merge-pr", { owner: "o", repo: "r", pr: 7 })).toEqual({ status: 403, body: "read-only preview: fleet controls are off" });
    expect((await message("42", { text: "yes" })).status).toBe(403);
    expect((await keys("42", { keys: ["Enter"] })).status).toBe(403);
    expect(received).toEqual([]);
  });
});

async function control(path: string, body?: unknown, query = "") {
  const tc = await controllerTestCase(FleetController);
  if (query) tc.request.setHeader("QUERY_STRING", query);
  await tc.post("control", {
    params: { path },
    ...(body === undefined ? {} : { body: JSON.stringify(body), as: "json" }),
  });
  return { status: tc.response.status, body: tc.response.body };
}

describe("FleetController#control", () => {
  it("forwards a listed control to ringo and answers with ringo's own status and text", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);

    const response = await control("merge-pr", { owner: "o", repo: "r", pr: 7 });

    expect(response).toEqual({ status: 200, body: "merged" });
    expect(received).toHaveLength(1);
    expect(received[0]!.url).toBe("/merge-pr");
    expect(received[0]!.contentType).toContain("application/json");
    expect(JSON.parse(received[0]!.body)).toEqual({ owner: "o", repo: "r", pr: 7 });
  });

  it("forwards agent/setup with the agent's name, and refuses one without a bare name", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);

    expect((await control("agent/setup", undefined, "name=conductor")).status).toBe(200);
    expect(received.map((r) => r.url)).toEqual(["/agent/setup?name=conductor"]);
    expect(await control("agent/setup", undefined, "name=..%2Fx")).toEqual({ status: 400, body: "name is required" });
    expect(await control("agent/setup")).toEqual({ status: 400, body: "name is required" });
    expect(await control("agent/setup", undefined, "name[]=conductor")).toEqual({ status: 400, body: "name is required" });
    expect(received).toHaveLength(1);
  });

  it("says no ringo is configured before it looks at agent/setup's name, as the Rails twin does", async () => {
    expect((await control("agent/setup", undefined, "name=..%2Fx")).status).toBe(503);
  });

  it("passes a refusal through, so the button can say why", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);

    const response = await control("merge-pr", { note: "blocked" });

    expect(response).toEqual({ status: 409, body: "blocked: CI is red" });
  });

  it("forwards a nested ringo path and a bodiless post", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);

    await control("spawnloop/dismiss-failed");

    expect(received.map((r) => [r.url, r.body])).toEqual([["/spawnloop/dismiss-failed", ""]]);
  });

  it("refuses a ringo endpoint the page has no button for, without calling ringo", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);

    const response = await control("spawnloop/grades/generate", { id: "0136-trailmap" });

    expect(response.status).toBe(404);
    expect(received).toEqual([]);
  });

  it("says ringo is not configured rather than guessing where it is", async () => {
    expect((await control("merge-pr", {})).status).toBe(503);
  });

  it("answers 502 when ringo cannot be reached", async () => {
    // A real closed port: port 1 is a fetch "bad port", refused before any connect.
    const closing = (await getHttpAsync()).createServer((_req, res) => res.end());
    await new Promise<void>((resolve) => closing.listen(0, "127.0.0.1", () => resolve()));
    const address = closing.address();
    await new Promise<void>((resolve) => closing.close(() => resolve()));
    setEnv("RINGO_BASE", `http://127.0.0.1:${address && typeof address === "object" ? address.port : 0}`);

    const response = await control("merge-pr", {});

    expect(response.status).toBe(502);
    expect(response.body).toContain("ringo is unreachable: connection refused");
  });
});

async function message(id: string, body: unknown) {
  const tc = await controllerTestCase(FleetController);
  await tc.post("message", { params: { id }, body: JSON.stringify(body), as: "json" });
  return { status: tc.response.status, body: tc.response.body };
}

describe("FleetController#message", () => {
  it("forwards one line to ringo's send endpoint and answers 204 when it is typed", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);

    const response = await message("42", { text: "yes, go ahead" });

    expect(response.status).toBe(204);
    expect(received).toHaveLength(1);
    expect(received[0]!.url).toBe("/pane/42/send");
    expect(received[0]!.contentType).toContain("application/json");
    expect(JSON.parse(received[0]!.body)).toEqual({ text: "yes, go ahead" });
  });

  it("passes ringo's refusal through, so the box can say why", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);

    const response = await message("7", { text: "hello" });

    expect(response).toEqual({ status: 410, body: "pane %7 has exited; nothing was sent" });
  });

  it("refuses anything but digits before a request is made of it", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);

    const response = await message("42/../../merge-pr", { text: "hi" });

    expect(response.status).toBe(400);
    expect(received).toEqual([]);
  });

  it("refuses an empty or overlong message without calling ringo", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);

    expect((await message("42", { text: "" })).status).toBe(400);
    expect((await message("42", {})).status).toBe(400);
    const long = await message("42", { text: "é".repeat(2049) });
    expect(long).toEqual({ status: 400, body: "message is longer than 4096 bytes" });
    expect(received).toEqual([]);
  });

  it("says ringo is not configured rather than guessing where it is", async () => {
    expect((await message("42", { text: "hi" })).status).toBe(503);
  });

  it("answers 502 when ringo cannot be reached", async () => {
    setEnv("RINGO_BASE", await closedRingoBase());

    const response = await message("42", { text: "hi" });

    expect(response.status).toBe(502);
    expect(response.body).toContain("ringo is unreachable: connection refused");
  });

  it("answers 504 when ringo takes the request and does not answer", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);

    const response = await message("99", { text: "hi" });

    expect(response.status).toBe(504);
    expect(response.body).toContain("ringo did not answer");
    // A person is waiting at the box; the answer comes inside ten seconds.
    expect(MESSAGE_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
  }, 15_000);
});

async function keys(id: string, body: unknown) {
  const tc = await controllerTestCase(FleetController);
  await tc.post("keys", { params: { id }, body: JSON.stringify(body), as: "json" });
  return { status: tc.response.status, body: tc.response.body };
}

describe("FleetController#keys", () => {
  it("forwards allowlisted keys to ringo's keys endpoint and answers 204", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);

    const response = await keys("42", { keys: ["Down", "Enter"] });

    expect(response.status).toBe(204);
    expect(received.map((r) => [r.url, JSON.parse(r.body)])).toEqual([["/pane/42/keys", { keys: ["Down", "Enter"] }]]);
  });

  it("refuses a key outside the allowlist, or a bad pane id, without calling ringo", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);

    expect(await keys("42", { keys: ["C-c"] })).toEqual({
      status: 400,
      body: "key C-c is not one of Enter, Up, Down, Left, Right, Escape, Tab",
    });
    expect((await keys("42", { keys: [] })).status).toBe(400);
    expect((await keys("42", {})).status).toBe(400);
    expect((await keys("42/../send", { keys: ["Enter"] })).status).toBe(400);
    expect(received).toEqual([]);
  });

  it("drops a null key as Rails' deep_munge does, and presses the rest", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);

    const response = await keys("42", { keys: ["Enter", null] });

    expect(response.status).toBe(204);
    expect(received.map((r) => JSON.parse(r.body))).toEqual([{ keys: ["Enter"] }]);
  });

  it("says ringo is not configured rather than guessing where it is", async () => {
    expect((await keys("42", { keys: ["Enter"] })).status).toBe(503);
  });
});

async function screen(id: string, have?: string) {
  const tc = await controllerTestCase(FleetController);
  await tc.get("screen", { params: { id, ...(have === undefined ? {} : { have }) } });
  return tc.response;
}

describe("FleetController#screen", () => {
  it("relays ringo's screen for a pane, as JSON that is never cached", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);

    const response = await screen("42");

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual(SCREEN);
    expect(response.getHeader("Content-Type")).toContain("application/json");
    expect(response.getHeader("Cache-Control")).toContain("no-store");
    expect(received.map((r) => r.url)).toEqual(["/pane/42/screen"]);
  });

  it("passes the page's hash on, encoded, and relays ringo's unchanged answer", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);

    const response = await screen("42", SCREEN.hash);

    expect(JSON.parse(response.body)).toEqual({ exists: true, status: "working", unchanged: true });
    expect(received.map((r) => r.url)).toEqual(["/pane/42/screen?have=abc%2B%2F%3D1"]);
  });

  it("relays a gone pane as ringo says it: 200, and exists false", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);

    const response = await screen("7");

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ exists: false });
  });

  it("hears a gone pane under a 404 too, so the page stops instead of retrying forever", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);

    const response = await screen("8");

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ exists: false });
  });

  it("does not mistake a ringo without the endpoint for a pane that has exited", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);

    const response = await screen("9");

    expect(response.status).toBe(404);
    expect(response.body).toContain("404 page not found");
  });

  it("refuses an overlong hash before a request is made of it", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);

    expect((await screen("42", "a".repeat(128))).status).toBe(200);
    received = [];
    expect((await screen("42", "a".repeat(129))).status).toBe(400);
    expect(received).toEqual([]);
  });

  it("refuses anything but digits before a request is made of it", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);

    for (const id of ["%42", "4x", "..", "42?have=1", "-1", "", "12345678901", "٤٢"]) {
      expect((await screen(id)).status, id).toBe(400);
    }
    expect(received).toEqual([]);
  });

  it("says ringo is not configured rather than guessing where it is", async () => {
    expect((await screen("42")).status).toBe(503);
  });

  it("answers 502 when ringo cannot be reached", async () => {
    setEnv("RINGO_BASE", await closedRingoBase());

    const response = await screen("42");

    expect(response.status).toBe(502);
    expect(response.body).toContain("ringo is unreachable: connection refused");
  });

  it("answers 504 when ringo takes the request and does not answer", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);
    const started = Date.now();

    const response = await screen("99");

    expect(response.status).toBe(504);
    expect(response.body).toContain("ringo did not answer");
    // Polled every two seconds, so the wait has to end inside one interval.
    expect(SCREEN_TIMEOUT_MS).toBeLessThan(2000);
    expect(Date.now() - started).toBeLessThan(2000 + 1000);
  });
});

async function reviewers() {
  const tc = await controllerTestCase(FleetController);
  await tc.get("reviewers");
  return tc.response;
}

async function read(name: string, params: Record<string, string> = {}) {
  const tc = await controllerTestCase(FleetController);
  await tc.get("read", { params: { name, ...params } });
  return tc.response;
}

describe("FleetController#read", () => {
  it("reads the spawn loop's state from the endpoint its settings post to", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);
    const response = await read("spawn-loop");
    expect(JSON.parse(response.body)).toEqual({ asked: "/spawnloop/config" });
    expect(received.map((r) => r.url)).toEqual(["/spawnloop/config"]);
  });

  it("relays a listed read from the ringo path it names, never cached", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);
    const response = await read("usage");
    expect(JSON.parse(response.body)).toEqual({ asked: "/usage-status" });
    expect(response.getHeader("Cache-Control")).toContain("no-store");
  });

  it("forwards the agent a drain's status is asked for, and only as a bare word", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);
    const asked = async (agent: string) => JSON.parse((await read("drain-status", { agent })).body).asked;
    expect(await asked("codex")).toBe("/reviewer/drain-status?agent=codex");
    expect(await asked("codex&x=1")).toBe("/reviewer/drain-status");
    expect(JSON.parse((await read("usage", { agent: "codex" })).body).asked).toBe("/usage-status");
  });

  it("forwards an external review's repo and pr, and refuses a read without both", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);
    const ok = await read("external-review", { repo: "blazetrailsdev/trails", pr: "12" });
    expect(JSON.parse(ok.body).asked).toBe("/api/external-reviews?repo=blazetrailsdev%2Ftrails&pr=12");
    expect((await read("external-review", { repo: "blazetrailsdev/trails", pr: "12&x=1" })).status).toBe(400);
    expect((await read("external-review", { repo: "trails", pr: "12" })).status).toBe(400);
    expect(received.map((r) => r.url)).toEqual(["/api/external-reviews?repo=blazetrailsdev%2Ftrails&pr=12"]);
  });

  it("forwards a trust grant or held-review read's repo, and refuses one without it", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);
    expect(JSON.parse((await read("pr-trust", { repo: "blazetrailsdev/trails" })).body).asked).toBe("/api/pr-trust?repo=blazetrailsdev%2Ftrails");
    expect(JSON.parse((await read("external-on-trusted", { repo: "blazetrailsdev/trails" })).body).asked).toBe("/api/external-on-trusted?repo=blazetrailsdev%2Ftrails");
    expect((await read("pr-trust", { repo: "trails" })).status).toBe(400);
    expect(received).toHaveLength(2);
  });

  it("refuses a read the page has no use for, without calling ringo", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);
    expect((await read("spawnloop/config")).status).toBe(404);
    expect((await read("constructor")).status).toBe(404);
    expect(received).toEqual([]);
  });
});

describe("FleetController#reviewers", () => {
  it("relays ringo's reviewer list, as JSON that is never cached", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);

    const response = await reviewers();

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual(REVIEWERS);
    expect(response.getHeader("Content-Type")).toContain("application/json");
    expect(response.getHeader("Cache-Control")).toContain("no-store");
    expect(received.map((r) => r.url)).toEqual(["/reviewer/list"]);
  });

  it("passes ringo's own failure through rather than dressing it as an empty list", async () => {
    setEnv("RINGO_BASE", `${ringoBaseUrl}/reviewer-down`);

    const response = await reviewers();

    expect(response.status).toBe(500);
    expect(response.body).toContain("reviewer store is unavailable");
  });

  it("says ringo is not configured rather than guessing where it is", async () => {
    expect((await reviewers()).status).toBe(503);
  });

  it("answers 502 when ringo cannot be reached", async () => {
    setEnv("RINGO_BASE", await closedRingoBase());

    const response = await reviewers();

    expect(response.status).toBe(502);
    expect(response.body).toContain("ringo is unreachable: connection refused");
  });

  it("answers 504 when ringo takes the request and does not answer", async () => {
    setEnv("RINGO_BASE", `${ringoBaseUrl}/hung`);

    const response = await reviewers();

    expect(response.status).toBe(504);
    expect(response.body).toContain("ringo did not answer");
    // The page polls every thirty seconds; the wait ends well inside one poll,
    // so a hung ringo costs a reader one stale cycle and never a queue of
    // held requests.
    expect(REVIEWERS_TIMEOUT_MS).toBeLessThan(30_000);
    // The wait itself is the test, so it needs longer than vitest's default.
  }, 15_000);
});

describe("FleetController#socket", () => {
  it("refuses a handshake from another origin, as Action Cable does, before reaching ringo", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);
    const tc = await controllerTestCase(FleetController, { Origin: "https://evil.example" });

    await tc.get("socket");

    expect(tc.response.status).toBe(404);
    expect(received).toEqual([]);
  });

  it("refuses a handshake that names no origin at all", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);
    const tc = await controllerTestCase(FleetController);

    await tc.get("socket");

    expect(tc.response.status).toBe(404);
  });

  it("refuses a same-origin request that is not a WebSocket handshake", async () => {
    setEnv("RINGO_BASE", ringoBaseUrl);
    const tc = await controllerTestCase(FleetController, { Origin: "http://test.host" });

    await tc.get("socket");

    expect(tc.response.status).toBe(426);
  });

  it("says ringo is not configured before it takes a connection", async () => {
    const tc = await controllerTestCase(FleetController, { Origin: "http://test.host" });

    await tc.get("socket");

    expect(tc.response.status).toBe(503);
  });
});
