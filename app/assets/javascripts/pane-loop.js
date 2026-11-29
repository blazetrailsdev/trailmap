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
 * text in styled spans, no span crossing a line break -- so it goes in as
 * HTML, one `<span class="term-line">` per line, newline included, so the text and a
 * copy of it read exactly as ringo's. A busy pane's screen is hundreds of
 * lines and thousands of spans, and a poll changes two or three of them:
 * only those lines are rewritten, so the rest is neither parsed, rebuilt nor
 * laid out again. A reader at the bottom keeps following the output; one who
 * has scrolled up is left where they are.
 */
const drawn = new WeakMap();

export function paintScreen(screen, html, atBottom) {
  const was = drawn.get(screen);
  if (was && was.html === html) return;
  const follow = atBottom(screen);
  const lines = html.split("\n");
  const rows = lines.map((line, i) => (i < lines.length - 1 ? line + "\n" : line));
  const kept = was && screen.childNodes.length === was.rows.length ? was.rows : null;
  if (!kept) {
    screen.innerHTML = rows.map((row) => '<span class="term-line">' + row + "</span>").join("");
  } else {
    const children = screen.children;
    const shared = Math.min(kept.length, rows.length);
    for (let i = 0; i < shared; i++) if (kept[i] !== rows[i]) children[i].innerHTML = rows[i];
    while (screen.children.length > rows.length) screen.lastElementChild.remove();
    if (rows.length > shared) {
      const doc = screen.ownerDocument;
      const tail = doc.createElement("div");
      tail.innerHTML = rows.slice(shared).map((row) => '<span class="term-line">' + row + "</span>").join("");
      screen.append(...tail.childNodes);
    }
  }
  drawn.set(screen, { html, rows });
  if (follow) screen.scrollTop = screen.scrollHeight;
}
