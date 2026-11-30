/*
 * The pane page's polling loop, apart from the DOM so a test can drive it with
 * fake timers: when to ask, when not to, and never two loops at once.
 * `pane.js` hands it the fetch, whether the tab is hidden, and what to paint.
 */
import { initialState, pollDelay, screenStep, shouldPoll } from "./pane-format.js";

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

const lineHtml = (row) => '<span class="term-line">' + row + "</span>";

export function paintScreen(screen, html, atBottom) {
  const recorded = drawn.get(screen);
  const was = recorded && intact(screen, recorded) ? recorded : null;
  if (was && was.html === html) return;
  const follow = atBottom(screen);
  const lines = html.split("\n");
  const rows = lines.map((line, i) => (i < lines.length - 1 ? line + "\n" : line));
  if (!rows.every(balanced)) {
    screen.innerHTML = html;
    drawn.delete(screen);
  } else {
    if (!was) {
      screen.innerHTML = rows.map(lineHtml).join("");
    } else {
      const children = screen.children;
      const shared = Math.min(was.rows.length, rows.length);
      for (let i = 0; i < shared; i++) if (was.rows[i] !== rows[i]) children[i].innerHTML = rows[i];
      while (screen.children.length > rows.length) screen.lastElementChild.remove();
      if (rows.length > shared) {
        const tail = screen.ownerDocument.createElement("div");
        tail.innerHTML = rows.slice(shared).map(lineHtml).join("");
        screen.append(...tail.childNodes);
      }
    }
    drawn.set(screen, { html, rows, nodes: [...(screen.childNodes ?? [])] });
  }
  if (follow) screen.scrollTop = screen.scrollHeight;
}
