import { ConnectionNotEstablished } from "@blazetrails/activerecord";
import { ApplicationController } from "./application-controller.ts";
import { UiAction } from "../models/ui-action.ts";
import { pagerFor, requestedPage } from "../models/concerns/pager.ts";

type Kind = keyof typeof UiAction.KINDS;
const KINDS = Object.keys(UiAction.KINDS) as Kind[];

/**
 * `/log` — every action taken through the pages, newest first: the rows
 * `ActionLog` writes around each state-changing page request, a tab per kind.
 */
export class LogsController extends ApplicationController {
  async index(): Promise<void> {
    const requested = String(this.params.get("kind") ?? "");
    const kind: Kind = (KINDS as string[]).includes(requested) ? (requested as Kind) : "all";
    const href = (k: Kind, page = 1) => {
      const query = [k === "all" ? "" : `kind=${k}`, page > 1 ? `page=${page}` : ""].filter(Boolean).join("&");
      return query ? `${this.logPath()}?${query}` : this.logPath();
    };
    let counts: number[];
    try {
      counts = await Promise.all(KINDS.map(async (k) => Number(await UiAction.ofKind(k).count())));
    } catch (error) {
      // No hub configured, or one that is down (`DatabaseConnectionError`), as the twin rescues.
      if (!(error instanceof ConnectionNotEstablished)) throw error;
      await this.render({ locals: { actions: [], tabs: [], pager: pagerFor(0, 1, () => ""), connected: false, kind } });
      return;
    }
    const tabs = KINDS.map((k, i) => ({ href: href(k), label: UiAction.KINDS[k].label, count: counts[i], active: k === kind }));
    const pager = pagerFor(counts[KINDS.indexOf(kind)], requestedPage(this.params.get("page")), (page) => href(kind, page));
    const actions = pager.total === 0
      ? []
      : await UiAction.ofKind(kind, UiAction.newestFirst()).offset(pager.from - 1).limit(pager.to - pager.from + 1).toArray();
    await this.render({ locals: { actions, tabs, pager, connected: true, kind } });
  }
}
