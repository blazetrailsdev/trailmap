// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { installHeaderSearch, searchRows } from "../../app/assets/javascripts/header-search.js";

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

  it("is empty for a page with no results box", () => {
    expect(searchRows(page('<form class="search-form"></form>'))).toEqual({ rows: [], count: "", empty: "" });
  });
});

describe("installHeaderSearch", () => {
  it("opens the modal from the header input and fills it from /search", async () => {
    document.body.innerHTML = `
      <form class="nav-search"><input name="q"></form>
      <dialog id="headerSearch" data-action="/search"><form><input name="q"></form><div class="palette-body"></div><a class="header-search-all" hidden></a></dialog>`;
    const dialog = document.getElementById("headerSearch") as HTMLDialogElement;
    dialog.showModal = function () { this.setAttribute("open", ""); };
    const fetchMock = vi.fn(async () => new Response('<main><div class="box"><div class="box-header">1 result</div><div class="item-row"><a href="/stories/x">x</a></div></div></main>'));
    vi.stubGlobal("fetch", fetchMock);
    installHeaderSearch(document);
    const header = document.querySelector(".nav-search input") as HTMLInputElement;
    header.value = "serialize";
    header.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(dialog.hasAttribute("open")).toBe(true);
    await vi.waitFor(() => expect(dialog.querySelector(".palette-body .item-row")).not.toBeNull());
    expect(fetchMock).toHaveBeenCalledWith("/search?q=serialize", expect.anything());
    expect((dialog.querySelector(".header-search-all") as HTMLAnchorElement).hidden).toBe(false);
    vi.unstubAllGlobals();
  });
});
