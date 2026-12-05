// @vitest-environment happy-dom
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * A parked session (`rfc-session.js`) keeps its last screen under a "paused"
 * pill, and its Enter key still sends what is typed: that reopens it.
 */
const posts: Array<{ url: string; body: unknown }> = [];
const byId = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const box = (): HTMLTextAreaElement => byId("rfcSessionMessage") as HTMLTextAreaElement;
const enterKey = (): HTMLButtonElement => document.querySelector('button[data-term-key="Enter"]') as HTMLButtonElement;
const settle = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  const stored = new Map([["rfc-session-screens", JSON.stringify({ "0001-x": { sessionId: "s-1", html: "❯ the last thing Claude said", at: 1 } })]]);
  vi.stubGlobal("localStorage", { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v), removeItem: (k: string) => stored.delete(k) });
  document.body.innerHTML =
    '<div id="rfcLive" data-slug="0001-x" data-spawns-path="/rfc/0001-x/spawns" data-stories-path="/fleet/stories" data-state-path="/rfc/0001-x/session/state" data-messages-path="/rfc/0001-x/session/messages">' +
    '<div class="session-head"><span class="Label" id="rfcSessionState"></span><a id="rfcSessionPane" hidden></a><span id="rfcSessionResult"></span></div>' +
    '<pre id="rfcSessionScreen" class="terminal" tabindex="0">No discussion yet.</pre><div id="rfcSpawns"></div></div>';
  vi.stubGlobal("WebSocket", class { close() {} });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url);
      if (init?.method === "POST") {
        posts.push({ url: path, body: JSON.parse(String(init.body)) });
        return new Response(JSON.stringify({ state: "resuming", pane: null }), { status: 200 });
      }
      if (path.endsWith("/session/state")) return new Response(JSON.stringify({ state: "parked", pane: null, sessionId: "s-1" }), { status: 200 });
      if (path.endsWith("/spawns")) return new Response("[]", { status: 200 });
      return new Response(JSON.stringify({ exists: true, unchanged: true }), { status: 200 });
    }),
  );
  await import("../../app/assets/javascripts/rfc-session.js");
  await settle(20);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("a parked RFC session", () => {
  it("shows its last screen, paused, not the idle prose", () => {
    expect(byId("rfcSessionScreen").textContent).toContain("the last thing Claude said");
    expect(byId("rfcSessionScreen").classList.contains("term-paused")).toBe(true);
    expect(byId("rfcSessionScreen").classList.contains("term-idle")).toBe(false);
    expect(byId("rfcSessionState").textContent).toContain("paused");
  });

  it("sends the typed message from the Enter key, with no pane", async () => {
    expect(enterKey().disabled).toBe(false);
    expect((document.querySelector('button[data-term-key="Up"]') as HTMLButtonElement).disabled).toBe(true);
    box().value = "carry on";
    enterKey().click();
    await settle(20);
    expect(posts).toEqual([{ url: "/rfc/0001-x/session/messages", body: { text: "carry on" } }]);
  });
});
