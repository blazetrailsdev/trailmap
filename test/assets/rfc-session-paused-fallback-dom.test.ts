// @vitest-environment happy-dom
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/** A parked session (`rfc-session.js`) with no last screen from the server shows the prose. */
const byId = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const settle = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  document.body.innerHTML =
    '<div id="rfcLive" data-slug="0001-x" data-spawns-path="/rfc/0001-x/spawns" data-stories-path="/fleet/stories" data-state-path="/rfc/0001-x/session/state" data-messages-path="/rfc/0001-x/session/messages">' +
    '<div class="session-head"><span class="Label" id="rfcSessionState"></span><a id="rfcSessionPane" hidden></a><span id="rfcSessionResult"></span></div>' +
    '<pre id="rfcSessionScreen" class="terminal" tabindex="0">No discussion yet.</pre><div id="rfcSpawns"></div></div>';
  vi.stubGlobal("WebSocket", class { close() {} });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const path = String(url);
      if (path.endsWith("/session/state")) return new Response(JSON.stringify({ state: "parked", pane: null, sessionId: "new" }), { status: 200 });
      return new Response("[]", { status: 200 });
    }),
  );
  await import("../../app/assets/javascripts/rfc-session.js");
  await settle(20);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("a parked RFC session with no screen of its own", () => {
  it("shows the prose, idle and not paused", () => {
    const screen = byId("rfcSessionScreen");
    expect(screen.textContent).toContain("This session is paused");
    expect(screen.classList.contains("term-idle")).toBe(true);
    expect(screen.classList.contains("term-paused")).toBe(false);
  });
});
