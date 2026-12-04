// @vitest-environment happy-dom
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The RFC page's Session tab (`rfc-session.js`): no Start button, no turns box.
 * The first message starts the session and waits in the box until the
 * session is live, then goes by itself.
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

describe("the RFC session's prompt", () => {
  it("draws the prompt over the session's pane, with no Start button", () => {
    expect(byId("rfcSessionScreen").parentElement).toBe(box().closest(".term"));
    expect(document.body.textContent).not.toContain("Start discussion");
    expect(box().disabled).toBe(false);
  });

  it("does nothing on a bare Enter or arrow while there is no pane", async () => {
    box().value = "";
    box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    box().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
    await settle(20);
    expect(posts).toEqual([]);
  });

  it("starts the session on the first message, holding the message until the session is live", async () => {
    box().value = "what is left here?  ";
    box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle(20);

    expect(posts).toEqual([{ url: "/rfc/0001-x/session/messages", body: {} }]);
    expect(box().value).toBe("what is left here?  ");
    expect(box().disabled).toBe(true);
    expect(byId("rfcSessionMessage-status").textContent).toContain("goes once it is ready");

    state = { state: "live", pane: "%61" };
    await settle(2600);

    expect(posts.at(-1)).toEqual({ url: "/rfc/0001-x/session/messages", body: { text: "what is left here?" } });
    expect(box().value).toBe("");
  });
});
