// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { searchRows } from "../../app/assets/javascripts/header-search.js";

/** `header-search.js`: the modal reads the `/search` page's own rows. */
describe("searchRows", () => {
  const page = (inner: string) => `<html><body><nav></nav><main><div class="wrap">${inner}</div></main></body></html>`;

  it("takes the rows and the count from the results box, up to the cap", () => {
    const rows = Array.from({ length: 5 }, (_, i) => `<div class="item-row"><a href="/stories/s${i}">s${i}</a></div>`).join("");
    const found = searchRows(page(`<div class="box"><div class="box-header"><span>5 results for <strong>x</strong></span></div>${rows}</div>`), 3);
    expect(found?.rows).toHaveLength(3);
    expect(found?.rows[0]).toContain('href="/stories/s0"');
    expect(found?.count).toBe("5 results for x");
  });

  it("carries the empty message when nothing matched", () => {
    const found = searchRows(page('<div class="box"><div class="box-header">0 results</div><div class="empty">Nothing mentions <strong>zz</strong>.</div></div>'));
    expect(found?.rows).toEqual([]);
    expect(found?.empty).toContain("Nothing mentions");
  });

  it("is null for a page with no results box", () => {
    expect(searchRows(page('<form class="search-form"></form>'))).toBeNull();
  });
});
