// @vitest-environment happy-dom
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PanesController } from "../../app/controllers/panes-controller.ts";
import { controllerTestCase } from "../support/controller-test-case.ts";

/**
 * The pane page's code (`pane.js`) against the page the controller renders:
 * the prompt docked over the screen, its key strip, and the focused screen,
 * each typing or pressing through the relay.
 */
const posts: Array<{ url: string; body: unknown }> = [];
const byId = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const settle = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  const tc = await controllerTestCase(PanesController);
  await tc.get("show", { params: { id: "42" } });
  const html = tc.response.body;
  if (!html.includes("paneScreen")) throw new Error(`pane page did not render: ${tc.response.status} ${html.slice(0, 300)}`);
  const page = new DOMParser().parseFromString(html, "text/html");
  for (const script of page.body.querySelectorAll("script[src]")) script.remove();
  document.body.replaceChildren(...page.body.childNodes);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push({ url: String(url), body: JSON.parse(String(init.body)) });
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify({ exists: true, status: "working", ...(String(url).includes("have=") ? { unchanged: true } : { html: "", hash: "h1", cwd: "/worktrees/fix-titles" }) }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
  await import("../../app/assets/javascripts/pane.js");
});

afterAll(() => {
  vi.unstubAllGlobals();
});

const box = (): HTMLTextAreaElement => byId("paneMessage") as HTMLTextAreaElement;
const key = (target: EventTarget, init: KeyboardEventInit): void => {
  target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
};

describe("the pane page's title", () => {
  it("names the pane's worktree once a poll has said it", async () => {
    await vi.waitFor(() => expect(document.title).toBe("fix-titles · Pane %42 · live terminal · trailmap"));
  });
});

describe("the pane page's keys", () => {
  it("presses a strip button's key in the pane", async () => {
    posts.length = 0;
    (document.querySelector('button[data-term-key="Down"]') as HTMLButtonElement).click();
    await settle();

    expect(posts).toEqual([{ url: "/fleet/pane/42/keys", body: { keys: ["Down"] } }]);
    expect(byId("paneMessage-status").textContent).toBe("");
  });

  it("forwards an arrow key from the focused screen, and leaves Tab alone", async () => {
    posts.length = 0;
    const screen = byId("paneScreen");
    key(screen, { key: "ArrowUp" });
    key(screen, { key: "Tab" });
    await settle();

    expect(posts).toEqual([{ url: "/fleet/pane/42/keys", body: { keys: ["Up"] } }]);
  });

  it("ignores a held key's auto-repeat and a press while one is in flight", async () => {
    posts.length = 0;
    const screen = byId("paneScreen");
    key(screen, { key: "ArrowDown", repeat: true });
    key(screen, { key: "ArrowLeft" });
    key(screen, { key: "ArrowRight" });
    await settle();

    expect(posts).toEqual([{ url: "/fleet/pane/42/keys", body: { keys: ["Left"] } }]);
  });
});

describe("the pane page's prompt", () => {
  it("sits over the screen, inside one .term", () => {
    expect(byId("paneScreen").parentElement).toBe(box().closest(".term"));
  });

  it("sends the typed text on Enter and clears the box", async () => {
    posts.length = 0;
    box().value = "run the tests";
    key(box(), { key: "Enter" });
    await settle();

    expect(posts).toEqual([{ url: "/fleet/pane/42/send", body: { text: "run the tests" } }]);
    expect(box().value).toBe("");
  });

  it("presses Enter, Esc and the arrows in the pane while the box is empty", async () => {
    posts.length = 0;
    for (const k of ["Enter", "Escape", "ArrowUp"]) {
      key(box(), { key: k });
      await settle();
    }

    expect(posts.map((p) => p.body)).toEqual([{ keys: ["Enter"] }, { keys: ["Escape"] }, { keys: ["Up"] }]);
  });

  it("starts a new line on Option+Enter, sending nothing", async () => {
    posts.length = 0;
    box().value = "one";
    box().setSelectionRange(3, 3);
    key(box(), { key: "Enter", altKey: true });
    await settle();

    expect(box().value).toBe("one\n");
    expect(posts).toEqual([]);
    box().value = "";
  });

  it("takes the placeholder's suggestion on Tab, without sending it", async () => {
    posts.length = 0;
    box().placeholder = "commit and push";
    key(box(), { key: "Tab" });
    await settle();

    expect(box().value).toBe("commit and push");
    expect(posts).toEqual([]);
    box().value = "";
  });
});
