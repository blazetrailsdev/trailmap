// @vitest-environment happy-dom
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * A live session (`rfc-session.js`) writes its screen to storage only when its
 * pane goes away, not on each poll; resuming keeps the paused screen.
 */
const stored = new Map<string, string>();
const setItem = vi.fn((k: string, v: string) => void stored.set(k, v));
let state: { state: string; pane: string | null; sessionId: string } = { state: "live", pane: "%7", sessionId: "s-1" };
let screen = "❯ first";
const byId = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const settle = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  vi.stubGlobal("localStorage", { getItem: (k: string) => stored.get(k) ?? null, setItem, removeItem: (k: string) => stored.delete(k) });
  document.body.innerHTML =
    '<div id="rfcLive" data-slug="0001-x" data-spawns-path="/rfc/0001-x/spawns" data-stories-path="/fleet/stories" data-state-path="/rfc/0001-x/session/state" data-messages-path="/rfc/0001-x/session/messages">' +
    '<div class="session-head"><span class="Label" id="rfcSessionState"></span><a id="rfcSessionPane" hidden></a><span id="rfcSessionResult"></span></div>' +
    '<pre id="rfcSessionScreen" class="terminal" tabindex="0">No discussion yet.</pre><div id="rfcSpawns"></div></div>';
  vi.stubGlobal("WebSocket", class { close() {} });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url);
      if (init?.method === "POST") return new Response(JSON.stringify(state), { status: 200 });
      if (path.endsWith("/session/state")) return new Response(JSON.stringify(state), { status: 200 });
      if (path.includes("/screen")) return new Response(JSON.stringify({ html: screen, hash: screen }), { status: 200 });
      return new Response("[]", { status: 200 });
    }),
  );
  await import("../../app/assets/javascripts/rfc-session.js");
  await settle(50);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("a live RFC session's screen", () => {
  it("is not written to storage while it streams", async () => {
    expect(byId("rfcSessionScreen").textContent).toContain("first");
    screen = "❯ second";
    await settle(2600);
    expect(byId("rfcSessionScreen").textContent).toContain("second");
    expect(setItem).not.toHaveBeenCalled();
  });

  it("is written once, under the session's id, when the session parks; resuming keeps it", async () => {
    state = { state: "parked", pane: null, sessionId: "s-1" };
    const box = byId("rfcSessionMessage") as HTMLTextAreaElement;
    box.value = "and then?";
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle(50);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(stored.get("rfc-session-screens") as string)["0001-x"]).toMatchObject({ sessionId: "s-1", html: "❯ second" });
    expect(byId("rfcSessionScreen").classList.contains("term-paused")).toBe(true);
    expect(byId("rfcSessionScreen").textContent).toContain("second");

    state = { state: "resuming", pane: null, sessionId: "s-1" };
    box.value = "still there?";
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle(50);
    expect(byId("rfcSessionState").textContent).toContain("resuming");
    expect(byId("rfcSessionScreen").classList.contains("term-paused")).toBe(true);
    expect(byId("rfcSessionScreen").textContent).toContain("second");
  });
});
