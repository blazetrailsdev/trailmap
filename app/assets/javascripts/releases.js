/*
 * /releases and /releases/:version.
 *
 * Index: "New release" opens a dialog with the proposed version, loads what
 * would ship and whether Start is refused (`releases/plan`), and posts
 * ringo's `release/start` through trailmap's fleet control relay, then opens
 * the run's page.
 *
 * Run page: while the run is running (`#releaseConfig` is rendered only
 * then) re-reads the page every few seconds and patches each step in place
 * (release-live.js), reloading only when the page's shape changes. The
 * Terminal card, closed by default, holds the run's live pane with the prompt
 * and key pad of every other pane page, or a finished run's replayed log.
 * "Tag & push by hand" posts ringo's `release/tag`, and "Resume run" its
 * `release/resume`.
 */
import { pageLife } from "./page-life.js";
import { wireNotify } from "./release-notify.js";
import { loadPlan, mountReleasePane, patchHead, patchLive, pollAction, serverClock, supersedePlan, tickClocks, tickElapsed, toBottom } from "./release-live.js";

const life = pageLife();

function csrfHeaders() {
  const meta = document.querySelector('meta[name="csrf-token"]');
  return { "Content-Type": "application/json", ...(meta ? { "X-CSRF-Token": meta.content } : {}) };
}

async function control(path, body) {
  const response = await fetch(`/fleet/control/${path}`, { method: "POST", headers: csrfHeaders(), body: JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(text.trim() || response.statusText);
  return text;
}

function show(el, text, failed) {
  if (!el) return;
  el.textContent = text;
  el.hidden = text === "";
  el.classList.toggle("deploy-err", failed);
}

/** The clock of the plan now in the dialog, by its own element: a plan read again brings a new one. */
let planClock = null;

function wireNewRelease() {
  const button = document.getElementById("newRelease");
  const dialog = document.getElementById("newReleaseDialog");
  const form = document.getElementById("newReleaseForm");
  if (!button || !dialog || !form) return;
  const input = document.getElementById("releaseVersion");
  const status = document.getElementById("newReleaseStatus");
  const start = document.getElementById("startRelease");
  // Cancel is type="button", so the form's default button, the one Enter in
  // the version box presses, is Start.
  document.getElementById("cancelRelease")?.addEventListener("click", () => dialog.close());
  const plan = document.getElementById("releasePlan");
  // The plan is read once, but the dialog can stay open for minutes: its ages go on counting.
  (function count() {
    const read = plan.querySelector("[data-server-now]");
    if (read && dialog.open) {
      if (planClock?.read !== read) planClock = { read, now: serverClock(Number(read.dataset.serverNow)) };
      tickClocks(read, planClock.now);
    }
    life.later(count, 1000);
  })();
  let opening = 0;
  button.addEventListener("click", () => {
    opening += 1;
    show(status, "", false);
    dialog.showModal();
    input.focus();
    loadPlan(plan, start, life.fetch, input.value.trim());
  });
  // The plan checks the version against npm and the tags: ask again once typing stops.
  // Start waits for the answer about the version now in the box.
  let typing = null;
  input.addEventListener("input", () => {
    clearTimeout(typing);
    supersedePlan(plan);
    start.disabled = true;
    if (!input.checkValidity()) {
      plan.textContent = "Not a release version.";
      return;
    }
    typing = setTimeout(() => loadPlan(plan, start, life.fetch, input.value.trim()), 400);
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!input.reportValidity()) return;
    const version = input.value.trim();
    // main can have gone red since the plan was read.
    show(status, "Checking main again…", false);
    clearTimeout(typing);
    const asked = opening;
    const answer = await loadPlan(plan, start, life.fetch, version);
    // Cancel or Esc while it was read calls the start off, also if the dialog is open again by now.
    if (!dialog.open || opening !== asked) return;
    if (answer !== "free") {
      // Undefined: the version was edited meanwhile, and its own plan is on its way.
      const why = answer === "blocked" ? "Not started: see above." : "Not started: main's CI could not be read again. Try again in a minute.";
      show(status, answer === undefined ? "" : why, true);
      return;
    }
    start.disabled = true;
    show(status, "Asking ringo to start the release…", false);
    try {
      await control("release/start", { version });
      location.href = `/releases/${encodeURIComponent(version)}`;
    } catch (error) {
      show(status, String(error.message || error), true);
      start.disabled = false;
    }
  });
}

/** Each log pre and the text last drawn into it. */
const shown = new WeakMap();

/**
 * Replay a finished run's log into the Terminal card, once it is opened: while
 * a run is going the card holds its live pane instead.
 */
async function loadLog(pre, again = false) {
  if (!pre || !pre.closest("details")?.open || (shown.has(pre) && !again)) return;
  try {
    const response = await life.fetch(pre.dataset.src, { cache: "no-store" });
    const text = await response.text();
    if (!response.ok) throw new Error(response.status + " " + text.trim());
    // Unchanged: left alone, so a selection in it survives the poll.
    if (shown.get(pre) === text) return;
    const following = !shown.has(pre) || pre.scrollHeight - pre.scrollTop - pre.clientHeight < 24;
    // ringo-core's HTML: it escapes the capture and adds only its own spans.
    pre.innerHTML = text;
    shown.set(pre, text);
    if (following) pre.scrollTop = pre.scrollHeight;
  } catch (error) {
    // A re-read that fails keeps the log already shown; only a first read
    // says it failed, and reopening the card asks again.
    if (!shown.has(pre)) pre.textContent = "(log unreadable: " + error.message + ")";
  }
}

const OPEN_KEY = "release-terminal-open:" + location.pathname + location.search;

/** The Terminal card: closed by default, and kept as the reader left it across the page's own reloads. */
function wireTerminal() {
  const card = document.getElementById("releaseTerminal");
  if (!card) return null;
  try {
    if (sessionStorage.getItem(OPEN_KEY) === "1") card.open = true;
  } catch {
    // Storage is a convenience: without it the card starts closed.
  }
  life.listen(card, "toggle", () => {
    try {
      sessionStorage.setItem(OPEN_KEY, card.open ? "1" : "0");
    } catch {
      // As above.
    }
    loadLog(card.querySelector("pre.release-log[data-src]"));
  });
  loadLog(card.querySelector("pre.release-log[data-src]"));
  return card;
}

const wired = new WeakSet();

function wireTag(root) {
  for (const button of root.querySelectorAll("[data-release-tag]")) {
    if (wired.has(button)) continue;
    wired.add(button);
    button.addEventListener("click", async () => {
      const status = document.getElementById("releaseTagStatus");
      button.disabled = true;
      show(status, "Tagging the merge commit and pushing the tag…", false);
      try {
        show(status, (await control("release/tag", { version: button.dataset.releaseTag })).trim() || "Tag pushed.", false);
      } catch (error) {
        show(status, String(error.message || error), true);
        button.disabled = false;
      }
    });
  }
}

/** "Retry v<version>": a new run of a failed run's version, whose page it opens. */
function wireRetry(root) {
  for (const button of root.querySelectorAll("[data-release-retry]")) {
    button.addEventListener("click", async () => {
      const status = document.getElementById("releaseRetryStatus");
      const version = button.dataset.releaseRetry;
      button.disabled = true;
      show(status, `Asking ringo to start v${version} again…`, false);
      try {
        await control("release/start", { version });
        location.href = `/releases/${encodeURIComponent(version)}`;
      } catch (error) {
        show(status, String(error.message || error), true);
        button.disabled = false;
      }
    });
  }
}

/** "Resume run": the failed run again from the step after the last that succeeded, whose page it opens. */
function wireResume(root) {
  for (const button of root.querySelectorAll("[data-release-resume]")) {
    button.addEventListener("click", async () => {
      const status = document.getElementById("releaseRetryStatus");
      button.disabled = true;
      show(status, "Asking ringo to resume the run…", false);
      try {
        const run = JSON.parse(await control("release/resume", { id: button.dataset.releaseResume }));
        location.href = `/releases/${encodeURIComponent(run.version)}?run=${encodeURIComponent(run.id)}`;
      } catch (error) {
        show(status, String(error.message || error), true);
        button.disabled = false;
      }
    });
  }
}

/** Each step log shows its newest lines when drawn and whenever it is opened. */
function wireStepLogs(root) {
  for (const details of root.querySelectorAll("details.rs-log")) {
    toBottom(details);
    life.listen(details, "toggle", () => toBottom(details));
  }
}

const config = document.getElementById("releaseConfig");
const clock = config ? serverClock(Number(config.dataset.serverNow)) : null;

async function refresh(ms) {
  const again = () => life.later(() => refresh(ms), ms);
  let next;
  try {
    const response = await life.fetch(location.href, { cache: "no-store" });
    // A 404 or a 5xx while ringo is slow or restarting says nothing about
    // whether the run finished: keep asking, as deploys.js does.
    if (!response.ok) return again();
    next = new DOMParser().parseFromString(await response.text(), "text/html");
  } catch {
    return again();
  }
  const live = document.querySelector(".release-live");
  const action = pollAction(live, next.querySelector(".release-live"));
  if (action === "reload") return location.reload();
  const freshConfig = next.getElementById("releaseConfig");
  if (clock && freshConfig) clock.at(Number(freshConfig.dataset.serverNow));
  if (action === "patch") {
    document.title = next.title;
    patchHead(document.getElementById("releaseHead"), next.getElementById("releaseHead"));
    patchLive(live, next.querySelector(".release-live"));
    wireTag(live);
    // A running run without its pane yet shows its log, which grows: read it again.
    await loadLog(live.querySelector("pre.release-log[data-src]"), true);
  }
  again();
}

wireNewRelease();
// The sticky alerts sit under the sticky nav, whose height changes as it wraps.
const nav = document.querySelector(".nav");
if (nav) {
  const navHeight = () => document.documentElement.style.setProperty("--nav-h", nav.offsetHeight + "px");
  navHeight();
  new ResizeObserver(navHeight).observe(nav);
}
const notify = document.getElementById("notifyMe");
if (notify) wireNotify(notify, document.getElementById("notifyStatus"));
wireTag(document);
wireRetry(document);
wireResume(document);
wireStepLogs(document);
const card = wireTerminal();
const screen = document.getElementById("releasePane");
if (card && screen) {
  mountReleasePane(screen, { life, card, notice: document.getElementById("releasePaneNotice"), storiesPath: config?.dataset.storiesPath });
}
const head = document.getElementById("releaseHead");
if (config && head) {
  const tick = tickElapsed(head);
  (function again() {
    tick();
    tickClocks(document.getElementById("releaseAlerts") ?? document, clock);
    life.later(again, 1000);
  })();
}
if (config) life.later(() => refresh(Number(config.dataset.refreshMs)), Number(config.dataset.refreshMs));
