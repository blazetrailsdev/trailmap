// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { fitPrompt, listenPrompts, mountTerm, paintPrompt, postJson, promptPlaceholder } from "../../app/assets/javascripts/term-input.js";
import { linkHover } from "../../app/assets/javascripts/term-links.js";
import { linkStories, paintScreen } from "../../app/assets/javascripts/pane-loop.js";

const SUGGESTING = '&gt;&nbsp;<span style="opacity:.65;">run the tests</span>';
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const life = { listen: (el, type, fn) => el.addEventListener(type, fn) };

describe("promptPlaceholder and paintPrompt", () => {
  it("shows the screen's suggestion, or the plain prompt, and leaves the box alone without a screen", () => {
    expect(promptPlaceholder(SUGGESTING)).toBe("run the tests");
    expect(promptPlaceholder("&gt; typed")).toBe("Message the agent");
    const box = document.createElement("textarea");
    paintPrompt(box, SUGGESTING);
    expect(box.placeholder).toBe("run the tests");
    paintPrompt(box, null);
    expect(box.placeholder).toBe("run the tests");
  });
});

describe("fitPrompt", () => {
  it("grows the box with its lines, up to six", () => {
    const box = document.createElement("textarea");
    box.value = "a\nb\nc";
    fitPrompt(box);
    expect(Number(box.rows)).toBe(3);
    box.value = "x\n".repeat(20);
    fitPrompt(box);
    expect(Number(box.rows)).toBe(6);
  });
});

describe("mountTerm", () => {
  it("moves the page's terminal into the prompt's markup, in its place", () => {
    document.body.innerHTML = '<main><pre id="s" class="terminal"></pre><p id="after"></p></main>';
    const pre = document.getElementById("s");
    const term = mountTerm(pre, { id: "m", pane: "%3", label: "Message" });
    expect(term.firstElementChild).toBe(pre);
    expect(term.querySelector("#m").dataset.termInput).toBe("%3");
    expect(document.querySelector(".term-bar").nextElementSibling.id).toBe("after");
  });
});

describe("postJson", () => {
  it("answers ok on a 2xx, the server's text otherwise, and the error when nothing answered", async () => {
    expect(await postJson(async () => new Response(null, { status: 204 }), "/x", {})).toEqual({ ok: true });
    expect(await postJson(async () => new Response("pane gone", { status: 410 }), "/x", {})).toEqual({ ok: false, error: "pane gone" });
    expect(await postJson(async () => { throw new Error("offline"); }, "/x", {})).toEqual({ ok: false, error: "offline" });
  });
});

describe("listenPrompts", () => {
  it("sends, presses and holds through the page's handlers, and presses for the screen", async () => {
    document.body.innerHTML = '<pre id="s"></pre>';
    mountTerm(document.getElementById("s"), { id: "m", pane: "%3", label: "Message" });
    const calls = [];
    let reply = { ok: true };
    const prompts = listenPrompts(document, life, (pane) => ({
      send: async (text) => (calls.push(["send", pane, text]), reply),
      press: async (key) => (calls.push(["press", pane, key]), { ok: true }),
    }));
    const box = document.getElementById("m");
    box.value = " hi ";
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle();
    expect(box.value).toBe("");
    document.querySelector('button[data-term-key="Up"]').click();
    await settle();
    await prompts.press("%3", "Escape");
    reply = { ok: true, held: "goes later" };
    box.value = "later";
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle();
    expect(calls).toEqual([["send", "%3", "hi"], ["press", "%3", "Up"], ["press", "%3", "Escape"], ["send", "%3", "later"]]);
    expect(box.value).toBe("later");
    expect(document.getElementById("m-status").textContent).toBe("goes later");
  });
});

describe("the scroll buttons", () => {
  it("scroll the pane's screen to its top and bottom, sending nothing", () => {
    document.body.innerHTML = '<pre id="s"></pre>';
    mountTerm(document.getElementById("s"), { id: "m", pane: "%4", label: "Message" });
    const calls = [];
    listenPrompts(document, life, () => ({ send: async () => (calls.push("send"), { ok: true }), press: async () => (calls.push("press"), { ok: true }) }));
    const pre = document.getElementById("s");
    Object.defineProperty(pre, "scrollHeight", { value: 900 });
    pre.scrollTop = 300;
    document.querySelector('button[data-term-scroll="top"]').click();
    expect(pre.scrollTop).toBe(0);
    document.querySelector('button[data-term-scroll="bottom"]').click();
    expect(pre.scrollTop).toBeGreaterThan(0);
    expect(calls).toEqual([]);
  });
});

describe("linkHover", () => {
  it("lights every piece of a wrapped link while one is hovered", () => {
    const pre = document.createElement("pre");
    pre.innerHTML = '<a class="term-link" href="https://e.com/ab">https://e.com/a</a>\n<a class="term-link" href="https://e.com/ab">b</a>';
    linkHover(pre);
    const [first, second] = pre.querySelectorAll("a");
    first.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(second.classList.contains("hover")).toBe(true);
    first.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    expect(second.classList.contains("hover")).toBe(false);
  });
});

describe("linkStories", () => {
  it("links the book's stories, and relinks a drawn screen once it learns one", () => {
    const known = new Set();
    const relink = linkStories({ has: (id) => known.has(id), ask: () => {} }, () => false);
    const pre = document.createElement("pre");
    document.body.append(pre);
    paintScreen(pre, "see a-story-id\n", () => false);
    expect(pre.querySelector("a")).toBeNull();
    known.add("a-story-id");
    relink();
    expect(pre.querySelector("a").getAttribute("href")).toBe("/story/a-story-id");
    linkStories(undefined, () => false);
  });
});
