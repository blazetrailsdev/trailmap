// @vitest-environment happy-dom
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The RFC page's Session tab (`rfc-session.js`): a start that never comes up
 * (ringo started a pane, Claude never wrote) is cleared by the server after
 * its start timeout: `starting` with no pane, under a new session id. The held
 * first message comes back, editable, and sending it starts the session again.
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
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url);
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        posts.push({ url: path, body });
        if (path.endsWith("/session/messages") && !("text" in body)) state = { state: "starting", pane: "%61" };
        return new Response(JSON.stringify(state), { status: 200 });
      }
      if (path.endsWith("/session/state")) return new Response(JSON.stringify(state), { status: 200 });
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

describe("a start that never comes up", () => {
  it("holds the message while starting, gives it back once the server clears the start, and sending it starts again", async () => {
    box().value = "hello";
    box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle(2600);
    expect(state).toEqual({ state: "starting", pane: "%61" });
    expect(box().disabled).toBe(true);

    // The server's start timeout: a start without a transcript goes back to unstarted.
    state = { state: "starting", pane: null };
    await settle(2600);
    expect(box().value).toBe("hello");
    expect(box().disabled).toBe(false);
    expect(byId("rfcSessionMessage-status").textContent).toContain("sending it starts the session again");
    expect(byId("rfcSessionScreen").textContent).toContain("did not come up");

    // One poll later the box is still open.
    await settle(2600);
    expect(box().disabled).toBe(false);

    box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle(50);
    expect(posts).toEqual([
      { url: "/rfc/0001-x/session/messages", body: {} },
      { url: "/rfc/0001-x/session/messages", body: {} },
    ]);
    expect(box().value).toBe("hello");
    expect(box().disabled).toBe(true);

    // This time Claude comes up, and the held message goes.
    state = { state: "live", pane: "%61" };
    await settle(2600);
    expect(posts.at(-1)).toEqual({ url: "/rfc/0001-x/session/messages", body: { text: "hello" } });
  });
});
