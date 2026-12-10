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

async function run(dialog) {
  const input = dialog.querySelector("input[name=q]");
  const body = dialog.querySelector(".palette-body");
  const all = dialog.querySelector(".header-search-all");
  const q = input.value.trim();
  const url = `${dialog.dataset.action}?q=${encodeURIComponent(q)}`;
  all.href = url;
  all.hidden = q === "";
  if (q === "") { body.innerHTML = ""; return; }
  const mine = ++asked;
  const response = await fetch(url, { headers: { Accept: "text/html" } });
  if (mine !== asked) return;
  const found = searchRows(await response.text());
  if (!found.rows.length && !found.empty) { body.innerHTML = ""; all.hidden = true; return; }
  body.innerHTML = found.rows.length
    ? `<div class="header-search-count muted">${found.count.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c])}</div>${found.rows.join("")}`
    : `<div class="empty">${found.empty}</div>`;
}

const search = debounce(run, 150);

function open(seed) {
  const dialog = document.getElementById("headerSearch");
  if (!dialog || dialog.open) return;
  const input = dialog.querySelector("input[name=q]");
  if (seed !== undefined) input.value = seed;
  dialog.showModal();
  input.focus();
  input.select();
  run(dialog);
}

export function installHeaderSearch(root = document) {
  root.addEventListener("focusin", (event) => {
    if (event.target.matches?.(".nav-search input")) { event.target.blur(); open(event.target.value); }
  });
  root.addEventListener("click", (event) => {
    const dialog = event.target.closest?.("#headerSearch");
    if (dialog && event.target === dialog) dialog.close();
    if (event.target.closest?.("#headerSearch a")) dialog?.close();
  });
  root.addEventListener("input", (event) => {
    if (event.target.matches?.("#headerSearch input[name=q]")) search(event.target.closest("dialog"));
  });
  root.addEventListener("keydown", (event) => {
    if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
    const t = event.target;
    if (t.closest?.("input, textarea, select, [contenteditable=''], [contenteditable=true]")) return;
    event.preventDefault();
    open();
  });
  root.addEventListener("submit", (event) => {
    if (event.target.closest?.("#headerSearch")) event.target.closest("dialog").close();
  });
}
