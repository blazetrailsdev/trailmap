import { describe, expect, it } from "vitest";
import { onPage, pageHolding, pagerFor, requestedPage } from "../../app/models/concerns/pager.ts";

const href = (page: number) => `/list?page=${page}`;

describe("requestedPage", () => {
  it("reads digits and nothing else", () => {
    expect(requestedPage("3")).toBe(3);
    expect(requestedPage("2abc")).toBe(1);
    expect(requestedPage("1e3")).toBe(1);
    expect(requestedPage("-2")).toBe(1);
    expect(requestedPage(["2"])).toBe(1);
    expect(requestedPage(undefined)).toBe(1);
  });
});

describe("pagerFor", () => {
  it("places a middle page and links both neighbours", () => {
    expect(pagerFor(205, [100], 2, href)).toEqual({
      page: 2,
      pages: 3,
      total: 205,
      from: 101,
      to: 200,
      prevHref: "/list?page=1",
      nextHref: "/list?page=3",
    });
  });

  it("ends the last page at the total", () => {
    expect(pagerFor(205, [100], 3, href)).toMatchObject({ from: 201, to: 205, nextHref: null });
  });

  it("shows the last page for a page past the end, and the first for one before the start", () => {
    expect(pagerFor(205, [100], 99, href).page).toBe(3);
    expect(pagerFor(205, [100], 0, href).page).toBe(1);
  });

  it("is one empty page for an empty list", () => {
    expect(pagerFor(0, [100], 1, href)).toEqual({
      page: 1,
      pages: 1,
      total: 0,
      from: 0,
      to: 0,
      prevHref: null,
      nextHref: null,
    });
  });
});

describe("pagerFor, geared", () => {
  const gears = [2, 3, 5];

  it("sizes each page by its gear, and every later page by the last", () => {
    // 2 + 3 + 5 + 5 + 1 = 16 rows over five pages.
    const ranges = [1, 2, 3, 4, 5].map((page) => {
      const { from, to } = pagerFor(16, gears, page, href);
      return [from, to];
    });
    expect(ranges).toEqual([[1, 2], [3, 5], [6, 10], [11, 15], [16, 16]]);
    expect(pagerFor(16, gears, 1, href).pages).toBe(5);
  });

  it("fits a list the first gear holds on one page", () => {
    expect(pagerFor(2, gears, 1, href)).toMatchObject({ pages: 1, nextHref: null });
  });

  it("cuts a list to the page, and finds the page holding a row", () => {
    const list = Array.from({ length: 16 }, (_, n) => n);
    expect(onPage(list, pagerFor(16, gears, 3, href))).toEqual([5, 6, 7, 8, 9]);
    expect([0, 1, 2, 4, 5, 9, 10, 15].map((at) => pageHolding(at, gears))).toEqual([1, 1, 2, 2, 3, 3, 4, 5]);
  });
});
