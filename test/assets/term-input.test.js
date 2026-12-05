import { describe, expect, it } from "vitest";
import { PROMPT_PLACEHOLDER, paneRelay, promptAction, termHtml } from "../../app/assets/javascripts/term-input.js";

const at = (value, start = value.length, end = start) => ({ value, start, end, suggestion: "" });

describe("promptAction", () => {
  it("sends on Enter with text, and presses Enter in the pane without", () => {
    expect(promptAction({ key: "Enter" }, at("hi"))).toEqual({ send: true });
    expect(promptAction({ key: "Enter" }, at("  "))).toEqual({ press: "Enter" });
  });

  it("starts a new line on Option+Enter or Shift+Enter", () => {
    expect(promptAction({ key: "Enter", altKey: true }, at("hi"))).toEqual({ newline: true });
    expect(promptAction({ key: "Enter", shiftKey: true }, at(""))).toEqual({ newline: true });
  });

  it("takes the suggestion on Tab only into an empty box, and leaves Tab alone otherwise", () => {
    expect(promptAction({ key: "Tab" }, { ...at(""), suggestion: "go" })).toEqual({ accept: true });
    expect(promptAction({ key: "Tab" }, { ...at("x"), suggestion: "go" })).toBeNull();
    expect(promptAction({ key: "Tab" }, at(""))).toBeNull();
  });

  it("presses Esc in the pane only from an empty box, never over a draft", () => {
    expect(promptAction({ key: "Escape" }, at(""))).toEqual({ press: "Escape" });
    expect(promptAction({ key: "Escape" }, at("draft"))).toBeNull();
  });

  it("counts the caret at 0 as the top edge, even before a leading newline", () => {
    expect(promptAction({ key: "ArrowUp" }, at("\nsecond", 0))).toEqual({ press: "Up" });
    expect(promptAction({ key: "ArrowUp" }, at("\nsecond", 1))).toBeNull();
  });

  it("sends every arrow to the pane while the box is empty", () => {
    for (const [key, name] of [["ArrowUp", "Up"], ["ArrowDown", "Down"], ["ArrowLeft", "Left"], ["ArrowRight", "Right"]]) {
      expect(promptAction({ key }, at(""))).toEqual({ press: name });
    }
  });

  it("moves the caret inside the text, and presses once the caret is at the edge it moves toward", () => {
    expect(promptAction({ key: "ArrowLeft" }, at("abc", 1))).toBeNull();
    expect(promptAction({ key: "ArrowLeft" }, at("abc", 0))).toEqual({ press: "Left" });
    expect(promptAction({ key: "ArrowRight" }, at("abc", 2))).toBeNull();
    expect(promptAction({ key: "ArrowRight" }, at("abc", 3))).toEqual({ press: "Right" });
    expect(promptAction({ key: "ArrowUp" }, at("one\ntwo", 5))).toBeNull();
    expect(promptAction({ key: "ArrowUp" }, at("one\ntwo", 2))).toEqual({ press: "Up" });
    expect(promptAction({ key: "ArrowDown" }, at("one\ntwo", 2))).toBeNull();
    expect(promptAction({ key: "ArrowDown" }, at("one\ntwo", 5))).toEqual({ press: "Down" });
  });

  it("leaves a selection, a modified key and an IME composition to the browser", () => {
    expect(promptAction({ key: "ArrowLeft" }, at("abc", 0, 2))).toBeNull();
    expect(promptAction({ key: "ArrowLeft", metaKey: true }, at(""))).toBeNull();
    expect(promptAction({ key: "Enter", isComposing: true }, at("x"))).toBeNull();
  });
});

describe("termHtml", () => {
  it("draws the terminal, the prompt over it and the key strip, all for one pane", () => {
    const html = termHtml({ id: "m", pane: "%7", label: "Message", preHtml: "<pre></pre>", screenHtml: null });
    expect(html).toContain('<div class="term" data-term="%7"><pre></pre><div class="term-prompt"');
    expect(html).toContain('class="term-key" style="grid-area:1 / 1" data-term-max="%7"');
    expect(html).toContain('data-term-clear="%7"');
    expect(html).toContain('placeholder="' + PROMPT_PLACEHOLDER + '"');
    for (const key of ["Escape", "Tab", "Left", "Up", "Down", "Right", "Enter"]) expect(html).toContain('data-term-key="' + key + '" data-term-pane="%7"');
    expect(html).not.toMatch(/>Send</);
  });
});

describe("paneRelay", () => {
  it("names a pane's send and keys relays, and nothing for anything else", () => {
    expect(paneRelay("%12")).toEqual({ send: "/fleet/pane/12/send", keys: "/fleet/pane/12/keys" });
    expect(paneRelay("12")).toBeNull();
    expect(paneRelay(null)).toBeNull();
  });
});
