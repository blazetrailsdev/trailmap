// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { morph } from "../../app/assets/javascripts/morph.js";
import { atBottom } from "../../app/assets/javascripts/pane-format.js";
import { paintScreen } from "../../app/assets/javascripts/pane-loop.js";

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
