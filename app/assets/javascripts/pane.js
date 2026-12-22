/*
 * The live pane page's DOM wiring: poll the screen relay, and assign what
 * `./pane-format.js` decides onto the elements the `.tse` rendered.
 *
 * Polling, not the fleet page's socket: a screen is a few hundred kilobytes
 * that ringo captures on request, and `have=<hash>` makes the common poll --
 * nothing changed -- a few bytes.
 */
import {
  POLL_MS,
  atBottom,
  noticeText,
  screenUrl,
  statusHtml,
  updatedText,
  worktreeName,
} from "./pane-format.js";
import { createPaneLoop, linkStories, paintScreen } from "./pane-loop.js";
import { pageLife } from "./page-life.js";
import { listenPrompts, mountTerm, paintPrompt, postJson } from "./term-input.js";
import { storyBook } from "./term-links.js";

const life = pageLife();
const relink = linkStories(storyBook(life.fetch, () => relink(), document.getElementById("paneConfig").dataset.storiesPath), atBottom);

const byId = (id) => document.getElementById(id);
const screenPath = byId("paneConfig").dataset.screenPath;
const screen = byId("paneScreen");
const pauseButton = byId("panePause");
const sendPath = byId("paneConfig").dataset.sendPath;
const keysPath = byId("paneConfig").dataset.keysPath;
const pane = screen.dataset.pane;
mountTerm(screen, { id: "paneMessage", pane, label: "Message to pane " + pane });
const sendInput = byId("paneMessage");
const keyButtons = [...document.querySelectorAll("button[data-term-key]")];

/** The header. Every value but the status dot goes in as text. */
function paintHeader() {
  const { state, paused } = loop;
  const worktree = byId("paneWorktree");
  const name = worktreeName(state.cwd);
  worktree.textContent = name;
  worktree.title = state.cwd;
  // The server's title with the worktree, which only a poll knows, in front.
  if (name) document.title = `${name} · Pane ${pane} · live terminal · trailmap`;
  byId("paneStatus").innerHTML = statusHtml(state);
  byId("paneUpdated").textContent = updatedText(state);
  const notice = byId("paneNotice");
  notice.textContent = noticeText(state, { paused });
  notice.className = "pane-notice" + (state.exited || state.unreachable ? " bad" : "");
  byId("paneLines").textContent = state.lines ? " (" + state.lines + " now)" : "";
  pauseButton.textContent = paused ? "Resume" : "Pause";
  pauseButton.disabled = state.exited;
  // An exited pane has nobody to read the line; ringo would refuse it with 410.
  sendInput.disabled = state.exited;
  for (const button of keyButtons) button.disabled = state.exited;
}

const postTo = (path, body) => postJson(life.fetch, path, body);
const prompts = listenPrompts(document, life, () =>
  loop.state.exited
    ? null
    : {
        send: async (text) => {
          const outcome = await postTo(sendPath, { text });
          loop.pollNow();
          return outcome;
        },
        press: pressKey,
      },
);

/** Press one key in the pane, and look again at once. */
async function pressKey(key) {
  const outcome = await postTo(keysPath, { keys: [key] });
  loop.pollNow();
  return outcome;
}

// With the screen focused, the keys a TUI prompt wants go to the pane. Tab is
// left to move focus; its button presses it.
const SCREEN_KEYS = { ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Enter: "Enter", Escape: "Escape" };
screen.addEventListener("keydown", (event) => {
  const key = SCREEN_KEYS[event.key];
  if (key === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  // Holding a key down is one press, not a burst of send-keys.
  if (event.repeat) return;
  prompts.press(pane, key);
});

async function fetchScreen(hash) {
  try {
    const response = await life.fetch(screenUrl(screenPath, hash), {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(POLL_MS * 2),
    });
    if (!response.ok) {
      const error = (await response.text()).slice(0, 200) || "HTTP " + response.status;
      return { error, status: response.status };
    }
    return { body: await response.json() };
  } catch (error) {
    return { error: error && error.message ? error.message : String(error) };
  }
}

const loop = createPaneLoop({
  fetchScreen,
  hidden: () => document.hidden,
  paint(html) {
    if (html !== null) {
      paintScreen(screen, html, atBottom);
      paintPrompt(sendInput, html);
    }
    paintHeader();
  },
});

pauseButton.addEventListener("click", () => {
  loop.togglePause();
  paintHeader();
});

// A hidden tab stops asking; coming back asks at once rather than a beat later.
life.listen(document, "visibilitychange", loop.pollNow);

// "updated Ns ago" keeps counting between polls, and while they are failing.
life.every(() => {
  byId("paneUpdated").textContent = updatedText(loop.state);
}, 1000);

paintHeader();
loop.start();
life.onEnd(loop.stop);
