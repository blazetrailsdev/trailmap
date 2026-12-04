// @vitest-environment happy-dom
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The RFC page's Session tab (`rfc-session.js`): a state read begun before
 * the first message starts the session answers with the state from before
 * it. Arriving after the start, it must not give the held message back.
 */
const posts: Array<{ url: string; body: unknown }> = [];
let state: { state: string; pane: string | null } = { state: "none", pane: null };
const byId = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const box = (): HTMLTextAreaElement => byId("rfcSessionMessage") as HTMLTextAreaElement;
const settle = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  document.body.innerHTML =
    '<div id="rfcLive" data-slug="0001-x" data-spawns-path="/rfc/0001-x/spawns" data-stories-path="/fleet/stories" data-state-path="/rfc/0001-x/session/state" data-messages-path="/rfc/0001-x/session/messages">' +
    '<div class="session-head"><span class="Label" id="rfcSessionState"></span><a id="rfcSessionPane" hidden></a><span id="rfcSessionResult"></span></div>' +
    '<pre id="rfcSessionScreen" class="terminal" tabindex="0">No discussion yet.</pre><div id="rfcSpawns"></div></div>';
  vi.stubGlobal("WebSocket", class { close() {} });
  let reads = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url);
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        posts.push({ url: path, body });
        if (!("text" in body)) state = { state: "starting", pane: "%61" };
        return new Response(JSON.stringify(state), { status: 200 });
      }
      if (path.endsWith("/session/state")) {
        // The page's first read is slow: it answers what it saw when asked.
        const seen = JSON.stringify(state);
        if (++reads === 1) await settle(300);
        return new Response(seen, { status: 200 });
      }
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

describe("a read from before the start", () => {
  it("is dropped, so the held message stays held and goes once the session is live", async () => {
    box().value = "hello";
    box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle(400);
    expect(posts).toEqual([{ url: "/rfc/0001-x/session/messages", body: {} }]);
    expect(byId("rfcSessionMessage-status").textContent).not.toContain("did not come up");
    expect(box().disabled).toBe(true);

    state = { state: "live", pane: "%61" };
    await settle(2600);
    expect(posts.at(-1)).toEqual({ url: "/rfc/0001-x/session/messages", body: { text: "hello" } });
  });
});
