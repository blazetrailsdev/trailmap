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
  button.addEventListener("click", () => {
    show(status, "", false);
    dialog.showModal();
    input.focus();
  });
  form.addEventListener("submit", async (event) => {
    if (event.submitter?.value !== "start") return;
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

async function loadLog(root) {
  const pre = root.querySelector("pre.release-log[data-src]");
  if (!pre) return;
  try {
    const response = await life.fetch(pre.dataset.src, { cache: "no-store" });
    const text = await response.text();
    if (!response.ok) throw new Error(response.status + " " + text.trim());
    // ringo-core's HTML: it escapes the capture and adds only its own spans.
    pre.innerHTML = text;
    pre.scrollTop = pre.scrollHeight;
  } catch (error) {
    pre.textContent = "(log unreadable: " + error.message + ")";
  }
}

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
    if (!response.ok) return again();
    next = new DOMParser().parseFromString(await response.text(), "text/html");
  } catch {
    return again();
  }
  const live = document.querySelector(".release-live");
  const fresh = next.querySelector(".release-live");
  if (!live || !fresh) return again();
  const open = new Set([...live.querySelectorAll("li details[open]")].map((d) => d.closest("li")?.querySelector("b")?.textContent));
  for (const d of fresh.querySelectorAll("li details")) if (open.has(d.closest("li")?.querySelector("b")?.textContent)) d.open = true;
  live.replaceWith(fresh);
  wireTag(fresh);
  await loadLog(fresh);
  if (next.getElementById("releaseConfig")) again();
  else location.reload();
}

wireNewRelease();
wireTag(document);
loadLog(document);
const config = document.getElementById("releaseConfig");
if (config) life.later(() => refresh(Number(config.dataset.refreshMs)), Number(config.dataset.refreshMs));
