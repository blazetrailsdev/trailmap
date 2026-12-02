import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The Rails twin serves the shared page scripts from `rails/app/javascript`,
 * one symlink per module. A module pinned in `importmap.rb` with no file there
 * leaves every script that imports it dead in the twin, and the twin's own
 * tests never load the page script, so this checks it.
 */
describe("the Rails twin's import map", () => {
  it("has a file for every shared module it pins", () => {
    const importmap = readFileSync("rails/config/importmap.rb", "utf8");
    const names = importmap.match(/%w\[([^\]]+)\]/)![1]!.trim().split(/\s+/);
    expect(names).toContain("fleet-memory");
    // ringo's chart engine is the one module served from rails/vendor/ringo.
    for (const name of names) {
      const found = [`rails/app/javascript/${name}.js`, `rails/vendor/ringo/${name}.js`].some((file) => existsSync(file));
      expect(found, name).toBe(true);
    }
  });
});
