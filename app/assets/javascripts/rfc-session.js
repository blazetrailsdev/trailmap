/*
 * The RFC page's Session and Refinements tabs, live: the session's pane with
 * its prompt (the first message starts it), and ringo's refine and sunset runs for the RFC with their panes' screens.
 * State is never polled: it is re-read on a newer `rfc-*` event in ringo's
 * stream, on a change of the session's screen, and after a send.
 */
import { paneHref, reconnectDelay } from "./fleet-format.js";
import { POLL_MS, atBottom, screenUrl } from "./pane-format.js";
import { createPaneLoop, linkStories, paintScreen } from "./pane-loop.js";
import { pageLife } from "./page-life.js";
import { fitPrompt, listenPrompts, mountTerm, paintPrompt, paneRelay, postJson } from "./term-input.js";
import { storyBook } from "./term-links.js";
import { rfcEventMark, readScreens, runText, sessionLabel, sessionTakesText, tailLines, writeScreens } from "./rfc-format.js";

const root = document.getElementById("rfcLive");
if (root) live(root.dataset, pageLife());

function live({ slug, spawnsPath, statePath, messagesPath, storiesPath }, life) {
  const byId = (id) => document.getElementById(id);
  const said = (error) => String((error && error.message) || error);
  const loops = new Map();
  const relink = linkStories(storyBook(life.fetch, () => relink(), storiesPath), atBottom);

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
        if (onChange) onChange(html);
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
  let shown = { state: "none", pane: null };
  let stateTimer = null;
  // The first message, while the session it started comes up. A start Claude
  // never comes up for, the server parks (RFC_SESSION_START_TIMEOUT_MS).
  let held = null;
  const screen = byId("rfcSessionScreen");
  const box = screen ? (mountTerm(screen, { id: "rfcSessionMessage", pane: "rfc", label: "Message to the session" }), byId("rfcSessionMessage")) : null;

  // The session's last screen, kept across a park (and a reload): a paused
  // session shows what it last said, not a blank. Polls update it in memory;
  // storage is written only when the pane goes away or the page is hidden,
  // under one key holding the latest few RFCs, each tied to its session id.
  let lastScreen = null;
  const stored = readScreens()[slug];
  let lastScreenFor = stored ? stored.sessionId : null;
  if (stored) lastScreen = stored.html;
  let unsaved = false;
  function keepScreen(html) {
    lastScreen = tailLines(html);
    lastScreenFor = shown.sessionId ?? null;
    unsaved = true;
  }
  function saveScreen() {
    if (!unsaved) return;
    unsaved = false;
    writeScreens({ ...readScreens(), [slug]: lastScreen === null ? undefined : { sessionId: lastScreenFor, html: lastScreen, at: Date.now() } });
  }
  function forgetScreen() {
    if (lastScreen === null && !readScreens()[slug]) return;
    lastScreen = lastScreenFor = null;
    unsaved = true;
    saveScreen();
  }
  life.listen(window, "pagehide", saveScreen);
  life.listen(document, "visibilitychange", () => document.hidden && saveScreen());

  const IDLE_SCREEN = {
    none: "No discussion yet. Type below to start one and talk this RFC’s stories and edits over with an agent.",
    parked: "This session is paused: ringo closed its pane after five idle minutes. Your next message reopens it with the earlier turns intact.",
    starting: "Starting the session…",
    // A `starting` row without a pane: never started, or its start stalled and the server cleared it.
    unstarted: "The session did not come up. Your next message starts it again.",
    resuming: "Reopening the session…",
  };

  // A session no start is under way for: none yet, or a `starting` without a
  // pane (a start ringo refused, or one Claude never came up for).
  const unstarted = (session) => session.state === "none" || (session.state === "starting" && !session.pane);
  // The first message starts the session, so the box takes text whenever no
  // start or resume is under way.
  const takesText = (session) => unstarted(session) || sessionTakesText(session.state);

  function paintSession(session) {
    const lostPane = shown.pane && !session.pane;
    shown = session;
    // A screen from another session, or from before this one started, is not its screen.
    if (unstarted(session) || (lastScreen !== null && session.sessionId && lastScreenFor !== session.sessionId)) forgetScreen();
    else if (lostPane) saveScreen();
    const paused = !session.pane && (session.state === "parked" || session.state === "resuming") && lastScreen !== null;
    byId("rfcSessionState").textContent = sessionLabel(session.state);
    byId("rfcSessionState").className = "Label session-" + session.state;
    const link = byId("rfcSessionPane");
    link.hidden = !session.pane;
    // With no pane to show, the screen says why, and what the next message does.
    if (!session.pane) {
      loops.get(screen)?.loop.stop();
      loops.delete(screen);
      if (paused) paintScreen(screen, lastScreen, atBottom);
      else screen.textContent = session.state === "starting" ? IDLE_SCREEN.unstarted : IDLE_SCREEN[session.state] || IDLE_SCREEN.none;
    }
    screen.classList.toggle("term-idle", !session.pane && !paused);
    screen.classList.toggle("term-paused", paused);
    if (session.pane) {
      link.textContent = "pane " + session.pane;
      link.href = paneHref(session.pane);
      follow(session.pane, screen, (html) => {
        keepScreen(html);
        paintPrompt(box, html);
        // A start or resume ends on the screen first; the state follows it.
        if (!takesText(shown)) stateTimer ??= life.later(() => ((stateTimer = null), drawSession()), POLL_MS);
      });
    }
    box.disabled = sending || held !== null || !takesText(session);
    if (held !== null && !sending && session.state === "live") sendHeld();
    // A held message waits on the state, so read it again until it is live.
    else if (held !== null && session.state === "starting" && session.pane) stateTimer ??= life.later(() => ((stateTimer = null), drawSession()), POLL_MS);
    // A start that ends anywhere else gives the message back, to edit or send again.
    else if (held !== null && !sending) releaseHeld(session);
    // Enter sends what is typed, and a paused session takes a message, so it
    // stays live with no pane; the other keys need a pane to press in.
    const sends = !sending && held === null && takesText(session);
    for (const key of document.querySelectorAll('button[data-term-pane="rfc"]')) {
      key.disabled = !session.pane && !(key.dataset.termKey === "Enter" && sends);
    }
  }

  // Bumped by each start and send: a read begun before one says nothing after it.
  let generation = 0;
  async function drawSession() {
    if (!statePath || sending) return;
    const began = generation;
    const session = await readJson(statePath);
    if (session !== null && !sending && began === generation) paintSession(session);
  }

  /** Type `text` in; ringo answers once the prompt is back, so say so until then. */
  async function say(text) {
    sending = true;
    generation++;
    paintSession({ ...shown, state: shown.state === "parked" ? "resuming" : shown.state });
    const outcome = await postJson(life.fetch, messagesPath, { text });
    sending = false;
    drawSession();
    return outcome;
  }

  /**
   * The first message starts the session. ringo takes text only once Claude
   * is up, so the message waits in the box and goes when the state says live.
   */
  async function start(text) {
    sending = true;
    generation++;
    paintSession({ ...shown, state: "starting" });
    const outcome = await postJson(life.fetch, messagesPath, {});
    sending = false;
    if (outcome.ok) held = text;
    drawSession();
    return outcome.ok ? { ok: true, held: "starting the session; your message goes once it is ready" } : outcome;
  }

  /** Give the held message back, editable, and say why it did not go. */
  function releaseHeld(session) {
    held = null;
    box.disabled = sending || !takesText(session);
    const status = byId("rfcSessionMessage-status");
    status.textContent = unstarted(session)
      ? "the session did not come up; your message is still in the box, and sending it starts the session again"
      : "the session did not come up (" + sessionLabel(session.state) + "); your message is still in the box";
    status.classList.add("bad");
  }

  async function sendHeld() {
    const text = held;
    held = null;
    const outcome = await say(text);
    const status = byId("rfcSessionMessage-status");
    status.textContent = outcome.ok ? "" : outcome.error;
    status.classList.toggle("bad", !outcome.ok);
    if (outcome.ok && box.value.trim() === text) box.value = "";
    fitPrompt(box);
  }

  if (statePath) {
    listenPrompts(root, life, () => ({
      async send(text) {
        if (sending || !takesText(shown)) return { ok: false, error: "the session is " + sessionLabel(shown.state) };
        if (unstarted(shown)) return start(text);
        return say(text);
      },
      // No pane, nothing to press keys in: a bare Enter or arrow does nothing.
      press: paneRelay(shown.pane) ? (key) => postJson(life.fetch, paneRelay(shown.pane).keys, { keys: [key] }) : undefined,
    }));
  }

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
