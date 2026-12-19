// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { PROMPT_PLACEHOLDER, carryTermState, claudeInputRows, fitPrompt, holdsTyped, listenPrompts, mountTerm, paintPrompt, placePrompt, positionPrompt, postJson, promptPlaceholder } from "../../app/assets/javascripts/term-input.js";
import { linkHover } from "../../app/assets/javascripts/term-links.js";
import { linkStories, paintScreen } from "../../app/assets/javascripts/pane-loop.js";

const SUGGESTING = '&gt;&nbsp;<span style="opacity:.65;">run the tests</span>';
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const owned = [];
const life = {
  listen: (el, type, fn, options) => {
    el.addEventListener(type, fn, options);
    owned.push(() => el.removeEventListener(type, fn, options));
  },
};
afterEach(() => { for (const off of owned.splice(0)) off(); });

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
  it("grows the box to show every line", () => {
    const box = document.createElement("textarea");
    box.value = "a\nb\nc";
    fitPrompt(box);
    expect(Number(box.rows)).toBe(3);
    box.value = "x\n".repeat(20);
    fitPrompt(box);
    expect(Number(box.rows)).toBe(21);
  });
});

describe("mountTerm", () => {
  it("moves the page's terminal into the prompt's markup, in its place", () => {
    document.body.innerHTML = '<main><pre id="s" class="terminal"></pre><p id="after"></p></main>';
    const pre = document.getElementById("s");
    const term = mountTerm(pre, { id: "m", pane: "%3", label: "Message" });
    expect(term.firstElementChild).toBe(pre);
    expect(term.querySelector("#m").dataset.termInput).toBe("%3");
    expect(term.querySelector(".term-bar")).not.toBeNull();
    expect(term.nextElementSibling.id).toBe("after");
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

describe("the Tab button", () => {
  it("takes Claude's suggestion into an empty box, and presses Tab otherwise", async () => {
    document.body.innerHTML = '<pre id="s"></pre>';
    mountTerm(document.getElementById("s"), { id: "t", pane: "%9", label: "Message" });
    const calls = [];
    listenPrompts(document, life, (pane) => ({ send: async () => ({ ok: true }), press: async (key) => (pane === "%9" && calls.push(key), { ok: true }) }));
    const box = document.getElementById("t");
    const tab = () => document.querySelector('button[data-term-key="Tab"][data-term-pane="%9"]').click();
    box.placeholder = "run the tests";
    tab();
    await settle();
    expect(box.value).toBe("run the tests");
    expect(calls).toEqual([]);
    tab();
    await settle();
    expect(box.value).toBe("run the tests");
    expect(calls).toEqual(["Tab"]);
    box.value = "";
    box.placeholder = PROMPT_PLACEHOLDER;
    tab();
    await settle();
    expect(box.value).toBe("");
    expect(calls).toEqual(["Tab", "Tab"]);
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

const RULE = "─".repeat(40);

describe("claudeInputRows", () => {
  it("finds Claude Code's input lines between its rules, leaving the status line under them", () => {
    const texts = ["● done", "", RULE, "❯ first line", "  second line", RULE, "  ⏵⏵ auto mode on (shift+tab to cycle)"];
    expect(claudeInputRows(texts)).toEqual([3, 5]);
  });
  it("reads a top rule carrying the session's name, with the /rc line under the status line", () => {
    const named = "─".repeat(40) + " profile-chat ─";
    const texts = ["✻ Brewed for 33s", "", named, "❯\u00a0how's the run going", RULE, "  ⏵⏵ auto mode on · PR #11561", "                                  /rc"];
    expect(claudeInputRows(texts)).toEqual([3, 4]);
  });
  it("is null for a screen without one, or one whose box is not closed", () => {
    expect(claudeInputRows(["$ ls", "a b c"])).toBeNull();
    expect(claudeInputRows([RULE, "❯ typing"])).toBeNull();
    expect(claudeInputRows(["❯ no rule above", RULE])).toBeNull();
  });
});

describe("placePrompt", () => {
  it("folds Claude's input lines under the prompt, and lets them go when the box is gone", () => {
    document.body.innerHTML = '<pre id="s"></pre>';
    const term = mountTerm(document.getElementById("s"), { id: "m", pane: "%5", label: "Message" });
    const pre = document.getElementById("s");
    const draw = (texts) => {
      pre.innerHTML = texts.map((t) => '<span class="term-line">' + t + "\n</span>").join("");
      placePrompt(term);
    };
    draw(["● done", RULE, "❯&nbsp;", "  ", RULE, "  status"]);
    expect(term.classList.contains("term-inline")).toBe(true);
    const marked = [...pre.children].map((el) => el.className);
    expect(marked).toEqual(["term-line", "term-line", "term-line term-line-input term-line-input-first", "term-line term-line-input", "term-line", "term-line"]);
    draw(["$ ls"]);
    expect(term.classList.contains("term-inline")).toBe(false);
  });
});

describe("the key pad", () => {
  it("puts maximize over clear, Esc beside Home over Left, Tab between Up and Enter's narrow top, and Enter's wide foot after Right", () => {
    document.body.innerHTML = '<pre id="s"></pre>';
    mountTerm(document.getElementById("s"), { id: "m", pane: "%6", label: "Message" });
    const area = (sel) => document.querySelector(sel).getAttribute("style");
    expect(area("[data-term-max]")).toBe("grid-area:1 / 1");
    expect(area("[data-term-clear]")).toBe("grid-area:2 / 1");
    expect(area('[data-term-scroll="top"]')).toBe("grid-area:1 / 2");
    expect(area('[data-term-scroll="bottom"]')).toBe("grid-area:2 / 2");
    expect(area('[data-term-key="Escape"]')).toBe("grid-area:1 / 4 / 2 / 6");
    expect(area('[data-term-key="Left"]')).toBe("grid-area:2 / 4 / 3 / 6");
    expect(area('[data-term-key="Up"]')).toBe("grid-area:1 / 6 / 2 / 8");
    expect(area('[data-term-key="Down"]')).toBe("grid-area:2 / 6 / 3 / 8");
    expect(area('[data-term-key="Tab"]')).toBe("grid-area:1 / 8 / 2 / 11");
    expect(area('[data-term-key="Right"]')).toBe("grid-area:2 / 8 / 3 / 10");
    expect(area('[data-term-key="Enter"]')).toBe("grid-area:1 / 10 / 3 / 13");
    expect(document.querySelector("[data-term-max]").parentElement.classList.contains("term-pad")).toBe(true);
    expect(document.querySelector('[data-term-scroll="top"]').textContent).toBe("⤒ Home");
    expect(document.querySelector('[data-term-scroll="bottom"]').textContent).toBe("⤓ End");
  });

  it("clears the box's draft, and sends nothing to the pane", () => {
    document.body.innerHTML = '<pre id="s"></pre>';
    mountTerm(document.getElementById("s"), { id: "m", pane: "%6", label: "Message" });
    const calls = [];
    listenPrompts(document, life, () => ({ send: async () => (calls.push("send"), { ok: true }), press: async () => (calls.push("press"), { ok: true }) }));
    const box = document.getElementById("m");
    box.value = "half a thought";
    document.getElementById("m-status").textContent = "old error";
    let inputs = 0;
    box.addEventListener("input", () => inputs++);
    document.querySelector("button[data-term-clear]").click();
    expect(box.value).toBe("");
    expect(inputs).toBe(1);
    expect(document.activeElement).toBe(box);
    expect(document.getElementById("m-status").textContent).toBe("");
    expect(calls).toEqual([]);
  });

  it("leaves a disabled box alone: its text is a message being sent or held", () => {
    document.body.innerHTML = '<pre id="s"></pre>';
    mountTerm(document.getElementById("s"), { id: "m", pane: "%6", label: "Message" });
    listenPrompts(document, life, () => null);
    const box = document.getElementById("m");
    box.value = "held message";
    box.disabled = true;
    document.getElementById("m-status").textContent = "sending…";
    document.querySelector("button[data-term-clear]").click();
    expect(box.value).toBe("held message");
    expect(document.getElementById("m-status").textContent).toBe("sending…");
  });
});

describe("the maximize toggle", () => {
  it("fills the window with the terminal and gives it back", () => {
    document.body.innerHTML = '<pre id="s"></pre>';
    const term = mountTerm(document.getElementById("s"), { id: "m", pane: "%7", label: "Message" });
    listenPrompts(document, life, () => null);
    const button = document.querySelector("button[data-term-max]");
    button.click();
    expect(term.classList.contains("term-max")).toBe(true);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    // The scroll lock is the stylesheet's `html:has(.term.term-max)` (terminal-css.test.ts), never a class
    // on <html> that a dropped terminal or a Turbo body swap could leave behind.
    expect(document.documentElement.className).toBe("");
    button.click();
    expect(term.classList.contains("term-max")).toBe(false);
  });
});

const geometry = (el, props) => { for (const [k, v] of Object.entries(props)) Object.defineProperty(el, k, { value: v, configurable: true }); };
const mounted = (pane) => {
  document.body.innerHTML = '<pre id="s"></pre>';
  const term = mountTerm(document.getElementById("s"), { id: "m", pane, label: "Message" });
  const pre = document.getElementById("s");
  geometry(pre, { offsetTop: 0, clientTop: 1, clientHeight: 400 });
  geometry(term.querySelector(".term-prompt"), { offsetHeight: 20 });
  return { term, pre, prompt: term.querySelector(".term-prompt") };
};
const lines = (pre, html) => { pre.innerHTML = html.map((t) => '<span class="term-line">' + t + "\n</span>").join(""); };

describe("holdsTyped", () => {
  const line = (html) => { const el = document.createElement("span"); el.innerHTML = html; return el; };
  it("is false for an empty box and for Claude's dim suggestion, true for anything typed", () => {
    expect(holdsTyped([line("❯&nbsp;")])).toBe(false);
    expect(holdsTyped([line('&gt;&nbsp;<span style="opacity:.65;">check the CI run</span>')])).toBe(false);
    expect(holdsTyped([line("❯ half a paste")])).toBe(true);
    expect(holdsTyped([line("❯ "), line("  second line typed")])).toBe(true);
  });
});

describe("placePrompt and positionPrompt", () => {
  it("sit the prompt on Claude's line, clamped into the screen, and follow a scroll", () => {
    const { term, pre, prompt } = mounted("%8");
    lines(pre, ["● done", RULE, '❯ <span style="opacity:.65;">try this</span>', RULE, "  status"]);
    placePrompt(term);
    const first = pre.querySelector(".term-line-input-first");
    geometry(first, { offsetTop: 120 });
    positionPrompt(term);
    expect(prompt.style.top).toBe("120px");
    pre.scrollTop = 50;
    geometry(pre, { scrollTop: 50 });
    positionPrompt(term);
    expect(prompt.style.top).toBe("70px");
    geometry(pre, { scrollTop: 500 });
    positionPrompt(term);
    expect(prompt.style.top).toBe("1px");
  });

  it("docks the prompt ten pixels over the bottom edge, and never hides text typed into Claude's box", () => {
    const { term, pre, prompt } = mounted("%9");
    lines(pre, ["● done", RULE, "❯ typed by someone else", RULE, "  status"]);
    placePrompt(term);
    expect(term.classList.contains("term-inline")).toBe(false);
    expect(pre.querySelector(".term-line-input")).toBeNull();
    // floor 1, ceiling 1 + 400 - 20 = 381
    expect(prompt.style.top).toBe("371px");
  });
});

describe("paintScreen", () => {
  it("places the prompt of the terminal it paints", () => {
    const { term, pre } = mounted("%10");
    paintScreen(pre, ["● done", RULE, "❯&nbsp;", RULE, "  status"].join("\n"), () => true);
    expect(term.classList.contains("term-inline")).toBe(true);
    expect(pre.querySelector(".term-line-input-first").textContent).toContain("❯");
  });
});

describe("the scroll and resize listeners", () => {
  it("move the prompt on a scroll of its screen, and refit its box on a resize", () => {
    const { term, pre, prompt } = mounted("%12");
    const frames = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((fn) => frames.push(fn));
    listenPrompts(document, life, () => null);
    lines(pre, [RULE, "❯ ", RULE]);
    placePrompt(term);
    geometry(pre.querySelector(".term-line-input-first"), { offsetTop: 90 });
    // A real scroll does not bubble: the listener catches it on the way down.
    pre.dispatchEvent(new Event("scroll"));
    pre.dispatchEvent(new Event("scroll"));
    // Two scrolls in one frame move the prompt once, on the frame.
    expect(frames.length).toBe(1);
    expect(prompt.style.top).not.toBe("90px");
    frames[0]();
    expect(prompt.style.top).toBe("90px");
    const box = document.getElementById("m");
    box.value = "a\nb";
    window.dispatchEvent(new Event("resize"));
    expect(Number(box.rows)).toBe(2);
    vi.restoreAllMocks();
  });

  it("move the prompt on every scroll where a frame runs at once", () => {
    const { term, pre, prompt } = mounted("%13");
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((fn) => (fn(), 0));
    listenPrompts(document, life, () => null);
    lines(pre, [RULE, "❯ ", RULE]);
    placePrompt(term);
    const first = pre.querySelector(".term-line-input-first");
    geometry(first, { offsetTop: 90 });
    pre.dispatchEvent(new Event("scroll"));
    expect(prompt.style.top).toBe("90px");
    geometry(first, { offsetTop: 60 });
    pre.dispatchEvent(new Event("scroll"));
    expect(prompt.style.top).toBe("60px");
    vi.restoreAllMocks();
  });
});

describe("carryTermState", () => {
  const build = (pane, cls) => {
    const host = document.createElement("div");
    host.innerHTML = '<div class="' + cls + '" data-term="' + pane + '" style="--term-input-h: 49px"></div>';
    return host.firstElementChild;
  };
  it("keeps a terminal's own state across a morph of the same pane", () => {
    const next = build("%1", "term");
    expect(carryTermState(build("%1", "term term-inline term-max"), next)).toBe(true);
    expect(next.className).toBe("term term-inline term-max");
  });
  it("never hands one pane's state to another's terminal", () => {
    const next = build("%2", "term");
    expect(carryTermState(build("%1", "term term-max"), next)).toBe(false);
    expect(next.className).toBe("term");
  });
});
