import { ExceptionWrapper } from "@blazetrails/actionpack";
import { include } from "@blazetrails/activesupport";
import { Trails } from "@blazetrails/trailties";
import { ApplicationController } from "./application-controller.ts";
import { LoopbackOnly } from "./concerns/loopback-only.ts";
import { Event } from "../models/event.ts";
import { snapshot } from "../models/snapshot.ts";

/**
 * The loopback JSON API's base: `/stories/*`, the mutation verbs, the two
 * read models, and the `/up/ready` and `/up/deep` probes. Its clients are the tasks CLI and ringo's Go process, and both
 * parse every answer as JSON.
 *
 * A 500 HERE IS JSON, AND THAT IS A DECISION. trailmap is not `apiOnly`, so
 * since trails#7777 `DebugExceptions` follows Rails' `render_exception` and
 * answers an unhandled error with the HTML debug page (plain text for XHR)
 * whatever the client asked for — right for a page, and an unparseable body
 * for these two clients. So the API rescues its own errors, as a Rails API
 * mounted in a full application does, and the pages keep the framework's page.
 *
 * ONLY a 500. `Error` is the widest class `rescueFrom` can match (see
 * HealthController), and a handler runs before the framework maps an error to
 * a status — so one that answered everything would turn `RecordNotFound`'s
 * 404 and `ParameterMissing`'s 400 into 500s. Whatever `rescueResponses`
 * gives another status is raised again, and reaches that mapping untouched.
 */
export class ApiController extends ApplicationController {
  static {
    include(this, LoopbackOnly);
    // The API's callers are the CLI and ringo, not someone at a page.
    this.skipAroundAction(":_logAction");
    // The CLI posts JSON with no session, so it has no token to send.
    this.skipForgeryProtection();
    this.rescueFrom(Error, { with: "_renderServerError" });
  }

  /**
   * Run `render`, which answers as JSON, and keep the body it rendered until
   * `tasks.db` changes. For an answer that is a whole table: encoding one costs
   * as much as reading it. What is kept is the text the first render produced.
   *
   * The action makes the `render({ json })` call itself, and the kept text goes
   * out as a `body`, so that the OpenAPI generator reads one answer, typed.
   */
  protected async _renderKept(name: string, render: () => Promise<void>): Promise<void> {
    let rendered = false;
    const body = await snapshot(Event, name, async () => {
      rendered = true;
      await render();
      return String(this.response.body);
    });
    if (!rendered) await this.render({ body, contentType: "application/json" });
  }

  private async _renderServerError(error: Error): Promise<void> {
    if (new ExceptionWrapper(error).statusCode !== 500) throw error;
    // The rescue keeps the error from reaching the middleware that would have
    // logged it, so it is logged here. The message goes in the body too: the
    // audience is loopback only, and it is what the CLI prints.
    ApiController.logger?.error(`${error.name}: ${error.message}\n${error.stack ?? ""}`);
    // Nor does it reach the error reporter, so report it too.
    // Handled, because it was rescued; severity "error" all the same, since the
    // reporter would otherwise file a handled error as a warning.
    Trails.error.report(error, { handled: true, severity: "error", source: "api" });
    await this.render({
      json: { error: "internal_server_error", message: error.message },
      status: 500,
    });
  }
}
