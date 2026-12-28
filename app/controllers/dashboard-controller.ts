import { ApplicationController } from "./application-controller.ts";
import {
  FLEET_CONTROL_PATH,
  FLEET_READ_PATH,
  FLEET_REVIEWERS_PATH,
  FLEET_SOCKET_PATH,
} from "../../config/fleet.ts";
import { Setting } from "../models/setting.ts";
import { Repository } from "../models/repository.ts";
import { Rfc } from "../models/rfc.ts";

/** The RFCs waiting for promotion shown before the link to the rest. */
const WAITING_SHOWN = 5;

/**
 * `/dashboard` — the fleet dashboard, ported from ringo's `/`.
 *
 * ringo's version is `dashboard.ServeDashboard` (`webhook/dashboard.go:2348`):
 * one constant HTML string with a single `%s` in it. The port splits that into
 * the three things it always was — a controller that reads configuration, a
 * `.tse` that renders the shell, and a script that consumes the SSE envelope.
 *
 * The fleet's rows are not read out of `tasks.db`, and that is the point:
 * they are Go-owned process state (tmux panes, the spawn loop, webhook ingest)
 * which RFC 0136's non-goals keep on Go. trailmap serves the HTML; ringo keeps
 * serving the stream.
 *
 * The one thing read from `tasks.db` is the RFCs waiting for promotion, which
 * is why the loop beside them has nothing to pick. `?waiting=all` lists every
 * one.
 */
export class DashboardController extends ApplicationController {
  async index(): Promise<void> {
    const repos = await Repository.spawnChoices();
    const waiting = await Rfc.awaitingPromotion();
    await this.render({
      locals: {
        repos,
        waiting: this.params.get("waiting") === "all" ? waiting : waiting.slice(0, WAITING_SHOWN),
        waitingTotal: waiting.length,
        missingCheckout: repos.length === 0 ? await Repository.missingCheckout() : null,
        socketPath: FLEET_SOCKET_PATH,
        controlPath: FLEET_CONTROL_PATH,
        reviewersPath: FLEET_REVIEWERS_PATH,
        readPath: FLEET_READ_PATH,
        relayConfigured: (await Setting.ringoBase()) !== null,
      },
    });
  }
}
