import type { ActionController } from "@blazetrails/actionpack";
import { included } from "@blazetrails/activesupport";
import { UiAction } from "../../models/ui-action.ts";

/** Methods that change nothing, and so are not actions. */
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

type Host = Pick<ActionController.Base, "request" | "response" | "actionName"> & {
  controllerName(): string | null;
};

/**
 * `around_action :log_action`: every state-changing request a page makes is a
 * `UiAction` row, which `/log` lists. Around rather than after, so an action
 * that raises is logged too, with the 500 it becomes.
 *
 * Writing the row never fails the action: the action has already happened,
 * and a down hub must not turn a sent message into an error page. The failure
 * goes to the server log instead.
 */
export const ActionLog = {
  [included](base: typeof ActionController.Base): void {
    base.aroundAction(":_logAction");
  },

  async _logAction(this: Host, next: () => Promise<void>): Promise<void> {
    const verb = String(this.request.method ?? "").toUpperCase();
    if (SAFE_METHODS.has(verb)) return next();
    let failed = false;
    try {
      await next();
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      try {
        await UiAction.record({
          actor: String(this.request.getHeader("HTTP_REMOTE_USER") ?? "").trim() || null,
          verb,
          path: this.request.fullpath.split("?")[0],
          controller: this.controllerName() ?? "",
          action: this.actionName,
          params: this.request.filteredParameters(),
          status: failed ? 500 : this.response.status,
        });
      } catch (error) {
        (this.constructor as { logger?: { error(m: string): void } }).logger?.error(`ActionLog: could not record ${verb} ${this.request.fullpath}: ${String(error)}`);
      }
    }
  },
};
