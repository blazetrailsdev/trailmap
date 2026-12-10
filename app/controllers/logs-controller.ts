import { ConnectionNotDefined } from "@blazetrails/activerecord";
import { ApplicationController } from "./application-controller.ts";
import { UiAction } from "../models/ui-action.ts";
import { pagerFor, requestedPage } from "../models/concerns/pager.ts";

/**
 * `/log` — every action taken through the pages, newest first: the rows
 * `ActionLog` writes around each state-changing page request.
 */
export class LogsController extends ApplicationController {
  async index(): Promise<void> {
    let total: number;
    try {
      total = Number(await UiAction.count());
    } catch (error) {
      if (!(error instanceof ConnectionNotDefined)) throw error;
      await this.render({ locals: { actions: [], pager: pagerFor(0, 1, () => ""), connected: false } });
      return;
    }
    const pager = pagerFor(total, requestedPage(this.params.get("page")), (page) => `${this.logPath()}?page=${page}`);
    const actions = pager.total === 0
      ? []
      : await UiAction.newestFirst().offset(pager.from - 1).limit(pager.to - pager.from + 1).toArray();
    await this.render({ locals: { actions, pager, connected: true } });
  }
}
