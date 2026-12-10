import { ExceptionWrapper, type ActionController } from "@blazetrails/actionpack";
import { included } from "@blazetrails/activesupport";
import { UiAction } from "../../models/ui-action.ts";

/** Methods that change nothing, and so are not actions. */
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

type Host = Pick<ActionController.Base, "request" | "response" | "actionName"> & {
  controllerName(): string | null;
};

/**
 * Run one action and record it as a `UiAction` row, which `/log` lists, when
 * it is a state-changing request. An exception is logged with the status the
 * framework will give it (`ExceptionWrapper`: 404 for `RecordNotFound`, 400
 * for `ParameterMissing`, 500 otherwise).
 *
 * A prepended `around_action`, where the Rails twin overrides `process_action` to sit
 * outside `rescue_from`: overriding `processAction` here lists it as an action
 * (rails/DEVIATIONS.md). No page controller here uses `rescueFrom`, so the two
 * log the same status today.
 *
 * Writing the row never fails the action: the action has already happened,
 * and a down hub must not turn a sent message into an error page. The failure
 * goes to the server log instead.
 */
export async function logAction<T>(controller: Host, run: () => Promise<T>): Promise<T> {
  const verb = String(controller.request.method ?? "").toUpperCase();
  if (SAFE_METHODS.has(verb)) return run();
  let raised: unknown = null;
  try {
    return await run();
  } catch (error) {
    raised = error;
    throw error;
  } finally {
    try {
      await UiAction.record({
        actor: String(controller.request.getHeader("HTTP_REMOTE_USER") ?? "").trim() || null,
        verb,
        path: controller.request.fullpath.split("?")[0],
        controller: controller.controllerName() ?? "",
        action: controller.actionName,
        params: controller.request.filteredParameters(),
        status: raised === null ? controller.response.status : new ExceptionWrapper(raised as Error).statusCode,
      });
    } catch (error) {
      (controller.constructor as { logger?: { error(m: string): void } }).logger?.error(
        `ActionLog: could not record ${verb} ${controller.request.fullpath}: ${String(error)}`,
      );
    }
  }
}

/** `prepend_around_action :_log_action` on every page controller; `ApiController` skips it. */
export const ActionLog = {
  [included](base: typeof ActionController.Base): void {
    // Prepended, so it wraps every other callback: a refused CSRF token
    // (`protect_from_forgery`, a before_action) is logged with its 422.
    base.prependAroundAction(":_logAction");
  },

  _logAction(this: Host, next: () => Promise<void>): Promise<void> {
    return logAction(this, next);
  },
};
