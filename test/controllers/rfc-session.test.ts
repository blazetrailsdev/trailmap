/**
 * The RFC page's Session tab: `RfcSession` and `RfcSessionsController` against
 * a stand-in ringo that serves `/rfc-session/*` and `/api/rfc-spawns`
 * (scripts/lib/rfc-session-stub.ts), as the dashboard's stub serves its reads.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getHttpAsync, setEnv, type HttpServer } from "@blazetrails/ruby-compat";
import { RFC_SESSION_START_TIMEOUT_MS, RfcSession, RingoRefusal, askRingo, sessionTurns } from "../../app/models/rfc-session.ts";
import { RfcPagesController } from "../../app/controllers/rfc-pages-controller.ts";
import { RfcSessionsController } from "../../app/controllers/rfc-sessions-controller.ts";
import { rfcSessionStub } from "../../scripts/lib/rfc-session-stub.ts";
import { Trails } from "@blazetrails/trailties";
import { controllerTestCase } from "../support/controller-test-case.ts";

const RFC = "0136-trailmap";
let server: HttpServer;
let ringo = rfcSessionStub();

beforeAll(async () => {
  const http = await getHttpAsync();
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += new TextDecoder().decode(chunk)));
    req.on("end", () => {
      const answer = ringo.answer(req.method ?? "GET", new URL(req.url ?? "/", "http://ringo"), body);
      if (answer?.status === 0) return; // a ringo that never answers
      res.writeHead(answer?.status ?? 404, { "content-type": "application/json" });
      res.end(answer?.body ?? "404 page not found");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  setEnv("RINGO_BASE", `http://127.0.0.1:${address && typeof address === "object" ? address.port : 0}`);
});

afterAll(async () => {
  setEnv("RINGO_BASE", undefined);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  ringo = rfcSessionStub();
});

async function call(action: string, method: "get" | "post", params: Record<string, unknown> = {}) {
  const tc = await controllerTestCase(RfcSessionsController);
  await tc[method](action, { params: { id: RFC, ...params }, as: "json" });
  const { status, body } = tc.response;
  return { status, body, json: () => JSON.parse(body) };
}

describe("RfcSession", () => {
  it("saves the session id before it asks ringo to start", async () => {
    setEnv("RINGO_BASE", undefined);
    try {
      await expect(RfcSession.start(RFC)).rejects.toThrow(RingoRefusal);
    } finally {
      setEnv("RINGO_BASE", `http://127.0.0.1:${(server.address() as { port: number }).port}`);
    }
    const saved = await RfcSession.findBy({ rfc_id: RFC });
    expect(saved!.session_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(saved!.state).toBe("starting");

    const [started, twin] = await Promise.all([RfcSession.start(RFC), RfcSession.start(RFC)]);
    expect([started.session_id, twin.session_id]).toEqual([saved!.session_id, saved!.session_id]);
    expect(started.pane).toBe("%61");
    expect(await RfcSession.count()).toBe(1);
  });

  it("keeps the text of a transcript's turns and drops tool calls, meta records and slash commands", () => {
    expect(
      sessionTurns([
        { type: "user", isMeta: true, message: { content: "caveat" } },
        { type: "user", message: { content: [{ type: "tool_result", content: "ok" }] } },
        { type: "assistant", message: { content: [{ type: "text", text: "a" }, { type: "tool_use" }, { type: "text", text: "b" }] } },
        { type: "user", message: { content: "<command-name>/exit</command-name>" } },
        { type: "user", message: { content: "<local-command-stdout>Catch you later!</local-command-stdout>" } },
        { type: "user", message: { content: "\u00a0\ufeff" } },
        { type: "summary" },
      ]),
    ).toEqual([{ role: "assistant", text: "a\n\nb" }]);
  });
});

describe("RfcSessionsController", () => {
  it("reports no session before a start", async () => {
    const { status, json } = await call("show", "get");

    expect(status).toBe(200);
    expect(json()).toEqual({ state: "none", pane: null, sessionId: null, lastDialogAt: null, lastScreen: null, turns: [] });
    expect(ringo.asked).toEqual([]);
  });

  it("starts the session on a post with no text, then sends one with it", async () => {
    expect((await call("create", "post")).json()).toMatchObject({ state: "starting", pane: "%61" });
    const sessionId = (await RfcSession.findBy({ rfc_id: RFC }))!.session_id;
    expect((await call("show", "get")).json()).toMatchObject({ state: "live", pane: "%61", sessionId });

    const sent = await call("create", "post", { text: "hello" });

    expect(sent.json()).toMatchObject({ state: "live", pane: "%61" });
    expect(ringo.asked.filter((line) => line.startsWith("POST"))).toEqual(["POST /rfc-session/start", "POST /rfc-session/send"]);
    expect((await call("show", "get")).json().turns.at(-1)).toEqual({ role: "assistant", text: "You said: hello" });
  });

  it("parks a start that was never seen live, and never starts its session id a second time", async () => {
    await call("create", "post");
    ringo.park();

    expect((await call("show", "get")).json()).toMatchObject({ state: "parked", pane: null });
    expect((await call("create", "post")).json()).toMatchObject({ state: "parked", pane: null });
    expect(ringo.asked.filter((line) => line.startsWith("POST"))).toEqual(["POST /rfc-session/start"]);
    expect((await call("create", "post", { text: "back?" })).json()).toMatchObject({ state: "live" });
  });

  it("reads ringo before it starts an existing starting row with no pane, and parks one Claude already wrote a transcript for", async () => {
    await call("create", "post");
    ringo.park();
    await RfcSession.where({ rfc_id: RFC }).updateAll({ pane: null });
    ringo.asked.length = 0;

    expect((await call("create", "post")).json()).toMatchObject({ state: "parked", pane: null });
    expect(ringo.asked.filter((line) => line.startsWith("POST"))).toEqual([]);
  });

  it("starts again, under a new session id, a start Claude never wrote a transcript for once it outlives the start timeout", async () => {
    const real = ringo.answer.bind(ringo);
    ringo.answer = (method, url, sent) =>
      url.pathname === "/rfc-session/transcript" ? { status: 404, body: "no transcript for that session\n" } : real(method, url, sent);
    await call("create", "post");
    // ringo's pane is live, but with no transcript the row is not: it stays starting.
    expect((await call("show", "get")).json()).toMatchObject({ state: "starting", pane: "%61" });
    const first = (await RfcSession.findBy({ rfc_id: RFC }))!;

    await RfcSession.where({ id: first.id }).updateAll({ updated_at: new Date(Date.now() - RFC_SESSION_START_TIMEOUT_MS - 1000) });
    expect((await call("show", "get")).json()).toMatchObject({ state: "starting", pane: null });
    // The next poll does not put it back on the stalled pane.
    expect((await call("show", "get")).json()).toMatchObject({ state: "starting", pane: null });
    const cleared = (await RfcSession.findBy({ rfc_id: RFC }))!;
    expect(cleared.session_id).not.toBe(first.session_id);
    expect(await call("create", "post", { text: "too soon" })).toMatchObject({ status: 409 });

    ringo.answer = real;
    ringo.asked.length = 0;
    expect((await call("create", "post")).json()).toMatchObject({ state: "starting", pane: "%62" });
    expect((await call("show", "get")).json()).toMatchObject({ state: "live", pane: "%62" });
    ringo.answer = (method, url, sent) => {
      const answer = real(method, url, sent);
      if (url.pathname === "/rfc-session/send") expect(JSON.parse(String(answer?.body))).toMatchObject({ resumed: false });
      return answer;
    };
    expect((await call("create", "post", { text: "still there?" })).json()).toMatchObject({ state: "live", pane: "%62" });
    expect(ringo.asked.filter((line) => line.startsWith("POST"))).toEqual(["POST /rfc-session/start", "POST /rfc-session/send"]);
  });

  it("shows a parked session as parked, with its transcript, stays parked when ringo cannot reopen it, and reopens it for one of two messages at once", async () => {
    await call("create", "post");
    await call("create", "post", { text: "first" });
    ringo.park();

    const parked = (await call("show", "get")).json();
    expect(parked).toMatchObject({ state: "parked", pane: null });
    expect(parked.lastScreen).toMatch(/^❯ /);
    // ringo's capture landing after the park: the screen is written, updated_at is left alone.
    const at = new Date("2026-12-01T09:00:00Z");
    await RfcSession.where({ rfc_id: RFC }).updateAll({ last_screen: null, updated_at: at });
    expect((await call("show", "get")).json().lastScreen).toBe(parked.lastScreen);
    expect((await RfcSession.findBy({ rfc_id: RFC }))!.updated_at.getTime()).toBe(at.getTime());
    expect(parked.turns).toHaveLength(3);
    const real = ringo.answer.bind(ringo);
    for (const [status, body, said] of [[503, "tmux is down", "tmux is down"], [200, "{}", "ringo answered without a pane"]] as const) {
      ringo.answer = (method, url, sent) => (url.pathname.endsWith("/send") ? { status, body } : real(method, url, sent));
      expect(await call("create", "post", { text: "lost" })).toMatchObject({ status: status === 200 ? 502 : status, body: said });
      expect((await call("show", "get")).json()).toMatchObject({ state: "parked", pane: null });
    }
    ringo.answer = real;
    const both = await Promise.all(["second", "third"].map((text) => call("create", "post", { text })));
    expect(both.map((answer) => answer.status).sort()).toEqual([200, 409]);
    expect((await call("show", "get")).json()).toMatchObject({ state: "live", pane: "%62" });
    expect((await call("show", "get")).json().turns).toHaveLength(5);

    const stale = (await RfcSession.findBy({ rfc_id: RFC }))!;
    ringo.park();
    await RfcSession.where({ id: stale.id }).updateAll({ state: "resuming", updated_at: new Date() });
    await stale.sync();
    expect((await RfcSession.findBy({ rfc_id: RFC }))!.state).toBe("resuming");
  });

  it("refuses a message before a start, an oversized one, an unknown RFC, and one sent while another reopens the session", async () => {
    expect(await call("create", "post", { text: "hello" })).toMatchObject({ status: 409, body: "start the session first" });
    await call("create", "post");
    expect((await call("create", "post", { text: "x".repeat(5000) })).status).toBe(400);
    expect((await call("show", "get", { id: "0999-nope" })).status).toBe(404);
    await (await RfcSession.findBy({ rfc_id: RFC }))!.update({ state: "resuming" });
    expect((await call("create", "post", { text: "again" })).status).toBe(409);
  });

  it("starts on a missing or empty text only: blank text is typed in and a non-string is refused", async () => {
    await call("create", "post");
    expect((await call("create", "post", { text: "" })).json()).toMatchObject({ pane: "%61" });
    expect((await call("create", "post", { text: "   " })).status).toBe(200);
    expect(ringo.asked.filter((asked) => asked.startsWith("POST"))).toEqual(["POST /rfc-session/start", "POST /rfc-session/send"]);
    expect(await call("create", "post", { text: false })).toMatchObject({ status: 400, body: "message is empty" });
  });

  it("takes any non-empty pane ringo answers with, a blank one included", async () => {
    const real = ringo.answer.bind(ringo);
    ringo.answer = (method, url, sent) =>
      url.pathname === "/rfc-session/start" ? { status: 200, body: JSON.stringify({ pane: "  " }) } : real(method, url, sent);
    expect((await call("create", "post")).json()).toMatchObject({ state: "starting", pane: "  " });
  });

  it("relays ringo's refusal in its own words, non-ASCII bytes included", async () => {
    const bytes = (text: string, ...more: number[]) => new Uint8Array([...new TextEncoder().encode(text), ...more]);
    for (const [body, said] of [[bytes("refused — busy\n"), "refused — busy"], [bytes("bad ", 0xff, 0x20, 0x62, 0x79, 0x74, 0x65), "bad \ufffd byte"]] as const) {
      ringo.answer = () => ({ status: 503, body });
      expect(await call("spawns", "get")).toMatchObject({ status: 503, body: said });
    }
  });

  it("refuses a start in a read-only preview", async () => {
    const x = Trails.application!.config.x.preview as { pr?: string };
    const original = x.pr;
    x.pr = "160";
    try {
      expect(await call("create", "post")).toMatchObject({ status: 403, body: "read-only preview: fleet controls are off" });
      expect(await RfcSession.count()).toBe(0);
    } finally {
      x.pr = original;
    }
  });

  it("answers a read that timed out with the time it was given, and a 2xx that is not JSON as a 502", async () => {
    ringo.answer = () => ({ status: 0, body: "" });
    await expect(askRingo("api/rfc-spawns?slug=x", undefined, 50)).rejects.toMatchObject({ message: "ringo did not answer in 0.05s", status: 504 });
    for (const body of ["<html>nginx</html>", ""]) {
      ringo.answer = () => ({ status: 200, body });
      expect(await call("spawns", "get")).toMatchObject({ status: 502, body: "ringo's answer is not JSON" });
    }
    ringo.answer = () => ({ status: 200, body: "\ufeff[]" });
    expect(await call("spawns", "get")).toMatchObject({ status: 200, body: "[]" });
  });

  it("lists the RFC's refine and sunset runs, a finished one with its report", async () => {
    ringo.spawns.push({ mode: "refine", pane: "%42", state: "running" }, { mode: "sunset", pane: "%40", state: "done" });

    expect((await call("spawns", "get")).json()).toEqual([
      { mode: "refine", pane: "%42", state: "running" },
      { mode: "sunset", pane: "%40", state: "done", report: `/rfc/${RFC}/refinements` },
    ]);
    ringo.spawns = { error: "not a list" } as never;
    expect(await call("spawns", "get")).toMatchObject({ status: 502, body: "ringo's list of runs is not a list" });
  });

  it("draws the Session tab's shell, and the runs' mount on the Refinements tab too", async () => {
    const tc = await controllerTestCase(RfcPagesController);
    await tc.get("discussion", { params: { id: RFC } });

    expect(tc.response.status).toBe(200);
    expect(tc.response.body).toContain(`class="tab active" href="/rfc/${RFC}/session" aria-current="page">Session</a>`);
    expect(tc.response.body).toContain(`data-state-path="/rfc/${RFC}/session/state" data-messages-path="/rfc/${RFC}/session/messages"`);
    expect(tc.response.body).toContain('<pre id="rfcSessionScreen" class="terminal term-idle"');
    expect(tc.response.body).not.toContain("Start discussion");

    await tc.get("refinements", { params: { id: RFC } });
    expect(tc.response.body).toContain(`data-spawns-path="/rfc/${RFC}/spawns"`);
    expect(tc.response.body).not.toContain("data-state-path");
  });
});
