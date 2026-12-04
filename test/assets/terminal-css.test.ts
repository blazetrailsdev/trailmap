import { describe, expect, it } from "vitest";
import { getFs } from "@blazetrails/ruby-compat";
import { STYLESHEET } from "../../scripts/class-collisions.ts";

describe("a terminal screen's lines", () => {
  it("are as wide as their text, so a long row scrolls sideways rather than being clipped at the screen's width", async () => {
    const css = String(await getFs().readFile(STYLESHEET, "utf8"));
    const rule = /\.term-line \{([^}]*)\}/.exec(css)![1]!;
    expect(rule).toContain("width: max-content");
    expect(rule).toContain("min-width: 100%");
    // Off screen it keeps the width and height it was last drawn at.
    expect(rule).toContain("contain-intrinsic-size: auto 0px auto 1lh");
  });
});

describe("a maximized terminal", () => {
  it("locks the page's scroll only while one is on the page, so a dropped one never leaves it locked", async () => {
    const css = String(await getFs().readFile(STYLESHEET, "utf8"));
    expect(css).toContain("html:has(.term.term-max), html:has(.term.term-max) body { overflow: hidden; }");
    expect(css).not.toContain("term-maxed");
  });
});
