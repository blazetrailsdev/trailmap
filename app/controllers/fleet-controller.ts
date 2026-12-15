import { ringoFailure } from "../../lib/ringo-failure.ts";
import { cachedRingoRead, clearRingoReadCache } from "../../lib/ringo-read-cache.ts";
import { ApplicationController } from "./application-controller.ts";
import { agentSetupQuery, externalReviewQuery, FLEET_CONTROLS, FLEET_READS, REPO_READS, repoQuery, isPaneId, isScreenHash, paneKeysProblem, paneMessageProblem } from "../../config/fleet.ts";
import { Setting } from "../models/setting.ts";
import { isWebSocketRequest, relayEvents, type RelaySocket } from "../../lib/fleet-relay.ts";
import {
  FLEET_STORIES_MAX_REFS,
  storiesForIds,
  storiesForPrs,
  storiesMatching,
} from "../models/concerns/fleet-stories.ts";
import { searchPhrase } from "../models/concerns/search.ts";
import { previewPr } from "../../config/preview.ts";

/** A PR ref as the tasks database writes `stories.pr`: `repo#N`. */
const PR_REF = /^[A-Za-z0-9_.-]+#[0-9]{1,10}$/;

/**
 * How long ringo has to answer a control. A merge waits on GitHub, so this is
 * generous; without it a hung ringo holds the request, and the button, forever.
 */
export const CONTROL_TIMEOUT_MS = 30_000;

/**
 * How long ringo has to answer for a pane's screen. Far shorter than a
 * control's: the pane page asks every two seconds, and an answer that takes
 * longer than the interval is already stale. A hung ringo should cost the
 * reader one missed frame, not a queue of held requests.
 */
export const SCREEN_TIMEOUT_MS = 1_500;

/**
 * How long ringo has to answer a pane message: one send-keys burst, so far
 * less than a merge, but a person is waiting at the box for the answer.
 */
export const MESSAGE_TIMEOUT_MS = 5_000;

/**
 * How long ringo has to answer for the reviewer list. Between a control's
 * patience and a screen's: the page asks on a slow timer and can live one
 * cycle with yesterday's answer, but a hung ringo must not hold the request
 * long enough for the next poll to pile up behind it.
 */
export const REVIEWERS_TIMEOUT_MS = 5_000;

/**
 * The fleet pages' lines to ringo, all through trailmap.
 *
 * ringo is another origin behind the same SSO, and neither its event stream
 * nor its control endpoints can be reached from a page served here. So the
 * page talks to trailmap, on trailmap's own origin and under trailmap's
 * authentication, and trailmap talks to ringo over the private network.
 *
 * This reverses `docs/fleet-dashboard.md`'s first decision, which kept
 * trailmap off the stream's path. The cost it named is real and accepted: a
 * trailmap restart drops every viewer's socket (the page reconnects), and
 * trailmap holds a connection per viewer.
 */
export class FleetController extends ApplicationController {
  /**
   * `GET /fleet/socket`, as a WebSocket handshake. The connection is taken
   * from the server (`rack.hijack`) and handed to the relay; whatever this
   * action renders after that is discarded by the handler.
   */
  async socket(): Promise<void> {
    // A WebSocket handshake carries the viewer's SSO cookie from ANY page
    // that opens one, and no same-origin policy stops the opener reading the
    // frames. So the handshake has to name this site as its origin, as Action
    // Cable requires of its own (`connection/base.rb`, `allow_request_origin?`,
    // which also answers 404). A missing `Origin` is refused too: every
    // browser sends one on a WebSocket handshake.
    if (this.request.origin == null || this.request.origin !== this.request.baseUrl) {
      await this.render({ plain: "Page not found", status: 404 });
      return;
    }
    const base = await Setting.ringoBase();
    if (base === null) {
      await this.render({ plain: "no ringo origin is configured", status: 503 });
      return;
    }
    const env = this.request.env as Record<string, unknown>;
    const hijack = env["rack.hijack"];
    const request = {
      method: String(env["REQUEST_METHOD"] ?? "GET"),
      url: String(env["REQUEST_URI"] ?? "/"),
      headers: handshakeHeaders(env),
    };
    if (typeof hijack !== "function" || !isWebSocketRequest(request)) {
      await this.render({ plain: "This endpoint speaks WebSocket only", status: 426 });
      return;
    }
    relayEvents(hijack() as RelaySocket, request, `${base}/events`);
    await this.head("ok");
  }

  /**
   * `POST /fleet/control/<ringo path>`: forward one of the page's controls to
   * ringo and answer with ringo's status and text, which is what the button
   * shows.
   *
   * A state-changing request made with the viewer's SSO cookie, so it must
   * come from this page. The framework's forgery protection sees to that
   * before this action runs: `config/application.ts` loads the 8.0 defaults,
   * which turn `default_protect_from_forgery` on for every controller, so a
   * POST needs the page's CSRF token and an `Origin` that matches.
   */
  async control(): Promise<void> {
    if (await this._refusedInPreview()) return;
    const base = await Setting.ringoBase();
    const path = String(this.params.get("path") ?? "");
    if (!FLEET_CONTROLS.includes(path)) {
      await this.render({ plain: "Not a fleet control", status: 404 });
      return;
    }
    if (base === null) {
      await this.render({ plain: "no ringo origin is configured", status: 503 });
      return;
    }

    let query = "";
    if (path === "agent/setup") {
      const name = this.request.queryParameters.name;
      query = agentSetupQuery(typeof name === "string" ? name : "");
      if (query === "") {
        await this.render({ plain: "name is required", status: 400 });
        return;
      }
    }

    const body = this.request.rawPost;
    const contentType = this.request.getHeader("CONTENT_TYPE");
    try {
      const response = await fetch(`${base}/${path}${query}`, {
        method: "POST",
        signal: AbortSignal.timeout(CONTROL_TIMEOUT_MS),
        // rawPost is bytes for a binary body (trails#9191); fetch takes either.
        ...(body === "" ? {} : { body: body as BodyInit }),
        ...(contentType ? { headers: { "content-type": String(contentType) } } : {}),
      });
      // A control changes what the reads report; the page re-reads straight
      // after, and must not be shown the state from before the press.
      clearRingoReadCache();
      await this.render({ plain: await response.text(), status: response.status });
    } catch (error) {
      await this.render(ringoFailure(error, CONTROL_TIMEOUT_MS));
    }
  }

  /**
   * `POST /fleet/pane/<n>/send` with `{ "text": "..." }`: type one line into a
   * live pane, then Enter, through ringo's `POST /pane/<n>/send`.
   *
   * A control in all but its route: the ringo path carries the pane id, so it
   * cannot be a fixed entry in `FLEET_CONTROLS`, and this action builds that
   * one path itself from an id checked with `isPaneId`. Forgery protection
   * covers it as it covers `control`. The text is capped here, at ringo's own
   * limit, so an oversized body never leaves trailmap; what ringo refuses
   * (control characters, an exited pane) comes back as ringo's own text.
   */
  async message(): Promise<void> {
    if (await this._refusedInPreview()) return;
    const id = String(this.params.get("id") ?? "");
    if (!isPaneId(id)) {
      await this.render({ plain: "Not a pane id", status: 400 });
      return;
    }
    const text = this.params.get("text");
    const problem = paneMessageProblem(typeof text === "string" ? text : "");
    if (problem !== null) {
      await this.render({ plain: problem, status: 400 });
      return;
    }
    await this._relayToPane(id, "send", { text });
  }

  /**
   * `POST /fleet/pane/<n>/keys` with `{ "keys": ["Down", "Enter"] }`: press
   * keys in a live pane through ringo's `POST /pane/<n>/keys`, for a TUI
   * prompt a line of text cannot answer. The same terms as `message`; the
   * keys are checked here against ringo's own allowlist.
   */
  async keys(): Promise<void> {
    if (await this._refusedInPreview()) return;
    const id = String(this.params.get("id") ?? "");
    if (!isPaneId(id)) {
      await this.render({ plain: "Not a pane id", status: 400 });
      return;
    }
    const keys = this.params.get("keys");
    const problem = paneKeysProblem(keys);
    if (problem !== null) {
      await this.render({ plain: problem, status: 400 });
      return;
    }
    await this._relayToPane(id, "keys", { keys });
  }

  /**
   * A preview reads ringo through the GET-only `ringo-readonly` proxy
   * (docs/deploy.md), which refuses these POSTs on its own; this says why
   * before a request is made of it, rather than relaying nginx's 403.
   */
  private async _refusedInPreview(): Promise<boolean> {
    if (previewPr() === null) return false;
    await this.render({ plain: "read-only preview: fleet controls are off", status: 403 });
    return true;
  }

  /** POST `body` to ringo's `/pane/<id>/<action>`; 204 stays 204, the rest is ringo's text. */
  private async _relayToPane(id: string, action: string, body: unknown): Promise<void> {
    const base = await Setting.ringoBase();
    if (base === null) {
      await this.render({ plain: "no ringo origin is configured", status: 503 });
      return;
    }
    try {
      const response = await fetch(`${base}/pane/${id}/${action}`, {
        method: "POST",
        signal: AbortSignal.timeout(MESSAGE_TIMEOUT_MS),
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const answer = await response.text();
      if (response.status === 204) {
        await this.head(204);
      } else {
        await this.render({ plain: answer, status: response.status });
      }
    } catch (error) {
      await this.render(ringoFailure(error, MESSAGE_TIMEOUT_MS));
    }
  }

  /**
   * `GET /fleet/reviewers`: ringo's `/reviewer/list`, relayed unchanged.
   *
   * The reviewer of a PR is not in the event envelope -- ringo's own
   * dashboard fetches it separately too (`dashboard.go:904`) -- so the fleet
   * page's reviewer pane rows need a read path of their own. Read-only, and
   * narrower than `control`: one fixed upstream path, no body, no allowlist to
   * keep in step.
   */
  async reviewers(): Promise<void> {
    await this._relayRead("reviewer/list");
  }

  /**
   * The page's other reads -- usage, relayed questions, a reviewer drain's
   * progress -- by the names in `FLEET_READS`, on the same terms as
   * `reviewers`. `agent` is the one query any of them takes, and only
   * `drain-status` takes it (`/reviewer/drain-status?agent=codex`); it is
   * forwarded there alone, and only as a bare word. `external-review` takes
   * `repo` and `pr`, checked by `externalReviewQuery`, and is a 400 without them;
   * the `REPO_READS` take `repo` alone, checked by `repoQuery`.
   */
  async read(): Promise<void> {
    const name = String(this.params.get("name") ?? "");
    if (!Object.hasOwn(FLEET_READS, name)) {
      await this.render({ plain: "Not a fleet read", status: 404 });
      return;
    }
    const agent = String(this.params.get("agent") ?? "");
    if (REPO_READS.includes(name)) {
      const query = repoQuery(String(this.params.get("repo") ?? ""));
      if (query === "") {
        await this.render({ plain: "repo is required", status: 400 });
        return;
      }
      await this._relayRead(FLEET_READS[name] + query);
      return;
    }
    if (name === "external-review") {
      const query = externalReviewQuery(String(this.params.get("repo") ?? ""), String(this.params.get("pr") ?? ""));
      if (query === "") {
        await this.render({ plain: "repo and pr are required", status: 400 });
        return;
      }
      await this._relayRead(FLEET_READS[name] + query);
      return;
    }
    await this._relayRead(FLEET_READS[name] + (name === "drain-status" && /^[a-z]+$/.test(agent) ? `?agent=${agent}` : ""));
  }

  /**
   * `GET /fleet/stories`, the dashboard's read of the tasks database (RFC
   * 0232), in three forms:
   *
   * - `?pr[]=trails%239958&pr[]=…`: each PR ref to every story whose `pr` it is,
   *   of any status, `[]` for a ref nothing names.
   * - `?story[]=<id>&…`: a spawn's story, which has no PR yet, keyed the
   *   same way (a story id never contains `#`), so the page has one decoder.
   *   Both forms may be sent together and answer one map.
   * - `?q=<text>`: at most twenty stories matched on id and title, for the
   *   palette.
   *
   * Lists are `[]` keys, as Rails reads them: the RFC's bare repeated `pr=`
   * keeps only its last value in a params hash. More than a hundred refs is
   * a 400.
   */
  async stories(): Promise<void> {
    this.noStore();
    const q = this.params.get("q");
    if (q != null) {
      const phrase = searchPhrase(q);
      await this.render({ json: phrase === null ? [] : await storiesMatching(phrase) });
      return;
    }
    const refs = listParam(this.params.get("pr"));
    const ids = listParam(this.params.get("story"));
    if (refs.length + ids.length > FLEET_STORIES_MAX_REFS) {
      await this.render({ plain: `at most ${FLEET_STORIES_MAX_REFS} refs per request`, status: 400 });
      return;
    }
    const bad = refs.find((ref) => !PR_REF.test(ref));
    if (bad !== undefined) {
      await this.render({ plain: `not a PR ref: ${bad}`, status: 400 });
      return;
    }
    const [byPr, byId] = await Promise.all([storiesForPrs(refs), storiesForIds(ids)]);
    const answer: Record<string, unknown> = { ...byPr };
    for (const [id, story] of Object.entries(byId)) answer[id] = story === null ? [] : [story];
    await this.render({ json: answer });
  }

  private async _relayRead(path: string): Promise<void> {
    const base = await Setting.ringoBase();
    if (base === null) {
      await this.render({ plain: "no ringo origin is configured", status: 503 });
      return;
    }

    this.noStore();
    try {
      const answer = await cachedRingoRead(`${base}/${path}`, async () => {
        const response = await fetch(`${base}/${path}`, {
          signal: AbortSignal.timeout(REVIEWERS_TIMEOUT_MS),
        });
        return { ok: response.ok, status: response.status, text: await response.text() };
      });
      if (answer.ok) {
        await this.render({ json: answer.text });
      } else {
        await this.render({ plain: answer.text, status: answer.status });
      }
    } catch (error) {
      await this.render(ringoFailure(error, REVIEWERS_TIMEOUT_MS));
    }
  }

  /**
   * `GET /fleet/pane/<n>/screen[?have=<hash>]`: one pane's current screen, as
   * ringo captured and rendered it. ringo owns tmux; this only relays, and
   * answers with ringo's own JSON.
   *
   * `<n>` is the tmux pane id without its `%`, and it is checked as digits
   * before anything is built from it: it becomes a path segment of a request
   * to a process on the private network.
   */
  async screen(): Promise<void> {
    const id = String(this.params.get("id") ?? "");
    if (!isPaneId(id)) {
      await this.render({ plain: "Not a pane id", status: 400 });
      return;
    }
    const have = String(this.params.get("have") ?? "");
    if (!isScreenHash(have)) {
      await this.render({ plain: "Not a screen hash", status: 400 });
      return;
    }
    const base = await Setting.ringoBase();
    if (base === null) {
      await this.render({ plain: "no ringo origin is configured", status: 503 });
      return;
    }

    const query = have === "" ? "" : `?have=${encodeURIComponent(have)}`;
    this.noStore();
    try {
      const response = await fetch(`${base}/pane/${id}/screen${query}`, {
        signal: AbortSignal.timeout(SCREEN_TIMEOUT_MS),
      });
      const text = await response.text();
      if (response.ok) {
        await this.render({ json: text });
      } else if (saysPaneIsGone(text)) {
        // The contract is 200 for a gone pane. A ringo that says the same
        // thing under a 404 is still saying it, and the page must hear
        // "exited" rather than retry a dead pane as an outage forever. A 404
        // WITHOUT that body stays an error: it is what a ringo with no such
        // endpoint answers, for every pane, and those have not exited.
        await this.render({ json: { exists: false } });
      } else {
        await this.render({ plain: text, status: response.status });
      }
    } catch (error) {
      await this.render(ringoFailure(error, SCREEN_TIMEOUT_MS));
    }
  }
}

/** A `[]` param's distinct strings; a lone value counts as a list of one. */
function listParam(value: unknown): string[] {
  const list = Array.isArray(value) ? value : value == null ? [] : [value];
  return [...new Set(list.filter((v): v is string => typeof v === "string" && v !== ""))];
}

/** Whether ringo's body is its gone-pane answer, `{ "exists": false }`, whatever status it came under. */
function saysPaneIsGone(text: string): boolean {
  try {
    const body: unknown = JSON.parse(text);
    return typeof body === "object" && body !== null && (body as { exists?: unknown }).exists === false;
  } catch {
    return false;
  }
}

/** The handshake headers the WebSocket driver reads, lower-cased, from the Rack env. */
function handshakeHeaders(env: Record<string, unknown>): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith("HTTP_") && typeof value === "string") {
      headers[key.slice(5).toLowerCase().replace(/_/g, "-")] = value;
    }
  }
  return headers;
}
