/*
 * The fleet dashboard's DOM wiring.
 *
 * Everything that decides what the page SAYS lives in `./fleet-format.js`,
 * where it is tested. What is left here is the part that cannot be: opening
 * the stream, and assigning the strings that module returns onto elements the
 * `.tse` rendered.
 *
 * The envelope is `Tracker.ServeEvents` (`webhook/dashboard.go:2383`),
 * unchanged and still served by Go. Nothing here holds state Go does not
 * already hold -- every frame repaints from the envelope, as ringo's does.
 */
import {
  askAnswers,
  isGrooming,
  claudeHasExited,
  CLEAR_FAILED_ID,
  DEFAULT_REPO,
  PALETTE_INPUT,
  BROADCAST_MESSAGE,
  broadcastKey,
  SPAWN_TASK,
  anyFailedSpawn,
  broadcastButtons,
  claudeUsage,
  control,
  codexUsage,
  controlOutcome,
  controlRequest,
  cpuPill,
  drainStatus,
  loopModelsView,
  mainCIByRepo,
  mainCITitle,
  pokeButton,
  queueCard,
  redPanes,
  reconnectDelay,
  pullFailLabel,
  pullFailTitle,
  repoSections,
  reviewersPollOutcome,
  spawnLoopControls,
  spawnLoopView,
  strandedAgents,
  usageScraperPill,
  STATUS_FEEDS,
  statusFeedPill,
  statusSummary,
  agentPill,
  usageSummary,
  visibleSpawns,
} from "./fleet-format.js";
import {
  fixerAnchor,
  frameEvents,
  frameRows,
  sessionKey,
  sentLogEntry,
  sessionList,
  storiesQuery,
  terminalPanes,
  trackPanes,
} from "./fleet-sessions.js";
import { morph } from "./morph.js";
import { atBottom, noticeText, screenUrl } from "./pane-format.js";
import { createPaneLoop, linkStories, paintDrawnEmpty, paintScreen } from "./pane-loop.js";
import { carryTermState, fitPrompt, listenPrompts, paintPrompt, paneRelay, postJson } from "./term-input.js";
import { storyBook } from "./term-links.js";
import {
  paletteActions,
  paletteFlat,
  paletteGroups,
  paletteHtml,
  paletteMove,
  palettePrs,
  paletteSessions,
  paletteStories,
  repoName,
  scopeChips,
} from "./fleet-palette.js";
import { SPAWN_ORDER_KEY, derivedName, modelOptions, moveRepo, orderRepos, repoChips, spawnKey, taskHeight } from "./fleet-spawn.js";
import { pageLife } from "./page-life.js";
import { memory } from "./fleet-memory.js";

const life = pageLife();

const config = document.getElementById("fleetConfig");
const socketPath = (config && config.dataset.socketPath) || "/fleet/socket";
const controlPath = (config && config.dataset.controlPath) || "/fleet/control";
const reviewersPath = (config && config.dataset.reviewersPath) || "/fleet/reviewers";
const readPath = (config && config.dataset.readPath) || "/fleet/read";
const storiesPath = (config && config.dataset.storiesPath) || "/fleet/stories";
const relink = linkStories(storyBook(life.fetch, () => relink(), storiesPath), atBottom);
const transcriptPath = (config && config.dataset.transcriptPath) || "/fleet/transcript";

/**
 * Where a control POST goes: trailmap, which forwards it to ringo. `path` is
 * ringo's own (`/merge-pr`), so the buttons keep naming what they do there.
 */
function ringoUrl(path) {
  return controlPath + path;
}

/**
 * The page's CSRF token, which every control POST has to carry. From the
 * layout's `csrf_meta_tags`, where Rails' own scripts read it.
 */
function csrfHeaders() {
  const meta = document.querySelector('meta[name="csrf-token"]');
  return meta ? { "X-CSRF-Token": meta.content } : {};
}

const byId = (id) => document.getElementById(id);

function setDot(id, on) {
  byId(id).className = "connected " + (on ? "on" : "off");
}

/**
 * ringo's reviewer list, keyed `owner/repo#pr`, or NULL for "no answer yet".
 *
 * Null until the first poll lands, and null for as long as every poll fails.
 * The rows render no reviewer line at all while it is null -- see
 * `reviewerLine`. An empty MAP is a different statement: ringo answered, and
 * nobody is reviewing anything.
 */
let reviewers = memory.reviewerPoll ? memory.reviewerPoll.reviewers : null;
/** The last envelope, so a reviewer answer can repaint without waiting for a frame. */
let lastEnvelope = memory.envelope;
/** The notifications ringo's usage gate is holding, from the usage poll. */
let queue = [];

/*
 * The session list's state beyond the envelope (RFC 0232): what the page has
 * read from trailmap's own data, and what it has recorded since the document
 * loaded. It lives in `fleet-memory.js`, so it lasts the document's life, Drive
 * visits and Back included -- `since` is when the document first showed the
 * dashboard -- and a reload starts it again. Only the terminal screens are
 * this run's, and start empty on each visit.
 */
const ctx = memory.ctx || {
  now: Date.now(),
  fixers: [],
  reviewers: null,
  queue: [],
  stories: {},
  asks: [],
  panes: new Map(),
  open: new Set(),
  log: new Map(),
  steps: new Map(),
  screens: new Map(),
  since: new Date().toISOString(),
};
memory.ctx = ctx;
/** Each expanded session's picked tab -- agent, reviewer or events -- by key. */
ctx.tabs = ctx.tabs || new Map();
// A terminal's screen belongs to its loop, and the loops are this run's.
ctx.screens = new Map();
/** The last frame's rows by key, so the next frame can say what changed. */
let lastRows = memory.lastRows;
/** The rows the palette searches: the last frame's sessions, and its PRs. */
let shownRows = [];
let shownPrs = [];

/** Record what changed between frames into each session's log. */
function record(rows) {
  for (const event of frameEvents(lastRows, rows, ctx)) {
    if (!ctx.log.has(event.key)) ctx.log.set(event.key, []);
    ctx.log.get(event.key).push(event);
  }
  lastRows = memory.lastRows = frameRows(rows, ctx);
}

/*
 * A repaint morphs the list (`morph.js`, Turbo's idiomorph), so a node that did not change --
 * the field being typed in above all -- stays in the page. One that did is
 * replaced, so what the viewer is in the middle of -- a half-typed answer or
 * message, the field with the cursor, a log's scroll -- is still read off
 * before and put back after.
 */
function keepWhileRepainting(host, paint) {
  const kept = [...host.querySelectorAll("[data-keep]")].map((el) => [el.dataset.keep, el.value, el.checked, el]);
  const active = document.activeElement && host.contains(document.activeElement) ? document.activeElement : null;
  const focused = active ? active.dataset.keep : null;
  const selection = focused ? [active.selectionStart, active.selectionEnd] : null;
  const scrolls = [...host.querySelectorAll("[data-log]")].map((el) => [el.dataset.log, el.scrollTop, el.scrollHeight - el.scrollTop - el.clientHeight < 4, el]);
  paint();
  for (const [key, value, checked, was] of kept) {
    const el = host.querySelector('[data-keep="' + CSS.escape(key) + '"]');
    // A node the morph kept still holds its own state; only a replaced one needs it back.
    if (!el || el === was) continue;
    if (el.type === "radio" || el.type === "checkbox") el.checked = checked;
    else el.value = value;
  }
  if (focused) {
    const el = host.querySelector('[data-keep="' + CSS.escape(focused) + '"]');
    // Still focused means the morph kept it, caret and all: leave it be.
    if (el && document.activeElement !== el) {
      el.focus();
      if (selection && selection[0] !== null && el.setSelectionRange) el.setSelectionRange(selection[0], selection[1]);
    }
  }
  // A log opens at its newest entry, and stays there while it is followed.
  // A log the morph drew new is put there now, so it is never painted at the
  // top. One the morph kept still shows its own scroll, so it waits for the
  // next frame: reading `scrollHeight` here laid out the whole page inside the
  // click that opened a row.
  const restore = (el) => {
    const was = scrolls.find(([key]) => key === el.dataset.log);
    el.scrollTop = !was || was[2] ? el.scrollHeight : was[1];
  };
  const keptLogs = [];
  for (const el of host.querySelectorAll("[data-log]")) {
    if (scrolls.some(([, , , node]) => node === el)) keptLogs.push(el);
    else restore(el);
  }
  if (keptLogs.length) requestAnimationFrame(() => keptLogs.forEach(restore));
}

// ---------------------------------------------------------------------------
// An expanded live session's terminal: its worker pane, polled through the
// same screen relay and loop as `/panes/:id`, one loop per pane on screen.
// ---------------------------------------------------------------------------

const terminals = new Map();

async function fetchScreen(pane, hash) {
  const path = "/fleet/pane/" + encodeURIComponent(pane.slice(1)) + "/screen";
  try {
    const response = await life.fetch(screenUrl(path, hash), {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) return { error: (await response.text()).slice(0, 200) || "HTTP " + response.status, status: response.status };
    return { body: await response.json() };
  } catch (error) {
    return { error: error && error.message ? error.message : String(error) };
  }
}

/**
 * Put a loop's answer on the page without repainting the list: the screen
 * into its `<pre>`, the notice beside it, and both into `ctx.screens` so the
 * next repaint draws them again.
 */
function paintTerminal(pane, loop, html) {
  if (terminals.get(pane) !== loop) return;
  const was = ctx.screens.get(pane);
  const notice = noticeText(loop.state, { paused: false });
  const screen = { html: html !== null ? html : was ? was.html : "", notice, bad: !!(loop.state.exited || loop.state.unreachable) };
  ctx.screens.set(pane, screen);
  const pre = document.querySelector('[data-terminal="' + CSS.escape(pane) + '"]');
  if (pre && html !== null) paintScreen(pre, html, atBottom);
  if (html !== null) paintPrompt(document.querySelector('textarea[data-term-input="' + CSS.escape(pane) + '"]'), html);
  const note = document.querySelector('[data-terminal-notice="' + CSS.escape(pane) + '"]');
  if (note) {
    note.textContent = notice;
    note.classList.toggle("bad", screen.bad);
  }
}

/** Start a loop for each terminal now on screen, and stop the rest. */
function syncTerminals() {
  const want = new Set(terminalPanes(shownRows, ctx.open, ctx.tabs, ctx.reviewers));
  for (const [pane, loop] of terminals) {
    if (want.has(pane)) continue;
    loop.stop();
    terminals.delete(pane);
    ctx.screens.delete(pane);
  }
  for (const pane of want) {
    if (terminals.has(pane)) continue;
    const loop = createPaneLoop({
      fetchScreen: (hash) => fetchScreen(pane, hash),
      hidden: () => document.hidden,
      paint: (html) => paintTerminal(pane, loop, html),
    });
    terminals.set(pane, loop);
    life.onEnd(loop.stop);
    loop.start();
  }
}

life.listen(document, "visibilitychange", () => {
  for (const loop of terminals.values()) loop.pollNow();
});

/*
 * A terminal already on the page is its loop's (`paintTerminal`), and the
 * list's morph leaves it alone. Its screen is thousands of spans; walking them
 * on every repaint of the list, to find the same screen the loop already
 * drew, was most of what a frame cost while a row was open. Its attributes
 * still follow the markup. A terminal the
 * morph has not seen before -- a row just opened -- is drawn empty, and
 * `renderSessions` paints the pane's last screen into it.
 */
life.listen(document, "turbo:before-morph-element", (event) => {
  const { currentElement, newElement } = event.detail;
  // What term-input.js set on a terminal after it was drawn stays, for the same pane only.
  if (currentElement instanceof Element && newElement instanceof Element) carryTermState(currentElement, newElement);
  if (!(currentElement instanceof Element) || !currentElement.matches("pre[data-terminal]")) return;
  if (!(newElement instanceof Element) || newElement.dataset.terminal !== currentElement.dataset.terminal) return;
  // Only the screen inside is the loop's; the element's own attributes are
  // still the markup's, so they are brought up to date by hand.
  for (const { name } of [...currentElement.attributes]) if (!newElement.hasAttribute(name)) currentElement.removeAttribute(name);
  for (const { name, value } of newElement.attributes) if (currentElement.getAttribute(name) !== value) currentElement.setAttribute(name, value);
  event.preventDefault();
});

function renderSessions(prs, spawns) {
  ctx.now = Date.now();
  const host = byId("repoSections");
  const sections = repoSections(prs, spawns);
  const clearFailed = control("clear-failed", {}, {
    cls: "spawn-dismiss", id: CLEAR_FAILED_ID, hidden: !anyFailedSpawn(spawns), title: "Dismiss all failed spawns", label: "clear failed",
  });
  const list = sessionList(sections, ctx, { [DEFAULT_REPO]: clearFailed });
  shownRows = list.rows;
  // A tab is remembered only while its session is on the page and expanded.
  const shown = new Set(shownRows.map(sessionKey));
  for (const key of ctx.tabs.keys()) if (!ctx.open.has(key) || !shown.has(key)) ctx.tabs.delete(key);
  shownPrs = prs;
  // Painted inside, so a terminal the morph drew new gets its reader's scroll back on its screen.
  keepWhileRepainting(host, () => {
    morph(host, list.html);
    paintDrawnEmpty(host, ctx.screens, atBottom);
    for (const box of host.querySelectorAll("textarea[data-term-input]")) fitPrompt(box);
  });
  syncTerminals();
  return list.rows;
}

function updateMainCI(failures) {
  const host = byId("mainCIPills");
  host.innerHTML = "";
  mainCIByRepo(failures).forEach((group) => {
    const pill = document.createElement("span");
    pill.className = "pill";
    pill.title = mainCITitle(group);
    // A click goes to the repo's CI fixer row when there is one, else
    // opens the first failing check's run page, when we have a URL.
    const url = group.items.map((f) => f.url).find(Boolean);
    const fixerRow = document.querySelector('[data-fixer="' + fixerAnchor(group.repo.includes("/") ? group.repo : "") + '"]') ||
      [...document.querySelectorAll("[data-fixer]")].find((el) => el.dataset.fixer.endsWith("-" + group.repo.replace(/[^a-zA-Z0-9_-]+/g, "-")));
    if (fixerRow || url) {
      pill.style.cursor = "pointer";
      pill.onclick = () => (fixerRow ? fixerRow.scrollIntoView({ block: "center" }) : window.open(url, "_blank"));
    }
    pill.innerHTML =
      '<span class="connected on" style="background:var(--red)"></span>' +
      '<span class="label"></span>';
    pill.querySelector(".label").textContent = group.repo + " CI: " + group.items.length;
    host.appendChild(pill);
  });
}

function updatePullFail(failures) {
  const pill = byId("pullFailPill");
  if (!failures || !failures.length) {
    pill.style.display = "none";
    return;
  }
  pill.style.display = "";
  const dot = byId("pullFailDot");
  dot.className = "connected on";
  dot.style.background = "var(--red)";
  byId("pullFailLabel").textContent = pullFailLabel(failures);
  pill.title = pullFailTitle(failures);
}

/**
 * One pill per configured long-lived agent, built once and updated in place.
 * A pill that is not fully detected is a control: a click asks ringo to set
 * the agent up (`data-refresh`, handled with the Status box's other pills).
 */
function updateAgents(agents) {
  const host = byId("agentPills");
  (agents || []).forEach((a) => {
    const shown = agentPill(a);
    let pill = byId("agentPill-" + a.name);
    if (!pill) {
      pill = document.createElement("button");
      pill.type = "button";
      pill.className = "pill";
      pill.id = "agentPill-" + a.name;
      pill.dataset.refresh = "agent/setup?name=" + encodeURIComponent(a.name);
      pill.innerHTML = '<span class="connected off"></span><span class="label"></span><span class="action" aria-hidden="true">&#10227;</span>';
      pill.querySelector(".label").textContent = a.name;
      host.appendChild(pill);
    }
    pill.querySelector(".connected").className = "connected " + (shown.detected ? "on" : "off");
    pill.querySelector(".action").hidden = shown.detected;
    pill.classList.toggle("ok", shown.detected);
    pill.setAttribute("aria-disabled", String(shown.detected));
    pill.title = shown.title;
  });
}

/** A provider status pill: its label, linked to the incident while there is one. */
function paintFeed(feed, answer) {
  const shown = statusFeedPill(feed, answer);
  const pill = byId("feedPill-" + feed.name);
  delete pill.dataset.pending;
  pill.classList.toggle("ok", shown.ok);
  pill.querySelector(".connected").className = "connected " + shown.state;
  pill.title = shown.title;
  const label = pill.querySelector(".label");
  label.replaceChildren();
  if (shown.href) {
    const link = document.createElement("a");
    link.href = shown.href;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = shown.label;
    label.appendChild(link);
  } else label.textContent = shown.label;
  syncStatusSummary();
}

/*
 * Built once per page. Turbo's Back renders the snapshot it cached, and this
 * script runs again over it: the pills are already there, so they are reused,
 * and a ⟳ pressed just before leaving is put back as it was.
 */
for (const busy of document.querySelectorAll("#statusGroup [data-busy]")) {
  delete busy.dataset.busy;
  const mark = busy.classList.contains("action") ? busy : busy.querySelector(".action");
  if (mark) mark.textContent = "\u27f3";
}
for (const feed of STATUS_FEEDS) {
  if (byId("feedPill-" + feed.name)) continue;
  const pill = document.createElement("span");
  pill.className = "pill";
  // The summary names the provider, not an incident's title; and a pill not
  // yet answered is left out of it.
  pill.dataset.name = feed.site;
  pill.dataset.pending = "";
  pill.id = "feedPill-" + feed.name;
  pill.title = feed.site;
  pill.innerHTML = '<span class="connected off"></span><span class="label"></span><button type="button" class="action"></button>';
  pill.querySelector(".label").textContent = feed.site;
  const button = pill.querySelector("button");
  button.dataset.refresh = feed.name;
  button.dataset.reads = feed.name;
  button.textContent = "\u27f3";
  button.setAttribute("aria-label", "Check " + feed.site + " now");
  byId("statusFeedPills").appendChild(pill);
}

// ---------------------------------------------------------------------------
// The stream
// ---------------------------------------------------------------------------

/*
 * A WebSocket to trailmap, which relays ringo's stream (`FleetController`).
 * Unlike the EventSource this replaced, a WebSocket does not reconnect itself,
 * so this does: at once after a socket that was delivering frames, backing off
 * to thirty seconds otherwise. A trailmap deploy or a ringo restart both look
 * like a dropped socket.
 */
function onFrame(event) {
  // ringo sends whole snapshots, many of them the same as the last; one that
  // is changes nothing on the page, so it is not parsed or painted.
  if (event.data === memory.raw) return;
  memory.raw = event.data;
  const data = JSON.parse(event.data);
  // ringo's stream still supports the legacy bare-array frame; so does this.
  const envelope = Array.isArray(data) ? { prs: data } : data;
  lastEnvelope = memory.envelope = envelope;
  requestPaint();
}

/*
 * Everything that repaints the list -- a frame, a poll's answer -- asks for a
 * paint, and at most one runs per animation frame, from the newest state. A
 * burst of frames and answers is one morph, not one each, and a hidden tab,
 * which runs no animation frames, paints nothing until it is shown again.
 * A viewer's own click paints at once (`paintNow`).
 */
let paintQueued = null;
const nextFrame = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (fn) => setTimeout(fn, 16);
const dropFrame = typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : clearTimeout;

function requestPaint() {
  if (!lastEnvelope || paintQueued !== null || !life.alive) return;
  paintQueued = nextFrame(() => {
    paintQueued = null;
    if (life.alive && lastEnvelope) paint(lastEnvelope);
  });
}

function paintNow() {
  if (paintQueued !== null) dropFrame(paintQueued);
  paintQueued = null;
  if (lastEnvelope) paint(lastEnvelope);
}

life.onEnd(() => {
  if (paintQueued !== null) dropFrame(paintQueued);
  paintQueued = null;
});

function paint(envelope) {
  const prs = envelope.prs || [];
  const spawns = visibleSpawns(prs, envelope.spawns || []);

  ctx.fixers = envelope.fixers || [];
  ctx.reviewers = reviewers;
  ctx.panes = trackPanes(ctx.panes, prs, spawns, Date.now());
  const rows = renderSessions(prs, spawns);
  record(rows);

  // A button that is mid-request keeps what it says until it is reset.
  const poke = pokeButton(redPanes(prs, envelope.spawns, reviewers));
  const pokeBtn = byId("pokeBtn");
  pokeBtn.style.display = poke.hidden ? "none" : "";
  pokeBtn.dataset.panes = poke.panes;
  if (!pokeBtn.disabled) pokeBtn.textContent = poke.label;
  const stranded = strandedAgents(reviewers);
  byId("drainCodexField").style.display = stranded.codex ? "" : "none";
  byId("drainClaudeField").style.display = stranded.claude ? "" : "none";

  setDot("tmuxDot", !!envelope.tmuxConnected);
  byId("tmuxPill").classList.toggle("ok", !!envelope.tmuxConnected);
  delete byId("tmuxPill").dataset.pending;
  updateMainCI(envelope.mainCIFailures);
  updatePullFail(envelope.pullFailures);
  updateAgents(envelope.agents);
  syncStatusSummary();
}

function setConnected(on) {
  setDot("eventsDot", on);
  byId("eventsPill").classList.toggle("ok", on);
  delete byId("eventsPill").dataset.pending;
  syncStatusSummary();
}

function connect(attempt) {
  const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
  const socket = life.socket(scheme + "//" + window.location.host + socketPath);
  if (!socket) return;
  // The backoff resets on the first FRAME, not on open: with ringo down,
  // trailmap accepts the socket and closes it at once, and resetting on open
  // would turn that into a reconnect loop with no delay in it.
  let received = false;
  socket.onopen = () => setConnected(true);
  socket.onmessage = (event) => {
    received = true;
    onFrame(event);
  };
  socket.onclose = () => {
    setConnected(false);
    const next = received ? 0 : attempt + 1;
    life.later(() => connect(next), reconnectDelay(next));
  };
}

connect(0);

// ---------------------------------------------------------------------------
// The reviewer list
// ---------------------------------------------------------------------------

/*
 * Who is reviewing each open PR is not in the event envelope -- ringo's own
 * dashboard fetches it separately too -- so the reviewer row of every PR's
 * pane mini-table comes from here, on a timer rather than the stream. A failed
 * poll keeps the last answer: a reviewer is a long-lived assignment, and
 * blanking the rows because one request lost its race says something false.
 *
 * ringo's own interval (`dashboard.go:2425`), and no faster. A reviewer
 * changes when a pane is spawned or dies, not between frames, and trailmap is
 * a hop ringo's page does not have: it relays once per viewer, so polling
 * harder would multiply that hop for nothing.
 */
const REVIEWERS_POLL_MS = 30_000;

/*
 * The poll's state between ticks: the last answer, and whether the last poll
 * worked. What a settled poll does to it -- keep or replace the answer, warn
 * or stay quiet -- is `reviewersPollOutcome`'s decision, tested there. What is
 * left here is carrying it out.
 */
let reviewerPoll = memory.reviewerPoll || { reviewers, ok: true };

function reviewersSettled(result) {
  reviewerPoll = memory.reviewerPoll = reviewersPollOutcome(result, reviewerPoll);
  // Only a poll that worked lets a revisit skip asking: after a failure, the
  // next visit retries at once.
  if (reviewerPoll.ok) memory.reviewersAt = Date.now();
  reviewers = reviewerPoll.reviewers;
  if ("warn" in reviewerPoll) console.warn("fleet: the reviewer list is stale --", reviewerPoll.warn);
  // Repaint from the last frame, so the reviewer rows appear on a cold load
  // without waiting for the next one (the race ringo's own page notes).
  if (reviewerPoll.ok) requestPaint();
}

/*
 * Whether a poll is in flight. `setInterval` does not wait for the last one,
 * and the browser's `fetch` has no timeout of its own -- the relay's 5s budget
 * is the SERVER's patience, and a hung trailmap would leave the request open
 * in the tab regardless. Without this, every tick of a stuck poll would stack
 * another connection on a page that already holds a socket per viewer.
 */
let reviewersInFlight = false;

async function pollReviewers() {
  if (reviewersInFlight) return;
  reviewersInFlight = true;
  try {
    const response = await life.fetch(reviewersPath, {
      credentials: "same-origin",
      // The browser's own deadline, a poll interval wide: the tab gives up
      // before the next tick rather than holding a dead request forever.
      signal: AbortSignal.timeout(REVIEWERS_POLL_MS),
    });
    // The relay answers a failure with ringo's own status and text, so the
    // body is read as text there: it is the reason itself, not a guess at one.
    const body = response.ok ? await response.json() : await response.text();
    reviewersSettled({ ok: response.ok, status: response.status, body });
  } catch (error) {
    reviewersSettled({ error: error instanceof Error ? error.message : String(error) });
  } finally {
    reviewersInFlight = false;
  }
}

/*
 * The two other things the page reads beside the stream, on the same timer:
 * which agent a `+` spawns as a reviewer, and each broadcast audience's size.
 * A failed read keeps the last answer. Until one lands the agent is unknown
 * and is not guessed: ringo's page assumes `copilot` (`dashboard.go:814`),
 * which would assign the wrong reviewer whenever the loop is set to another.
 */
let nextReviewer = "";
let audiences = {};
/** The last `reviewer/config` answer: the loop's model and the models ringo takes. */
let spawnConfig = null;

/*
 * Each session's bundle stories, and a spawn's reported stage, from the tasks
 * database: one request on the reviewer poll's cadence for every PR and spawn
 * in the last frame. A failed read keeps the last answer; a story attributed
 * after its PR opened shows on the next poll.
 */
let storiesInFlight = false;

async function pollStories() {
  if (storiesInFlight || !lastEnvelope) return;
  const query = storiesQuery(lastEnvelope.prs || [], lastEnvelope.spawns || []);
  if (!query) return;
  storiesInFlight = true;
  try {
    const response = await life.fetch(storiesPath + "?" + query, { credentials: "same-origin", signal: AbortSignal.timeout(REVIEWERS_POLL_MS) });
    if (response.ok) {
      const text = await response.text();
      memory.storiesAt = Date.now();
      // An unchanged answer leaves the list as it is.
      if (text !== memory.storiesRaw) {
        memory.storiesRaw = text;
        ctx.stories = JSON.parse(text);
        requestPaint();
      }
    }
  } catch {
    // The last answer stands.
  } finally {
    storiesInFlight = false;
  }
}

/*
 * A hidden tab asks nothing: no one is reading it. Each poll notes when it
 * last ran, and the tab being shown again runs every one that has fallen
 * due since, at once, so what comes back into view is current.
 */
const timed = [];

function timedPoll(run, everyMs, lastAt = 0) {
  const entry = { run, everyMs, at: lastAt };
  timed.push(entry);
  const tick = () => {
    if (document.hidden) return;
    entry.at = Date.now();
    run();
  };
  // An answer from an earlier visit younger than the interval is used as it
  // stands, and the next ask waits out the rest of the interval.
  const wait = Math.max(0, everyMs - (Date.now() - lastAt));
  if (wait === 0) tick();
  life.later(() => {
    tick();
    life.every(tick, everyMs);
  }, wait || everyMs);
}

life.listen(document, "visibilitychange", () => {
  if (document.hidden) return;
  const now = Date.now();
  for (const entry of timed) {
    if (now - entry.at < entry.everyMs) continue;
    entry.at = now;
    entry.run();
  }
  requestPaint();
});

timedPoll(pollReviewers, REVIEWERS_POLL_MS, memory.reviewersAt);
// Cold, there is no frame to name the PRs yet, so the first ask is
// `firstStories`'s, and the interval counts from now.
timedPoll(pollStories, REVIEWERS_POLL_MS, memory.storiesAt || Date.now());
// The first frame names the PRs to ask about; ask as soon as it has.
if (!memory.storiesAt) {
  const firstStories = life.every(() => {
    if (!lastEnvelope) return;
    clearInterval(firstStories);
    pollStories();
  }, 250);
}

// ---------------------------------------------------------------------------
// Usage and relayed questions -- polled, as ringo's own page fetches them.
// ---------------------------------------------------------------------------

/** By name, so a control that changed what one reports can re-run it. */
const polls = {};

/**
 * `superseded(started)` says a write has overtaken the read that began at
 * `started`: its answer is neither drawn nor kept, and once the write is over
 * (`"reread"`) ringo is asked again.
 */
function poll(name, everyMs, onAnswer, onFailure = () => {}, superseded = () => false) {
  let inFlight = false;
  polls[name] = async () => {
    if (inFlight) return;
    inFlight = true;
    const started = performance.now();
    try {
      const signal = AbortSignal.timeout(everyMs);
      const response = await life.fetch(readPath + "/" + name, { credentials: "same-origin", signal });
      if (response.ok) {
        const body = await response.json();
        if (superseded(started)) return;
        memory.answers.set(name, { body, started, at: Date.now() });
        onAnswer(body, started);
      } else onFailure();
    } catch {
      onFailure();
    } finally {
      inFlight = false;
      if (superseded(started) === "reread") polls[name]();
    }
  };
  const kept = memory.answers.get(name);
  if (kept && Date.now() - kept.at < everyMs) onAnswer(kept.body, kept.started);
  timedPoll(polls[name], everyMs, kept ? kept.at : 0);
}

// The reviewer list answers to a control's `refresh` by the same name.
polls.reviewers = pollReviewers;
/** Whether a model select's write is out, and when the last one ended. */
let modelsWriting = false;
let modelsWrittenAt = 0;
/** What each model select was last drawn from, by id. */
const modelsDrawn = {};

/** Draws the selects ringo's answer changed; `force` also undoes a pick that did not land. */
function renderModels(cfg, force = false) {
  nextReviewer = cfg.next_reviewer || nextReviewer;
  // Drawn into the spawn dialog's model picker when it opens, too.
  spawnConfig = cfg;
  const view = loopModelsView(cfg);
  for (const [id, shown] of [["slAgentModel", view.agentModel], ["slReviewer", view.reviewer]]) {
    const select = byId(id);
    // Redrawing closes an open list, so an unchanged answer leaves it alone.
    const drawn = JSON.stringify(shown);
    if (!force && modelsDrawn[id] === drawn) continue;
    modelsDrawn[id] = drawn;
    select.innerHTML = shown.html;
    select.value = shown.value;
    // Until ringo has said what it is set to, there is nothing to change.
    select.disabled = !shown.value;
  }
}

async function saveModel(select) {
  const request = controlRequest("loop-models", { [select.id === "slReviewer" ? "reviewer" : "agentModel"]: select.value });
  const selects = [byId("slAgentModel"), byId("slReviewer")];
  // One write at a time, so the last pick is the one ringo ends on.
  modelsWriting = true;
  for (const each of selects) each.disabled = true;
  // The kept answer is from before this write, so a revisit must not draw it.
  memory.answers.delete("reviewer-config");
  const outcome = controlOutcome(request, await send(request), "");
  modelsWriting = false;
  modelsWrittenAt = performance.now();
  if (outcome.state) memory.answers.set("reviewer-config", { body: outcome.state, started: modelsWrittenAt, at: Date.now() });
  // With no answer the last known setting stands in until the re-read: ringo
  // may have applied all of the write, or part of it.
  renderModels(outcome.state || spawnConfig, true);
  if (!outcome.state) polls["reviewer-config"]();
  // Disabling the select took its focus.
  if (document.activeElement === document.body) select.focus();
  if (outcome.alert) window.alert(outcome.alert);
}

// A snapshot Turbo's Back restores has them enabled, before this run knows any
// setting; the first answer, kept or read, enables them.
for (const id of ["slAgentModel", "slReviewer"]) byId(id).disabled = true;
poll("reviewer-config", REVIEWERS_POLL_MS, (cfg) => renderModels(cfg), undefined, (started) =>
  modelsWriting ? "wait" : started < modelsWrittenAt && "reread");
poll("broadcast-targets", REVIEWERS_POLL_MS, (counts) => {
  audiences = counts;
  const shown = broadcastButtons(audiences);
  byId("bcastAll").textContent = shown.all.text;
  byId("bcastAll").classList.toggle("dim", shown.all.dim);
  byId("bcastCIRed").textContent = shown.ciRed.text;
  byId("bcastCIRed").style.display = shown.ciRed.hidden ? "none" : "";
});

function showUsage(id, html, stale) {
  const block = byId(id);
  block.style.display = "";
  block.classList.toggle("stale", stale);
  block.innerHTML = html;
}

/*
 * A failed poll marks what is already drawn stale, so old numbers do not pass
 * for current ones. A block that has never been drawn stays hidden: ringo
 * shows an empty Codex shell there, but the only thing to put in it would be
 * a statement about Codex, and what failed was the relay.
 */
const usageStale = (id) => () => byId(id).classList.add("stale");

const answers = {};
answers.usage = (u) => {
  showUsage("usageBar", claudeUsage(u), !!u.stale);
  byId("usageSummary").textContent = usageSummary(u);
  const pill = usageScraperPill(u);
  byId("watchPill").style.display = "";
  byId("watchDot").className = "connected " + pill.state;
  byId("watchPill").classList.toggle("ok", pill.state === "on");
  byId("watchPill").title = pill.title;
  syncStatusSummary();
  const held = JSON.stringify(u.queue || []);
  if (held === JSON.stringify(queue) && byId("queueSection").dataset.drawn) return;
  queue = u.queue || [];
  byId("queueSection").dataset.drawn = "1";
  byId("queueSection").style.display = queue.length ? "" : "none";
  byId("queueSection").innerHTML = queueCard(queue);
  requestPaint();
};
poll("usage", 60_000, answers.usage, usageStale("usageBar"));

for (const feed of STATUS_FEEDS) {
  answers[feed.name] = (s) => paintFeed(feed, s);
  // ringo's own page reads its feeds in-process and cannot fail to; here a
  // relay sits between, and a pill must not stay green on an answer it lost.
  poll(feed.name, 60_000, answers[feed.name], () => paintFeed(feed, { state: "unknown", lastError: "trailmap could not read it from ringo" }));
}

/** The host CPU pill, shown only while ringo has a reading to give. */
function paintCPU(s) {
  const shown = cpuPill(s);
  const pill = byId("cpuPill");
  pill.style.display = shown.hidden ? "none" : "";
  if (!shown.hidden) {
    byId("cpuDot").className = "connected " + shown.state;
    byId("cpuLabel").textContent = shown.label;
    pill.classList.toggle("ok", shown.ok);
    pill.title = shown.title;
  }
  syncStatusSummary();
}
poll("cpu", 60_000, paintCPU, () => paintCPU({}));

/*
 * The Status box's summary, from the pills as drawn. Every painter of a pill
 * calls it once it has painted.
 */
function syncStatusSummary() {
  const pills = [...document.querySelectorAll("#statusGroup .status-group .pill")]
    .filter((pill) => pill.style.display !== "none" && !("pending" in pill.dataset))
    .map((pill) => ({ ok: pill.classList.contains("ok"), label: pill.dataset.name ?? pill.querySelector(".label")?.textContent ?? "" }));
  const text = statusSummary(pills);
  if (byId("statusSummary").textContent !== text) byId("statusSummary").textContent = text;
}
syncStatusSummary();

/*
 * The Status box's controls: a pill (or its ⟳) with a `data-refresh` names
 * the ringo control it posts. ringo answers the usage and feed refreshes with
 * the fresh status, drawn at once; an agent's pill follows on the stream.
 */
life.listen(document, "click", async (event) => {
  const button = event.target instanceof Element ? event.target.closest("button[data-refresh]") : null;
  if (!button || button.getAttribute("aria-disabled") === "true" || button.dataset.busy) return;
  event.preventDefault();
  const mark = button.classList.contains("action") ? button : button.querySelector(".action");
  const was = mark ? mark.textContent : "";
  button.dataset.busy = "1";
  if (mark) mark.textContent = "\u2026";
  const result = await send({ path: "/" + button.dataset.refresh, body: null });
  delete button.dataset.busy;
  if (mark) mark.textContent = was;
  if (result.ok && answers[button.dataset.reads]) {
    try {
      const body = JSON.parse(result.text);
      // Kept as a poll's answer is, so a revisit draws this one and not the older poll's.
      memory.answers.set(button.dataset.reads, { body, started: performance.now(), at: Date.now() });
      answers[button.dataset.reads](body);
    } catch {
      // Not ringo's status: the next poll draws it.
    }
  } else if (!result.ok) {
    window.alert("Failed: " + (result.error || result.text));
  }
});

poll("codex-usage", 60_000, (u) => showUsage("codexUsageBar", codexUsage(u), !!u.stale), usageStale("codexUsageBar"));

// Each question is drawn in its session's row, so a change repaints the list.
let asksShown = "";
poll("asks", 5_000, (answer) => {
  const pending = answer.pending || [];
  if (asksShown === JSON.stringify(pending)) return;
  asksShown = JSON.stringify(pending);
  ctx.asks = pending;
  requestPaint();
});

// Enter in a free-text answer is its Send button.
life.listen(document, "keydown", (event) => {
  if (!(event.target instanceof Element) || event.isComposing) return;
  if (event.key === "Enter" && event.target.matches(".ask input[type=text]")) {
    event.preventDefault();
    event.target.closest(".ask").querySelector(".ask-send button").click();
  }
});

/** What this page typed into a session goes in that session's log. */
function logSent(key, text) {
  if (!ctx.log.has(key)) ctx.log.set(key, []);
  ctx.log.get(key).push({ key, at: new Date().toISOString(), kind: "you", text });
  paintNow();
}

// A terminal's prompt and keys (term-input.js), sent through trailmap's relay.
// A sent line goes in the log of the session whose row holds the box (`sentLogEntry`).
listenPrompts(document, life, (pane, box) => {
  const relay = paneRelay(pane);
  if (!relay) return null;
  const after = (outcome) => (terminals.get(pane)?.pollNow(), outcome);
  return {
    send: (text) =>
      postJson(life.fetch, relay.send, { text }).then((outcome) => {
        const entry = outcome.ok ? sentLogEntry(box, text) : null;
        if (entry) logSent(entry.key, entry.text);
        return after(outcome);
      }),
    press: (key) => postJson(life.fetch, relay.keys, { keys: [key] }).then(after),
  };
});

// Typing an "Other" answer picks it, and any answer clears the "still needs an answer" hint.
life.listen(document, "input", (event) => {
  if (!(event.target instanceof Element) || !event.target.closest(".ask-q")) return;
  const hint = event.target.closest(".ask").querySelector(".ask-hint");
  if (hint) hint.textContent = "";
  if (!event.target.matches(".ask-other input[type=text]")) return;
  const pick = event.target.previousElementSibling;
  if (event.target.value.trim() && !pick.checked) pick.checked = true;
});

/** What a question strip's Send carries: each question's picks, or which one is unanswered. */
function askForm(button) {
  const ask = ctx.asks.find((a) => String(a.id) === button.dataset.id);
  const groups = [...button.closest(".ask").querySelectorAll(".ask-q")];
  const picks = groups.map((group) =>
    [...group.querySelectorAll("input:checked")].map((input) =>
      input.dataset.other ? input.nextElementSibling.value : input.value,
    ),
  );
  const result = ask ? askAnswers(ask, picks) : { answer: "" };
  if (result.missing === undefined) return { ...button.dataset, answer: result.answer };
  const first = groups[result.missing].querySelector("input");
  if (first && !first.id) first.id = "ask-" + button.dataset.id + "-first-" + result.missing;
  return { ...button.dataset, missing: result.missing, focusId: first ? first.id : "" };
}

/*
 * A drain is a gh round trip and a pane teardown per reviewer, so minutes; ten
 * of them is a drain that is not going to say it has finished.
 */
const DRAIN_POLLS_MAX = 600;

/** A reviewer drain runs in ringo's background; this follows its progress. */
async function followDrain(request, result) {
  const status = byId(request.statusId);
  if (!result.ok) {
    status.textContent = "error" in result ? "error" : "failed";
    return;
  }
  try {
    let d = JSON.parse(result.text);
    for (let polled = 0; ; polled++) {
      status.textContent = drainStatus(d);
      if (!d.running) break;
      if (polled === DRAIN_POLLS_MAX) {
        status.textContent += " (stopped watching)";
        break;
      }
      await new Promise((resolve) => life.later(resolve, 1000));
      const signal = AbortSignal.timeout(REVIEWERS_POLL_MS);
      const response = await life.fetch(readPath + "/" + request.poll, { credentials: "same-origin", signal });
      if (!response.ok) break;
      d = await response.json();
    }
    pollReviewers();
  } catch {
    status.textContent = "error";
  }
}

// ---------------------------------------------------------------------------
// Controls -- every button with a `data-action`. One listener for all of them:
// the rows are redrawn on every frame, so a listener bound to a button would
// be bound to a node that is gone a second later.
// ---------------------------------------------------------------------------

/** Poll a pane's screen until it shows Claude gone; false once `timeoutMs` passes. */
async function waitForShell({ screen, everyMs, timeoutMs }) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => life.later(resolve, everyMs));
    try {
      const response = await life.fetch(screen, { headers: { Accept: "application/json" }, cache: "no-store" });
      if (response.ok && claudeHasExited(await response.json(), screenText)) return true;
    } catch {
      // A missed poll is retried until the deadline.
    }
  }
  return false;
}

/** A screen's HTML as the text it shows, `&nbsp;` and every other entity decoded. */
function screenText(html) {
  return new DOMParser().parseFromString(html, "text/html").body.textContent || "";
}

/** POST one control to ringo: `{ ok, text }`, or `{ error }` if nothing answered. */
async function send(request) {
  try {
    const response = await life.fetch(request.url || ringoUrl(request.path), {
      method: "POST",
      credentials: "same-origin",
      headers: {
        ...csrfHeaders(),
        ...(request.body === null ? {} : { "Content-Type": "application/json" }),
      },
      ...(request.body === null ? {} : { body: JSON.stringify(request.body) }),
    });
    const text = (await response.text()).trim();
    return { ok: response.ok, text: text || (response.ok ? "" : response.statusText) };
  } catch (e) {
    return { error: e.message };
  }
}

life.listen(document, "click", async (event) => {
  const button = event.target instanceof Element ? event.target.closest("button[data-action]") : null;
  if (!button || button.disabled) return;
  // A question's answers are read off its strip, and a message is whatever
  // is in the box its button names.
  let data = button.dataset.form ? askForm(button) : button.dataset;
  if (button.dataset.source) data = { ...button.dataset, text: byId(button.dataset.source).value };
  const request = controlRequest(button.dataset.action, data, {
    nextReviewer,
    audiences,
    message: byId(BROADCAST_MESSAGE).value,
    task: byId(SPAWN_TASK).value,
    repoDir: byId("repo").value,
    model: byId("spawnModel").value,
    name: byId("spawnName").value,
  });
  if (!request) return;
  if (request.focus) {
    if (request.hint) byId(request.says).textContent = request.hint;
    return byId(request.focus).focus();
  }
  if (request.note) byId("bcastNote").textContent = request.note;
  if (!request.path) return;
  if (request.confirm && !window.confirm(request.confirm)) {
    if (request.note) byId("bcastNote").textContent = "";
    return;
  }

  const label = button.textContent;
  button.disabled = true;
  if (request.busy) button.textContent = request.busy;
  // A button that says it is busy has said it to the eye; the status beside
  // it says it to a screen reader only.
  if (request.saying) {
    byId(request.says).textContent = request.saying;
    byId(request.says).classList.toggle("sr-only", !!request.busy);
  }
  const held = (request.holds || []).map(byId).filter((other) => other !== button);
  for (const other of held) other.disabled = true;

  let result = await send(request);
  // A follow-up line, once the first has landed and the screen says Claude
  // has gone: End pane's shell `exit`. Never on a timeout, where it would be
  // typed into Claude.
  if (request.then && result.ok) {
    if (await waitForShell(request.then)) {
      result = await send({ ...request, body: { text: request.then.text } });
    } else {
      result = { ok: false, text: "Claude has not exited after " + request.then.timeoutMs / 1000 + "s; not sending exit" };
    }
  }
  for (const other of held) other.disabled = false;

  if (request.statusId) {
    await followDrain(request, result);
    button.disabled = false;
    return;
  }

  // Everything the button does next is decided in `controlOutcome`, where it
  // is tested; this only applies it.
  const outcome = controlOutcome(request, result, label);
  // A beat first: ringo has answered, but its next status is what is wanted.
  if (outcome.refresh) life.later(polls[outcome.refresh], 1000);
  button.disabled = outcome.disabled;
  if (outcome.text !== undefined) button.textContent = outcome.text;
  if (outcome.title !== undefined) button.title = outcome.title;
  if (outcome.state) loopWritten(outcome.state);
  if (outcome.alert) window.alert(outcome.alert);
  if (outcome.note !== undefined) byId("bcastNote").textContent = outcome.note;
  if (outcome.say !== undefined) {
    byId(request.says).textContent = outcome.say;
    byId(request.says).classList.remove("sr-only");
  }
  if (outcome.clear) byId(outcome.clear).value = "";
  if (outcome.closeSpawn) {
    byId("spawnName").value = "";
    byId("paletteDone").textContent = outcome.say ?? "";
    closeSpawn();
    // Closed, the box has no layout to measure; openSpawn grows it again.
    spawnTask.style.height = "";
    syncName();
  }
  if (outcome.clearMessage) byId(BROADCAST_MESSAGE).value = "";
  // The dialog is about to go, and its report with it: say it on the page.
  if (outcome.closeBroadcast) {
    byId("paletteDone").textContent = outcome.note ?? "";
    closeBroadcast();
    broadcastMessage.style.height = "";
  }
  // The palette is about to go, and its report with it: say it on the page.
  if (outcome.closePalette) {
    byId("paletteDone").textContent = outcome.say ?? outcome.note ?? "";
    closePalette();
  }
  if (outcome.sent) logSent(outcome.sent.key || "", outcome.sent.text);
  if (outcome.resetAfterMs) {
    life.later(() => {
      button.disabled = false;
      button.textContent = label;
    }, outcome.resetAfterMs);
  }
});

// ---------------------------------------------------------------------------
// The session list's own controls: expand, a log's earlier steps.
// ---------------------------------------------------------------------------

/** A merged session's transcript, the first page or the one before `before`. */
async function loadSteps(row, before = null) {
  const key = sessionKey(row);
  const params = new URLSearchParams({ owner: row.owner, repo: row.repo, pr: String(row.pr) });
  if (before !== null) params.set("before", String(before));
  const was = ctx.steps.get(key);
  try {
    const response = await life.fetch(transcriptPath + "?" + params, { credentials: "same-origin", signal: AbortSignal.timeout(REVIEWERS_POLL_MS) });
    if (!response.ok) throw new Error((await response.text()).trim() || response.statusText);
    const page = await response.json();
    ctx.steps.set(key, { archives: page.archives, steps: [...page.steps, ...(was && before !== null ? was.steps : [])] });
  } catch (error) {
    ctx.steps.set(key, { archives: 0, steps: was ? was.steps : [], error: "transcript: " + (error instanceof Error ? error.message : String(error)) });
  }
  requestPaint();
}

function toggleSession(key) {
  if (ctx.open.has(key)) ctx.open.delete(key);
  else ctx.open.add(key);
  // A merged session's archive is complete; a live one's is not written yet
  // (RFC 0232 open question 2), so only a merged one reads its transcript.
  const row = shownRows.find((s) => sessionKey(s) === key);
  if (ctx.open.has(key) && row && row.merged && row.pr != null && !ctx.steps.has(key)) loadSteps(row);
  paintNow();
}

life.listen(document, "click", (event) => {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  const ui = target.closest("[data-ui]");
  if (!ui) return;
  switch (ui.dataset.ui) {
    case "expand":
      event.stopPropagation();
      toggleSession(ui.dataset.key);
      break;
    case "tab":
      ctx.tabs.set(ui.dataset.key, ui.dataset.tab);
      paintNow();
      break;
    // The expand button is the control; a click anywhere else on the row is a
    // pointer shortcut to it, so no interactive element sits inside another.
    case "row":
      if (!target.closest("a, button, input, textarea, select")) toggleSession(ui.dataset.key);
      break;
    case "log-earlier": {
      const row = shownRows.find((s) => sessionKey(s) === ui.dataset.key);
      if (row) loadSteps(row, Number(ui.dataset.before));
      break;
    }
    default:
      break;
  }
});

// A log scrolled to its top loads the steps before it.
life.listen(document, 
  "scroll",
  (event) => {
    const log = event.target instanceof Element && event.target.matches("[data-log]") ? event.target : null;
    if (!log || log.scrollTop > 0) return;
    const more = log.parentElement.querySelector('[data-ui="log-earlier"]');
    if (more && !more.disabled) {
      more.disabled = true;
      more.click();
    }
  },
  true,
);

// ---------------------------------------------------------------------------
// The ⌘K palette
// ---------------------------------------------------------------------------

const palette = byId("palette");
const paletteInput = byId(PALETTE_INPUT);
const PALETTE_LABELS = {
  search: "Search sessions, stories and PRs",
  message: "Message to type into the session's pane",
};
let paletteMode = "search";
let paletteScope = { kind: "all", repo: "" };
let paletteSelected = 0;
let paletteStoryHits = [];
let paletteQuery = 0;
let paletteShown = [];

function paletteResults() {
  const query = paletteInput.value;
  const sessions = paletteSessions(shownRows, ctx, query);
  return [...sessions, ...paletteStories(paletteStoryHits), ...palettePrs(shownPrs, ctx, query), ...paletteActions(query, sessions[0], audiences)];
}

function renderPalette() {
  const searching = paletteMode === "search";
  byId("paletteResults").hidden = !searching;
  byId("paletteScopes").hidden = !searching;
  byId("paletteMode").hidden = searching;
  paletteInput.setAttribute("aria-label", PALETTE_LABELS[paletteMode]);
  paletteInput.placeholder = PALETTE_LABELS[paletteMode];
  for (const pane of palette.querySelectorAll("[data-pane-mode]")) pane.hidden = pane.dataset.paneMode !== paletteMode;
  for (const foot of palette.querySelectorAll("[data-foot-mode]")) foot.hidden = foot.dataset.footMode !== paletteMode;
  if (!searching) return;
  const results = paletteResults();
  const repos = [...new Set(shownRows.filter((s) => !isGrooming(s)).map(repoName))];
  byId("paletteScopes").innerHTML = scopeChips(results, paletteScope, repos);
  const groups = paletteGroups(results, paletteScope);
  paletteShown = paletteFlat(groups);
  paletteSelected = paletteMove(paletteSelected, paletteShown.length, "");
  byId("paletteResults").innerHTML = paletteHtml(groups, paletteSelected, paletteInput.value);
  paletteInput.setAttribute("aria-activedescendant", paletteShown.length ? "palette-opt-" + paletteSelected : "");
  const on = byId("palette-opt-" + paletteSelected);
  if (on) on.scrollIntoView({ block: "nearest" });
}

/** Open the palette in a mode: search, or one of the actions that replaced the forms. */
function openPalette(mode, extra = {}) {
  paletteMode = mode;
  if (mode === "message") {
    byId("messageSend").dataset.pane = extra.pane;
    byId("messageSend").dataset.key = extra.key;
    byId("paletteModeLabel").textContent = "Message " + extra.title;
    byId("messageNote").textContent = "";
  }
  byId("paletteDone").textContent = "";
  if (!palette.open) palette.showModal();
  renderPalette();
  paletteInput.focus();
}

function closePalette() {
  if (palette.open) palette.close();
}

/** Do what a result says: open it, or switch to its action. */
function pick(result, withMeta) {
  if (!result) return;
  if (result.kind === "session") {
    if (withMeta && result.pane) {
      paletteInput.value = "";
      return openPalette("message", result);
    }
    closePalette();
    if (!ctx.open.has(result.key)) toggleSession(result.key);
    const el = byId(result.key);
    if (el) el.scrollIntoView({ block: "center" });
  } else if (result.kind === "action") {
    if (result.action === "message") {
      paletteInput.value = "";
      return openPalette("message", result);
    }
    if (result.action === "spawn") {
      const task = paletteInput.value.trim();
      closePalette();
      return openSpawn(task);
    }
    if (result.action === "broadcast") {
      const message = paletteInput.value.trim();
      closePalette();
      return openBroadcast(message, result.target);
    }
  } else if (result.href) {
    closePalette();
    if (result.kind === "pr") window.open(result.href, "_blank");
    else window.location.href = result.href;
  }
}

/** Stories come from the server: asked for a beat after the typing stops, and only the last answer counts. */
let storySearch = 0;
paletteInput.addEventListener("input", () => {
  if (paletteMode !== "search") return;
  paletteSelected = 0;
  renderPalette();
  clearTimeout(storySearch);
  const asked = ++paletteQuery;
  const query = paletteInput.value.trim();
  if (query.length < 2) {
    paletteStoryHits = [];
    return renderPalette();
  }
  storySearch = life.later(async () => {
    try {
      const response = await life.fetch(storiesPath + "?" + new URLSearchParams({ q: query }), { credentials: "same-origin", signal: AbortSignal.timeout(10_000) });
      if (!response.ok || asked !== paletteQuery) return;
      paletteStoryHits = await response.json();
      renderPalette();
    } catch {
      // The browser-side results stand alone.
    }
  }, 150);
});

paletteInput.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if (paletteMode === "search" && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
    event.preventDefault();
    paletteSelected = paletteMove(paletteSelected, paletteShown.length, event.key);
    renderPalette();
  } else if (event.key === "Enter") {
    event.preventDefault();
    if (paletteMode === "search") pick(paletteShown[paletteSelected], event.metaKey || event.ctrlKey);
    else if (paletteMode === "message") byId("messageSend").click();
  }
});

palette.addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target : null;
  // A click on the backdrop is a click on the dialog itself.
  if (target === palette) return closePalette();
  const ui = target && target.closest("[data-ui]");
  if (!ui) return;
  if (ui.dataset.ui === "palette-pick") pick(paletteShown[Number(ui.dataset.index)], event.metaKey || event.ctrlKey);
  else if (ui.dataset.ui === "palette-close") closePalette();
  else if (ui.dataset.ui === "palette-back") {
    paletteMode = "search";
    renderPalette();
    paletteInput.focus();
  } else if (ui.dataset.ui === "palette-scope") {
    paletteScope = ui.dataset.repo
      ? { kind: paletteScope.kind, repo: paletteScope.repo === ui.dataset.repo ? "" : ui.dataset.repo }
      : { kind: ui.dataset.kind, repo: ui.dataset.kind === "all" ? "" : paletteScope.repo };
    paletteSelected = 0;
    renderPalette();
    paletteInput.focus();
  }
});

life.listen(document, "click", (event) => {
  const opener = event.target instanceof Element ? event.target.closest('[data-ui="palette-open"]') : null;
  if (!opener) return;
  event.preventDefault();
  openPalette(opener.dataset.mode || "search");
});
// ⌘K, or Ctrl+K, opens search: the page's only keyboard shortcut.
life.listen(document, "keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
    event.preventDefault();
    if (document.getElementById("headerSearch")?.open) return;
    if (palette.open && paletteMode === "search") closePalette();
    else openPalette("search");
  }
});

// ---------------------------------------------------------------------------
// The shell: Status, Usage and Loop folding on a phone.
// ---------------------------------------------------------------------------

/*
 * Status, Usage and Loop are always open on a wide page, their summary out of the tab
 * order, and fold to that summary line below 700px, opening on tap. Crossing
 * 700px either way puts both back.
 */
const wide = window.matchMedia("(min-width: 701px)");
function syncFolds() {
  for (const fold of document.querySelectorAll("details.fold")) {
    fold.open = wide.matches;
    fold.querySelector("summary").tabIndex = wide.matches ? -1 : 0;
  }
}
syncFolds();
wide.addEventListener("change", syncFolds);
for (const fold of document.querySelectorAll("details.fold")) {
  fold.querySelector("summary").addEventListener("click", (event) => {
    if (wide.matches) event.preventDefault();
  });
}

// The spawn loop's settings. ringo keeps the state; the panel shows its last
// answer, and every control's answer IS the new state.

/** When a control last answered with the loop's state: a poll older than it is stale. */
let loopWrittenAt = 0;

function renderSpawnLoop(state) {
  const view = spawnLoopView(state);
  const toggle = byId("slToggle");
  toggle.disabled = false;
  toggle.title = "Start or pause the spawn loop";
  toggle.textContent = view.toggle;
  toggle.dataset.enabled = String(view.enabled);
  toggle.classList.toggle("btn-green", !view.enabled);
  toggle.classList.toggle("btn-yellow", view.enabled);
  // A field being edited is the viewer's, not the poll's.
  for (const [id, value] of [["slLiveCap", view.liveCap], ["slQueueCap", view.queueCap], ["slStagger", view.interval]]) {
    if (document.activeElement !== byId(id)) byId(id).value = value;
  }
  if (document.activeElement !== byId("slBundle")) byId("slBundle").checked = view.bundleMode;
  for (const [id, text] of [["slLiveNow", view.liveNow], ["slOpenNow", view.openNow], ["slLastSpawn", view.lastSpawn], ["slNext", view.next]]) {
    byId(id).textContent = text;
  }
  byId("slNext").title = view.nextTitle;
  byId("slSkip").style.display = view.skip ? "" : "none";
  byId("slBundleList").innerHTML = view.bundleList;
  byId("slBundleFold").style.display = view.bundleList ? "" : "none";
  byId("loopSummary").textContent = view.enabled ? view.next : "paused";
}

const loopWritten = (state) => ((loopWrittenAt = performance.now()), renderSpawnLoop(state));

byId("slControls").innerHTML = spawnLoopControls();
// Until ringo has said whether the loop runs, a click cannot know which way to toggle.
byId("slToggle").disabled = true;
byId("spawnLoopPanel").addEventListener("change", async (event) => {
  if (event.target.id === "slAgentModel" || event.target.id === "slReviewer") return saveModel(event.target);
  const request = controlRequest("loop-settings", {
    liveCap: byId("slLiveCap").value, queueCap: byId("slQueueCap").value,
    interval: byId("slStagger").value, bundle: byId("slBundle").checked,
  });
  const outcome = controlOutcome(request, await send(request), "");
  if (outcome.state) loopWritten(outcome.state);
  if (outcome.alert) {
    window.alert(outcome.alert);
    // Unfocused, the field takes ringo's value back on the re-read.
    event.target.blur();
    polls["spawn-loop"]();
  }
});
poll("spawn-loop", 15000, (state, started) => {
  if (started >= loopWrittenAt) renderSpawnLoop(state);
}, () => {
  if (byId("slToggle").disabled) byId("slToggle").title = "ringo has not answered for the loop's state yet";
});

// ---------------------------------------------------------------------------
// The spawn dialog: a growing task box, the repos in the viewer's order, and
// the spawn's options starting at the loop's own.
// ---------------------------------------------------------------------------

const spawnDialog = byId("spawnDialog");
const spawnTask = byId(SPAWN_TASK);
const repoSelect = byId("repo");

/** The repos the server offered, in its order (trails, trailmap, tasks, then by name). */
const offeredRepos = [...repoSelect.options].filter((o) => !o.disabled).map((o) => ({ name: o.textContent.trim(), path: o.value }));
// No repo to offer: the select's own option says why, so it shows instead of an empty row.
if (!offeredRepos.length) repoSelect.hidden = false;

/** The viewer's saved order, or none: storage can be missing or refuse. */
function savedOrder() {
  try {
    return JSON.parse(localStorage.getItem(SPAWN_ORDER_KEY) || "null");
  } catch {
    return null;
  }
}

function saveOrder(names) {
  try {
    if (names) localStorage.setItem(SPAWN_ORDER_KEY, JSON.stringify(names));
    else localStorage.removeItem(SPAWN_ORDER_KEY);
  } catch {
    // The order lasts this page, then.
  }
}

let spawnOrder = orderRepos(offeredRepos, savedOrder());

function pickRepo(name) {
  const repo = spawnOrder.find((r) => r.name === name);
  if (repo) repoSelect.value = repo.path;
  renderSpawnRepos();
}

const pickedRepo = () => (spawnOrder.find((r) => r.path === repoSelect.value) || spawnOrder[0] || {}).name;

function renderSpawnRepos() {
  const host = byId("spawnRepos");
  const hadFocus = host.contains(document.activeElement);
  host.innerHTML = repoChips(spawnOrder, pickedRepo());
  if (hadFocus) {
    const on = host.querySelector('[aria-checked="true"]');
    if (on) on.focus();
  }
}

function growTask() {
  spawnTask.style.height = "auto";
  spawnTask.style.height = taskHeight(spawnTask.scrollHeight + 2, window.innerHeight) + "px";
}

function syncName() {
  byId("spawnName").placeholder = derivedName(spawnTask.value);
}

/** Open the dialog on the first repo in the viewer's order, with `task` carried in. */
function openSpawn(task = "") {
  if (task) spawnTask.value = task;
  if (!spawnOrder.some((r) => r.path === repoSelect.value) && spawnOrder[0]) repoSelect.value = spawnOrder[0].path;
  if (spawnConfig) byId("spawnModel").innerHTML = modelOptions(spawnConfig, byId("spawnModel").value);
  byId("spawnStatus").textContent = "";
  byId("paletteDone").textContent = "";
  renderSpawnRepos();
  if (!spawnDialog.open) spawnDialog.showModal();
  growTask();
  syncName();
  spawnTask.focus();
}

function closeSpawn() {
  if (spawnDialog.open) spawnDialog.close();
}

// Picked once, at load: the head of the viewer's order.
if (spawnOrder[0]) repoSelect.value = spawnOrder[0].path;

spawnTask.addEventListener("input", () => {
  growTask();
  syncName();
});

spawnDialog.addEventListener("keydown", (event) => {
  const key = spawnKey(event);
  if (!key) {
    // Arrow keys move along the repo row, as in any radio group.
    const chip = event.target instanceof Element && event.target.closest('[data-ui="spawn-repo"]');
    if (chip && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      const at = spawnOrder.findIndex((r) => r.name === chip.dataset.name);
      const next = spawnOrder[(at + (event.key === "ArrowLeft" ? -1 : 1) + spawnOrder.length) % spawnOrder.length];
      if (next) pickRepo(next.name);
    }
    return;
  }
  event.preventDefault();
  if (key.kind === "spawn") byId("spawn").click();
  else if (key.kind === "pick" && spawnOrder[key.index]) pickRepo(spawnOrder[key.index].name);
  else if (key.kind === "move") {
    const names = moveRepo(spawnOrder.map((r) => r.name), pickedRepo(), key.step);
    spawnOrder = orderRepos(offeredRepos, names);
    saveOrder(names);
    renderSpawnRepos();
  } else if (key.kind === "reset") {
    spawnOrder = orderRepos(offeredRepos, null);
    saveOrder(null);
    renderSpawnRepos();
  }
});

spawnDialog.addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target : null;
  // A click on the backdrop is a click on the dialog itself.
  if (target === spawnDialog) return closeSpawn();
  const ui = target && target.closest("[data-ui]");
  if (!ui) return;
  if (ui.dataset.ui === "spawn-close") closeSpawn();
  else if (ui.dataset.ui === "spawn-repo") pickRepo(ui.dataset.name);
});

life.listen(document, "click", (event) => {
  const opener = event.target instanceof Element ? event.target.closest('[data-ui="spawn-open"]') : null;
  if (!opener) return;
  event.preventDefault();
  openSpawn();
});

// ---------------------------------------------------------------------------
// The broadcast dialog: a growing message box, as the spawn dialog's task is,
// and a button per audience carrying its size.
// ---------------------------------------------------------------------------

const broadcastDialog = byId("broadcastDialog");
const broadcastMessage = byId(BROADCAST_MESSAGE);

function growMessage() {
  broadcastMessage.style.height = "auto";
  broadcastMessage.style.height = taskHeight(broadcastMessage.scrollHeight + 2, window.innerHeight) + "px";
}

/** Who a bare ⌘↵ sends to: everyone, unless the palette's CI-red action opened the dialog. */
let broadcastAudience = "all";

/**
 * Open the dialog with `message` carried in, ⌘↵ aimed at `target`. An empty
 * `message` keeps a cancelled draft, as the spawn dialog keeps its task.
 */
function openBroadcast(message = "", target = "all") {
  if (message) broadcastMessage.value = message;
  broadcastAudience = target === "ci-red" ? "ci-red" : "all";
  byId("bcastKeyHint").textContent = broadcastAudience === "ci-red" ? "send to CI red" : "send to all";
  byId("bcastNote").textContent = "";
  byId("paletteDone").textContent = "";
  if (!broadcastDialog.open) broadcastDialog.showModal();
  growMessage();
  broadcastMessage.focus();
}

function closeBroadcast() {
  if (broadcastDialog.open) broadcastDialog.close();
}

broadcastMessage.addEventListener("input", growMessage);

broadcastDialog.addEventListener("keydown", (event) => {
  const target = broadcastKey(event, broadcastAudience);
  if (!target) return;
  event.preventDefault();
  byId(target === "ci-red" ? "bcastCIRed" : "bcastAll").click();
});

broadcastDialog.addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target : null;
  // A click on the backdrop is a click on the dialog itself.
  if (target === broadcastDialog) return closeBroadcast();
  const ui = target && target.closest('[data-ui="broadcast-close"]');
  if (ui) closeBroadcast();
});

life.listen(document, "click", (event) => {
  const opener = event.target instanceof Element ? event.target.closest('[data-ui="broadcast-open"]') : null;
  if (!opener) return;
  event.preventDefault();
  openBroadcast();
});

// Back on the page: the last frame is drawn now, not when the next arrives.
if (lastEnvelope) paintNow();
