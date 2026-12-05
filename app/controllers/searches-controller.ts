import { ApplicationController } from "./application-controller.ts";
import {
  SEARCH_MAX_LENGTH,
  SEARCH_MIN_LENGTH,
  search,
  withSnippets,
  searchPhrase,
  type SearchHit,
} from "../models/concerns/search.ts";
import { sliceOf, pagerFor, requestedPage } from "../models/concerns/pager.ts";

/**
 * Search's own gears: a fixed fifty. Every hit on a page reads its document
 * from disk for the snippet (`withSnippets`), so a page of the list gears'
 * 250 or 500 would be that many file reads in one request.
 */
export const SEARCH_GEARS: readonly number[] = [50];

/**
 * `/search?q=` — stories and RFCs by id, title and body
 * (`app/models/concerns/search.ts` has the matching and the ranking).
 *
 * Surface ringo never had: nothing before this could answer "which stories
 * mention `serialize`". The page is the shared pager over a ranked list, at
 * search's own fixed gear.
 */
export class SearchesController extends ApplicationController {
  async show(): Promise<void> {
    const raw = this.params.get("q");
    const asked = typeof raw === "string" ? raw.trim() : "";
    const phrase = searchPhrase(raw);
    const hits: SearchHit[] = phrase === null ? [] : await search(phrase);

    const pager = pagerFor(
      hits.length,
      requestedPage(this.params.get("page")),
      // Not `searchPath({ q, page })`: that sorts `page` first and writes a space `+`.
      (page) => `${this.searchPath()}?q=${encodeURIComponent(phrase ?? "")}&page=${page}`,
      SEARCH_GEARS,
    );
    const onPage = await withSnippets(
      sliceOf(hits, pager),
      phrase ?? "",
    );

    await this.render({
      locals: {
        asked,
        phrase,
        tooShort: asked !== "" && phrase === null,
        minLength: SEARCH_MIN_LENGTH,
        maxLength: SEARCH_MAX_LENGTH,
        hits: onPage,
        pager,
      },
    });
  }
}
