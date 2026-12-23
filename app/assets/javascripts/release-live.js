/*
 * The live parts of a release run's page, apart from its wiring in
 * releases.js so a DOM test can drive each: patching a step in place, deciding
 * when a poll's answer has a different page shape, and mounting the run's pane
 * as a terminal.
 */
import { POLL_MS, atBottom, noticeText, screenUrl } from "./pane-format.js";
import { createPaneLoop, linkStories, paintScreen } from "./pane-loop.js";
import { listenPrompts, mountTerm, paintPrompt, paneRelay, postJson } from "./term-input.js";
import { storyBook } from "./term-links.js";

/** A step's log opens while it runs or has failed, and closes once it has moved on. */
export const opens = (state) => state === "running" || state === "failed";

/** Show a step log's newest lines: on load, on opening, and while it follows. */
export function toBottom(details) {
  const pre = details.querySelector("pre");
  if (pre && details.open) pre.scrollTop = pre.scrollHeight;
}

/**
 * A step head's markup without the page's own state on its buttons: a "Tag &
 * push by hand" disabled while its request runs is the same head, not a
 * change to redraw (and re-enable).
 */
function headHtml(head) {
  const copy = head.cloneNode(true);
  for (const button of copy.querySelectorAll("button")) button.removeAttribute("disabled");
  return copy.innerHTML;
}

/**
 * Bring one step up to date in place: its dot, its line, its log. The log
 * opens or closes only when the step's state changes, so a reader who opened
 * a finished step's log keeps it open until the step moves again.
 */
export function patchStep(li, fresh) {
  const state = fresh.dataset.state;
  const changed = li.dataset.state !== state;
  li.className = fresh.className;
  li.dataset.state = state;
  const head = li.querySelector(".rs-head");
  const freshHead = fresh.querySelector(".rs-head");
  if (head && freshHead && headHtml(head) !== headHtml(freshHead)) head.innerHTML = freshHead.innerHTML;
  const details = li.querySelector("details.rs-log");
  const freshDetails = fresh.querySelector("details.rs-log");
  if (!details || !freshDetails) return;
  details.hidden = freshDetails.hidden;
  const pre = details.querySelector("pre");
  const text = freshDetails.querySelector("pre").textContent;
  const following = !details.open || atBottom(pre);
  if (pre.textContent !== text) pre.textContent = text;
  if (changed) details.open = opens(state);
  if (following || changed) toBottom(details);
}

/**
 * What one poll's answer means for the page: "keep" (ask again), "reload"
 * (the run ended, or the page's shape changed: the pane appeared or changed,
 * or the steps or the log became readable, none of which a patch can add), or
 * "patch".
 */
export function pollAction(live, fresh) {
  if (!live || !fresh || !fresh.dataset.runStatus) return "keep";
  // A run that had already ended is asked about while someone finishes it elsewhere: its steps can still move.
  const moved = fresh.dataset.runStatus !== live.dataset.runStatus;
  if (moved && (live.dataset.runStatus || fresh.dataset.runStatus !== "running")) return "reload";
  if (fresh.dataset.shape !== live.dataset.shape) return "reload";
  return "patch";
}

/** Patch `live` from `fresh`, a poll's answer of the same shape. */
/** An element's markup with its clocks' ticked text left out, which the server never renders. */
function untimed(el) {
  const copy = el.cloneNode(true);
  for (const clock of copy.querySelectorAll("[data-since], [data-until]")) clock.textContent = "";
  return copy.innerHTML;
}

export function patchLive(live, fresh) {
  // Replaced only when more than a clock changed: replacing drops focus on the npm button and re-announces the banner.
  for (const id of ["releaseAlerts", "releaseNotes"]) {
    const mine = live.querySelector("#" + id);
    const theirs = fresh.querySelector("#" + id);
    if (mine && theirs && untimed(mine) !== untimed(theirs)) mine.innerHTML = theirs.innerHTML;
  }
  for (const li of fresh.querySelectorAll("li[data-step]")) {
    const mine = live.querySelector(`li[data-step="${li.dataset.step}"]`);
    if (mine) patchStep(mine, li);
  }
}

/** Load the dialog's plan. Start is disabled until then, and after if the plan gives a reason; an unread plan gives none. Resolves to "blocked", "unread" when main's CI was not read, or "free"; undefined when a newer ask took over. */
const planAsks = new WeakMap();

/** Make every plan answer still on its way stale: the version it was asked about is no longer the one in the box. */
export function supersedePlan(plan) {
  planAsks.set(plan, (planAsks.get(plan) ?? 0) + 1);
}

export async function loadPlan(plan, start, fetch, version = "") {
  const ask = (planAsks.get(plan) ?? 0) + 1;
  planAsks.set(plan, ask);
  start.disabled = true;
  plan.textContent = "Checking main…";
  let html = null;
  let problem = null;
  try {
    const src = version === "" ? plan.dataset.src : plan.dataset.src + "?version=" + encodeURIComponent(version);
    const response = await fetch(src, { cache: "no-store" });
    if (!response.ok) throw new Error("HTTP " + response.status);
    html = await response.text();
  } catch (error) {
    problem = error.message;
  }
  // A newer ask (the version changed again) owns the plan and Start.
  if (planAsks.get(plan) !== ask) return;
  if (html !== null) plan.innerHTML = html;
  else plan.textContent = "What would ship could not be read: " + problem;
  const blocked = plan.querySelector("[data-blocked]")?.dataset.blocked ?? "";
  start.disabled = blocked !== "";
  start.title = blocked;
  if (blocked !== "") return "blocked";
  return html !== null && plan.querySelector("[data-ci-read]") ? "free" : "unread";
}

/** `seconds` as `DeploysHelper.deployDuration` writes it. */
export const duration = (seconds) =>
  seconds >= 3600
    ? Math.floor(seconds / 3600) + "h " + Math.floor((seconds % 3600) / 60) + "m"
    : seconds < 60
      ? seconds + "s"
      : Math.floor(seconds / 60) + "m " + (seconds % 60) + "s";

/** Bring the page's header line (badge, elapsed time, links) up to date from a poll's. */
export function patchHead(head, fresh) {
  if (head && fresh && head.innerHTML !== fresh.innerHTML) head.innerHTML = fresh.innerHTML;
}

/** Count the elapsed time up between polls, from the seconds the server rendered, so a reader's wrong clock cannot show. */
export function tickElapsed(head, now = () => performance.now()) {
  let from = null;
  return () => {
    const el = head.querySelector("[data-elapsed]");
    if (!el) return;
    // A poll that patched the header brought a new element, and a new count.
    if (from?.el !== el) from = { el, at: now() };
    el.textContent = duration(Number(el.dataset.elapsed) + Math.floor((now() - from.at) / 1000));
  };
}

/**
 * The alerts' clocks, from epoch milliseconds the server rendered, on the
 * server's clock: how long since the current step started or the npm link was
 * issued (`data-since`), and how long the link has left (`data-until`).
 */
export function tickClocks(root, serverNow) {
  for (const el of root.querySelectorAll("[data-since]")) el.textContent = duration(Math.max(0, Math.floor((serverNow() - Number(el.dataset.since)) / 1000)));
  for (const el of root.querySelectorAll("[data-until]")) {
    const left = Math.floor((Number(el.dataset.until) - serverNow()) / 1000);
    el.textContent = left > 0 ? `expires in ${duration(left)}` : "expired";
  }
}

/**
 * The server's clock as of now: its `data-server-now` plus the time since it
 * was read on this page's monotonic clock, so a skewed client clock does not
 * enter (as `tickElapsed`). `at` re-anchors it on each poll's answer.
 */
export function serverClock(serverNow, now = () => performance.now()) {
  let anchor = { server: serverNow, at: now() };
  const clock = () => anchor.server + (now() - anchor.at);
  clock.at = (server) => {
    anchor = { server, at: now() };
  };
  return clock;
}

const SCREEN_KEYS = { ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Enter: "Enter", Escape: "Escape" };

/**
 * The run's own pane, as a terminal with the prompt and key pad of the pane
 * page (pane.js), and its notice when ringo cannot be read or the pane has
 * exited. It asks for the screen only while `card` (the closed-by-default
 * Terminal card) is open. A screen already mounted (a restored snapshot) is
 * not mounted again.
 */
export function mountReleasePane(screen, { life, card, notice, storiesPath }) {
  const pane = screen.dataset.pane;
  const relay = paneRelay(pane);
  if (!relay) return null;
  const relink = storiesPath ? linkStories(storyBook(life.fetch, () => relink(), storiesPath), atBottom) : null;
  if (!screen.parentElement.classList.contains("term")) {
    mountTerm(screen, { id: "releaseMessage", pane, label: "Message to the release pane " + pane });
  }
  const term = screen.closest(".term");
  const box = term.querySelector("textarea[data-term-input]");
  const post = (path, body) => postJson(life.fetch, path, body);
  const prompts = listenPrompts(document, life, () =>
    loop.state.exited
      ? null
      : {
          send: async (text) => {
            const outcome = await post(relay.send, { text });
            loop.pollNow();
            return outcome;
          },
          press: async (key) => {
            const outcome = await post(relay.keys, { keys: [key] });
            loop.pollNow();
            return outcome;
          },
        },
  );
  life.listen(screen, "keydown", (event) => {
    const key = SCREEN_KEYS[event.key];
    if (key === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    if (!event.repeat) prompts.press(pane, key);
  });
  const loop = createPaneLoop({
    async fetchScreen(hash) {
      try {
        const response = await life.fetch(screenUrl(screen.dataset.screenPath, hash), {
          headers: { Accept: "application/json" },
          cache: "no-store",
          signal: AbortSignal.timeout(POLL_MS * 2),
        });
        if (!response.ok) return { error: (await response.text()).slice(0, 200) || "HTTP " + response.status, status: response.status };
        return { body: await response.json() };
      } catch (error) {
        return { error: error && error.message ? error.message : String(error) };
      }
    },
    hidden: () => document.hidden || !card.open,
    paint(html) {
      if (html !== null) {
        paintScreen(screen, html, atBottom);
        paintPrompt(box, html);
      }
      const { exited } = loop.state;
      if (notice) {
        notice.textContent = noticeText(loop.state, { paused: false });
        notice.classList.toggle("bad", !!(exited || loop.state.unreachable));
      }
      box.disabled = exited;
      for (const button of term.querySelectorAll("button[data-term-key]")) button.disabled = exited;
    },
  });
  life.listen(document, "visibilitychange", loop.pollNow);
  life.listen(card, "toggle", loop.pollNow);
  loop.start();
  life.onEnd(loop.stop);
  return { loop, prompts, relink };
}
