// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { morph } from "../../app/assets/javascripts/morph.js";
import { atBottom } from "../../app/assets/javascripts/pane-format.js";
import { paintDrawnEmpty, paintScreen } from "../../app/assets/javascripts/pane-loop.js";

/** A busy pane's screen as ringo sends it: hundreds of lines of styled spans. */
const screenOf = (lines) => lines.join("\n");
const busy = Array.from({ length: 400 }, (_, i) => '<span style="color:#56b6c2;">line ' + i + "</span> <span>tail</span>");

describe("paintScreen on a real element", () => {
  it("reads as ringo's text, one span per line", () => {
    const pre = document.createElement("pre");
    paintScreen(pre, screenOf(["a <b>x</b>", "b", ""]), atBottom);
    expect(pre.textContent).toBe("a x\nb\n");
    expect(pre.children).toHaveLength(3);
  });

  it("rewrites only the lines that changed, and keeps the nodes of the rest", async () => {
    const pre = document.createElement("pre");
    paintScreen(pre, screenOf(busy), atBottom);
    const before = [...pre.children];
    const next = [...busy];
    next[398] = "<span>changed</span>";
    const touched = new Set();
    const observer = new MutationObserver((records) => records.forEach((r) => touched.add(r.target)));
    observer.observe(pre, { childList: true, subtree: true });
    paintScreen(pre, screenOf(next), atBottom);
    for (const r of observer.takeRecords()) touched.add(r.target);
    observer.disconnect();
    const after = [...pre.children];
    expect(after).toHaveLength(400);
    // Every mutation is inside the one line that changed.
    expect(touched.size).toBeGreaterThan(0);
    expect([...touched].every((node) => after[398].contains(node))).toBe(true);
    expect(after[398].textContent).toBe("changed\n");
    expect(after.slice(0, 398).every((el, i) => el === before[i])).toBe(true);
  });

  it("follows output that scrolled: drops the lines off the top and keeps the rest", () => {
    const pre = document.createElement("pre");
    paintScreen(pre, screenOf(busy), atBottom);
    const before = [...pre.children];
    const next = [...busy.slice(3), "<span>new a</span>", "<span>new b</span>", "<span>new c</span>"];
    paintScreen(pre, screenOf(next), atBottom);
    const after = [...pre.children];
    expect(after).toHaveLength(400);
    expect(pre.textContent).toBe(screenOf(next).replace(/<[^>]*>/g, ""));
    // The lines that only moved are the same nodes, not rewritten copies.
    expect(after.slice(0, 396).every((el, i) => el === before[i + 3])).toBe(true);
  });

  it("draws a screen that changed almost everywhere in one pass", () => {
    const pre = document.createElement("pre");
    paintScreen(pre, screenOf(busy), atBottom);
    const before = [...pre.children];
    const next = busy.map((line, i) => line.replace("tail", "t" + i));
    paintScreen(pre, screenOf(next), atBottom);
    const after = [...pre.children];
    expect(pre.textContent).toBe(screenOf(next).replace(/<[^>]*>/g, ""));
    expect(after.some((el, i) => el === before[i])).toBe(false);
    // Drawn by this function, so the next small change is still a line rewrite.
    const again = [...next];
    again[5] = "<span>five</span>";
    paintScreen(pre, screenOf(again), atBottom);
    expect(pre.children[4]).toBe(after[4]);
    expect(pre.children[5].textContent).toBe("five\n");
  });

  it("draws the bottom of a long screen at once and the lines above it after", async () => {
    const long = Array.from({ length: 1300 }, (_, i) => "<span>row " + i + "</span>");
    const pre = document.createElement("pre");
    paintScreen(pre, screenOf(long), atBottom);
    expect(pre.children).toHaveLength(1300);
    expect(pre.children[1299].textContent).toBe("row 1299");
    expect(pre.children[0].textContent).toBe("\n");
    // A poll before the fill: its change below the placeholders is drawn now.
    const next = [...long];
    next[1000] = "<span>changed</span>";
    paintScreen(pre, screenOf(next), atBottom);
    expect(pre.children[1000].textContent).toBe("changed\n");
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(pre.textContent).toBe(screenOf(next).replace(/<[^>]*>/g, ""));
    expect(pre.children).toHaveLength(1300);
  });

  it("follows a scroll that arrives before the lines above the bottom are filled", async () => {
    const long = Array.from({ length: 1300 }, (_, i) => "<span>row " + i + "</span>");
    const pre = document.createElement("pre");
    paintScreen(pre, screenOf(long), atBottom);
    const bottom = [...pre.children].slice(900);
    const next = [...long.slice(3), "<span>a</span>", "<span>b</span>", "<span>c</span>"];
    paintScreen(pre, screenOf(next), atBottom);
    expect(pre.children).toHaveLength(1300);
    expect([...pre.children].slice(897, 1296).every((el, i) => el === bottom[i])).toBe(true);
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(pre.textContent).toBe(screenOf(next).replace(/<[^>]*>/g, ""));
  });

  it("finds a scroll on a screen whose top is a run of identical lines", () => {
    const tui = [...Array.from({ length: 20 }, () => "<span>────</span>"), ...busy.slice(0, 100)];
    const pre = document.createElement("pre");
    paintScreen(pre, screenOf(tui), atBottom);
    const before = [...pre.children];
    const next = [...tui.slice(12), ...Array.from({ length: 12 }, (_, i) => "<span>new " + i + "</span>")];
    paintScreen(pre, screenOf(next), atBottom);
    expect(pre.textContent).toBe(screenOf(next).replace(/<[^>]*>/g, ""));
    expect([...pre.children].slice(0, 107).every((el, i) => el === before[i + 12])).toBe(true);
  });

  it("gives a terminal drawn empty its pane's last screen, and leaves a drawn one be", () => {
    const host = document.createElement("div");
    host.innerHTML = '<pre data-terminal="%1"></pre><pre data-terminal="%2"><span class="term-line">mine</span></pre><pre data-terminal="%3"></pre>';
    const screens = new Map([["%1", { html: "a\nb" }], ["%2", { html: "other" }]]);
    paintDrawnEmpty(host, screens, atBottom);
    const [one, two, three] = host.querySelectorAll("pre");
    expect(one.textContent).toBe("a\nb");
    expect(one.children).toHaveLength(2);
    expect(two.textContent).toBe("mine");
    expect(three.textContent).toBe("");
  });

  it("grows and shrinks with the screen", () => {
    const pre = document.createElement("pre");
    paintScreen(pre, screenOf(["a", "b"]), atBottom);
    paintScreen(pre, screenOf(["a", "b", "c", "d"]), atBottom);
    expect(pre.textContent).toBe("a\nb\nc\nd");
    paintScreen(pre, screenOf(["z"]), atBottom);
    expect(pre.textContent).toBe("z");
    expect(pre.children).toHaveLength(1);
  });

  it("starts over when something else rewrote the element", () => {
    const pre = document.createElement("pre");
    paintScreen(pre, screenOf(["a", "b"]), atBottom);
    pre.innerHTML = "stale";
    paintScreen(pre, screenOf(["a", "c"]), atBottom);
    expect(pre.textContent).toBe("a\nc");
  });

  it("repaints the same screen after something else rewrote the element", () => {
    const pre = document.createElement("pre");
    paintScreen(pre, screenOf(["a", "b"]), atBottom);
    pre.innerHTML = "foreign";
    paintScreen(pre, screenOf(["a", "b"]), atBottom);
    expect(pre.textContent).toBe("a\nb");
  });

  it("repaints whole after a foreign rewrite with the same number of nodes", () => {
    const pre = document.createElement("pre");
    paintScreen(pre, screenOf(["a", "b"]), atBottom);
    pre.innerHTML = "<span>x</span><span>y</span>";
    paintScreen(pre, screenOf(["a", "c"]), atBottom);
    expect(pre.textContent).toBe("a\nc");
    expect([...pre.children].every((el) => el.classList.contains("term-line"))).toBe(true);
  });

  it("renders a span crossing a line break as one whole screen", () => {
    const pre = document.createElement("pre");
    paintScreen(pre, '<span class="x">one\ntwo</span>', atBottom);
    expect(pre.textContent).toBe("one\ntwo");
    expect(pre.querySelector("span.x").textContent).toBe("one\ntwo");
  });
});

describe("the dashboard's morph and a terminal", () => {
  it("can leave a drawn terminal alone while the list around it changes", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const veto = (event) => {
      const { currentElement } = event.detail;
      if (currentElement instanceof Element && currentElement.matches("pre[data-terminal]")) event.preventDefault();
    };
    document.addEventListener("turbo:before-morph-element", veto);
    morph(host, '<p>one</p><pre data-terminal="%1">old</pre>');
    const pre = host.querySelector("pre");
    paintScreen(pre, screenOf(busy), atBottom);
    const lines = [...pre.children];
    morph(host, '<p>two</p><pre data-terminal="%1">old</pre>');
    expect(host.querySelector("p").textContent).toBe("two");
    expect(host.querySelector("pre")).toBe(pre);
    expect([...pre.children].every((el, i) => el === lines[i])).toBe(true);
    document.removeEventListener("turbo:before-morph-element", veto);
    host.remove();
  });
});
