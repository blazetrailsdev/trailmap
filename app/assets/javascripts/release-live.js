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
  if (fresh.dataset.runStatus !== "running") return "reload";
  if (fresh.dataset.shape !== live.dataset.shape) return "reload";
  return "patch";
}

/** Patch `live` from `fresh`, a poll's answer of the same shape. */
export function patchLive(live, fresh) {
  const alerts = live.querySelector("#releaseAlerts");
  const freshAlerts = fresh.querySelector("#releaseAlerts");
  if (alerts && freshAlerts && alerts.innerHTML !== freshAlerts.innerHTML) alerts.innerHTML = freshAlerts.innerHTML;
  for (const li of fresh.querySelectorAll("li[data-step]")) {
    const mine = live.querySelector(`li[data-step="${li.dataset.step}"]`);
    if (mine) patchStep(mine, li);
  }
}

/** Load the dialog's plan. Start is disabled until then, and after if the plan gives a reason; an unread plan gives none. */
export async function loadPlan(plan, start, fetch, version = "") {
  start.disabled = true;
  plan.textContent = "Checking main…";
  try {
    const src = version === "" ? plan.dataset.src : plan.dataset.src + "?version=" + encodeURIComponent(version);
    const response = await fetch(src, { cache: "no-store" });
    if (!response.ok) throw new Error("HTTP " + response.status);
    plan.innerHTML = await response.text();
  } catch (error) {
    plan.textContent = "What would ship could not be read: " + error.message;
  }
  const blocked = plan.querySelector("[data-blocked]")?.dataset.blocked ?? "";
  start.disabled = blocked !== "";
  start.title = blocked;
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
 * The alerts' clocks, counted from epoch milliseconds the server rendered:
 * how long the current step has run (`data-since`) and how long the npm link
 * has left (`data-expires`).
 */
export function tickClocks(root, now = () => Date.now()) {
  for (const el of root.querySelectorAll("[data-since]")) el.textContent = duration(Math.max(0, Math.floor((now() - Number(el.dataset.since)) / 1000)));
  for (const el of root.querySelectorAll("[data-expires]")) {
    const left = Math.floor((Number(el.dataset.expires) - now()) / 1000);
    el.textContent = left > 0 ? duration(left) : "now: the link has expired, npm will print a new one";
  }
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
