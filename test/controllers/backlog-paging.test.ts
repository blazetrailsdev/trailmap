/**
 * `/backlog` is served a page at a time, and the pages are the whole tab.
 *
 * Its own database, apart from backlog-page.test.ts: these need a tab longer
 * than a page, and two hundred extra stories would change every count that
 * file asserts.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { Rfc } from "../../app/models/rfc.ts";
import { Story } from "../../app/models/story.ts";
import { StoryPagesController } from "../../app/controllers/story-pages-controller.ts";
import { PAGE_GEARS } from "../../app/models/concerns/pager.ts";
import { controllerTestCase } from "../support/controller-test-case.ts";

// Geared: the first page is the smallest, the second larger.
const [FIRST, SECOND] = PAGE_GEARS as [number, number];
const READY = FIRST + SECOND + 5;

async function index(params: Record<string, string> = {}): Promise<string> {
  const tc = await controllerTestCase(StoryPagesController);
  await tc.get("index", { params });
  return tc.response.body;
}

function rowIds(body: string): string[] {
  return [...body.matchAll(/class="row-title" href="\/story\/([^"]+)"/g)].map((m) => m[1]!);
}

beforeEach(async () => {
  const ids = Array.from({ length: READY }, (_, n) => `story-${String(n).padStart(3, "0")}`);
  for (const id of ids) await Story.create({ id, rfc_id: "0136-trailmap" });
  // These ids only: the RFC also holds the in-progress, blocked and done fixtures.
  await Story.where({ id: ids }).updateAll({ status: "ready" });
  await Story.create({ id: "the-one-draft", rfc_id: "0136-trailmap" });
});

describe("StoryPagesController#index, paged", () => {
  it("serves one page of rows and says where it is in the tab", async () => {
    const body = await index({ filter: "ready" });

    expect(rowIds(body)).toHaveLength(FIRST);
    expect(body).toContain(`1&ndash;${FIRST} of ${READY} &middot; page 1 of 3`);
    expect(body).toContain('rel="next" href="/backlog?filter=ready&amp;page=2"');
    expect(body).not.toContain('rel="prev"');
  });

  it("covers the tab exactly once across its pages, in one order", async () => {
    const pages = [
      rowIds(await index({ filter: "ready", page: "1" })),
      rowIds(await index({ filter: "ready", page: "2" })),
      rowIds(await index({ filter: "ready", page: "3" })),
    ];

    expect(pages.map((ids) => ids.length)).toEqual([FIRST, SECOND, 5]);
    const all = pages.flat();
    expect(new Set(all).size).toBe(READY);
    expect(all).toEqual((await Story.claimable()).map((story) => story.id));
  });

  it("numbers a row by its place in the whole queue, not on the page", async () => {
    const body = await index({ filter: "ready", page: "2" });

    expect(body).not.toContain('class="tag next"');
    expect(body).toContain(`#${FIRST + 1} in queue`);
    expect(body).toContain(`#${FIRST + SECOND} in queue`);
  });

  it("keeps every tab's count a count of the whole tab", async () => {
    const body = await index({ filter: "ready", page: "3" });

    expect(body).toContain(`>Ready <span class="Counter">${READY}</span></a>`);
    expect(body).toContain('>Draft <span class="Counter">1</span></a>');
  });

  it("shows the last page for a page past the end, and the first for nonsense", async () => {
    expect(rowIds(await index({ filter: "ready", page: "99" }))).toHaveLength(5);
    expect(await index({ filter: "ready", page: "99" })).toContain("page 3 of 3");
    expect(await index({ filter: "ready", page: "0" })).toContain("page 1 of 3");
    expect(await index({ filter: "ready", page: "two" })).toContain("page 1 of 3");
    expect(await index({ filter: "ready", page: "2abc" })).toContain("page 1 of 3");
    expect(await index({ filter: "ready", page: "1e3" })).toContain("page 1 of 3");
  });

  it("draws no page links for a tab that fits one page", async () => {
    const body = await index({ filter: "draft" });

    expect(rowIds(body)).toEqual(["the-one-draft"]);
    expect(body).not.toContain('class="pager"');
  });
});
