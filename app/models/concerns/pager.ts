import { PortionAtOffset, Ratios } from "@blazetrails/geared-pagination";

/**
 * Where one page sits in a list, for any list served a page at a time.
 *
 * Not the backlog's: `shared/_pager` draws this shape and nothing in it knows
 * what the rows are, so the next paged list builds one here instead of
 * importing a type from a page controller.
 */
export interface Pager {
  page: number;
  pages: number;
  /** Rows in the whole list. */
  total: number;
  /** 1-based positions of the first and last row on this page; 0 when empty. */
  from: number;
  to: number;
  prevHref: string | null;
  nextHref: string | null;
}

/**
 * The page a request means. Digits only: `2abc`, `1e3` and `page[]=2` are not
 * page numbers, and `parseInt` would read a number out of each. Anything else
 * is the first page.
 */
export function requestedPage(param: unknown): number {
  return typeof param === "string" && /^\d+$/.test(param) ? Number.parseInt(param, 10) : 1;
}

/**
 * The gears every paged list shares: geared pagination's ratios, page N
 * holding `GEARS[N-1]` rows and every page past the last gear the last
 * gear's size. The first page is the one nearly every visit reads, so it is
 * the smallest and the fastest to render; someone paging on is browsing, and
 * gets more of the list per request. High throughout, because one reader
 * scans these pages and a click is dearer than a row.
 */
export const GEARS: readonly number[] = [50, 100, 250, 500];

/**
 * The pager for `total` rows, geared by `gears` (`GearedPagination::Ratios`
 * semantics). The offset and size of a page are `PortionAtOffset`'s, the
 * package's own arithmetic; the lists paged here are ranked or relayed in
 * memory rather than relations, so the page count is `Recordset#page_count`'s
 * loop over a known total. A page past the end is the last page, not an empty
 * one: a bookmarked `page=9` should not go blank because the list got shorter.
 */
export function pagerFor(
  total: number,
  requested: number,
  hrefFor: (page: number) => string,
  gears: readonly number[] = GEARS,
): Pager {
  const ratios = new Ratios([...gears]);
  let pages = 0;
  let residual = total;
  while (residual > 0) {
    pages += 1;
    residual -= ratios.get(pages);
  }
  pages = Math.max(1, pages);
  const page = Math.min(Math.max(requested, 1), pages);
  const portion = new PortionAtOffset({ pageNumber: page, perPage: ratios });
  const first = portion.offset();
  const to = Math.min(first + portion.limit(), total);
  return {
    page,
    pages,
    total,
    from: total === 0 ? 0 : first + 1,
    to,
    prevHref: page > 1 ? hrefFor(page - 1) : null,
    nextHref: page < pages ? hrefFor(page + 1) : null,
  };
}

/** The 1-based page that holds the row at 0-based `index`, under `gears`. */
export function pageHolding(index: number, gears: readonly number[] = GEARS): number {
  const ratios = new Ratios([...gears]);
  let page = 1;
  for (let end = ratios.get(1); index >= end; end += ratios.get(page)) page += 1;
  return page;
}

/** The rows of `list` on `pager`'s page. */
export function sliceOf<T>(list: readonly T[], pager: Pager): T[] {
  return list.slice(pager.from === 0 ? 0 : pager.from - 1, pager.to);
}

/**
 * `Pager`, the constant Zeitwerk requires this file to define (RFC 0213): a Ruby
 * module of `module_function`s, bundling the named exports above.
 */
export const Pager = {
  GEARS,
  pagerFor,
  requestedPage,
  sliceOf,
  pageHolding,
};
