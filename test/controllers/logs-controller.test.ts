import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ApplicationController } from "../../app/controllers/application-controller.ts";
import { LogsController } from "../../app/controllers/logs-controller.ts";
import { MutationsController } from "../../app/controllers/mutations-controller.ts";
import { PushTestsController } from "../../app/controllers/push-tests-controller.ts";
import { RepoSettingsController } from "../../app/controllers/repo-settings-controller.ts";
import { PARAM_MAX_CHARS, UiAction } from "../../app/models/ui-action.ts";
import { setX } from "../support/config-x.ts";
import { controllerTestCase } from "../support/controller-test-case.ts";
import {
  connectHubTestDatabase,
  HUB_SETUP_TIMEOUT,
  hasHubTestDatabase,
  releaseHubTestDatabase,
  truncateHub,
} from "../support/hub-schema.ts";

describe("UiAction.keptParams", () => {
  it("drops routing noise and cuts a long string", () => {
    const kept = UiAction.keptParams({ controller: "x", action: "y", authenticity_token: "t", id: "42", text: "a".repeat(PARAM_MAX_CHARS + 5) });
    expect(Object.keys(kept)).toEqual(["id", "text"]);
    expect(UiAction.keptParams({ text: "hi", fleet: { text: "hi" }, meta: { other: 1 } })).toEqual({ text: "hi", meta: { other: 1 } });
    expect(String(kept.text)).toHaveLength(PARAM_MAX_CHARS + 1);
  });
});

describe("UiAction.keptParams, redaction and cutting", () => {
  it("hides a push subscription and an email address at any depth", () => {
    expect(UiAction.keptParams({ endpoint: "https://push/1", p256dh: "k", auth: "a", to: "me@example.com", author: "dean", sub: { auth: "x" } }))
      .toEqual({ endpoint: "[FILTERED]", p256dh: "[FILTERED]", auth: "[FILTERED]", to: "[FILTERED]", author: "dean", sub: { auth: "[FILTERED]" } });
  });

  it("cuts nested strings, and by code point, never through a surrogate pair", () => {
    const kept = UiAction.keptParams({ text: "😀".repeat(PARAM_MAX_CHARS + 1), meta: { note: "a".repeat(PARAM_MAX_CHARS + 1) } });
    expect(Array.from(String(kept.text))).toHaveLength(PARAM_MAX_CHARS + 1);
    expect(String(kept.text)).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(String((kept.meta as { note: string }).note)).toHaveLength(PARAM_MAX_CHARS + 1);
  });
});

describe.skipIf(hasHubTestDatabase())("UiAction.record without a hub", () => {
  it("records nothing and does not raise", async () => {
    await expect(UiAction.record({ actor: null, verb: "POST", path: "/x", controller: "x", action: "y", params: {}, status: 200 })).resolves.toBeUndefined();
  });
});

describe.skipIf(!hasHubTestDatabase())("the action log", () => {
  beforeAll(connectHubTestDatabase, HUB_SETUP_TIMEOUT);
  afterAll(releaseHubTestDatabase);
  beforeEach(truncateHub);

  it("records a page's POST, with its filtered params, status and who", async () => {
    setX("webPush", "publicKey", undefined);
    const tc = await controllerTestCase(PushTestsController, { "Remote-User": "dean" });
    await tc.post("deliver", { params: { endpoint: "https://push.example/1", auth: "kchDq80fpFl7OSEmUAM1vA", api_token: "s3cret" } });
    expect(tc.response.status).toBe(503);

    const rows = await UiAction.all().toArray();
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect([row.verb, row.path, row.controller, row.action, row.status, row.actor]).toEqual([
      "POST", "/push-test", "push_tests", "deliver", 503, "dean",
    ]);
    expect(row.params.endpoint).toBe("[FILTERED]");
    expect(row.params.auth).toBe("[FILTERED]");
    expect(row.params.api_token).toBe("[FILTERED]");
    expect(row.params).not.toHaveProperty("controller");
  });

  it("records an exception nothing rescued with the status it becomes, not 500", async () => {
    const tc = await controllerTestCase(RepoSettingsController);
    await expect(tc.patch("update", { params: { owner: "nobody", repo: "nothing" } })).rejects.toThrow(/No repository/);
    const [row] = await UiAction.all().toArray();
    expect([row.controller, row.action, row.status]).toEqual(["repo_settings", "update", 404]);
  });

  it("records a request whose CSRF token is refused, with the 422 it becomes", async () => {
    const was = ApplicationController.allowForgeryProtection;
    ApplicationController.allowForgeryProtection = true;
    try {
      const tc = await controllerTestCase(PushTestsController);
      await tc.post("deliver", { params: {} }).catch(() => undefined);
    } finally {
      ApplicationController.allowForgeryProtection = was;
    }
    const [row] = await UiAction.all().toArray();
    expect([row?.controller, row?.action, row?.status]).toEqual(["push_tests", "deliver", 422]);
  });

  it("does not record a GET", async () => {
    const tc = await controllerTestCase(PushTestsController);
    await tc.get("show");
    expect(await UiAction.count()).toBe(0);
  });

  it("does not record the loopback API, whose callers are the CLI and ringo", async () => {
    const tc = await controllerTestCase(MutationsController, { Host: "127.0.0.1" });
    await tc.post("claim", { params: { ids: [], assignee: "x" }, as: "json" });
    expect(await UiAction.count()).toBe(0);
  });

  it("newestFirst orders by created_at, then id, descending", async () => {
    for (const path of ["/a", "/b", "/c"]) await UiAction.record({ actor: null, verb: "POST", path, controller: "x", action: "y", params: {}, status: 200 });
    expect((await UiAction.newestFirst().toArray()).map((row) => row.path)).toEqual(["/c", "/b", "/a"]);
  });

  it("does not count a session start as a message", async () => {
    await UiAction.record({ actor: null, verb: "POST", path: "/rfc/r/session/messages", controller: "rfc_sessions", action: "create", params: { id: "r" }, status: 200 });
    await UiAction.record({ actor: null, verb: "POST", path: "/rfc/r/session/messages", controller: "rfc_sessions", action: "create", params: { id: "r", text: "hi" }, status: 200 });
    expect(await UiAction.ofKind("messages").count()).toBe(1);
  });

  it("has a tab per kind, counted, and lists only the selected kind", async () => {
    await UiAction.record({ actor: null, verb: "POST", path: "/story/s1/top", controller: "story_pages", action: "topQueue", params: { id: "s1" }, status: 303 });
    await UiAction.record({ actor: null, verb: "POST", path: "/fleet/pane/7/send", controller: "fleet", action: "message", params: { id: "7", text: "hi" }, status: 502 });
    const tc = await controllerTestCase(LogsController);
    await tc.get("index", { params: { kind: "failed" } });
    const body = String(tc.response.body);
    expect(body).toMatch(/href="\/log\?kind=failed"[^>]*aria-current="page">Failed <span class="Counter">1</);
    expect(body).toMatch(/href="\/log">All <span class="Counter">2</);
    expect(body).toContain("Sent a message to");
    expect(body).not.toContain("Moved to the top of the queue");
  });

  it("lists the actions newest first on /log", async () => {
    await UiAction.record({ actor: null, verb: "POST", path: "/rfc/0001/session/messages", controller: "rfc_sessions", action: "create", params: { text: "first message" }, status: 200 });
    await UiAction.record({ actor: "dean", verb: "POST", path: "/fleet/pane/7/send", controller: "fleet", action: "message", params: { id: "7", text: "second <b>message</b>" }, status: 200 });
    const tc = await controllerTestCase(LogsController);
    await tc.get("index");
    const body = String(tc.response.body);
    expect(tc.response.status).toBe(200);
    expect(body.indexOf("Sent a message to")).toBeGreaterThan(-1);
    expect(body.indexOf("Sent a message to")).toBeLessThan(body.indexOf("Messaged the session for"));
    expect(body).toContain('href="/panes/7"');
    expect(body).toContain("second &lt;b&gt;message&lt;/b&gt;");
  });
});

describe.skipIf(hasHubTestDatabase())("/log without a hub", () => {
  it("says nothing is logged", async () => {
    const tc = await controllerTestCase(LogsController);
    await tc.get("index");
    expect(tc.response.status).toBe(200);
    expect(String(tc.response.body)).toContain("No hub database is connected");
  });
});
