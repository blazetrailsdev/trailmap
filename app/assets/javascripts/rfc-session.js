/*
 * The RFC page's Session and Refinements tabs, live: the discussion's turns
 * and state, its message box, and the refine and sunset runs ringo has in
 * flight for the RFC, each with its pane's screen.
 *
 * Nothing here polls for state. It is re-read when ringo's stream
 * (`/fleet/socket`) carries a newer `rfc-*` event for this RFC, when the
 * session's own screen changes, and after a send. Only a pane's screen is
 * asked for on a timer, through the pane page's loop and its `have=<hash>`.
 */
import { paneHref, reconnectDelay } from "./fleet-format.js";
import { POLL_MS, atBottom, screenUrl } from "./pane-format.js";
import { createPaneLoop, paintScreen } from "./pane-loop.js";
import { pageLife } from "./page-life.js";
import { rfcEventMark, runText, sessionLabel, sessionTakesText } from "./rfc-format.js";

const root = document.getElementById("rfcLive");
if (root) live(root.dataset, pageLife());

function live({ slug, spawnsPath, statePath, messagesPath }, life) {
  const byId = (id) => document.getElementById(id);
  const said = (error) => String((error && error.message) || error);
  const loops = new Map();

  /** Follow pane `%n` into `pre`, once; `onChange` hears each new screen. */
  function follow(pane, pre, onChange) {
    if (loops.get(pre)?.pane === pane) return;
    loops.get(pre)?.loop.stop();
    const path = paneHref(pane).replace("/panes/", "/fleet/pane/") + "/screen";
    const loop = createPaneLoop({
      hidden: () => document.hidden,
      async fetchScreen(hash) {
        try {
          const response = await life.fetch(screenUrl(path, hash), { cache: "no-store", signal: AbortSignal.timeout(POLL_MS * 2) });
          if (!response.ok) return { error: (await response.text()).slice(0, 200), status: response.status };
          return { body: await response.json() };
        } catch (error) {
          return { error: said(error) };
        }
      },
      paint(html) {
        if (html === null) return;
        paintScreen(pre, html, atBottom);
        if (onChange) onChange();
      },
    });
    loops.set(pre, { pane, loop });
    life.onEnd(loop.stop);
    loop.start();
  }

  async function readJson(path) {
    try {
      const response = await life.fetch(path, { headers: { Accept: "application/json" }, cache: "no-store" });
      return response.ok ? await response.json() : null;
    } catch {
      return null;
    }
  }

  async function drawSpawns() {
    const runs = await readJson(spawnsPath);
    if (runs === null) return;
    const box = byId("rfcSpawns");
    for (const row of [...box.children]) if (!runs.some((run) => run.pane === row.dataset.pane)) row.remove();
    for (const run of runs) {
      let row = [...box.children].find((el) => el.dataset.pane === run.pane);
      if (!row) {
        row = document.createElement("div");
        row.className = "box rfc-spawn";
        row.dataset.pane = run.pane;
        row.innerHTML = '<div class="box-header"><span class="Label"></span> <a></a></div><pre class="terminal"></pre>';
        box.append(row);
      }
      const done = run.state === "done";
      row.querySelector(".Label").textContent = runText(run);
      row.querySelector("a").textContent = done ? "its report" : "open the pane";
      row.querySelector("a").href = done ? run.report : paneHref(run.pane);
      // A finished run has no pane to read: its row is the link to its report.
      const pre = row.querySelector("pre");
      pre.hidden = done;
      if (done) loops.get(pre)?.loop.stop();
      else follow(run.pane, pre);
    }
  }

  let sending = false;
  let turnsTimer = null;
  let shown = { state: "none", pane: null };

  function paintSession(session) {
    shown = session;
    byId("rfcSessionState").textContent = sessionLabel(session.state);
    byId("rfcSessionState").className = "Label session-" + session.state;
    const link = byId("rfcSessionPane");
    link.hidden = byId("rfcSessionScreen").hidden = !session.pane;
    if (session.pane) {
      link.textContent = "pane " + session.pane;
      link.href = paneHref(session.pane);
      // Claude answers on the screen first; the turns follow it, a beat later.
      follow(session.pane, byId("rfcSessionScreen"), () => {
        turnsTimer ??= life.later(() => ((turnsTimer = null), drawSession()), POLL_MS);
      });
    }
    if (session.turns && session.turns.length > 0) {
      const turns = byId("rfcSessionTurns");
      turns.replaceChildren(
        ...session.turns.map((turn) => {
          const el = document.createElement("div");
          el.className = "session-turn session-" + turn.role;
          el.textContent = turn.text;
          return el;
        }),
      );
      turns.scrollTop = turns.scrollHeight;
    }
    const started = session.state !== "none" && !(session.state === "starting" && !session.pane);
    byId("rfcSessionMessage").disabled = sending || !sessionTakesText(session.state);
    byId("rfcSessionButton").textContent = started ? "Send" : "Start discussion";
    byId("rfcSessionButton").disabled = sending || (started && !sessionTakesText(session.state));
  }

  async function drawSession() {
    if (!statePath || sending) return;
    const session = await readJson(statePath);
    if (session !== null && !sending) paintSession(session);
  }

  async function send(event) {
    event.preventDefault();
    const input = byId("rfcSessionMessage");
    const text = input.disabled ? "" : input.value;
    if (sending || (!input.disabled && text === "")) return;
    sending = true;
    const result = byId("rfcSessionResult");
    result.textContent = "";
    // The answer comes only once the prompt is back, so say so until then.
    const waiting = { parked: "resuming", none: "starting" }[shown.state] || shown.state;
    paintSession({ ...shown, turns: null, state: waiting });
    const meta = document.querySelector('meta[name="csrf-token"]');
    try {
      const response = await life.fetch(messagesPath, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(meta ? { "X-CSRF-Token": meta.content } : {}) },
        body: JSON.stringify({ text }),
      });
      if (!response.ok) throw new Error((await response.text()).slice(0, 300) || "HTTP " + response.status);
      input.value = "";
    } catch (error) {
      result.className = "bad";
      result.textContent = said(error);
    }
    sending = false;
    drawSession();
  }
  if (statePath) life.listen(byId("rfcSessionSend"), "submit", send);

  // ringo's stream, for the mark alone; reconnecting as the dashboard does.
  let mark = null;
  function connect(attempt) {
    const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
    const socket = life.socket(scheme + "//" + window.location.host + "/fleet/socket");
    if (!socket) return;
    let received = false;
    socket.onmessage = (event) => {
      received = true;
      const was = mark;
      try {
        mark = rfcEventMark(JSON.parse(event.data), slug);
      } catch {
        return;
      }
      // The first frame's mark is history the page has just drawn.
      if (was === null || was === mark) return;
      drawSpawns();
      drawSession();
    };
    socket.onclose = () => life.later(() => connect(received ? 0 : attempt + 1), reconnectDelay(received ? 0 : attempt + 1));
  }

  drawSpawns();
  drawSession();
  connect(0);
}
