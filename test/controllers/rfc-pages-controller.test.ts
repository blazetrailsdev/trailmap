import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setX } from "../support/config-x.ts";
import { ActionController } from "@blazetrails/actionpack";
import { Dir, setEnv } from "@blazetrails/ruby-compat";
import { GEARS } from "../../app/models/concerns/pager.ts";
import { Rfc } from "../../app/models/rfc.ts";
import { Story } from "../../app/models/story.ts";
import { Event } from "../../app/models/event.ts";
import { StoryDep } from "../../app/models/story-dep.ts";
import { RfcPagesController } from "../../app/controllers/rfc-pages-controller.ts";
import {
  connectHubTestDatabase,
  HUB_SETUP_TIMEOUT,
  hasHubTestDatabase,
  releaseHubTestDatabase,
} from "../support/hub-schema.ts";
import { controllerTestCase } from "../support/controller-test-case.ts";

async function show(id: string, action = "storyList"): Promise<{ status: number; body: string }> {
  const tc = await controllerTestCase(RfcPagesController);
  await tc.get(action, { params: { id } });
  return { status: tc.response.status, body: tc.response.body };
}

beforeEach(async ({ testCase }) => {
  // The document lives on disk, not in the database: `ingest` stores the path
  // and leaves the body in the checkout. This repo stands in for one.
  setX("tasks", "dir", Dir.pwd());

  await (await testCase.rfcs("trailmap")).update({
    owner: "dean",
    updated_on: "2026-09-05",
    file_path: "README.md",
  });
  await Rfc.create({ id: "0002-empty", status: "postponed", title: "Nothing here" });
  await Rfc.create({ id: "0003-parked", status: "draft", title: "Not started" });
  await Rfc.create({ id: "0004-priorities", status: "active", title: "All ready" });
  await Rfc.create({
    id: "0014-fixtures-adoption",
    status: "superseded",
    title: "Fixtures adoption",
    superseded_by: "0019-canonical-schema-burndown",
  });

  await Story.create({
    id: "queued",
    rfc_id: "0136-trailmap",
    status: "ready",
    est_loc: 250,
    cluster: "pages",
  });
  await Story.create({ id: "abandoned", rfc_id: "0136-trailmap", status: "closed" });
  // `working`, `stuck` and `shipped` are fixtures. An estimate of 0 is "no
  // estimate", as ringo and `/backlog` read it.
  await (await testCase.stories("working")).updateColumns({ est_loc: 0 });
  await (await testCase.stories("shipped")).updateColumns({ est_loc: 40 });

  // One status group, three priorities, created in an order none of the three
  // sorts would leave alone.
  await Story.create({ id: "a-late", rfc_id: "0004-priorities", status: "ready", priority: 7 });
  await Story.create({ id: "m-unset", rfc_id: "0004-priorities", status: "ready" });
  await Story.create({ id: "z-early", rfc_id: "0004-priorities", status: "ready", priority: 2 });

  // A `ready` story under a DRAFT RFC: the parent-RFC override applies to it,
  // and `held` sorts before it on priority alone if the override is ignored.
  await Story.create({ id: "parked-ready", rfc_id: "0003-parked", status: "ready", priority: 9 });
  await Story.create({ id: "held", rfc_id: "0003-parked", status: "blocked", priority: 1 });
});

// The RFC page counts its refine reports, which live in the hub.
beforeAll(async () => {
  if (hasHubTestDatabase()) await connectHubTestDatabase();
}, HUB_SETUP_TIMEOUT);
afterAll(releaseHubTestDatabase);

describe.skipIf(!hasHubTestDatabase())("RfcPagesController", () => {
  it("renders the RFC's title and status through the app layout", async () => {
    const { status, body } = await show("0136-trailmap");

    expect(status).toBe(200);
    expect(body).toContain("<!DOCTYPE html>");
    expect(body).toContain('<nav class="nav">');
    expect(body).toContain("trailmap");
    expect(body).toContain('<span class="id">0136-trailmap</span>');
    // The page's OWN state is the solid header pill; the rows below use the
    // small badge. One vocabulary (#7), two emphases.
    expect(body).toContain('<span class="state s-active">active</span>');
  });

  it("lists the stories in ringo's order, actionable first, done last and closed just above it", async () => {
    const { body } = await show("0136-trailmap");

    const order = [...body.matchAll(/href="\/story\/([^"]+)"/g)].map((m) => m[1]);
    expect(order).toEqual(["working", "queued", "stuck", "abandoned", "shipped"]);
  });

  it("breaks a status tie on priority, unset last, as ringo's index does", async () => {
    const { body } = await show("0004-priorities");

    const order = [...body.matchAll(/href="\/story\/([^"]+)"/g)].map((m) => m[1]);
    // Priority ahead of id, and an unset priority behind both explicit ones
    // rather than ahead of them — neither the ingest order nor id order.
    expect(order).toEqual(["z-early", "a-late", "m-unset"]);
  });

  it("shows and ranks the effective status under a non-active RFC", async () => {
    const { body } = await show("0003-parked");

    const order = [...body.matchAll(/href="\/story\/([^"]+)"/g)].map((m) => m[1]);
    // `ready` under a draft RFC is a `draft`, so it sinks below `blocked`
    // despite holding the worse priority — and it says `draft` on the row,
    // rather than advertising work the ready queue will not offer.
    expect(order).toEqual(["held", "parked-ready"]);
    expect(body).toContain('<span class="badge s-draft">draft</span>');
    expect(body).not.toContain('<span class="badge s-ready">');
  });

  it("prints no estimate for a story estimated at zero", async () => {
    const { body } = await show("0136-trailmap");

    expect(body).not.toContain("working &middot; 0 loc");
    expect(body).toContain("queued &middot; 250 loc");
  });

  it("counts done against the total, leaving closed stories out", async () => {
    const { body } = await show("0136-trailmap");

    expect(body).toContain("1/4 done");
    expect(body).toContain("25% complete");
    expect(body).toContain('style="width:25%"');
  });

  it("opens on the README tab, first, with its first section and the rest behind Show more", async () => {
    const { status, body } = await show("0136-trailmap", "show");

    expect(status).toBe(200);
    expect(body).toMatch(/class="tab active" href="\/rfc\/0136-trailmap" aria-current="page">README<\/a>/);
    expect(body.indexOf(">README<")).toBeLessThan(body.indexOf(">Stories <"));
    expect(body).toContain('<article class="markdown">');
    expect(body).toContain("<h1>");
    expect(body).not.toContain("Could not read");
    const more = body.indexOf('<details class="readme-more">');
    expect(more).toBeGreaterThan(-1);
    // README.md's first `##` is Status, its second the databases section.
    expect(body.indexOf(">Status</h2>")).toBeLessThan(more);
    expect(body.indexOf(">Two databases, two adapters")).toBeGreaterThan(more);
    expect(body).not.toContain('class="item-row"');
  });

  it("keeps the document off the Stories tab", async () => {
    const { body } = await show("0136-trailmap");

    expect(body).not.toContain("readme-more");
    expect(body).not.toContain("<h1>");
  });

  it("renders an RFC with no stories and no document without failing", async () => {
    const { status, body } = await show("0002-empty");

    expect(status).toBe(200);
    expect(body).toContain("Nothing here");
    expect(body).toContain("No stories under this RFC yet.");
    expect((await show("0002-empty", "show")).body).toContain("No document.");
  });

  it("answers 404 for an unknown id, and says which id", async () => {
    const { status, body } = await show("0999-nope");

    expect(status).toBe(404);
    expect(body).toContain('<h1 class="page-title">RFC not found</h1>');
    expect(body).toContain("<code>0999-nope</code>");
  });

  /**
   * The two branches a reviewer flagged as most likely to diverge from
   * ringo's markup, pinned here because there is no automated diff against
   * ringo the way `pnpm gate` diffs the ready queue against the CLI.
   */
  it("links the superseding RFC, wrapping the id as ringo does", async () => {
    const { status, body } = await show("0014-fixtures-adoption");

    expect(status).toBe(200);
    expect(body).toContain('<div class="side-head">Superseded by</div>');
    expect(body).toContain(
      '<a href="/rfc/0019-canonical-schema-burndown"><code>0019-canonical-schema-burndown</code></a>',
    );
  });

  it("badges a superseded RFC through the shared vocabulary, not ringo's pill", async () => {
    const { body } = await show("0014-fixtures-adoption");

    // Deliberate divergence, established by #7: trailmap has ONE status
    // vocabulary rendered by `shared/_status-badge`. ringo spells this
    // `class="merged"` with the label "Superseded", pasted into each handler
    // (`rfcState`, webhook/rfcs.go:56).
    expect(body).toContain('<span class="state s-superseded">superseded</span>');
    expect(body).not.toContain('class="merged"');
  });
});

describe.skipIf(!hasHubTestDatabase())("RfcPagesController, a backlog RFC", () => {
  beforeEach(async () => {
    await Rfc.create({ id: "0300-arel-backlog", status: "backlog", title: "arel backlog" });
    await Story.create({ id: "bl-draft", rfc_id: "0300-arel-backlog", status: "draft" });
    for (let n = 0; n < 12; n += 1) {
      const day = String(n + 1).padStart(2, "0");
      await Story.create({ id: `bl-done-${day}`, rfc_id: "0300-arel-backlog", status: "done", updated_on: `2026-11-${day}` });
    }
  });

  it("lists its open stories and only the ten most recently finished, counting all of them", async () => {
    const { status, body } = await show("0300-arel-backlog");
    expect(status).toBe(200);
    expect(body).toContain('href="/story/bl-draft"');
    expect(body).toContain('href="/story/bl-done-12"');
    expect(body).toContain('href="/story/bl-done-03"');
    expect(body).not.toContain('href="/story/bl-done-02"');
    expect(body).not.toContain('href="/story/bl-done-01"');
    expect(body).toContain("2 older finished stories not shown");
    expect(body).toContain("12/13 done");
  });

  it("offers no lifecycle move and no Mark drafts ready, but a batch over its drafts", async () => {
    const { body } = await show("0300-arel-backlog");
    expect(body).not.toContain("Mark drafts ready");
    expect(body).not.toContain("Close RFC");
    // ringo's batch takes a backlog's drafts (batchTakesDrafts).
    expect(body).toContain("Spawn batch");
  });

  it("offers no batch when its only draft is dep-held or assigned, as ringo would spawn nothing", async () => {
    await Story.create({ id: "bl-dep", rfc_id: "0300-arel-backlog", status: "ready", assignee: "someone" });
    await StoryDep.create({ story_id: "bl-draft", depends_on_id: "bl-dep" });
    expect((await show("0300-arel-backlog")).body).not.toContain("Spawn batch");
    await StoryDep.where({ story_id: "bl-draft" }).deleteAll();
    await Story.where({ id: "bl-draft" }).updateAll({ assignee: "someone" });
    expect((await show("0300-arel-backlog")).body).not.toContain("Spawn batch");
  });

  it("keeps the most recently finished by their finishing event, not the date-only updated_on", async () => {
    // bl-done-01 has the oldest updated_on but the newest `done` event.
    await Event.create({ at: "2026-12-01T10:00:00Z", verb: "done", story_id: "bl-done-01", rfc_id: "0300-arel-backlog", actor: "t" });
    const { body } = await show("0300-arel-backlog");
    expect(body).toContain('href="/story/bl-done-01"');
    expect(body).not.toContain('href="/story/bl-done-03"');
  });

  it("refuses to ready a backlog's drafts, though the button is hidden", async () => {
    const tc = await controllerTestCase(RfcPagesController);
    await tc.post("readyDrafts", { params: { id: "0300-arel-backlog" } });
    expect(tc.response.status).toBe(409);
    expect((await Story.find("bl-draft")).status).toBe("draft");
  });

  it("keeps a ready story under it out of the ready queue", async () => {
    await Story.create({ id: "bl-ready", rfc_id: "0300-arel-backlog", status: "ready" });
    expect((await Story.claimable()).map((s) => s.id)).not.toContain("bl-ready");
  });

  it("never auto-closes, however many of its stories land", async () => {
    await Story.where({ rfc_id: "0300-arel-backlog", status: "draft" }).updateAll({ status: "done" });
    await (await Story.find("bl-done-12")).statusSet("closed");
    expect((await Rfc.find("0300-arel-backlog")).status).toBe("backlog");
  });

  it("has its own packages tab on the index", async () => {
    const tc = await controllerTestCase(RfcPagesController);
    await tc.get("index", { params: { status: "backlog" } });
    expect(tc.response.body).toMatch(/href="\/rfcs\?status=backlog"[^>]*>Packages <span class="Counter">1<\/span><\/a>/);
    expect(tc.response.body).toContain('href="/rfc/0300-arel-backlog"');
    expect(tc.response.body).not.toContain('href="/rfc/0136-trailmap"');
  });

  it("drops the packages cluster tag on the Packages tab, where every row has it", async () => {
    await Rfc.create({ id: "0301-pg", status: "backlog", title: "pg", clusters: ["packages", "db"] });
    const tc = await controllerTestCase(RfcPagesController);
    await tc.get("index", { params: { status: "backlog" } });
    expect(tc.response.body).not.toContain('<span class="tag">packages</span>');
    expect(tc.response.body).toContain('<span class="tag">db</span>');
  });

  it("keeps the packages cluster tag on every other tab", async () => {
    await Rfc.create({ id: "0302-pkg-work", status: "active", title: "pkg work", clusters: ["packages"] });
    const tc = await controllerTestCase(RfcPagesController);
    await tc.get("index", { params: { status: "active" } });
    expect(tc.response.body).toContain('<span class="tag">packages</span>');
  });
});

describe("RfcPagesController#index, geared", () => {
  it("cuts the sorted tab to the first gear and links page 2, keeping the tab and sort", async () => {
    const extra = GEARS[0]! + 2;
    for (let n = 0; n < extra; n += 1) {
      await Rfc.create({ id: `9${String(n).padStart(3, "0")}-paged`, status: "draft", title: `Paged ${n}` });
    }
    const index = async (params: Record<string, string>) => {
      const tc = await controllerTestCase(RfcPagesController);
      await tc.get("index", { params });
      return tc.response.body;
    };
    const rows = (body: string) => [...body.matchAll(/class="row-title" href="\/rfc\/([^"]+)"/g)].map((m) => m[1]);

    const first = await index({ status: "draft", sort: "id" });
    expect(rows(first)).toHaveLength(GEARS[0]!);
    expect(first).toMatch(/rel="next" href="\/rfcs\?[^"]*page=2/);
    expect(first).toMatch(/rel="next" href="[^"]*sort=id/);
    expect(first).toMatch(/rel="next" href="[^"]*status=draft/);

    const second = await index({ status: "draft", sort: "id", page: "2" });
    const all = [...rows(first), ...rows(second)];
    expect(new Set(all).size).toBe(all.length);
    expect(all.length).toBeGreaterThanOrEqual(extra);
  });
});
