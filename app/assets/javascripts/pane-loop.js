/*
 * The pane page's polling loop, apart from the DOM so a test can drive it with
 * fake timers: when to ask, when not to, and never two loops at once.
 * `pane.js` hands it the fetch, whether the tab is hidden, and what to paint.
 */
import { initialState, pollDelay, screenStep, shouldPoll } from "./pane-format.js";
import { linkHover, linkRows } from "./term-links.js";
import { placePrompt } from "./term-input.js";

export function createPaneLoop({ fetchScreen, hidden, paint }) {
  let state = initialState();
  let paused = false;
  let inFlight = false;
  let timer = null;
  let stopped = false;

  const polling = () => !stopped && shouldPoll(state, { paused, hidden: hidden() });

  async function poll() {
    timer = null;
    if (inFlight || !polling()) return;
    inFlight = true;
    const step = screenStep(state, await fetchScreen(state.hash));
    inFlight = false;
    state = step.state;
    paint(step.html);
    schedule(pollDelay(state));
  }

  function schedule(delay) {
    if (timer !== null || !polling()) return;
    timer = setTimeout(poll, delay);
  }

  /**
   * Ask now if the page should be asking at all. A timer armed before the tab
   * was hidden, or before Pause, may still be pending; it is dropped first, or
   * `schedule` would leave the reader waiting out the rest of its two seconds.
   */
  function pollNow() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    schedule(0);
  }

  return {
    get state() {
      return state;
    },
    get paused() {
      return paused;
    },
    start: () => schedule(0),
    pollNow,
    togglePause() {
      paused = !paused;
      pollNow();
    },
    /** Never ask again: the dashboard drops a pane's loop when its card closes. */
    stop() {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}

/**
 * Put a new screen into `screen`. `html` is ringo's own rendering -- escaped
 * text in styled spans -- so it goes in as HTML. A busy pane's screen is
 * hundreds of lines and thousands of spans, and a poll changes two or three of
 * them, so each line is drawn as one `<span class="term-line">`, newline
 * included (the text, and a copy of it, read exactly as ringo's), and only the
 * lines that changed are rewritten.
 *
 * That needs every line to be whole markup on its own. ringo's renderer closes
 * its spans at each line today, but nothing here relies on it: a screen with a
 * tag that crosses a line break is drawn whole, as it always was.
 *
 * The lines are only reused while the element still holds exactly the nodes
 * this function put there. Anything else that wrote into it -- a morph, a
 * render of the row's markup -- makes the next paint start over, even with an
 * unchanged screen.
 *
 * A reader at the bottom keeps following the output; one who has scrolled up
 * is left where they are.
 */
const drawn = new WeakMap();

/*
 * Links (`term-links.js`): every screen's rows go through `linkRows`, with the
 * page's story book once it sets one. A book that learns new ids bumps the
 * epoch and repaints each screen, which rewrites only the rows that gained one.
 */
let stories;
let epoch = 0;
const painted = new Set();

export function linkStories(book, atBottom) {
  stories = book;
  return () => {
    epoch++;
    for (const pre of painted) {
      if (!pre.isConnected) painted.delete(pre);
      else if (drawn.get(pre)) paintScreen(pre, drawn.get(pre).html, atBottom);
    }
  };
}

const OPEN_TAG = /<([a-z][a-z0-9]*)\b[^>]*>/gi;
const CLOSE_TAG = /<\/([a-z][a-z0-9]*)\s*>/gi;

/** Whether `line` closes every tag it opens, and closes none it did not. */
function balanced(line) {
  if (line.indexOf("<") === -1) return true;
  const open = (line.match(OPEN_TAG) || []).length;
  const close = (line.match(CLOSE_TAG) || []).length;
  if (open !== close) return false;
  let depth = 0;
  for (const match of line.matchAll(/<(\/?)[a-z][^>]*>/gi)) {
    depth += match[1] ? -1 : 1;
    if (depth < 0) return false;
  }
  return depth === 0;
}

/** Whether `screen` still holds exactly the line nodes `was` recorded. */
function intact(screen, was) {
  const children = screen.childNodes ?? [];
  if (children.length !== was.nodes.length) return false;
  for (let i = 0; i < children.length; i++) if (children[i] !== was.nodes[i]) return false;
  return true;
}

/**
 * Past this many rewritten lines one parse of the whole screen is cheaper than
 * a parse per line: 2000 single-line writes took a 1.2 s task on /dashboard.
 */
const MAX_REWRITES = 64;
/** How many offsets at which `scrolledBy`'s anchor line matches it checks before giving up. */
const MAX_SHIFT_CANDIDATES = 8;

/**
 * How many lines the output scrolled off the top between `was` and `rows`:
 * the offset `k` at which `was.slice(k)` lines up with the most of `rows`, or
 * 0 when no offset beats leaving the lines where they are. A busy pane scrolls
 * on most polls, and without this every one of its lines reads as changed.
 */
function scrolledBy(was, rows) {
  const same = (k) => {
    let n = 0;
    const end = Math.min(was.length - k, rows.length);
    for (let i = 0; i < end; i++) if (was[i + k] === rows[i]) n++;
    return n;
  };
  let best = 0;
  let bestSame = same(0);
  if (bestSame === Math.min(was.length, rows.length)) return 0;
  // Offsets are found from a line that is unlike its neighbours: a TUI's top
  // is often a run of blank lines or rules, each of which matches anywhere.
  let anchor = 0;
  const limit = Math.min(rows.length - 1, MAX_REWRITES);
  const plain = (i) => rows[i] === rows[i + 1] || (i > 0 && rows[i] === rows[i - 1]) || !rows[i].trim();
  while (anchor < limit && plain(anchor)) anchor++;
  let tried = 0;
  for (let k = 1; k + anchor < was.length && tried < MAX_SHIFT_CANDIDATES; k++) {
    if (was[k + anchor] !== rows[anchor]) continue;
    tried++;
    const n = same(k);
    if (n > bestSame) [best, bestSame] = [k, n];
  }
  return best;
}

const lineHtml = (row) => '<span class="term-line">' + row + "</span>";

/**
 * A screen drawn whole draws its last EAGER_LINES lines at once and the lines
 * above them later, FILL_LINES at a time: parsing and laying out all 2000
 * lines of a busy pane in one go was /dashboard's longest task. Until a line
 * is filled it is a placeholder holding only its newline, so the screen is
 * already its full height and nothing a reader sees moves when it fills.
 */
const EAGER_LINES = 500;
const FILL_LINES = 400;

/** Draw `rows` whole, and say how many lines at the top are placeholders. */
function drawWhole(screen, rows) {
  const pending = Math.max(0, rows.length - EAGER_LINES);
  screen.innerHTML = lineHtml("\n").repeat(pending) + rows.slice(pending).map(lineHtml).join("");
  return pending;
}

/** Fill the lowest FILL_LINES placeholders of `state`, if it is still the screen's. */
function fill(screen, state) {
  state.filling = false;
  if (drawn.get(screen) !== state || !intact(screen, state) || state.pending === 0) return;
  const to = state.pending;
  const from = Math.max(0, to - FILL_LINES);
  const placeholders = Array.prototype.slice.call(screen.children, from, to);
  const box = screen.ownerDocument.createElement("div");
  box.innerHTML = state.rows.slice(from, to).map(lineHtml).join("");
  placeholders[0].before(...box.childNodes);
  for (const line of placeholders) line.remove();
  state.pending = from;
  state.nodes = [...screen.childNodes];
  scheduleFill(screen, state);
}

function scheduleFill(screen, state) {
  if (state.pending === 0 || state.filling) return;
  state.filling = true;
  setTimeout(() => fill(screen, state), 0);
}

export function paintScreen(screen, html, atBottom) {
  const recorded = drawn.get(screen);
  const was = recorded && intact(screen, recorded) ? recorded : null;
  if (was && was.html === html && was.epoch === epoch) return;
  if (!painted.has(screen)) {
    // The dashboard's terminals come and go: forget the ones the page dropped.
    for (const pre of painted) if (!pre.isConnected) painted.delete(pre);
    painted.add(screen);
    if (screen.addEventListener) linkHover(screen);
  }
  const follow = atBottom(screen);
  const lines = html.split("\n");
  const rows = linkRows(lines.map((line, i) => (i < lines.length - 1 ? line + "\n" : line)), stories);
  if (!rows.every(balanced)) {
    screen.innerHTML = html;
    drawn.delete(screen);
  } else {
    let pending = 0;
    if (!was) {
      pending = drawWhole(screen, rows);
    } else {
      const shift = scrolledBy(was.rows, rows);
      const old = was.rows.slice(shift);
      const shared = Math.min(old.length, rows.length);
      pending = Math.min(Math.max(0, was.pending - shift), shared);
      let changed = 0;
      for (let i = pending; i < shared; i++) if (old[i] !== rows[i]) changed++;
      if (changed > MAX_REWRITES) {
        pending = drawWhole(screen, rows);
      } else {
        for (let i = 0; i < shift; i++) screen.firstElementChild.remove();
        const children = screen.children;
        for (let i = pending; i < shared; i++) if (old[i] !== rows[i]) children[i].innerHTML = rows[i];
        while (screen.children.length > rows.length) screen.lastElementChild.remove();
        if (rows.length > shared) {
          const tail = screen.ownerDocument.createElement("div");
          tail.innerHTML = rows.slice(shared).map(lineHtml).join("");
          screen.append(...tail.childNodes);
        }
      }
    }
    const state = { html, epoch, rows, nodes: [...(screen.childNodes ?? [])], pending, filling: false };
    drawn.set(screen, state);
    scheduleFill(screen, state);
  }
  const term = screen.parentElement && screen.parentElement.classList.contains("term") ? screen.parentElement : null;
  if (term) placePrompt(term);
  if (follow) screen.scrollTop = screen.scrollHeight;
  if (term && follow) placePrompt(term);
}

/**
 * Give each `pre[data-terminal]` in `host` that is empty its pane's last
 * screen from `screens` (pane -> `{ html }`). The list's markup draws a
 * terminal empty, so one the morph created -- a row moved, or re-keyed --
 * shows its last screen at once instead of waiting for its loop's next poll.
 */
export function paintDrawnEmpty(host, screens, atBottom) {
  for (const pre of host.querySelectorAll("pre[data-terminal]")) {
    const screen = screens.get(pre.dataset.terminal);
    if (!pre.firstChild && screen && screen.html) paintScreen(pre, screen.html, atBottom);
  }
}
