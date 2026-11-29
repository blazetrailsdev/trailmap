import type { SafeBuffer } from "@blazetrails/activesupport";
import { ApplicationController } from "./application-controller.ts";
import { Rfc } from "../models/rfc.ts";
import { Story } from "../models/story.ts";
import { StoryDep } from "../models/story-dep.ts";
import { StoryPackage } from "../models/story-package.ts";
import { StoryRfcDep } from "../models/story-rfc-dep.ts";
import { readDocument } from "../models/concerns/document.ts";
import { renderMarkdown } from "../helpers/markdown-helper.ts";
import { shownStoryStatus } from "../models/concerns/effective-status.ts";
import { claimableIn, depHeldIn } from "../models/concerns/ranking.ts";
import {
  BACKLOG_FILTERS,
  isBacklogFilter,
  matchesBacklogFilter,
  orderBacklog,
  type BacklogFilter,
} from "../models/concerns/backlog.ts";
import { storyActions, type StoryActions } from "../models/concerns/story-actions.ts";
import { VerbExit } from "../models/verb-exit.ts";
import { ApplicationRecord } from "../models/application-record.ts";
import { daysSince } from "../models/concerns/elapsed.ts";
import { pagerFor, requestedPage } from "../models/concerns/pager.ts";
import { depGraphFor } from "../models/concerns/dep-graph.ts";

/**
 * Rows to a page. A hundred is a screenful of scanning with the page still
 * under 150 KB; the Closed tab at one page was 2,482 rows and 3.9 MB, and
 * grows with every story that ships.
 */
export const BACKLOG_PAGE_SIZE = 100;

/** The tab captions, which are not all the filter's own name. */
const BACKLOG_TAB_LABELS: Record<BacklogFilter, string> = {
  open: "Open",
  done: "Closed",
  ready: "Ready",
  draft: "Draft",
  blocked: "Blocked",
  icebox: "Icebox",
};

/** One row of the backlog list, assembled in the controller — a `.tse` cannot. */
export interface BacklogRow {
  id: string;
  title: string;
  status: string;
  rfcId: string;
  /**
   * The row prints it only when it is non-zero: ringo's backlog draws the
   * estimate under `if (s.est_loc)`, so an authored `est-loc: 0` reads the
   * same as none.
   */
  estLoc: number | null;
  cluster: string | null;
  assignee: string | null;
  /**
   * The PR number, shown as `#N` linking to the story page rather than out to
   * GitHub. That is ringo's own link (webhook/backlog.go:292, btwebooks
   * `7897c57`) and it is deliberate on both sides: the
   * database stores a bare integer, and nothing in it names the repo — a
   * story's PR can be against trails, trailmap or tasks, so there is no host
   * or owner/name to build a GitHub URL from without guessing one. The story
   * page is the page that does know, and it is one hop from here.
   */
  /** `repo#N`, e.g. `trails#7228`. */
  pr: string | null;
  /** 0-based place in the ready queue, or null when the queue does not hold it. */
  queuePos: number | null;
  priority: number | null;
  priorityInherited: boolean;
  packages: string[];
  packagesInherited: boolean;
  icebox: boolean;
  staleDays: number | null;
}

/** One dependency and the status that decides whether it still gates. */
export interface DepRow {
  id: string;
  /** "" when the id resolves to nothing — an unknown dep, not a satisfied one. */
  status: string;
}

/**
 * `/story/<id>` — the story show page, ported from ringo's `HandleStoryPage`
 * (`webhook/story.go:100`).
 *
 * The metadata, the deps with the statuses that gate them, and the rendered
 * markdown. The buttons are ported: the lifecycle verbs run here, and "Spawn
 * worker" is ringo's dispatch, relayed by `app/assets/javascripts/rfc-actions.js`
 * through `fleet/control`. Left behind: the PR body, the event log and the
 * spawn history, which are ringo's local artifacts.
 *
 * Packages fall back to the parent RFC's when the story declares none, which
 * is what ringo does (`webhook/story.go:161`) and what the ready queue
 * assumes — a story with no `packages:` inherits its RFC's, so showing an
 * empty list here would contradict the queue.
 */
export class StoryPagesController extends ApplicationController {
  /**
   * `/backlog` — the story list, server-rendered.
   *
   * Like `/rfcs`, ringo prints a shell and assembles this in the browser from
   * `/spawnloop/backlog` (`HandleBacklogPage`, webhook/spawnloop.go:2642), so
   * the port is of `draw()`: the tab predicates, the ordering, the queue
   * positions and the effective priority/packages labels. The tabs become
   * links (`/backlog?filter=ready`) for the reason given on the RFC list.
   *
   * The queue is `claimableIn`, the function behind `Story.claimable()`, NOT a
   * second ranking written for this page. It runs here over
   * `Story.rankingOutline()`, the same snapshot with four plucked columns for
   * each story in place of the record, which is all it reads; the records are
   * loaded only for the tab being shown. It is the port `pnpm gate` proves
   * byte-identical to the CLI, and a
   * page that ordered the queue its own way would be advertising a pick order
   * no agent actually follows.
   *
   * Left behind: the refine button (a write, and ringo's own dispatch), and
   * two facts about the LOOP rather than the work — whether it is running,
   * and the over-LOC label, whose ceiling is `sl.cfg.MaxLOC`. Neither is in
   * this database, and ringo's two sources for them cannot be read while a
   * page renders: `/spawnloop/config` computes the next bundle and took
   * 2.0–2.4s (measured 2026-10-12), and `/spawnloop/backlog` is 3MB. They
   * are carried when the loop's configuration has a cheap, named home, and
   * not as a number copied here.
   */
  async index(): Promise<void> {
    // The OUTLINE, not the records: the queue's order and every tab's count
    // read four columns of a story, and this page shows one tab of them. The
    // records are loaded below, for the rows that are shown and no others.
    const index = await Story.rankingOutline();
    const queue = claimableIn(index);
    const rfcs = await Rfc.all().toArray();

    const rfcPackages = new Map(rfcs.map((rfc) => [rfc.id, rfc.packages]));
    const queuePos = new Map(queue.map((story, at) => [story.id, at]));

    const requested = String(this.params.get("filter") ?? "");
    const filter: BacklogFilter = isBacklogFilter(requested) ? requested : "open";

    // What the list is over, decided once. Two rules ringo applies before its
    // page ever sees a story, and neither of which the row itself carries:
    //
    //   closed RFCs  `allStories` (webhook/spawnloop.go:1373) drops every story
    //                under a closed RFC — the backlog is work still in play,
    //                and a closed RFC's stories are not.
    //   status       the index carries the EFFECTIVE status, so a `ready` story
    //                under a non-active RFC counts as a draft here exactly as
    //                it does in the queue, the `list` verb and the JSON.
    //                Reading the stored status instead put stories on the Ready
    //                tab that nothing could ever claim.
    //   blocked      a `ready` story the queue holds on an unfinished dep is
    //                shown `blocked` (`shownStoryStatus`), as ringo's backlog
    //                shows it, so the Ready tab is only what can be picked.
    const held = depHeldIn(index);
    const listed = index.stories
      .filter((story) => index.rfcStatus.get(story.rfc_id) !== "closed")
      .map((story) => ({
        id: story.id,
        rfc_id: story.rfc_id,
        status: String(shownStoryStatus(index.rfcStatus.get(story.rfc_id), story.status, held.has(story.id))),
      }));

    // Every tab count comes from the SAME predicate that fills its list, so a
    // tab can never advertise a number its own list does not hold — ringo's
    // rule, which it applies to Open, Draft and Icebox and to which the other
    // three are equivalent (their predicate is an exact status match).
    const tabs = BACKLOG_FILTERS.map((key) => ({
      key,
      label: BACKLOG_TAB_LABELS[key],
      count: listed.filter((s) => matchesBacklogFilter(s, key, index.rfcStatus)).length,
      href: this.backlogPath({ filter: key }),
      active: key === filter,
    }));

    const shown = orderBacklog(
      listed.filter((s) => matchesBacklogFilter(s, filter, index.rfcStatus)),
      queuePos,
    );

    // One page of the tab. The tab is ordered and counted whole, above, from
    // the outline; only then is it cut, so a row's queue position and the
    // tab's count are facts about the whole tab and not about this page. A
    // page past the end is the last page, not an empty one: a bookmarked
    // `page=9` should not go blank because stories shipped.
    const pager = pagerFor(
      shown.length,
      BACKLOG_PAGE_SIZE,
      requestedPage(this.params.get("page")),
      (page) => this.backlogPath({ filter, page }),
    );
    const onPage = shown.slice(pager.from === 0 ? 0 : pager.from - 1, pager.to);

    const records = new Map<string, Story>();
    for (const story of await Story.where({ id: onPage.map((l) => l.id) }).toArray()) {
      records.set(story.id, story);
    }
    // A story deleted between the outline and this load has no row to draw;
    // the next request's counts will agree with its list again.
    const drawn = onPage.flatMap((listing) => {
      const story = records.get(listing.id);
      return story === undefined ? [] : [{ listing, story }];
    });

    await this.render({
      locals: {
        filter,
        tabs,
        pager,
        queueSize: queue.length,
        showQueueHelp: filter === "open" || filter === "ready",
        rows: drawn.map(({ listing, story }): BacklogRow => {
          const own = index.packages.get(story.id) ?? [];
          const packagesInherited = own.length === 0;
          // Effective priority and effective packages, both own-then-parent:
          // the number the ready queue actually ranks by is
          // `effectivePriority`, so showing the story's bare `priority` would
          // contradict the queue this very page is ordered by.
          const inheritedPriority = index.rfcPriority.get(story.rfc_id);
          const priorityInherited = story.priority === null && inheritedPriority !== undefined;
          return {
            id: story.id,
            title: story.title ?? story.id,
            status: listing.status,
            rfcId: story.rfc_id,
            estLoc: story.est_loc,
            cluster: story.cluster,
            assignee: story.assignee,
            pr: story.pr,
            queuePos: queuePos.get(story.id) ?? null,
            priority: story.priority ?? inheritedPriority ?? null,
            priorityInherited,
            packages: packagesInherited ? (rfcPackages.get(story.rfc_id) ?? []) : own,
            packagesInherited,
            // The Icebox TAB's own predicate, not a copy of it. Spelling the
            // rule out here as `iceboxed(...) && status !== "done"` was the
            // same two clauses in a second place, and the module exists so
            // this rule has exactly one home — the label a row wears and the
            // tab that would collect it cannot now disagree about what iced
            // means.
            icebox: matchesBacklogFilter(listing, "icebox", index.rfcStatus),
            staleDays: daysSince(story.updated_on),
          };
        }),
      },
    });
  }

  async show(): Promise<void> {
    await this._renderShow(String(this.params.get("id") ?? ""), null, 200);
  }

  /** `POST /story/<id>/ready` — `status-set <id> ready --from draft`, ringo's `HandleStoryReady`. */
  async markReady(): Promise<void> {
    await this._act("ready", (story) => Story.statusSetAll([story.id], "ready", { from: "draft" }));
  }

  /** `POST /story/<id>/draft` — `status-set <id> draft`, offered on a ready or blocked story. */
  async backToDraft(): Promise<void> {
    await this._act("draft", (story) => {
      if (story.status === null) throw new VerbExit(1, `${story.id} has no known status, nothing changed`);
      return Story.statusSetAll([story.id], "draft", { from: story.status });
    });
  }

  /** `POST /story/<id>/top` — `priority <id> 0`, ringo's `HandleStoryTop`. */
  async topQueue(): Promise<void> {
    await this._act("top", (story) => story.prioritySet(0));
  }

  /** `POST /story/<id>/block` — `block <id> <reason>`, the refusal `MutationsController#block` gives. */
  async blockStory(): Promise<void> {
    const reason = String(this.params.get("reason") ?? "").trim();
    await this._act("block", (story) => {
      if (reason === "") throw new VerbExit(1, "block requires a reason");
      return story.block(reason);
    });
  }

  /** `POST /story/<id>/close` — `close <id> <reason>`; the model refuses a blank reason. */
  async closeStory(): Promise<void> {
    const reason = String(this.params.get("reason") ?? "");
    await this._act("close", (story) => story.close(reason));
  }

  /** `POST /story/<id>/release` — `release <id>`. */
  async releaseClaim(): Promise<void> {
    await this._act("release", (story) => Story.releaseAll([story.id]));
  }

  /**
   * One button's POST. Only what the page offers runs, as `RfcPagesController#move`
   * refuses a move it does not list; the rest of the rules are the verb's. A
   * verb that lands redirects (303), and a refusal renders on the page.
   */
  private async _act(action: keyof StoryActions, verb: (story: Story) => Promise<unknown>): Promise<void> {
    const id = String(this.params.get("id") ?? "");
    const story = await Story.findBy({ id });
    if (story === null) return this._renderShow(id, null, 404);
    if (!storyActions(story.status, story.priority)[action]) {
      return this._renderShow(id, `story ${id} is "${story.status}"; cannot ${action} it`, 409);
    }
    try {
      await ApplicationRecord.transaction(() => verb(story));
    } catch (error) {
      if (!(error instanceof VerbExit)) throw error;
      return this._renderShow(id, error.message, error.code === 1 ? 422 : 409);
    }
    await this.redirectTo(this.storyPath(id), { status: 303 });
  }

  private async _renderShow(id: string, refusal: string | null, code: number): Promise<void> {
    const story = id === "" ? null : await Story.findBy({ id });
    if (story === null) {
      await this._renderPage(
        { id, story: null, rfc: null, deps: [], rfcDeps: [], packages: [], inherited: false, graph: null, refusal },
        404,
      );
      return;
    }

    // ORDERED BY ROWID, all three. `story_deps`, `story_rfc_deps` and
    // `story_packages` carry no ordering column: rowid IS the order the story's
    // frontmatter listed them in, which is the order ringo shows
    // (`tasksGroupBy`, webhook/tasksdb.go:306, whose queries say `ORDER BY
    // rowid` for exactly this reason) and the order the author wrote.
    //
    // Unordered, SQLite answers a `story_id =` filter from the index and hands
    // back the rows sorted by the indexed columns — alphabetically by dep id.
    // That reads as a deliberate ordering and is an accident of the query plan;
    // `pnpm gate:pages` found it on 35 stories. `Story.rankingIndex` asks
    // for rowid order too, now that it plucks: a pluck of an indexed pair can
    // be answered from the index just the same.
    const [rfc, depRows, rfcDepRows, packageRows] = await Promise.all([
      Rfc.findBy({ id: story.rfc_id }),
      StoryDep.where({ story_id: id }).order({ rowid: "asc" }).toArray(),
      StoryRfcDep.where({ story_id: id }).order({ rowid: "asc" }).toArray(),
      StoryPackage.where({ story_id: id }).order({ rowid: "asc" }).toArray(),
    ]);

    let packages = packageRows.map((row) => row.package);
    let inherited = false;
    if (packages.length === 0 && rfc !== null) {
      packages = rfc.packages;
      inherited = packages.length > 0;
    }

    // The dep statuses and the document are independent of each other, and the
    // document read is disk. Issued together so the page costs one round of
    // waiting rather than three.
    const [deps, rfcDeps, doc, graph, held] = await Promise.all([
      storyStatusesFor(depRows.map((row) => row.depends_on_id)),
      rfcStatusesFor(rfcDepRows.map((row) => row.rfc_id)),
      readDocument(story.file_path),
      depGraphFor(id),
      Story.depHeldIds([id]),
    ]);

    await this._renderPage(
      {
        id,
        story,
        rfc,
        // The status the page's own header pill shows: the EFFECTIVE one, the
        // rule written out in `app/views/shared/_status-badge`. The pill was
        // the last page still showing the authored status, which had a story
        // read `ready` here and `draft` on its own RFC's page.
        shownStatus: shownStoryStatus(rfc?.status ?? null, story.status, held.has(id)) ?? "",
        // ringo's pill names WHY a ready story reads blocked (story.go:213).
        heldLabel: shownStoryStatus(rfc?.status ?? null, story.status, false) === "ready" && held.has(id)
          ? "blocked on deps"
          : null,
        deps,
        rfcDeps,
        graph,
        packages,
        inherited,
        body: doc.markdown === "" ? null : renderMarkdown(doc.markdown),
        error: doc.error,
        actions: storyActions(story.status, story.priority),
        refusal,
      },
      code,
    );
  }

  /** Named for the same reason as the RFC page's — see `_renderPage` there. */
  private async _renderPage(locals: Record<string, unknown>, status: number): Promise<void> {
    // A `string`, not the literal: trails-tsc-views goes strict on every view
    // once all of the app's `render` sites resolve, and then types a view fed
    // by instance assigns (audits, repo-*) as `never`. Removed by trails story
    // `tsc-views-strict-mode-misses-instance-assigns`.
    const action: string = "show";
    await this.render({
      action,
      locals: {
        body: null as SafeBuffer | null,
        error: "",
        shownStatus: "",
        heldLabel: null,
        actions: null as StoryActions | null,
        ...locals,
      },
      status,
    });
  }
}

/**
 * `ids` paired with their statuses, in the order given. One query for the
 * batch: a dep list is short, but the page has two of them and a per-id find
 * turns a link list into a query loop.
 *
 * This one is for RFC deps. An RFC's status has no override — nothing sits
 * above an RFC to downgrade it — so what is stored is what is shown; see the
 * rule in `app/views/shared/_status-badge`.
 */
async function rfcStatusesFor(ids: string[]): Promise<DepRow[]> {
  if (ids.length === 0) return [];
  const found = new Map<string, string>();
  for (const rfc of await Rfc.where({ id: ids }).toArray()) {
    found.set(rfc.id, String(rfc.status ?? ""));
  }
  return ids.map((id) => ({ id, status: found.get(id) ?? "" }));
}

/**
 * The same, for STORY deps, and therefore through `effectiveStoryStatus`.
 *
 * A dep badge is read as "does this still gate me?", which is the question the
 * ready queue answers, so it has to be the effective status the queue ranks —
 * a dep sitting `ready` under a draft RFC gates for as long as that RFC stays
 * a draft, and a badge saying `ready` claims the opposite. The one rule, in
 * `app/views/shared/_status-badge`.
 *
 * That costs a second query, for the deps' parent RFCs. It is issued only when
 * there are deps whose RFCs are not already loaded, and both are `where({ id:
 * [...] })` over a handful of ids.
 */
async function storyStatusesFor(ids: string[]): Promise<DepRow[]> {
  if (ids.length === 0) return [];
  const [stories, held] = await Promise.all([Story.where({ id: ids }).toArray(), Story.depHeldIds(ids)]);
  const rfcIds = [...new Set(stories.map((story) => story.rfc_id))];
  const rfcStatus = new Map<string, string | null>();
  for (const rfc of await Rfc.where({ id: rfcIds }).toArray()) {
    rfcStatus.set(rfc.id, rfc.status);
  }
  const found = new Map<string, string>();
  for (const story of stories) {
    // `?? null` rather than `?? ""`: an unknown parent RFC is not active, so
    // the override applies to it exactly as a draft one — which is also what
    // the ready queue does with an orphan.
    found.set(
      story.id,
      String(shownStoryStatus(rfcStatus.get(story.rfc_id) ?? null, story.status, held.has(story.id)) ?? ""),
    );
  }
  return ids.map((id) => ({ id, status: found.get(id) ?? "" }));
}
