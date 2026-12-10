/*
 * The header's search: an input in the nav that opens a modal, which searches
 * as you type. Results are the `/search?q=` page's own rows, read from its
 * HTML, so the modal and the page never disagree on matching or ranking.
 * Enter, or "All results", goes to that page. "/" opens it from anywhere.
 */

/** How many rows the modal shows before "All results". */
export const HEADER_SEARCH_MAX = 8;

/** The rows, the count line and the empty message from a rendered `/search` page; all empty when it drew no results box. */
export function searchRows(html, max = HEADER_SEARCH_MAX) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const box = doc.querySelector("main .box");
  if (!box) return { rows: [], count: "", empty: "" };
  const rows = [...box.querySelectorAll(".item-row")].slice(0, max).map((row) => row.outerHTML);
  const count = box.querySelector(".box-header")?.textContent.trim().replace(/\s+/g, " ") ?? "";
  const empty = box.querySelector(".empty")?.innerHTML ?? "";
  return { rows, count, empty };
}

function debounce(fn, ms) {
  let timer = 0;
  return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); };
}

let asked = 0;

function esc(text) {
  return String(text).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
}

/**
 * One search. Each run takes a ticket before anything else, and drops its
 * answer if a later run (a newer query, or a cleared box) took one since.
 */
export async function run(dialog, fetcher = fetch) {
  const mine = ++asked;
  const input = dialog.querySelector("input[name=q]");
  const body = dialog.querySelector(".palette-body");
  const all = dialog.querySelector(".header-search-all");
  const q = input.value.trim();
  const url = `${dialog.dataset.action}?q=${encodeURIComponent(q)}`;
  all.href = url;
  all.hidden = q === "";
  if (q === "") { body.innerHTML = ""; return; }
  let html;
  try {
    const response = await fetcher(url, { headers: { Accept: "text/html" } });
    if (mine !== asked) return;
    if (!response.ok) throw new Error(String(response.status));
    html = await response.text();
  } catch {
    if (mine !== asked) return;
    body.innerHTML = '<div class="empty">Search did not answer. The full page may.</div>';
    return;
  }
  if (mine !== asked) return;
  const found = searchRows(html);
  if (!found.rows.length && !found.empty) { body.innerHTML = ""; all.hidden = true; return; }
  body.innerHTML = found.rows.length
    ? `<div class="header-search-count muted">${esc(found.count)}</div>${found.rows.join("")}`
    : `<div class="empty">${found.empty}</div>`;
}

const search = debounce((dialog) => run(dialog), 150);

function open(seed) {
  const dialog = document.getElementById("headerSearch");
  if (!dialog || dialog.open) return;
  const input = dialog.querySelector("input[name=q]");
  if (seed) input.value = seed;
  dialog.showModal();
  input.focus();
  if (seed) input.setSelectionRange(input.value.length, input.value.length);
  else input.select();
  run(dialog);
}

/**
 * The header input opens the modal when it is clicked or typed into, never on
 * focus alone, so tabbing through the nav passes it (WCAG 3.2.1); an IME
 * composition is carried over when it ends. Enter in it still submits to the
 * full page. One Esc closes the modal, even with text in its search box.
 */
export function installHeaderSearch(root = document) {
  root.addEventListener("click", (event) => {
    if (event.target.matches?.(".nav-search input")) { open(event.target.value.trim()); return; }
    const dialog = event.target.closest?.("#headerSearch");
    if (!dialog) return;
    if (event.target === dialog || event.target.closest("a, [data-header-search-close]")) dialog.close();
  });
  const carry = (target) => {
    const seed = target.value;
    target.value = "";
    open(seed);
  };
  root.addEventListener("compositionend", (event) => {
    if (event.target.matches?.(".nav-search input")) carry(event.target);
  });
  root.addEventListener("input", (event) => {
    if (event.target.matches?.(".nav-search input")) {
      if (!event.isComposing) carry(event.target);
    } else if (event.target.matches?.("#headerSearch input[name=q]")) {
      search(event.target.closest("dialog"));
    }
  });
  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.isComposing && event.target.closest?.("#headerSearch")) {
      event.preventDefault();
      event.target.closest("dialog").close();
      return;
    }
    if (event.key !== "/" || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (root.querySelector("dialog[open]")) return;
    if (event.target.closest?.("input, textarea, select, [contenteditable=''], [contenteditable=true]")) return;
    event.preventDefault();
    open();
  });
  root.addEventListener("submit", (event) => {
    if (event.target.closest?.("#headerSearch")) event.target.closest("dialog").close();
  });
  root.addEventListener("turbo:before-cache", () => {
    const dialog = root.getElementById?.("headerSearch");
    if (dialog?.open) dialog.close();
  });
}
