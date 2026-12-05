// @vitest-environment happy-dom
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * A session (`rfc-session.js`) that parks while the page watches it shows the
 * screen the page last saw until the server has ringo's copy, then that copy;
 * resuming keeps it. Nothing is written to the browser's storage.
 */
const setItem = vi.fn();
let state: { state: string; pane: string | null; sessionId: string; lastScreen?: string } = { state: "live", pane: "%7", sessionId: "s-1" };
let screen = "❯ first";
const byId = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
function send(text: string): void {
  const box = byId("rfcSessionMessage") as HTMLTextAreaElement;
  box.value = text;
  box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
}
const settle = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem, removeItem: setItem });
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

describe("a parking RFC session's screen", () => {
  it("keeps the screen the page last saw when the pane goes away", async () => {
    expect(byId("rfcSessionScreen").textContent).toContain("first");
    screen = "❯ second";
    await settle(2600);
    expect(byId("rfcSessionScreen").textContent).toContain("second");

    state = { state: "parked", pane: null, sessionId: "s-1" };
    send("and then?");
    await settle(50);
    expect(byId("rfcSessionScreen").classList.contains("term-paused")).toBe(true);
    expect(byId("rfcSessionScreen").textContent).toContain("second");
  });

  it("shows the server's copy once it has one, and keeps it while resuming", async () => {
    state = { state: "parked", pane: null, sessionId: "s-1", lastScreen: "❯ ringo's capture" };
    send("still there?");
    expect(byId("rfcSessionState").textContent).toContain("resuming");
    expect(byId("rfcSessionScreen").classList.contains("term-paused")).toBe(true);
    await settle(50);
    expect(byId("rfcSessionState").textContent).toContain("paused");
    expect(byId("rfcSessionScreen").textContent).toContain("ringo's capture");
    expect(setItem).not.toHaveBeenCalled();
  });

  it("never shows another session's screen", async () => {
    state = { state: "parked", pane: null, sessionId: "s-2" };
    send("new one?");
    await settle(50);
    expect(byId("rfcSessionScreen").classList.contains("term-paused")).toBe(false);
    expect(byId("rfcSessionScreen").textContent).toContain("This session is paused");
  });
});
