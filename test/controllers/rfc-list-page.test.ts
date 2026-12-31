import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionController } from "@blazetrails/actionpack";
import { Event } from "../../app/models/event.ts";
import { Rfc } from "../../app/models/rfc.ts";
import { Story } from "../../app/models/story.ts";
import { Refinement } from "../../app/models/refinement.ts";
import { RfcPagesController } from "../../app/controllers/rfc-pages-controller.ts";
import { controllerTestCase } from "../support/controller-test-case.ts";

/**
 * `/rfcs`, the server-rendered RFC list.
 *
 * Its own file rather than more cases in `rfc-pages-controller.test.ts`: the
 * list is about a SET of RFCs — the tab counts, the ordering, the per-status
 * split of one RFC's stories — and the show page's fixture is one RFC with
 * enough stories to make a progress bar, which is the wrong shape for any of
 * that.
 */
async function index(status?: string, sort?: string): Promise<{ status: number; body: string }> {
  const tc = await controllerTestCase(RfcPagesController);
  const params: Record<string, string> = {};
  if (status !== undefined) params.status = status;
  if (sort !== undefined) params.sort = sort;
  await tc.get("index", { params });
  return { status: tc.response.status, body: tc.response.body };
}

/** The RFC ids the page lists, in the order it lists them. */
function listed(body: string): string[] {
  return [...body.matchAll(/href="\/rfc\/([^"]+)"/g)].map((m) => m[1]!);
}

beforeEach(async ({ testCase }) => {
  await (await testCase.rfcs("trailmap")).update({
    owner: "dean",
    priority: 2,
    created_on: "2026-01-01",
    clusters: ["pages"],
  });
  // Same explicit priority, fewer stories left — the tiebreak ringo applies
  // only when both sides set a priority.
  await Rfc.create({ id: "0100-alpha", status: "active", title: "Alpha", priority: 2 });
  await Rfc.create({ id: "0200-zeta", status: "active", title: "Zeta" });
  // The draft RFC is the `draft` fixture.
  await Rfc.create({
    id: "0014-fixtures-adoption",
    status: "superseded",
    title: "Fixtures adoption",
    superseded_by: "0019-canonical-schema-burndown",
    created_on: "2024-01-01",
  });

  await Story.create({ id: "queued", rfc_id: "0136-trailmap", status: "ready" });
  await Story.create({ id: "abandoned", rfc_id: "0136-trailmap", status: "closed" });
  await Story.create({ id: "alpha-one", rfc_id: "0100-alpha", status: "ready" });
  // Created last: an RFC auto-closes the moment every story it has is done
  // (rfc-close.ts), so a `done` story must never be the only one on it.
});

describe("RfcPagesController#index", () => {
  it("renders the list server-side, with no fetch for the initial view", async () => {
    const { status, body } = await index();

    expect(status).toBe(200);
    expect(body).toContain("<!DOCTYPE html>");
    expect(body).toMatch(/<h1 class="page-title">RFCs <span class="counter"[^>]*>5<\/span><\/h1>/);
    // Said once, in the title: no "N RFCs" subhead, no "No x RFCs." empty state.
    expect(body).not.toMatch(/\d+ RFCs/);
    expect(body).toContain("<title>RFCs: Active (3 of 5) · trailmap</title>");
    // The whole point of the port: ringo's shell fetches its rows.
    expect(body).not.toContain("fetch(");
    // The rows are in the HTML; past the layout's Turbo Drive script, the
    // only script is the sort menu's.
    expect(body.match(/<script[^>]*>/g)).toEqual([expect.stringMatching(/^<script src="\/vite-test\/assets\/application-[\w-]+\.js" type="module">$/), expect.stringMatching(/^<script src="\/vite-test\/assets\/rfc-sort-[\w-]+\.js" type="module">$/)]);
  });

  it("shows the active RFCs by default, and ranks them the way ringo does", async () => {
    const { body } = await index();

    expect(listed(body)).toEqual(["0100-alpha", "0136-trailmap", "0200-zeta"]);
  });

  it("counts every status on the tabs, not just the one on show", async () => {
    const { body } = await index();

    expect(body).toContain('>Active <span class="Counter">3</span></a>');
    expect(body).toContain('>Draft <span class="Counter">1</span></a>');
    expect(body).toContain('>Postponed <span class="Counter">0</span></a>');
    expect(body).toContain('>Superseded <span class="Counter">1</span></a>');
    expect(body).toContain('href="/rfcs?status=draft"');
  });

  it("leaves the status off the rows, because the selected tab already says it", async () => {
    for (const status of ["active", "draft", "superseded"]) {
      const { body } = await index(status);

      expect(listed(body).length, status).toBeGreaterThan(0);
      expect(body, status).not.toContain('class="badge s-');
      // The one place the status is stated: the tab the list is filtered to.
      expect(body, status).toMatch(new RegExp(`class="underline-nav-item active"[^>]*aria-current="page">${status[0]!.toUpperCase() + status.slice(1)} <span class="Counter">\\d+</span></a>`));
    }
  });

  it("filters to the requested status, and falls back to active for a bad one", async () => {
    expect(listed((await index("superseded")).body)).toEqual(["0014-fixtures-adoption"]);
    expect(listed((await index("nonsense")).body)).toEqual([
      "0100-alpha",
      "0136-trailmap",
      "0200-zeta",
    ]);
  });

  it("reports the same done/total the show page does, leaving closed stories out", async () => {
    const { body } = await index();

    // 5 stories, one closed: 4 count, 1 done.
    expect(body).toContain("1/4 done");
    expect(body).toContain("5 stories");
  });

  it("splits an RFC's stories into a bar that counts the closed ones", async () => {
    const { body } = await index();

    // Bar order is shipped → dead → moving → queued → stuck → not started.
    const segments = [...body.matchAll(/class="seg s-([a-z-]+)"/g)].map((m) => m[1]!);
    // 0100-alpha's single ready story leads; trailmap's five follow.
    expect(segments).toEqual(["ready", "done", "closed", "in-progress", "ready", "blocked"]);
    expect(body).toContain('title="1 closed"');
  });

  it("draws a longer bar for the RFC with more stories", async () => {
    const { body } = await index();

    const lengths = [...body.matchAll(/class="sbar" style="width:([\d.]+)%"/g)].map((m) => Number(m[1]));
    // 0100-alpha has one story and leads; trailmap has five, and is the scale.
    expect(lengths).toHaveLength(2);
    expect(lengths[0]).toBeLessThan(lengths[1]!);
    expect(lengths[1]).toBe(100);
    // Nothing exceeds the scale here, so nothing is marked as clamped.
    expect(body).not.toContain("sbarmore");
  });

  it("ages an open RFC and says nothing about a terminal one", async () => {
    expect((await index()).body).toMatch(/open \d+d/);
    expect((await index("superseded")).body).not.toMatch(/open \d+d/);
  });

  it("marks the current sort, and defaults to priority", async () => {
    const { body } = await index();

    expect(body).toMatch(/<select name="sort" id="rfc-sort" class="ctl" data-sort-menu="true">/);
    expect(body).toMatch(/<option data-href="\/rfcs\?status=active"[^>]* selected="selected" value="priority">priority<\/option>/);
    expect(body).toContain('data-href="/rfcs?sort=open&amp;status=active"');
    expect(body).toContain('<input type="hidden" name="status" value="active" autocomplete="off" />');
  });

  it("sends a no-JS submit of the default sort to the bare URL", async () => {
    const tc = await controllerTestCase(RfcPagesController);
    await tc.get("index", { params: { status: "draft", sort: "priority" } });

    expect(tc.response.status).toBe(302);
    expect(tc.response.location).toBe("http://test.host/rfcs?status=draft");
  });

  it("re-sorts by the requested key, falling back to priority order on ties", async () => {
    // trailmap has 3 open stories, alpha 1, zeta 0.
    expect(listed((await index(undefined, "open")).body)).toEqual(["0136-trailmap", "0100-alpha", "0200-zeta"]);
    // trailmap is 25% done; the others 0%, left in priority order.
    expect(listed((await index(undefined, "progress")).body)).toEqual(["0136-trailmap", "0100-alpha", "0200-zeta"]);
    // Only trailmap is dated; the undated keep priority order behind it.
    expect(listed((await index(undefined, "newest")).body)).toEqual(["0136-trailmap", "0100-alpha", "0200-zeta"]);
    expect(listed((await index(undefined, "id")).body)).toEqual(["0100-alpha", "0136-trailmap", "0200-zeta"]);
  });

  it("keeps the sort across tabs, and ignores an unknown one", async () => {
    const { body } = await index("draft", "open");
    expect(body).toContain('href="/rfcs?sort=open&amp;status=active"');
    expect(body).toMatch(/<option [^>]* selected="selected" value="open">most open<\/option>/);

    expect(listed((await index(undefined, "bogus")).body)).toEqual(["0100-alpha", "0136-trailmap", "0200-zeta"]);
  });

  it("says which slice is empty rather than showing a blank list", async () => {
    const { body } = await index("postponed");

    expect(body).toContain("Nothing postponed.");
  });

  // The page counts statuses; it has no use for the records. Loading them is
  // what made every tab take a second against 11,000 stories.
  it("counts stories without instantiating them", async () => {
    const built = vi.spyOn(Story, "_loadFromSql");
    try {
      await index("closed");
      expect(built).not.toHaveBeenCalled();
    } finally {
      built.mockRestore();
    }
  });

  // Zeta is created inside the test so the fixtures above keep their counts.
  it("flags a stalled RFC and ticks its bar where a refinement found it", async () => {
    await Story.create({ id: "zeta-draft", rfc_id: "0200-zeta", status: "draft" });
    await Story.create({ id: "zeta-later", rfc_id: "0200-zeta", status: "draft" });
    await Event.create({
      at: "2026-09-02T10:00:00Z",
      verb: "spawn",
      rfc_id: "0200-zeta",
      detail: '{"source":"rfc-refine"}',
    });
    await Event.create({ at: "2026-09-03T10:00:00Z", verb: "new", story_id: "zeta-later" });
    const { body } = await index();
    const row = (id: string) => body.split('<div class="item-row">').find((r) => r.includes(`/rfc/${id}"`))!;

    expect(row("0200-zeta")).toContain(">needs refine</span>");
    expect(row("0200-zeta")).toMatch(/class="tick refine" style="left:[\d.]+%" title="1 story at refinement on 2026-09-02"/);
    expect(row("0136-trailmap")).not.toContain("needs refine");
  });

  it("ticks the bar at a stored refine report", async () => {
    await Story.create({ id: "zeta-draft", rfc_id: "0200-zeta", status: "draft" });
    await Refinement.create({ rfc_id: "0200-zeta", outcome: "changed", created_at: new Date("2026-09-05T10:00:00Z") });
    await Story.create({ id: "zeta-later", rfc_id: "0200-zeta", status: "draft" });
    await Event.create({ at: "2026-09-06T10:00:00Z", verb: "new", story_id: "zeta-later" });
    const { body } = await index();
    const row = (id: string) => body.split('<div class="item-row">').find((r) => r.includes(`/rfc/${id}"`))!;

    expect(row("0200-zeta")).toMatch(
      /class="tick refine" style="left:[\d.]+%" title="1 story at refinement on 2026-09-05"/,
    );
  });

  it("ticks a stored refine report at the story count it measured", async () => {
    await Story.create({ id: "zeta-draft", rfc_id: "0200-zeta", status: "draft" });
    await Refinement.create({
      rfc_id: "0200-zeta",
      outcome: "changed",
      stories: 4,
      created_at: new Date("2026-09-05T10:00:00Z"),
    });
    const { body } = await index();
    const row = (id: string) => body.split('<div class="item-row">').find((r) => r.includes(`/rfc/${id}"`))!;

    expect(row("0200-zeta")).toMatch(
      /class="tick refine" style="left:[\d.]+%" title="4 stories at refinement on 2026-09-05"/,
    );
  });
});
