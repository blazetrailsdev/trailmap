/*
 * The prompt docked over a live pane's terminal, the same on the pane page,
 * the RFC page's Session tab and the dashboard's open terminals: its markup,
 * which key does what, and the wiring that sends a line or presses a key.
 *
 * Claude Code's own suggestion (`suggestedMessage`) is the box's placeholder,
 * so the browser shows it only while the box is empty; Tab takes it.
 */
import { suggestedMessage } from "./fleet-format.js";

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const PROMPT_PLACEHOLDER = "Message the agent";

/** The keys the strip under the terminal presses, in order: ringo's names and their labels. */
export const TERM_KEYS = [
  ["Escape", "Esc", "Escape"],
  ["Tab", "Tab", "Tab"],
  ["Left", "←", "Left"],
  ["Up", "↑", "Up"],
  ["Down", "↓", "Down"],
  ["Right", "→", "Right"],
  ["Enter", "Enter ⏎", "Enter"],
];

/** What the box shows while it is empty: the suggestion, or the plain prompt. */
export const promptPlaceholder = (screenHtml) => suggestedMessage(screenHtml) || PROMPT_PLACEHOLDER;

/**
 * The prompt bar and the key strip, for the terminal `preHtml` they sit over.
 * `id` names the box (and `data-keep`, so a dashboard repaint keeps a draft);
 * `pane` is what the page's handlers resolve the prompt by.
 */
export function termHtml({ id, pane, label, preHtml, screenHtml }) {
  const placeholder = promptPlaceholder(screenHtml);
  return (
    '<div class="term" data-term="' + esc(pane) + '">' + preHtml +
    '<div class="term-prompt"><span class="term-caret" aria-hidden="true">❯</span>' +
    '<textarea class="term-input" rows="1" id="' + esc(id) + '" data-keep="' + esc(id) + '" data-term-input="' + esc(pane) +
    '" aria-label="' + esc(label) + '" aria-describedby="' + esc(id) + '-help" placeholder="' + esc(placeholder) +
    '" spellcheck="false" autocomplete="off"></textarea>' +
    '<span class="term-flash" aria-hidden="true"></span></div></div>' +
    '<div class="term-bar"><div class="term-keys" role="group" aria-label="Keys to press in the pane">' +
    TERM_KEYS.map(
      ([key, text, name]) =>
        '<button type="button" class="term-key' + (key === "Enter" ? " term-key-enter" : "") + '" data-term-key="' + key +
        '" data-term-pane="' + esc(pane) + '" aria-label="' + name + '">' + text + "</button>",
    ).join("") +
    '</div><div class="term-keys" role="group" aria-label="Scroll the screen">' +
    '<button type="button" class="term-key" data-term-scroll="top" data-term-pane="' + esc(pane) + '" aria-label="Scroll to the top">⤒ Top</button>' +
    '<button type="button" class="term-key" data-term-scroll="bottom" data-term-pane="' + esc(pane) + '" aria-label="Scroll to the bottom">⤓ Bottom</button>' +
    '</div><span class="term-status" id="' + esc(id) + '-status" role="status"></span>' +
    '<span class="sr-only" id="' + esc(id) + '-help">Enter sends; Option+Enter starts a new line; Tab takes the suggestion. ' +
    "With the box empty, or the caret at its edge, the arrow keys, Esc and Enter go to the pane.</span></div>"
  );
}

/**
 * Put the prompt and the key strip around a terminal the page rendered:
 * `pre` moves into the markup `termHtml` draws, in its place.
 */
export function mountTerm(pre, { id, pane, label }) {
  const box = pre.ownerDocument.createElement("div");
  box.innerHTML = termHtml({ id, pane, label, preHtml: "", screenHtml: null });
  pre.replaceWith(...box.childNodes);
  const term = pre.ownerDocument.getElementById(id).closest(".term");
  term.prepend(pre);
  return term;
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

/** Fit the box to its lines, up to a few; past that it scrolls. */
export function fitPrompt(box) {
  box.rows = Math.min(6, box.value.split("\n").length);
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

const KEY_GLYPHS = { Escape: "Esc", Tab: "Tab", Up: "↑", Down: "↓", Left: "←", Right: "→", Enter: "⏎" };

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
      box.value = box.placeholder;
      box.setSelectionRange(box.value.length, box.value.length);
      fitPrompt(box);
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
  life.listen(root, "click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("button[data-term-scroll]") : null;
    if (!button) return;
    const term = [...root.querySelectorAll(".term")].find((el) => el.dataset.term === button.dataset.termPane);
    const pre = term && term.querySelector("pre");
    if (pre) pre.scrollTop = button.dataset.termScroll === "top" ? 0 : pre.scrollHeight;
  });
  life.listen(root, "click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("button[data-term-key]") : null;
    if (!button || button.disabled) return;
    const pane = button.dataset.termPane;
    const box = boxOf(pane);
    if (button.dataset.termKey === "Enter" && box && box.value.trim()) send(box, pane);
    else press(box, pane, button.dataset.termKey);
  });
  return { press: (pane, key) => press(boxOf(pane), pane, key) };
}
