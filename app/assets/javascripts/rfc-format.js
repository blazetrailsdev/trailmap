/** The message a relay's success shows. `data` is null when the answer was not JSON. */
export function relayed(path, data) {
  if (path === "spawnloop/rfc-batch-spawn") {
    const ids = (data && data.stories) || [];
    return `Spawned ${ids.length} stor${ids.length === 1 ? "y" : "ies"} in pane ${(data && data.pane) || "?"}: ${ids.join(", ")}`;
  }
  if (path === "spawnloop/story-spawn") return `Spawned ${(data && data.story) || "story"} in pane ${(data && data.pane) || "?"}`;
  return "Agent spawned — its summary will appear on ringo's Refinements tab when it finishes.";
}

/** The relay's body: the button's payload, with the operator's note if it carries one. */
export function relayBody(payload, note) {
  const body = JSON.parse(payload);
  return JSON.stringify("note" in body ? { ...body, note } : body);
}

/** What the Session tab's label says for each state the server reports. */
const SESSION_LABELS = {
  none: "not started",
  starting: "starting…",
  live: "live",
  parked: "paused — the next message reopens it",
  resuming: "resuming…",
};

export const sessionLabel = (state) => SESSION_LABELS[state] || state;

/** Whether the box can take a message: a session that exists and is not mid-start or mid-resume. */
export const sessionTakesText = (state) => state === "live" || state === "parked";

/**
 * The newest of ringo's `rfc-*` events about `slug` in a stream envelope, as a
 * mark that changes when there is a newer one: a refine started or finished,
 * the session parked or resumed. "" when the envelope has none.
 */
export function rfcEventMark(envelope, slug) {
  let mark = "";
  for (const event of (envelope && envelope.events) || []) {
    if (!String(event.type).startsWith("rfc-") || !event.fields || event.fields.slug !== slug) continue;
    const at = event.at + " " + event.type;
    if (at > mark) mark = at;
  }
  return mark;
}

/** One refine or sunset run, as its row reads: "refine running in %42". */
export function runText(run) {
  return `${run.mode} ${run.state === "done" ? "finished" : "running"} in ${run.pane}`;
}

const SCREENS_KEY = "rfc-session-screens";
const SCREENS_KEPT = 5;
const SCREEN_LINES = 200;

/** The last `SCREEN_LINES` lines of a screen: what a paused session shows, and all that is stored. */
export const tailLines = (html) => html.split("\n").slice(-SCREEN_LINES).join("\n");

/** The stored screens, by RFC slug; `{}` when storage is off or holds nothing readable. */
export function readScreens() {
  try {
    const value = JSON.parse(window.localStorage.getItem(SCREENS_KEY) || "{}");
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

/** Store `screens`, dropping empty entries and keeping only the `SCREENS_KEPT` newest. */
export function writeScreens(screens) {
  const kept = Object.entries(screens)
    .filter(([, entry]) => entry && typeof entry.html === "string")
    .sort(([, a], [, b]) => (b.at || 0) - (a.at || 0))
    .slice(0, SCREENS_KEPT);
  try {
    if (kept.length) window.localStorage.setItem(SCREENS_KEY, JSON.stringify(Object.fromEntries(kept)));
    else window.localStorage.removeItem(SCREENS_KEY);
  } catch {
    // Storage full or off: the screen is still kept in memory for this page.
  }
}
