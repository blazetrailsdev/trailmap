/*
 * The header's search: an input in the nav that opens a modal, which searches
 * as you type. Results are the `/search?q=` page's own rows, read from its
 * HTML, so the modal and the page never disagree on matching or ranking.
 * As the dashboard's palette did, it groups them by kind under scope chips
 * (a group sits where its best row ranks, so the page's order still leads),
 * marks the match, and lets ↑ and ↓ pick a row that Enter opens. Enter with
 * no row picked, or "All results", goes to the page. "/" opens it anywhere.
 */

/** How many rows of each kind the modal shows before "All results". */
export const HEADER_SEARCH_MAX = 8;

/** The kinds, in the order their groups are drawn, by the tag the page gives a row. */
export const SEARCH_KINDS = [
  ["rfc", "RFCs"],
  ["story", "Stories"],
];

const kindOf = (row) => (row.querySelector(".tag")?.textContent.trim() === "RFC" ? "rfc" : "story");

/**
 * The rows (up to `max` of each kind), each row's kind, the count line and
 * the empty message from a rendered `/search` page; all empty when it drew no
 * results box.
 */
export function searchRows(html, max = HEADER_SEARCH_MAX) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const box = doc.querySelector("main .box");
  if (!box) return { rows: [], kinds: [], count: "", empty: "" };
  const taken = { rfc: 0, story: 0 };
  const rows = [];
  const kinds = [];
  for (const row of box.querySelectorAll(".item-row")) {
    const kind = kindOf(row);
    if (taken[kind]++ >= max) continue;
    rows.push(row.outerHTML);
    kinds.push(kind);
  }
  const count = box.querySelector(".box-header")?.textContent.trim().replace(/\s+/g, " ") ?? "";
  const empty = box.querySelector(".empty")?.innerHTML ?? "";
  return { rows, kinds, count, empty };
}

/** Mark every match of `query` in `root`'s text, ASCII-case-insensitively, as the palette does. */
export function markMatches(root, query) {
  const needle = String(query || "").trim().toLowerCase();
  if (!needle) return;
  const walker = root.ownerDocument.createTreeWalker(root, 4);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const text = node.nodeValue;
    const lower = text.replace(/[A-Z]/g, (c) => c.toLowerCase());
    let at = lower.indexOf(needle);
    if (at < 0) continue;
    const frag = root.ownerDocument.createDocumentFragment();
    let from = 0;
    while (at >= 0) {
      frag.append(text.slice(from, at));
      const mark = root.ownerDocument.createElement("mark");
      mark.textContent = text.slice(at, at + needle.length);
      frag.append(mark);
      from = at + needle.length;
      at = lower.indexOf(needle, from);
    }
    frag.append(text.slice(from));
    node.replaceWith(frag);
  }
}

/** The modal's last answer, by dialog: what `draw` scopes and selects over. */
const answers = new WeakMap();

/**
 * Draw the last answer under the dialog's scope (`data-scope`: all, rfc or
 * story), grouped by kind, with the row ↑ or ↓ picked (`data-selected`, -1 for none) marked.
 */
export function draw(dialog) {
  const body = dialog.querySelector(".palette-body");
  const chips = dialog.querySelector(".palette-scopes");
  const input = dialog.querySelector("input[name=q]");
  const found = answers.get(dialog);
  if (!found || !found.rows.length) {
    if (chips) { chips.hidden = true; chips.innerHTML = ""; }
    body.removeAttribute("role");
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    return;
  }
  const counts = Object.fromEntries(SEARCH_KINDS.map(([kind]) => [kind, found.kinds.filter((k) => k === kind).length]));
  if (!counts[dialog.dataset.scope]) dialog.dataset.scope = "all";
  const scope = dialog.dataset.scope;
  if (chips) {
    const chip = (kind, label) =>
      `<button type="button" class="chip" data-header-search-scope="${kind}" aria-pressed="${scope === kind}">${esc(label)}</button>`;
    chips.innerHTML = chip("all", "All") + SEARCH_KINDS.filter(([kind]) => counts[kind]).map(([kind, label]) => chip(kind, `${label} ${counts[kind]}`)).join("");
    chips.hidden = false;
  }
  const query = input.value;
  const box = dialog.ownerDocument.createElement("div");
  let n = 0;
  const selected = Number(dialog.dataset.selected ?? -1);
  const ranked = [...SEARCH_KINDS].sort(([a], [b]) => rank(found.kinds, a) - rank(found.kinds, b));
  for (const [kind, label] of ranked) {
    if (scope !== "all" && scope !== kind) continue;
    const mine = found.rows.filter((_, i) => found.kinds[i] === kind);
    if (!mine.length) continue;
    box.insertAdjacentHTML("beforeend", `<div class="palette-group" role="presentation">${label}</div>`);
    for (const html of mine) {
      box.insertAdjacentHTML("beforeend", html);
      const row = box.lastElementChild;
      const at = n++;
      row.id = `header-search-opt-${at}`;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(at === selected));
      row.classList.toggle("on", at === selected);
      for (const el of row.querySelectorAll(".row-title, code, .search-snippet")) markMatches(el, query);
    }
  }
  body.setAttribute("role", "listbox");
  input.setAttribute("aria-expanded", "true");
  body.replaceChildren(...box.childNodes);
  const count = dialog.querySelector(".header-search-count");
  if (count) count.textContent = found.count;
  if (selected >= 0 && selected < n) input.setAttribute("aria-activedescendant", `header-search-opt-${selected}`);
  else input.removeAttribute("aria-activedescendant");
}

const clearCount = (dialog) => {
  const count = dialog.querySelector(".header-search-count");
  if (count) count.textContent = "";
};

/** Where a kind's best row ranks on the page; a kind with no rows goes last. */
const rank = (kinds, kind) => (kinds.includes(kind) ? kinds.indexOf(kind) : Infinity);

/** The rows `draw` drew, in the order ↑ and ↓ move through them. */
const options = (dialog) => [...dialog.querySelectorAll('.palette-body [role="option"]')];

/** Move the selection by `step`, wrapping (↑ from none picks the last row), and keep the row in sight. */
function move(dialog, step) {
  const count = options(dialog).length;
  if (!count) return;
  const from = Number(dialog.dataset.selected ?? -1);
  dialog.dataset.selected = String(from < 0 ? (step > 0 ? 0 : count - 1) : (from + step + count) % count);
  draw(dialog);
  dialog.querySelector('.palette-body [aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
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
  dialog.dataset.selected = "-1";
  draw(dialog);
  if (q === "") { answers.delete(dialog); body.innerHTML = ""; draw(dialog); clearCount(dialog); return; }
  let html;
  try {
    const response = await fetcher(url, { headers: { Accept: "text/html" } });
    if (mine !== asked) return;
    if (!response.ok) throw new Error(String(response.status));
    html = await response.text();
  } catch {
    if (mine !== asked) return;
    answers.delete(dialog);
    draw(dialog);
    clearCount(dialog);
    body.innerHTML = '<div class="empty">Search did not answer. The full page may.</div>';
    return;
  }
  if (mine !== asked) return;
  const found = searchRows(html);
  dialog.dataset.selected = "-1";
  answers.set(dialog, found);
  if (!found.rows.length) {
    draw(dialog);
    clearCount(dialog);
    body.innerHTML = found.empty ? `<div class="empty">${found.empty}</div>` : "";
    if (!found.empty) all.hidden = true;
    return;
  }
  draw(dialog);
}

const search = debounce((dialog) => run(dialog), 150);

function open(seed) {
  const dialog = document.getElementById("headerSearch");
  if (!dialog || dialog.open) return;
  const input = dialog.querySelector("input[name=q]");
  if (seed) input.value = seed;
  dialog.dataset.scope = "all";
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
    const scope = event.target.closest("[data-header-search-scope]");
    if (scope) {
      dialog.dataset.scope = scope.dataset.headerSearchScope;
      dialog.dataset.selected = "-1";
      draw(dialog);
      dialog.querySelector("input[name=q]").focus();
      return;
    }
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
      const dialog = event.target.closest("dialog");
      if (dialog.dataset.selected !== "-1") {
        dialog.dataset.selected = "-1";
        draw(dialog);
      }
      search(dialog);
    }
  });
  root.addEventListener("keydown", (event) => {
    const inBox = event.target.matches?.("#headerSearch input[name=q]");
    if (inBox && !event.isComposing && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      move(event.target.closest("dialog"), event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (inBox && !event.isComposing && event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      const dialog = event.target.closest("dialog");
      const link = dialog.querySelector('.palette-body [aria-selected="true"] a.row-title');
      if (link) {
        event.preventDefault();
        link.click();
        return;
      }
    }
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
