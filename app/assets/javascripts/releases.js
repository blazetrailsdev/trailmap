/*
 * /releases and /releases/:version.
 *
 * Index: "New release" opens a dialog with the proposed version and posts
 * ringo's `release/start` through trailmap's fleet control relay, then opens
 * the run's page.
 *
 * Run page: while the run is running (`#releaseConfig` is rendered only
 * then) re-reads the page every few seconds and patches each step in place,
 * opening a step's log while it runs or failed and closing it once it moves
 * on. The run's pane is a live terminal with the prompt and key pad of every
 * other pane page. The whole log is a closed card, read when opened. "Tag &
 * push by hand" posts ringo's `release/tag`.
 */
import { pageLife } from "./page-life.js";
import { POLL_MS, atBottom, screenUrl } from "./pane-format.js";
import { createPaneLoop, linkStories, paintScreen } from "./pane-loop.js";
import { listenPrompts, mountTerm, paintPrompt, paneRelay, postJson } from "./term-input.js";
import { storyBook } from "./term-links.js";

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
  button.addEventListener("click", () => {
    show(status, "", false);
    dialog.showModal();
    input.focus();
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!input.reportValidity()) return;
    const version = input.value.trim();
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

/**
 * Fill the full log. It follows the tail only while the reader is at the
 * bottom: one who scrolled back to read stays where they are. The log card is
 * closed by default, so it is read only once it is opened.
 */
async function loadLog(pre) {
  if (!pre || !pre.closest("details")?.open) return;
  const following = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 24;
  try {
    const response = await life.fetch(pre.dataset.src, { cache: "no-store" });
    const text = await response.text();
    if (!response.ok) throw new Error(response.status + " " + text.trim());
    const top = pre.scrollTop;
    // ringo-core's HTML: it escapes the capture and adds only its own spans.
    pre.innerHTML = text;
    pre.scrollTop = following ? pre.scrollHeight : top;
  } catch (error) {
    pre.textContent = "(log unreadable: " + error.message + ")";
  }
}

function wireLog() {
  const card = document.getElementById("releaseLog");
  card?.addEventListener("toggle", () => loadLog(card.querySelector("pre.release-log[data-src]")));
}

function wireTag(root) {
  for (const button of root.querySelectorAll("[data-release-tag]")) {
    if (button.dataset.wired) continue;
    button.dataset.wired = "1";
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

/** A step's log opens while it runs or has failed, and closes once it has moved on. */
const opens = (state) => state === "running" || state === "failed";

/**
 * Bring one step up to date in place: its dot, its line, its log. Its log
 * opens or closes only when the step's state changes, so a reader who opened
 * a finished step's log keeps it open until the step moves again.
 */
function patchStep(li, fresh) {
  const state = fresh.dataset.state;
  const changed = li.dataset.state !== state;
  li.className = fresh.className;
  li.dataset.state = state;
  const head = li.querySelector(".rs-head");
  const freshHead = fresh.querySelector(".rs-head");
  if (head && freshHead && head.innerHTML !== freshHead.innerHTML) head.innerHTML = freshHead.innerHTML;
  const details = li.querySelector("details.rs-log");
  const freshDetails = fresh.querySelector("details.rs-log");
  if (!details || !freshDetails) return;
  details.hidden = freshDetails.hidden;
  const pre = details.querySelector("pre");
  const text = freshDetails.querySelector("pre").textContent;
  if (pre.textContent !== text) {
    const following = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 24;
    pre.textContent = text;
    if (following) pre.scrollTop = pre.scrollHeight;
  }
  if (changed) details.open = opens(state);
}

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
  const fresh = next.querySelector(".release-live");
  // An answer without the run (ringo unreachable for a moment) is not the end
  // of it: only an answer that has the run, finished, stops the poll.
  if (!live || !fresh || !fresh.dataset.runStatus) return again();
  if (fresh.dataset.runStatus !== "running") {
    // The run ended: the header's badge and duration, and a published
    // release's line and packages, are drawn once, by a whole read.
    location.reload();
    return;
  }
  // Patched, never swapped: the terminal, the open log and every scroll stay.
  const alerts = live.querySelector("#releaseAlerts");
  const freshAlerts = fresh.querySelector("#releaseAlerts");
  if (alerts && freshAlerts && alerts.innerHTML !== freshAlerts.innerHTML) alerts.innerHTML = freshAlerts.innerHTML;
  for (const li of fresh.querySelectorAll("li[data-step]")) {
    const mine = live.querySelector(`li[data-step="${li.dataset.step}"]`);
    if (mine) patchStep(mine, li);
  }
  wireTag(live);
  await loadLog(live.querySelector("pre.release-log[data-src]"));
  again();
}

/**
 * The run's own pane, as a terminal with the prompt and key pad every other
 * pane in trailmap has (pane.js): a prompt the run stops at is answered here.
 */
function mountPane(screen) {
  if (!screen) return;
  const pane = screen.dataset.pane;
  const relay = paneRelay(pane);
  if (!relay) return;
  const config = document.getElementById("releaseConfig");
  if (config?.dataset.storiesPath) linkStories(storyBook(life.fetch, () => {}, config.dataset.storiesPath), atBottom);
  mountTerm(screen, { id: "releaseMessage", pane, label: "Message to the release pane " + pane });
  const box = document.getElementById("releaseMessage");
  const post = (path, body) => postJson(life.fetch, path, body);
  const press = async (key) => {
    const outcome = await post(relay.keys, { keys: [key] });
    loop.pollNow();
    return outcome;
  };
  listenPrompts(document, life, () =>
    loop.state.exited
      ? null
      : {
          send: async (text) => {
            const outcome = await post(relay.send, { text });
            loop.pollNow();
            return outcome;
          },
          press,
        },
  );
  const SCREEN_KEYS = { ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Enter: "Enter", Escape: "Escape" };
  screen.addEventListener("keydown", (event) => {
    const key = SCREEN_KEYS[event.key];
    if (key === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    if (!event.repeat) press(key);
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
    hidden: () => document.hidden,
    paint(html) {
      if (html !== null) {
        paintScreen(screen, html, atBottom);
        paintPrompt(box, html);
      }
      box.disabled = loop.state.exited;
    },
  });
  life.listen(document, "visibilitychange", loop.pollNow);
  loop.start();
  life.onEnd(loop.stop);
}

wireNewRelease();
wireTag(document);
wireLog();
mountPane(document.getElementById("releasePane"));
const config = document.getElementById("releaseConfig");
if (config) life.later(() => refresh(Number(config.dataset.refreshMs)), Number(config.dataset.refreshMs));
