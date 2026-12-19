/*
 * The prompt docked over a live pane's terminal, the same on the pane page,
 * the RFC page's Session tab and the dashboard's open terminals: its markup,
 * which key does what, and the wiring that sends a line or presses a key.
 *
 * Claude Code's own suggestion (`suggestedMessage`) is the box's placeholder,
 * so the browser shows it only while the box is empty; Tab takes it.
 */
import { DIM, PROMPT_START, suggestedMessage } from "./fleet-format.js";

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const PROMPT_PLACEHOLDER = "Message the agent";

/**
 * The keys the pad under the terminal presses: ringo's name, label, accessible
 * name and place on the pad's grid. Column 1 is maximize over clear, column 2
 * Home over End, column 3 a spacer (empty on a wide screen, the slack on a
 * phone), and past it 20px halves, so a key spans two: Esc over Left, Up over
 * Down, and Tab filling the top row from Up to Enter. Enter is the AT keyboard's
 * L: narrow on top, its foot wide, starting where Right ends.
 */
export const TERM_KEYS = [
  ["Escape", "⎋ Esc", "Escape", "1 / 4 / 2 / 6"],
  ["Up", "↑", "Up", "1 / 6 / 2 / 8"],
  ["Tab", "⇥ Tab", "Tab", "1 / 8 / 2 / 11"],
  ["Left", "←", "Left", "2 / 4 / 3 / 6"],
  ["Down", "↓", "Down", "2 / 6 / 3 / 8"],
  ["Right", "→", "Right", "2 / 8 / 3 / 10"],
  ["Enter", "Enter ⏎", "Enter", "1 / 10 / 3 / 13"],
];

/** The AT Enter's outline, 68 by 76: its fill and stroke follow the notch, which a clipped border would not. */
const ENTER_SHAPE =
  '<svg class="term-enter-shape" viewBox="0 0 68 76" aria-hidden="true"><path d="M30.5 .5H61.5A6 6 0 0 1 67.5 6.5V69.5A6 6 0 0 1 61.5 75.5H6.5A6 6 0 0 1 .5 69.5V46.5A6 6 0 0 1 6.5 40.5H18.5A6 6 0 0 0 24.5 34.5V6.5A6 6 0 0 1 30.5 .5Z"/></svg>';

/** What the box shows while it is empty: the suggestion, or the plain prompt. */
export const promptPlaceholder = (screenHtml) => suggestedMessage(screenHtml) || PROMPT_PLACEHOLDER;

/**
 * The prompt and the key pad, for the terminal `preHtml` they sit over. The
 * pad's first column changes the page, not the pane: maximize over clear (the
 * box's draft). Then Home over End (the screen's top and bottom), then the
 * keys of TERM_KEYS.
 * `id` names the box (and `data-keep`, so a dashboard repaint keeps a draft);
 * `pane` is what the page's handlers resolve the prompt by.
 */
export function termHtml({ id, pane, label, preHtml, screenHtml }) {
  const placeholder = promptPlaceholder(screenHtml);
  const p = esc(pane);
  const scroll = (to, text, name, area) =>
    '<button type="button" class="term-key" style="grid-area:' + area + '" data-term-scroll="' + to + '" data-term-pane="' + p +
    '" aria-label="' + name + '">' + text + "</button>";
  return (
    '<div class="term" data-term="' + p + '">' + preHtml +
    '<div class="term-prompt"><span class="term-caret" aria-hidden="true">❯</span>' +
    '<textarea class="term-input" rows="1" id="' + esc(id) + '" data-keep="' + esc(id) + '" data-term-input="' + p +
    '" aria-label="' + esc(label) + '" aria-describedby="' + esc(id) + '-help" placeholder="' + esc(placeholder) +
    '" spellcheck="false" autocomplete="off"></textarea>' +
    '<span class="term-flash" aria-hidden="true"></span></div>' +
    '<div class="term-bar"><div class="term-pad" role="group" aria-label="Keys to press in the pane">' +
    '<button type="button" class="term-key" style="grid-area:1 / 1" data-term-max="' + p +
    '" aria-pressed="false" aria-label="Maximize the terminal">⤢</button>' +
    '<button type="button" class="term-key" style="grid-area:2 / 1" data-term-clear="' + p +
    '" aria-label="Clear the message">⌫</button>' +
    scroll("top", "⤒ Home", "Scroll to the top", "1 / 2") +
    scroll("bottom", "⤓ End", "Scroll to the bottom", "2 / 2") +
    TERM_KEYS.map(
      ([key, text, name, area]) =>
        '<button type="button" class="term-key' + (key === "Enter" ? " term-key-enter" : "") + '" style="grid-area:' + area +
        '" data-term-key="' + key + '" data-term-pane="' + p + '" aria-label="' + name + '">' +
        (key === "Enter" ? ENTER_SHAPE + "<span>" + text + "</span>" : text) + "</button>",
    ).join("") +
    '</div><span class="term-status" id="' + esc(id) + '-status" role="status"></span>' +
    '<span class="sr-only" id="' + esc(id) + '-help">Enter sends; Option+Enter starts a new line; Tab takes the suggestion. ' +
    "With the box empty, or the caret at its edge, the arrow keys, Esc and Enter go to the pane.</span></div></div>"
  );
}

/**
 * Put the prompt and the key pad around a terminal the page rendered:
 * `pre` moves into the markup `termHtml` draws, in its place.
 */
export function mountTerm(pre, { id, pane, label }) {
  const box = pre.ownerDocument.createElement("div");
  box.innerHTML = termHtml({ id, pane, label, preHtml: "", screenHtml: null });
  pre.replaceWith(...box.childNodes);
  const term = pre.ownerDocument.getElementById(id).closest(".term");
  term.prepend(pre);
  placePrompt(term);
  return term;
}

// A rule of `─`, which may carry a label near its right end: a named session
// draws its name into the box's top rule (`──── profile-chat ─`).
const RULE = /^[\s\u00a0]*─{8,}(?:[\s\u00a0]+[^─\s\u00a0][^─]*[\s\u00a0]+─+)?[\s\u00a0]*$/;
const INPUT_TAIL = 40;

/**
 * Claude Code's input box among a screen's lines (`texts`, plain; the caller
 * passes only the tail): `[first, end)`, the lines between its two rules,
 * from its `❯` line on (`>` in older Claude Code and in the ringo fixtures);
 * null when the screen shows none (a shell, or Claude mid-dialog).
 */
export function claudeInputRows(texts) {
  for (let i = texts.length - 1; i > 0; i--) {
    if (!PROMPT_START.test(texts[i]) || !RULE.test(texts[i - 1])) continue;
    let end = i + 1;
    while (end < texts.length && !RULE.test(texts[end])) end++;
    return end < texts.length ? [i, end] : null;
  }
  return null;
}

/**
 * Whether Claude's input lines hold text someone typed: anything past the
 * prompt that is not dim. Claude draws its suggestion and its own hints dim,
 * so an empty box, or one showing only the suggestion, holds nothing.
 */
export function holdsTyped(lines) {
  return lines.some((line, n) => {
    let text = "";
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 3) text += child.nodeValue;
        else if (!(child.getAttribute && DIM.test(child.getAttribute("style") || ""))) walk(child);
      }
    };
    walk(line);
    if (n === 0) text = text.replace(PROMPT_START, "");
    return text.replace(/[\s\u00a0│]/g, "") !== "";
  });
}

/**
 * Sit the prompt on Claude Code's own input lines when they are empty or
 * show only the suggestion: they give way to it (the first takes the
 * prompt's height, the rest fold away), so the rules around it and the status
 * line under it stay in sight. Lines holding typed text are never hidden: a
 * message from here would land after it, so the prompt docks over the bottom
 * edge instead, as it does on a screen without the box. Run after every paint
 * and resize; a scroll only moves it (`positionPrompt`).
 */
export function placePrompt(term) {
  const pre = term && term.querySelector("pre");
  const prompt = term && term.querySelector(".term-prompt");
  if (!pre || !prompt) return;
  for (const el of [...pre.querySelectorAll(".term-line-input")]) el.classList.remove("term-line-input", "term-line-input-first");
  const from = Math.max(0, pre.children.length - INPUT_TAIL);
  const lines = Array.prototype.slice.call(pre.children, from);
  let rows = claudeInputRows(lines.map((el) => el.textContent.replace(/\n$/, "")));
  if (rows && holdsTyped(lines.slice(rows[0], rows[1]))) rows = null;
  term.classList.toggle("term-inline", !!rows);
  term.style.setProperty("--term-input-h", prompt.offsetHeight + "px");
  if (rows) {
    for (let i = rows[0]; i < rows[1]; i++) lines[i].classList.add("term-line-input");
    lines[rows[0]].classList.add("term-line-input-first");
  }
  positionPrompt(term);
}

/**
 * Move the prompt to its line (or dock it) without re-reading the screen:
 * what a scroll needs, since scrolling changes no line.
 */
export function positionPrompt(term) {
  const pre = term && term.querySelector("pre");
  const prompt = term && term.querySelector(".term-prompt");
  if (!pre || !prompt) return;
  const floor = pre.offsetTop + pre.clientTop;
  const ceiling = floor + pre.clientHeight - prompt.offsetHeight;
  const first = term.classList.contains("term-inline") ? pre.querySelector(".term-line-input-first") : null;
  const top = first ? Math.max(floor, Math.min(first.offsetTop - pre.scrollTop, ceiling)) : Math.max(floor, ceiling - 10);
  prompt.style.top = top + "px";
}

/**
 * Carry what this file set on a terminal after it was drawn -- the prompt's
 * place and height, the maximized state -- from `current` onto the `next`
 * markup a morph would put in its place, but only when both are the same
 * pane's: a morph may pair one row's terminal with another's.
 */
export const TERM_OWN = ".term, .term-prompt, textarea[data-term-input], button[data-term-max]";
const paneOf = (el) => {
  const term = el.closest("[data-term]");
  return term ? term.dataset.term : el.dataset.termInput ?? el.dataset.termMax ?? null;
};
export function carryTermState(current, next) {
  if (!current.matches(TERM_OWN) || !next.matches(TERM_OWN)) return false;
  const pane = paneOf(current);
  if (pane === null || pane !== paneOf(next)) return false;
  for (const name of ["class", "style", "rows", "aria-pressed", "aria-label"]) {
    const value = current.getAttribute(name);
    if (value === null) next.removeAttribute(name);
    else next.setAttribute(name, value);
  }
  if (current.matches("button")) next.textContent = current.textContent;
  return true;
}

const ARROWS = { ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right" };

/**
 * What a keydown in the box does, from the key and the box's text and caret:
 * `{ send }`, `{ newline }`, `{ accept }` (the suggestion), `{ press: key }`,
 * or null to leave it to the browser. Arrows edit a line being typed, and go
 * to the pane once the caret is at the edge they move toward; Esc goes to the
 * pane only from an empty box, so it never interrupts Claude mid-draft.
 */
export function promptAction({ key, altKey, shiftKey, ctrlKey, metaKey, isComposing }, { value, start, end, suggestion }) {
  if (isComposing || ctrlKey || metaKey) return null;
  if (key === "Enter") {
    if (altKey || shiftKey) return { newline: true };
    return value.trim() ? { send: true } : { press: "Enter" };
  }
  if (altKey || shiftKey) return null;
  if (key === "Escape") return value === "" ? { press: "Escape" } : null;
  if (key === "Tab") return value === "" && suggestion ? { accept: true } : null;
  const arrow = ARROWS[key];
  if (!arrow) return null;
  if (value === "") return { press: arrow };
  if (start !== end) return null;
  const edge = {
    Up: start === 0 || value.lastIndexOf("\n", start - 1) === -1,
    Down: value.indexOf("\n", start) === -1,
    Left: start === 0,
    Right: start === value.length,
  }[arrow];
  return edge ? { press: arrow } : null;
}

/** Grow the box to show every line, wrapped ones too; the stylesheet caps it. */
export function fitPrompt(box) {
  box.rows = Math.max(1, box.value.split("\n").length);
  box.style.height = "";
  if (box.scrollHeight > box.clientHeight) box.style.height = box.scrollHeight + "px";
  const term = box.closest && box.closest(".term");
  if (term) placePrompt(term);
}

/** Show the latest screen's suggestion in `box` (`screenHtml` null leaves it). */
export function paintPrompt(box, screenHtml) {
  if (!box || screenHtml === null || screenHtml === undefined) return;
  const placeholder = promptPlaceholder(screenHtml);
  if (box.placeholder !== placeholder) box.placeholder = placeholder;
}

/** POST JSON with the page's CSRF token: `{ ok: true }`, or `{ ok: false, error }`. */
export async function postJson(fetcher, path, body) {
  const meta = document.querySelector('meta[name="csrf-token"]');
  try {
    const response = await fetcher(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", ...(meta ? { "X-CSRF-Token": meta.content } : {}) },
      body: JSON.stringify(body),
    });
    if (response.ok) return { ok: true };
    return { ok: false, error: (await response.text()).trim().slice(0, 300) || "HTTP " + response.status };
  } catch (error) {
    return { ok: false, error: error && error.message ? error.message : String(error) };
  }
}

/** ringo's relay paths for pane `%n`, or null for anything that is not one. */
export function paneRelay(pane) {
  const id = /^%([0-9]{1,10})$/.exec(String(pane || ""));
  return id ? { send: "/fleet/pane/" + id[1] + "/send", keys: "/fleet/pane/" + id[1] + "/keys" } : null;
}

const KEY_GLYPHS = { Escape: "⎋", Tab: "⇥", Up: "↑", Down: "↓", Left: "←", Right: "→", Enter: "⏎" };

/**
 * Wire every prompt under `root`, now and later (the dashboard redraws its
 * rows): one listener per event, resolving the prompt by its pane.
 * `handlers(pane, box)` gives `{ send(text), press(key) }`, each a promise of
 * `{ ok, error }`, or null while that pane takes nothing; a handler without
 * `press` has no pane to press keys in yet, and a key does nothing. A send answering
 * `{ ok: true, held: note }` keeps the text in the box and shows the note:
 * the page will send it itself later.
 */
export function listenPrompts(root, life, handlers) {
  const busy = new Set();
  const status = (box, text, bad) => {
    const el = document.getElementById(box.id + "-status");
    if (!el) return;
    el.textContent = text;
    el.classList.toggle("bad", !!bad);
  };
  const flash = (box, key) => {
    const el = box.parentElement.querySelector(".term-flash");
    if (!el) return;
    el.textContent = KEY_GLYPHS[key] || key;
    el.classList.remove("on");
    void el.offsetWidth;
    el.classList.add("on");
  };

  async function press(box, pane, key) {
    const h = handlers(pane, box);
    if (!h || !h.press || busy.has(pane + " key")) return;
    busy.add(pane + " key");
    if (box) flash(box, key);
    const outcome = await h.press(key);
    busy.delete(pane + " key");
    if (box) status(box, outcome.ok ? "" : outcome.error, !outcome.ok);
  }

  async function send(box, pane) {
    const h = handlers(pane, box);
    const text = box.value;
    if (!h || !text.trim() || busy.has(pane + " send")) return;
    busy.add(pane + " send");
    status(box, "sending…");
    const outcome = await h.send(text.trim());
    busy.delete(pane + " send");
    if (outcome.ok && outcome.held) {
      status(box, outcome.held);
    } else if (outcome.ok) {
      if (box.value === text) box.value = "";
      fitPrompt(box);
      status(box, "");
    } else {
      status(box, outcome.error, true);
    }
  }

  // Take Claude's suggestion into the box, as Tab on an empty box does.
  const accept = (box) => {
    box.value = box.placeholder;
    box.setSelectionRange(box.value.length, box.value.length);
    fitPrompt(box);
    box.focus();
  };

  life.listen(root, "keydown", (event) => {
    const box = event.target;
    if (!(box instanceof HTMLTextAreaElement) || !box.dataset.termInput) return;
    const action = promptAction(event, {
      value: box.value,
      start: box.selectionStart,
      end: box.selectionEnd,
      suggestion: box.placeholder !== PROMPT_PLACEHOLDER ? box.placeholder : "",
    });
    if (!action) return;
    event.preventDefault();
    if (action.newline) {
      box.setRangeText("\n", box.selectionStart, box.selectionEnd, "end");
      fitPrompt(box);
    } else if (action.accept) {
      accept(box);
    } else if (action.send) {
      send(box, box.dataset.termInput);
    } else if (!event.repeat) {
      press(box, box.dataset.termInput, action.press);
    }
  });
  life.listen(root, "input", (event) => {
    if (event.target instanceof HTMLTextAreaElement && event.target.dataset.termInput) fitPrompt(event.target);
  });
  const boxOf = (pane) => [...root.querySelectorAll("textarea[data-term-input]")].find((el) => el.dataset.termInput === pane) || null;
  // Scrolling is the page's own: nothing goes to the pane, so it works on an exited one too.
  const termOf = (pane) => [...root.querySelectorAll(".term")].find((el) => el.dataset.term === pane) || null;
  life.listen(root, "click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("button[data-term-scroll]") : null;
    if (!button) return;
    const term = termOf(button.dataset.termPane);
    const pre = term && term.querySelector("pre");
    if (pre) pre.scrollTop = button.dataset.termScroll === "top" ? 0 : pre.scrollHeight;
  });
  life.listen(root, "click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("button[data-term-clear]") : null;
    if (!button) return;
    const box = boxOf(button.dataset.termClear);
    if (!box || box.disabled) return;
    box.value = "";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    status(box, "");
    box.focus();
  });
  life.listen(root, "click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("button[data-term-max]") : null;
    if (!button) return;
    const term = termOf(button.dataset.termMax);
    if (!term) return;
    const on = term.classList.toggle("term-max");
    button.setAttribute("aria-pressed", String(on));
    button.setAttribute("aria-label", on ? "Restore the terminal" : "Maximize the terminal");
    button.textContent = on ? "⤡" : "⤢";
    const pre = term.querySelector("pre");
    if (pre) pre.scrollTop = pre.scrollHeight;
    placePrompt(term);
  });
  const view = root.defaultView || (root.ownerDocument && root.ownerDocument.defaultView);
  const frame = view && view.requestAnimationFrame ? (fn) => view.requestAnimationFrame(fn) : (fn) => fn();
  const scrolled = new Set();
  life.listen(root, "scroll", (event) => {
    const pre = event.target;
    if (!(pre instanceof Element) || !pre.parentElement || !pre.parentElement.classList.contains("term")) return;
    const first = scrolled.size === 0;
    scrolled.add(pre.parentElement);
    if (first) frame(() => { for (const term of scrolled) positionPrompt(term); scrolled.clear(); });
  }, true);
  // A new width rewraps the box's lines, so each is refitted (which places it too).
  if (view) life.listen(view, "resize", () => {
    for (const term of root.querySelectorAll(".term")) {
      const box = term.querySelector("textarea[data-term-input]");
      if (box) fitPrompt(box);
      else placePrompt(term);
    }
  });
  life.listen(root, "click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("button[data-term-key]") : null;
    if (!button || button.disabled) return;
    const pane = button.dataset.termPane;
    const box = boxOf(pane);
    if (button.dataset.termKey === "Enter" && box && box.value.trim()) send(box, pane);
    else if (button.dataset.termKey === "Tab" && box && box.value === "" && box.placeholder !== PROMPT_PLACEHOLDER) accept(box);
    else press(box, pane, button.dataset.termKey);
  });
  return { press: (pane, key) => press(boxOf(pane), pane, key) };
}
