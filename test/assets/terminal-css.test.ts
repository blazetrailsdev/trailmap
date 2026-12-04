import { describe, expect, it } from "vitest";
import { getFs } from "@blazetrails/ruby-compat";
import { STYLESHEET } from "../../scripts/class-collisions.ts";

describe("a terminal screen's lines", () => {
  it("are as wide as their text, so a long row scrolls sideways rather than being clipped at the screen's width", async () => {
    const css = String(await getFs().readFile(STYLESHEET, "utf8"));
    const rule = /\.term-line \{([^}]*)\}/.exec(css)![1]!;
    expect(rule).toContain("width: max-content");
    expect(rule).toContain("min-width: 100%");
    expect(rule).not.toMatch(/contain-intrinsic-size:/);
  });
});
