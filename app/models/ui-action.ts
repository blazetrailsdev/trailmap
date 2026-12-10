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
  static async record(input: UiActionInput): Promise<UiAction | null> {
    try {
      return await UiAction.create({ ...input, params: UiAction.keptParams(input.params) });
    } catch (error) {
      if (error instanceof ConnectionNotDefined) return null;
      throw error;
    }
  }
}
