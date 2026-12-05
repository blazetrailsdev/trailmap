import { paneMessageProblem } from "../../config/fleet.ts";
import { previewPr } from "../../config/preview.ts";
import { ApplicationController } from "./application-controller.ts";
import { Rfc } from "../models/rfc.ts";
import { RfcSession, RingoRefusal, askRingo } from "../models/rfc-session.ts";

/**
 * The RFC page's Session tab, behind its script: the discussion's state and
 * turns, the message its prompt sends, and the refine and sunset runs ringo has in flight
 * for the RFC. JSON for `rfc-session.js`; the page is `RfcPagesController#discussion`.
 */
export class RfcSessionsController extends ApplicationController {
  /** `GET /rfc/<id>/session/state` — `{ state, pane, sessionId, lastDialogAt, lastScreen, turns }`; `none` before a start. */
  async show(): Promise<void> {
    await this._answering(async (id) => {
      const session = await RfcSession.findBy({ rfc_id: id });
      const turns = session === null ? [] : await session.sync();
      await this.render({ json: this._state(session, turns) });
    });
  }

  /**
   * `POST /rfc/<id>/session/messages` — with no `text`, start the session;
   * with one, type it in, resuming a parked session first.
   */
  async create(): Promise<void> {
    if (previewPr() !== null) {
      await this.render({ plain: "read-only preview: fleet controls are off", status: 403 });
      return;
    }
    await this._answering(async (id) => {
      const text = this.params.get("text");
      if (text == null || text === "") {
        await this.render({ json: this._state(await RfcSession.start(id), []) });
        return;
      }
      const problem = paneMessageProblem(typeof text === "string" ? text : "");
      const session = await RfcSession.findBy({ rfc_id: id });
      if (problem !== null || session === null) {
        await this.render({ plain: problem ?? "start the session first", status: problem ? 400 : 409 });
        return;
      }
      await session.say(String(text));
      await this.render({ json: this._state(session, []) });
    });
  }

  /**
   * `GET /rfc/<id>/spawns` — ringo's `/api/rfc-spawns`: the refine and sunset
   * runs on this RFC, running or just finished. A finished one links the
   * Refinements tab, where its report lands.
   */
  async spawns(): Promise<void> {
    await this._answering(async (id) => {
      const runs = (await askRingo(`api/rfc-spawns?slug=${encodeURIComponent(id)}`)) as Record<string, unknown>[];
      if (!Array.isArray(runs)) throw new RingoRefusal("ringo's list of runs is not a list", 502);
      const report = this.rfcRefinementsPath(id);
      await this.render({ json: runs.map((run) => (run?.state === "done" ? { ...run, report } : run)) });
    });
  }

  /** Run `body` for a known RFC, with ringo's refusals and failures as their own statuses. */
  private async _answering(body: (id: string) => Promise<void>): Promise<void> {
    const id = String(this.params.get("id") ?? "");
    if ((await Rfc.findBy({ id })) === null) {
      await this.render({ plain: "No such RFC", status: 404 });
      return;
    }
    this.noStore();
    try {
      await body(id);
    } catch (error) {
      // askRingo turns every failure of ringo's into a RingoRefusal; anything else is trailmap's own.
      if (!(error instanceof RingoRefusal)) throw error;
      await this.render({ plain: error.message, status: error.status });
    }
  }

  private _state(session: RfcSession | null, turns: unknown[]): Record<string, unknown> {
    if (session === null) return { state: "none", pane: null, sessionId: null, lastDialogAt: null, lastScreen: null, turns };
    return {
      state: session.state,
      pane: session.pane,
      sessionId: session.session_id,
      lastDialogAt: session.last_dialog_at?.utc().iso8601() ?? null,
      // A parked session's last screen; a session with a pane shows the pane itself.
      lastScreen: session.pane === null ? (session.last_screen ?? null) : null,
      turns,
    };
  }
}
