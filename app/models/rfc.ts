import { ApplicationRecord } from "./application-record.ts";
import { daysSince } from "./concerns/elapsed.ts";
import { closedRfcErrors } from "./concerns/semantic-validation.ts";
import { Event } from "./event.ts";
import { Story, nowIso } from "./story.ts";
import { VerbExit } from "./verb-exit.ts";

/**
 * The coder of the JSON array columns (`packages`, `clusters`,
 * `related_rfcs`): `[]` for null and for anything unparseable.
 *
 * `ingest` writes these as text, and `coder: JSON, type: Array` raises on text
 * that is not a JSON array — as Rails' does — which would take a page down
 * over a column nothing renders. A coder is where Rails puts that tolerance.
 */
export const JsonArray = {
  load(value: string | null): string[] {
    if (!value) return [];
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? (parsed as string[]) : [];
    } catch {
      return [];
    }
  },
  dump: (value: string[]): string => JSON.stringify(value),
};

export const RFC_STATUSES = ["draft", "active", "closed", "postponed", "superseded", "backlog"] as const;
export type RfcStatus = (typeof RFC_STATUSES)[number];

/** An RFC the spawn loop skips until a person promotes it, or its stories. */
export interface AwaitingPromotion {
  id: string;
  title: string;
  /** The RFC itself is `draft`: nothing under it can be picked. */
  rfcDraft: boolean;
  /** Its `draft` stories, none of which can be picked either. */
  draftStories: number;
  /** Its `ready` stories that wait on no dep, so only a `draft` RFC holds them; 0 under an active one. */
  heldStories: number;
  /** Days since the RFC was written, or null when it is undated. */
  openDays: number | null;
}

export class Rfc extends ApplicationRecord {
  // A custom attribute type's cast type is invisible to trails-tsc, which types
  // these from their text columns. Story: trails-tsc-type-custom-attribute-casts.
  declare packages: string[];
  declare clusters: string[];
  declare related_rfcs: string[];

  static {
    // Only `/search` reads it, in SQL; a loaded row should not carry 3 KB of markdown.
    this.ignoredColumns = ["body"];
    this.hasMany("stories");
    for (const column of ["packages", "clusters", "related_rfcs"]) {
      this.serialize(column, { coder: JsonArray });
    }
    this.enum("status", {
      draft: "draft",
      active: "active",
      closed: "closed",
      postponed: "postponed",
      superseded: "superseded",
      backlog: "backlog",
    });

    // The RFC-lifecycle half of the semantic rules: a closed RFC may not hold
    // an unfinished story. Like Story's, it runs in the `ingest` context only —
    // the rule is about what the CONTENT asserts, and the auto-close rule
    // (rfc-close.ts) already maintains it on the mutation path.
    this.validate<Rfc>(
      async (rfc) => {
        if (rfc.status !== "closed") return;
        const stories = await rfc.stories.toArray();
        for (const message of closedRfcErrors(rfc, stories)) rfc.errors.add("base", message);
      },
      { on: "ingest" },
    );
  }

  /**
   * `created_on`/`updated_on` are markdown's date-only `created:`/`updated:`
   * fields; `created_at`/`updated_at` are the row timestamps. Hold both
   * touches to the latter — the create touch fills any nil timestamp column,
   * and an Rfc created without `created:` would get an instant there.
   */
  static override timestampAttributesForCreate(): string[] {
    return ["created_at"];
  }

  static override timestampAttributesForUpdate(): string[] {
    return ["updated_at"];
  }

  /**
   * Every RFC waiting on a person, oldest first, undated last: a `draft` one,
   * or an `active` one with `draft` stories. The other statuses are left out
   * on purpose: a `backlog` RFC's drafts are intended, and `postponed` is how
   * an RFC is parked. A count, plucks and `Story.depHeldIds`, never a `Story`
   * record.
   */
  static async awaitingPromotion(): Promise<AwaitingPromotion[]> {
    const [rows, draftCounts] = await Promise.all([
      Rfc.where({ status: ["draft", "active"] }).pluck("id", "title", "status", "created_on"),
      Story.where({ status: "draft" }).group("rfc_id").count(),
    ]);
    const drafts = draftCounts as Map<string, number>;
    const draftIds = rows.filter((row) => Array.isArray(row) && row[2] === "draft").map((row) => String((row as unknown[])[0]));
    const ready = (await Story.where({ status: "ready", rfc_id: draftIds }).pluck("id", "rfc_id")).map((row) => (row as unknown[]).map(String));
    const depHeld = await Story.depHeldIds(ready.map(([id]) => id!));
    const held = new Map<string, number>();
    for (const [id, rfcId] of ready) if (!depHeld.has(id!)) held.set(rfcId!, (held.get(rfcId!) ?? 0) + 1);
    const waiting: { createdOn: string; entry: AwaitingPromotion }[] = [];
    for (const row of rows) {
      if (!Array.isArray(row)) throw new TypeError(`pluck returned a non-row: ${String(row)}`);
      const [id, title, status, created] = row;
      const rfcId = String(id);
      const createdOn = created ? String(created) : "";
      const rfcDraft = status === "draft";
      const draftStories = drafts.get(rfcId) ?? 0;
      if (!rfcDraft && draftStories === 0) continue;
      waiting.push({
        createdOn,
        entry: {
          id: rfcId,
          title: title ? String(title) : rfcId,
          rfcDraft,
          draftStories,
          heldStories: held.get(rfcId) ?? 0,
          openDays: daysSince(createdOn),
        },
      });
    }
    const key = (w: (typeof waiting)[number]): string => `${w.createdOn || "~"} ${w.entry.id}`;
    return waiting.sort((a, b) => (key(a) < key(b) ? -1 : 1)).map((w) => w.entry);
  }

  /**
   * `tasks rfc-priority <rfc> <n|clear>` (tasks/src/verbs.ts `setRfcPriority`):
   * the priority every story without its own inherits in the ready queue.
   * DB-owned, like a story's, so it is a row write and an `rfc-priority`
   * event — the CLI's `updateAll`, which touches no timestamp.
   */
  async prioritySet(priority: number | null): Promise<string> {
    if (priority !== null && (!Number.isSafeInteger(priority) || priority < 0)) {
      throw new VerbExit(1, `priority must be a non-negative integer or "clear"`);
    }
    const label = priority === null ? "(clear)" : String(priority);
    await Rfc.transaction(async () => {
      const written = await Rfc.where({ id: this.id }).updateAll({ priority });
      if (written === 0) throw new VerbExit(1, `no such RFC "${this.id}"`);
      await Event.create({
        at: nowIso(),
        verb: "rfc-priority",
        story_id: null,
        rfc_id: this.id,
        pr: null,
        actor: null,
        detail: JSON.stringify({ arg: label }),
      });
    });
    this.priority = priority;
    this.clearAttributeChange("priority");
    return `rfc-priority ${label}: ${this.id}`;
  }
}
