import { describe, expect, it } from "vitest";
import { getFs } from "@blazetrails/ruby-compat";
import { STYLESHEET } from "../../scripts/class-collisions.ts";

/** The selectors of the one rule that hides ringo's writes in a preview. */
async function hidden(): Promise<string[]> {
  const css = String(await getFs().readFile(STYLESHEET, "utf8"));
  const match = /((?:\.read-only-preview [^,{]+,\s*)*\.read-only-preview [^,{]+)\{ display: none !important; \}/.exec(css);
  expect(match, "the read-only-preview hiding rule").not.toBeNull();
  return match![1]!.split(",").map((s) => s.trim().replace(/^\.read-only-preview /, ""));
}

describe("read-only preview", () => {
  it("hides every control that posts to ringo, on the fleet, RFC, story, pane and pulls pages", async () => {
    const selectors = await hidden();
    for (const s of ["[data-action]", "[data-relay]", "[data-relay-status]", "[data-relay-note]", "[data-ringo-write]", ".ringo-write", ".loop-controls"]) {
      expect(selectors).toContain(s);
    }
  });

  it("keeps a terminal's prompt and keys in sight, inert, rather than hiding them", async () => {
    const selectors = await hidden();
    expect(selectors.filter((s) => s.startsWith(".term"))).toEqual([]);
    const css = String(await getFs().readFile(STYLESHEET, "utf8"));
    expect(css).toContain(".read-only-preview .term-prompt,\n.read-only-preview .term-key[data-term-key] { pointer-events: none; opacity: 0.55; }");
  });

  it("marks the RFC page's Dispatch section, heading and all, in both apps", async () => {
    for (const view of ["app/views/rfc-pages/show.html.tse", "rails/app/views/rfc_pages/show.html.erb"]) {
      expect(String(await getFs().readFile(view, "utf8"))).toMatch(/<div class="side-section rfc-actions" data-ringo-write>\s*<div class="side-head">Dispatch<\/div>/);
    }
  });

  it("finds the story page's Spawn worker under a hidden selector", async () => {
    const view = String(await getFs().readFile("app/views/story-pages/show.html.tse", "utf8"));
    expect(view).toMatch(/<button[^>]*data-relay="spawnloop\/story-spawn"/);
  });
});
