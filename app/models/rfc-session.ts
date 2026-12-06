import { ApplicationRecord } from "./application-record.ts";
import { ringoFailure } from "../../lib/ringo-failure.ts";
import { Setting } from "./setting.ts";

export const RFC_SESSION_STATES = ["starting", "live", "parked", "resuming"] as const;

/** ringo waits up to 90s for a resumed session's prompt before it types the text. */
export const RFC_SESSION_SEND_TIMEOUT_MS = 120_000;
export const RFC_SESSION_READ_TIMEOUT_MS = 5_000;
/**
 * A start Claude has not written a transcript for by then is not coming up.
 * The row goes back to an unstarted `starting` under a new session id: ringo
 * reuses a live pane for the old id, and `--resume` has no transcript to load.
 */
export const RFC_SESSION_START_TIMEOUT_MS = 180_000;

/** ringo's own refusal, or trailmap's on its behalf: the text and the status to answer with. */
export class RingoRefusal extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export interface SessionTurn {
  role: "user" | "assistant";
  text: string;
}

/** ringo's answer to `path` as JSON; `body` makes it a POST. A non-2xx is a `RingoRefusal`. */
export async function askRingo(path: string, body?: unknown, timeoutMs = RFC_SESSION_READ_TIMEOUT_MS): Promise<unknown> {
  const base = await Setting.ringoBase();
  if (base === null) throw new RingoRefusal("no ringo origin is configured", 503);
  let response: Response;
  let text: string;
  try {
    response = await fetch(`${base}/${path}`, {
      signal: AbortSignal.timeout(timeoutMs),
      ...(body === undefined
        ? {}
        : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    text = await response.text();
  } catch (error) {
    // The timeout this request was given, not the longest one the caller might have used.
    const failure = ringoFailure(error, timeoutMs);
    throw new RingoRefusal(failure.plain, failure.status);
  }
  if (!response.ok) throw new RingoRefusal(text.trim() || `ringo answered ${response.status}`, response.status);
  try {
    return JSON.parse(text);
  } catch {
    throw new RingoRefusal("ringo's answer is not JSON", 502);
  }
}

/** The pane ringo answered a start or a send with; an answer without one is ringo's failure, not a pane. */
function paneIn(answer: unknown): string {
  const pane = (answer as { pane?: unknown } | null)?.pane;
  if (typeof pane !== "string" || pane === "") throw new RingoRefusal("ringo answered without a pane", 502);
  return pane;
}

/** What Claude Code records for a slash command (ringo's `/exit` when it parks): bookkeeping, not dialog. */
const LOCAL_COMMAND = /^<(command-name|command-message|local-command-stdout)>/;

/** The turns in ringo's transcript: its `user` and `assistant` records that carry text and are not `isMeta`. */
export function sessionTurns(records: unknown): SessionTurn[] {
  const turns: SessionTurn[] = [];
  for (const record of Array.isArray(records) ? records : []) {
    const { type, isMeta, message } = (record ?? {}) as { type?: unknown; isMeta?: unknown; message?: { content?: unknown } };
    if ((type !== "user" && type !== "assistant") || isMeta === true) continue;
    const content = message?.content;
    const parts = typeof content === "string" ? [content] : [];
    for (const block of Array.isArray(content) ? content : []) {
      if (block?.type === "text" && typeof block.text === "string") parts.push(block.text);
    }
    const text = parts.join("\n\n").trim();
    if (text !== "" && !LOCAL_COMMAND.test(text)) turns.push({ role: type, text });
  }
  return turns;
}

/**
 * An RFC's discussion with an agent, one per RFC (the Session tab). trailmap
 * owns the Claude session id; ringo owns the tmux pane, parks it after five
 * idle minutes and resumes it with `claude --resume <session_id>` on the next
 * message. `state` is what the tab shows:
 *
 * - `starting`: created, and until Claude has written a transcript; with no
 *   pane it is not started yet (or its start stalled), and a start asks ringo;
 * - `live`: ringo has a pane for it;
 * - `parked`: ringo closed the pane; the transcript is still readable;
 * - `resuming`: a message is waiting on ringo to bring the pane back.
 */
export class RfcSession extends ApplicationRecord {
  static {
    this.validates("rfc_id", { presence: true });
    this.validates("session_id", { presence: true });
    this.validates("state", { inclusion: { in: [...RFC_SESSION_STATES] } });
  }

  /**
   * The RFC's session, started. The row, with its UUID, is saved BEFORE ringo
   * is asked: a start that fails is retried under the same id.
   */
  static async start(rfcId: string): Promise<RfcSession> {
    const mint = (row: RfcSession) => void (row.session_id = crypto.randomUUID());
    const existing = await this.findBy({ rfc_id: rfcId });
    const session = (existing ?? (await this.createOrFindByBang({ rfc_id: rfcId }, mint)))!;
    // Claude refuses a second `--session-id` for an id it has a transcript of: an existing row reads ringo's word first.
    if (existing !== null && session.state === "starting" && session.pane === null) await session.sync();
    if (session.state === "starting" && session.pane === null) {
      const pane = paneIn(await askRingo("rfc-session/start", session.ids()));
      await session.update({ pane, last_dialog_at: new Date() });
    }
    return session;
  }

  /**
   * Type `text` into the session. ringo resumes a parked one first and answers
   * only once its prompt is back, so the row says `resuming` for that long.
   */
  async say(text: string): Promise<void> {
    await this.sync();
    if (this.state === "starting") throw new RingoRefusal("the session is still starting", 409);
    // One send reopens a session: the claim is a single UPDATE, so of two messages at once the second is refused.
    const mine = RfcSession.where({ id: this.id });
    const reopening = this.state !== "live";
    const claimed = !reopening || (await mine.where({ state: "parked" }).updateAll({ state: "resuming", updated_at: new Date() })) === 1;
    if (!claimed) throw new RingoRefusal("an earlier message is still reopening the session", 409);
    try {
      const pane = paneIn(await askRingo("rfc-session/send", { ...this.ids(), text }, RFC_SESSION_SEND_TIMEOUT_MS));
      await mine.updateAll({ pane, state: "live", last_dialog_at: new Date(), updated_at: new Date() });
    } catch (error) {
      if (reopening) await mine.where({ state: "resuming" }).updateAll({ state: "parked", pane: null });
      throw error;
    } finally {
      await this.reload();
    }
  }

  /** Bring the row in step with ringo, and answer the transcript's turns. */
  async sync(): Promise<SessionTurn[]> {
    const query = `slug=${encodeURIComponent(this.rfc_id)}`;
    const status = ((await askRingo(`rfc-session/status?${query}`)) ?? {}) as { state?: unknown; pane?: unknown; sessionId?: unknown; lastScreen?: unknown };
    let turns: SessionTurn[] | null = null;
    try {
      turns = sessionTurns(await askRingo(`rfc-session/transcript?${query}&sessionId=${this.session_id}`));
    } catch (error) {
      // No transcript yet: Claude has not started writing one.
      if (!(error instanceof RingoRefusal) || error.status !== 404) throw error;
    }
    const live = status.state === "live" && status.sessionId === this.session_id && typeof status.pane === "string";
    // A `resuming` that outlived its send is one whose request died.
    const sending = this.state === "resuming" && Date.now() - this.updated_at.getTime() < RFC_SESSION_SEND_TIMEOUT_MS;
    // A `starting` that outlived its start without a transcript is one Claude never came up for.
    const stalled =
      this.state === "starting" && this.pane !== null && turns === null && Date.now() - this.updated_at.getTime() >= RFC_SESSION_START_TIMEOUT_MS;
    if (stalled) {
      await RfcSession.where({ id: this.id, state: "starting", session_id: this.session_id }).updateAll({
        session_id: crypto.randomUUID(),
        pane: null,
        last_screen: null,
        updated_at: new Date(),
      });
      await this.reload();
      return [];
    }
    let state = this.state;
    if (sending) state = "resuming";
    // A pane with no transcript is not a session yet: a start stays `starting` on it.
    else if (live) state = turns === null && this.state === "starting" ? "starting" : "live";
    // A transcript means Claude came up: a start nobody saw live is parked, so the next message resumes it.
    else if (this.state !== "starting" || turns !== null) state = "parked";
    const pane = live ? (status.pane as string) : sending ? this.pane : null;
    // Written only over the state this was read in: a send that claimed the row meanwhile wins.
    // ringo's capture of the pane from just before it parked, kept here so a ringo restart does not lose it.
    const ownScreen = status.sessionId === this.session_id && typeof status.lastScreen === "string" && status.lastScreen !== "";
    const last_screen = !live && ownScreen ? (status.lastScreen as string) : this.last_screen;
    if (state !== this.state || pane !== this.pane || last_screen !== this.last_screen) {
      // A screen alone leaves updated_at, which the send and start timeouts measure from.
      const moved = state !== this.state || pane !== this.pane;
      await RfcSession.where({ id: this.id, state: this.state }).updateAll({ state, pane, last_screen, ...(moved ? { updated_at: new Date() } : {}) });
      await this.reload();
    }
    return turns ?? [];
  }

  private ids(): { slug: string; sessionId: string } {
    return { slug: this.rfc_id, sessionId: this.session_id };
  }
}
