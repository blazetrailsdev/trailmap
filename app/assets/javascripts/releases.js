/*
 * /releases and /releases/:version.
 *
 * Index: "New release" opens a dialog with the proposed version and posts
 * ringo's `release/start` through trailmap's fleet control relay, then opens
 * the run's page.
 *
 * Run page: fills the log from the terminal-emulator route, and while the run
 * is running (`#releaseConfig` is rendered only then) re-reads the page and
 * swaps `.release-live` in, as deploys.js does the deploy history. "Tag & push
 * by hand" posts ringo's `release/tag`.
 */
import { pageLife } from "./page-life.js";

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
 * bottom: one who scrolled back to read stays where they are.
 */
async function loadLog(pre) {
  if (!pre) return;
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

const stepName = (details) => details.closest("li")?.querySelector("b")?.textContent;

function wireTag(root) {
  for (const button of root.querySelectorAll("[data-release-tag]")) {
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
  // Each step's log stays as the reader left it, open or closed; a step not
  // on the page before opens as the server drew it.
  const seen = new Map([...live.querySelectorAll("li details")].map((d) => [stepName(d), d.open]));
  for (const d of fresh.querySelectorAll("li details")) {
    if (seen.has(stepName(d))) d.open = seen.get(stepName(d));
  }
  // The full log is carried over, not redrawn empty, so it keeps its scroll.
  const oldLog = live.querySelector("pre.release-log");
  const newLog = fresh.querySelector("pre.release-log");
  if (oldLog && newLog) newLog.replaceWith(oldLog);
  live.replaceWith(fresh);
  wireTag(fresh);
  await loadLog(fresh.querySelector("pre.release-log[data-src]"));
  if (fresh.dataset.runStatus === "running") return again();
  // The run ended: the header's badge and duration, and a published
  // release's line and packages, sit outside the swapped element, so the
  // finished page is read whole, once.
  location.reload();
}

wireNewRelease();
wireTag(document);
loadLog(document.querySelector("pre.release-log[data-src]"));
const config = document.getElementById("releaseConfig");
if (config) life.later(() => refresh(Number(config.dataset.refreshMs)), Number(config.dataset.refreshMs));
