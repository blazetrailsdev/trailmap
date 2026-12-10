import { ConnectionNotDefined } from "@blazetrails/activerecord";
import { Hub } from "./hub.ts";

/** Keys every request carries that say nothing about what was done. */
const NOISE = new Set(["controller", "action", "authenticity_token", "format"]);

/** The longest string kept from one parameter; a pasted transcript is not a log line. */
export const PARAM_MAX_CHARS = 4_000;

/** What `UiAction.record` reads off one finished request. */
export interface UiActionInput {
  actor: string | null;
  verb: string;
  path: string;
  controller: string;
  action: string;
  params: Record<string, unknown>;
  status: number | null;
}

/**
 * One action taken through a page: the `/log` page's row.
 *
 * Written by `ActionLog` (app/controllers/concerns/action-log.ts) around every
 * state-changing page request, never by hand. The params are the request's
 * FILTERED parameters, so a token or password reads `[FILTERED]` here as it
 * does in the server log.
 */
export class UiAction extends Hub {
  declare actor: string | null;
  declare verb: string;
  declare path: string;
  declare controller: string;
  declare action: string;
  declare params: Record<string, unknown>;
  declare status: number | null;
  declare created_at: { utc(): { iso8601(digits?: number): string } };

  /** `/log`'s tabs, in order: each a slice of the log and the SQL that selects it. */
  static readonly KINDS = {
    all: { label: "All", where: null },
    messages: { label: "Messages", where: "(controller = 'fleet' AND action = 'message') OR (controller = 'rfc_sessions' AND action = 'create')" },
    stories: { label: "Stories", where: "controller = 'story_pages'" },
    rfcs: { label: "RFCs", where: "controller = 'rfc_pages'" },
    fleet: { label: "Fleet", where: "controller = 'fleet' AND action IN ('control', 'keys')" },
    failed: { label: "Failed", where: "status >= 400" },
  } as const;

  /** The actions of one `KINDS` tab. */
  static ofKind(kind: keyof typeof UiAction.KINDS) {
    const where = UiAction.KINDS[kind].where;
    return where === null ? this.all() : this.where(where);
  }

  static newestFirst() {
    return this.order({ created_at: "desc", id: "desc" });
  }

  /**
   * The params worth keeping: routing noise dropped, long strings cut, and the
   * copy `wrap_parameters` makes of a JSON body (`fleet: { text }` beside
   * `text`) left out, since every key in it is already at the top level.
   */
  static keptParams(params: Record<string, unknown>): Record<string, unknown> {
    const kept: Record<string, unknown> = {};
    const isWrapperCopy = (value: unknown): boolean =>
      value !== null && typeof value === "object" && !Array.isArray(value) &&
      Object.entries(value).every(([k, v]) => k in params && JSON.stringify(params[k]) === JSON.stringify(v));
    for (const [key, value] of Object.entries(params)) {
      if (NOISE.has(key) || isWrapperCopy(value)) continue;
      kept[key] = typeof value === "string" && value.length > PARAM_MAX_CHARS ? `${value.slice(0, PARAM_MAX_CHARS)}…` : value;
    }
    return kept;
  }

  /**
   * Write one row. A process with no hub connection (most of the suite)
   * records nothing, as `Setting.findByKey` reads nothing; any other fault
   * propagates to the caller, which decides whether a log failure may fail
   * the action.
   */
  static async record(input: UiActionInput): Promise<void> {
    try {
      await UiAction.create({ ...input, params: UiAction.keptParams(input.params) });
    } catch (error) {
      if (!(error instanceof ConnectionNotDefined)) throw error;
    }
  }
}
