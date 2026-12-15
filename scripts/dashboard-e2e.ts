/**
 * THE DASHBOARD'S END-TO-END CHECK: the real page, in a real browser, against
 * a stand-in for ringo. Run it through `scripts/dashboard-e2e.sh`, which boots
 * trailmap and a headless Chrome and hands this their addresses.
 *
 * The unit tests decide what each control sends and shows; this is the only
 * check of the wiring between them — the click listener, the stream through
 * the WebSocket relay, the `data-` attributes reaching `fetch`, the CSRF token
 * and the control allowlist. It plays ringo, records every POST, and asserts
 * each control's request and what its button says afterwards. Chrome is driven
 * over its DevTools protocol with the platform's `fetch` and `WebSocket`.
 */
import { env, exit, getFs, getHttpAsync } from "@blazetrails/ruby-compat";
import { STYLESHEET, boxRules, collisionsInList } from "./class-collisions.ts";

const APP = String(env.E2E_APP);
// Passing CI and no reviewer: Ready to merge, the one stage whose row carries merge.
const PR = { owner: "o", repo: "r", pr: 7, title: "A pull request", branch: "a-branch", ciStatus: "success" };
const ENVELOPE = {
  // #8's reviewer is pinned and its pane gone, so its `+` is a respawn.
  // #9 is live on %11, whose screen carries a dimmed suggestion.
  prs: [PR, { ...PR, pr: 8, pane: "%4" }, { ...PR, pr: 9, pane: "%11" }],
  spawns: [{ story_id: "a-story", branch: "b-branch", status: "failed" }],
  fixers: [{ owner: "o", repo: "r", consecutive_red: 1, red_sha: "abc1234" }],
  // conductor is up, so its pill is inert; ringo's window has no claude, so a click sets it up.
  agents: [
    { name: "conductor", dir: "/w/c", state: { window: true, claude: true, named: true, rc: true, detected: true } },
    { name: "ringo", dir: "/w/r", state: { window: true, claude: false, detected: false } },
  ],
};
// ringo's provider feeds: GET reads its cache, POST refetches. githubstatus.com
// turns out to be in an incident when it is rechecked.
const FEEDS: Record<string, Record<string, unknown>> = {
  "/claude-status": { state: "operational" },
  "/github-status": { state: "operational" },
  "/codex-status": { state: "unknown", lastError: "fetch status.openai.com: timeout" },
};
const ANSWERS: Record<string, [number, string]> = {
  "/merge-pr": [200, "merged"],
  "/worker/spawn": [409, "no worktree for a-branch"],
  "/spawnloop/dismiss": [200, ""],
  "/spawnloop/dismiss-failed": [200, ""],
  "/ci-fixer/spawn": [200, "ok"],
  "/broadcast": [200, JSON.stringify({ pane_count: 3, sent: [{}, {}, {}] })],
  "/reviewer/assign": [200, "ok"],
  "/pause": [200, JSON.stringify({ paused: true })],
  "/refresh-usage": [200, "{}"],
  "/spawnloop/dashboard-spawn": [200, "spawned in %5"],
  "/spawnloop/spawn-now": [200, "ok"],
  "/ask/answer": [200, ""],
};
// A question from PR #8's worker pane, answered in that session's row.
const ASKS = { pending: [{ id: "ask-1", label: "worker", pane: "%4", at: new Date().toISOString(), questions: [{ question: "Rebase or merge?", options: [{ label: "Rebase" }, { label: "Merge" }] }, { question: "Which base?", options: [{ label: "main" }] }] }] };
let reviewers: Array<Record<string, unknown>> = [{ ...PR, pr: 8, agent: "copilot" }];
let ciRed = 1;
// ringo's usage answer: the pause button and the scraper pill draw from it.
const usage = { manualPause: false, watchConnected: false, lastCheckTime: "" };
/**
 * The spawn loop as ringo reports it: unanswered (a 503) until the harness
 * says otherwise, so the page's not-yet state can be seen. While `loopHeld` is
 * set a read is held in `loopHeldReads` until released, then answered with
 * whatever the loop was when the read ARRIVED — the poll that was already in
 * flight when a control answered. Every held read is kept, so the 15s poll
 * landing during the hold is answered too rather than left hanging.
 */
const LOOP = { enabled: false, live_cap: 4, queue_cap: 8, stagger_seconds: 600, bundle_mode: false };
let loop: typeof LOOP | null = null;
let loopHeld = false;
const loopHeldReads: Array<() => void> = [];
const READS: Record<string, () => unknown> = {
  "/reviewer/list": () => reviewers,
  "/reviewer/config": () => ({ next_reviewer: "codex" }),
  "/broadcast/targets": () => ({ all: 3, "ci-red": ciRed }),
  "/usage-status": () => usage,
  "/ask/list": () => ASKS,
  ...Object.fromEntries(Object.entries(FEEDS).map(([path, feed]) => [path, () => feed])),
};
const posts: Array<[string, unknown]> = [];
const PANE_SCREEN = { exists: true, html: "<span>$ </span>", hash: "h1", cwd: "/w/r", lines: 1, status: "idle" };
const PANE_GONE = "pane %5 has exited";
// Pane %11's screen as ringo renders a suggestion: dim text after the prompt,
// each word its own dim run with the spaces between them left undimmed.
const SUGGESTION = "check the CI run and fix what failed";
const suggesting = (text: string | null, hash: string) => ({
  exists: true,
  hash,
  cwd: "/w/r",
  lines: 2,
  status: "idle",
  html: "● CI is running.\n&gt;&nbsp;" + (text ? text.split(" ").map((word) => `<span style="opacity:.65;">${word}</span>`).join(" ") : ""),
});
let screen11 = suggesting(SUGGESTION, "s1");
let screen11Reads = 0;
// While set, a send to %11 is held here until released: the in-flight state.
let held11: (() => void) | null = null;

const ringo = (await getHttpAsync()).createServer((req, res) => {
  const path = req.url ?? "/";
  if (path === "/events") {
    // One frame, then held open as ringo holds it: nothing repaints the rows.
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify(ENVELOPE)}\n\n`);
  } else if (path === "/spawnloop/config" && req.method !== "POST") {
    const answer = (state: typeof loop): void => {
      res.writeHead(state ? 200 : 503, { "content-type": "application/json" });
      res.end(JSON.stringify(state ?? "not yet"));
    };
    if (!loopHeld) answer(loop);
    else {
      const then = loop && { ...loop };
      loopHeldReads.push(() => answer(then));
    }
  } else if (/^\/pane\/\d+\/screen/.test(path)) {
    // Pane 5 is live; pane 6 has exited, as ringo says it.
    res.writeHead(200, { "content-type": "application/json" });
    if (path.startsWith("/pane/11/")) screen11Reads++;
    const body = path.startsWith("/pane/5/") ? PANE_SCREEN : path.startsWith("/pane/11/") ? screen11 : { exists: false };
    res.end(JSON.stringify(body));
  } else if (req.method !== "POST") {
    res.writeHead(READS[path] ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(READS[path]?.() ?? null));
  } else {
    let body = "";
    req.on("data", (chunk) => (body += new TextDecoder().decode(chunk)));
    req.on("end", () => {
      const sent = body === "" ? null : JSON.parse(body);
      posts.push([path, sent]);
      // What ringo would then report: the reviewer's pane, and nothing left failing CI.
      if (path === "/reviewer/assign") {
        reviewers = [...reviewers.filter((r) => r.pr !== sent.pr), { ...PR, pr: sent.pr, agent: "codex", pane_id: `%9${sent.pr}` }];
      }
      if (sent?.target === "ci-red") ciRed = 0;
      if (path === "/pause") usage.manualPause = sent.paused;
      if (path === "/refresh-usage") usage.watchConnected = true;
      let [status, text] = ANSWERS[path] ?? [404, "not a ringo endpoint"];
      if (path === "/github-status") FEEDS[path] = { state: "incident", title: "Incident with Actions" };
      if (FEEDS[path]) [status, text] = [200, JSON.stringify(FEEDS[path])];
      if (path === "/agent/setup?name=ringo") [status, text] = [200, "set up"];
      // ringo types a line into a live pane, and refuses one for a pane that went meanwhile.
      if (path === "/pane/5/send") [status, text] = sent.text === "too late" ? [410, PANE_GONE] : [204, ""];
      if (path === "/pane/4/send" || path === "/pane/4/keys" || path === "/pane/11/send") [status, text] = [204, ""];
      // A setting ringo refuses, by its size; anything else IS the loop's new state.
      if (path === "/spawnloop/config") {
        if (sent.live_cap > 50) [status, text] = [400, "live_cap must be at most 50"];
        else {
          loop = { ...LOOP, ...loop, ...sent };
          [status, text] = [200, JSON.stringify(loop)];
        }
      }
      // A broadcast is held a moment, so the page's in-flight state can be seen.
      const answer = (): void => {
        res.writeHead(status);
        res.end(text);
      };
      if (path === "/pane/11/send") held11 = answer;
      else setTimeout(answer, path === "/broadcast" ? 500 : 0);
    });
  }
});
await new Promise<void>((resolve) => ringo.listen(Number(env.E2E_RINGO_PORT), "127.0.0.1", resolve));

/** Poll `probe` until it answers something truthy; a throw counts as "not yet". */
async function until<T>(what: string, probe: () => Promise<T | false | null | undefined>): Promise<T> {
  // A minute: a cold runner has taken more than thirty seconds to start Chrome.
  for (let attempt = 0; attempt < 600; attempt++) {
    const value = await probe().catch(() => null);
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`dashboard-e2e: timed out waiting for ${what}`);
}

await until("trailmap to boot", async () => (await fetch(`${APP}/up`)).ok);
let calls = 0;
/** Open `path` in a new tab and answer an `evaluate` for it, over the tab's DevTools socket. */
type Tab = ((expression: string) => Promise<unknown>) & { cdp: (method: string, params: object) => Promise<unknown> };
async function openTab(path: string): Promise<Tab> {
  const tab = await until("chrome", async () => {
    const opened = await fetch(`${env.E2E_CDP}/json/new?${APP}${path}`, { method: "PUT" });
    return (await opened.json()) as { webSocketDebuggerUrl: string };
  });
  const devtools = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve) => devtools.addEventListener("open", resolve));
  const cdp = (method: string, params: object): Promise<{ result?: { value: unknown }; exceptionDetails?: unknown }> => {
    const id = ++calls;
    return new Promise((resolve) => {
      const answer = (event: MessageEvent): void => {
        const message = JSON.parse(String(event.data));
        if (message.id !== id) return;
        devtools.removeEventListener("message", answer);
        resolve(message.result ?? {});
      };
      devtools.addEventListener("message", answer);
      devtools.send(JSON.stringify({ id, method, params }));
    });
  };
  const evaluate = async (expression: string): Promise<unknown> => {
    const result = await cdp("Runtime.evaluate", { expression, returnByValue: true });
    if (result.exceptionDetails) throw new Error(`${expression}: threw in the page`);
    return result.result?.value;
  };
  return Object.assign(evaluate, { cdp });
}
const evaluate = await openTab("/dashboard");
/** A real Esc, through the input pipeline: a modal dialog closes only on a trusted key. */
const pressEscape = async (): Promise<void> => {
  for (const type of ["keyDown", "keyUp"]) await evaluate.cdp("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
};

const button = (action: string, pr = ""): string =>
  `document.querySelector('button[data-action="${action}"]${pr && `[data-pr="${pr}"]`}')`;
const byId = (id: string): string => `document.getElementById("${id}")`;
/** Open the broadcast dialog, type a message and press ⌘↵ (with Shift, CI red), as its key handler takes it. */
const enter = (shiftKey: boolean): string =>
  `${byId("broadcastBtn")}.click(); ${byId("broadcastMessage")}.value = " rebase "; ` +
  `${byId("broadcastMessage")}.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, shiftKey: ${shiftKey}, bubbles: true }))`;
const sentNote = `${byId("paletteDone")}.textContent === "sent to 3 panes" && ${byId("broadcastMessage")}.value === "" && !${byId("broadcastDialog")}.open`;
/** A session's expand button, by key. */
const expand = (key: string): string => `document.querySelector('button[data-ui="expand"][data-key="${key}"]')`;

/**
 * `on` is the button; `act` what is done to the page (a click of `on` unless
 * given); `after` what must come true of `on` (as `b`) once the POST settled.
 */
const bothHeld = `${byId("bcastAll")}.disabled && ${byId("bcastCIRed")}.disabled`;
/** `during`, when given, must hold while ringo has the POST and has not answered. */
const CASES: Array<{ name: string; on: string; act?: string; post: [string, unknown]; during?: string; after: string }> = [
  { name: "merge", on: button("merge", "7"), post: ["/merge-pr", { owner: "o", repo: "r", pr: 7 }],
    after: `b.textContent === "merged" && b.disabled && b.title === "merged"` },
  { name: "add worker, refused by ringo", on: button("add-worker"),
    post: ["/worker/spawn", { owner: "o", repo: "r", pr: 7, branch: "a-branch" }],
    after: `b.textContent === "fail" && !b.disabled && b.title === "no worktree for a-branch"` },
  { name: "dismiss", on: button("dismiss"), post: ["/spawnloop/dismiss", { branch: "b-branch" }], after: "b.disabled" },
  { name: "clear failed", on: button("clear-failed"), post: ["/spawnloop/dismiss-failed", null], after: "b.disabled" },
  { name: "respawn fixer", on: button("respawn-fixer"), post: ["/ci-fixer/spawn", { owner: "o", repo: "r" }],
    after: `b.textContent === "spawned" && b.disabled` },
  { name: "broadcast to all, by ⌘↵", on: byId("bcastAll"), act: enter(false),
    post: ["/broadcast", { message: "rebase", target: "all" }], during: bothHeld,
    after: `!b.disabled && !${byId("bcastCIRed")}.disabled && b.textContent === "all (3)" && ${sentNote}` },
  // ringo then reports nobody failing CI, and the audience's button goes.
  { name: "broadcast to CI red, by ⌘⇧↵", on: byId("bcastCIRed"), act: enter(true),
    post: ["/broadcast", { message: "rebase", target: "ci-red" }], during: bothHeld,
    after: `b.style.display === "none" && !${byId("bcastAll")}.disabled && ${sentNote}` },
  // ringo answers with what it spawned; the report goes beside the button,
  // the task box empties for the next one, and the dialog closes.
  { name: "manual spawn, from its dialog by ⌘↵", on: byId("spawn"),
    act: `${byId("spawnBtn")}.click(); ${byId("spawnTask")}.value = " fix the build "; ` +
      `${byId("spawnTask")}.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }))`,
    post: ["/spawnloop/dashboard-spawn", { repoDir: "/w/r", message: "fix the build" }],
    after: `!b.disabled && ${byId("spawnStatus")}.textContent === "Spawned: spawned in %5" && ${byId("spawnTask")}.value === "" && !${byId("spawnDialog")}.open` },
  // Both questions answered with one Send: an option for the first, a typed
  // Other for the second, which picks itself as it is typed.
  { name: "answer every question in its session's row with one Send",
    on: `document.querySelector('#s-pr-o-r-8 .strip.ask .ask-send button')`,
    act: `(() => { const strip = document.querySelector('#s-pr-o-r-8 .strip.ask'); ` +
      `strip.querySelector('input[value="Rebase"]').click(); ` +
      `const other = strip.querySelectorAll('.ask-other input[type=text]')[1]; other.value = "release-8"; ` +
      `other.dispatchEvent(new Event("input", { bubbles: true })); ` +
      `strip.querySelector('.ask-send button').click(); })()`,
    post: ["/ask/answer", { id: "ask-1", answer: "Rebase or merge? → Rebase\nWhich base? → release-8" }], after: `b.textContent === "sent"` },
  { name: "message a session from the prompt over its terminal, by Enter", on: `document.querySelector('#s-pr-o-r-8 .term-input')`,
    act: `(() => { const box = document.querySelector('#s-pr-o-r-8 .term-input'); box.value = "please rebase"; ` +
      `box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); })()`,
    post: ["/pane/4/send", { text: "please rebase" }],
    // A live card shows its pane's terminal, polled through the screen relay;
    // the stand-in says pane %4 has exited, and the card says so too.
    after: `b.value === "" && ` +
      `document.querySelector('#s-pr-o-r-8 [data-terminal-notice="%4"]').textContent === "This pane has exited."` },
  { name: "press a key in a session's pane from the strip under its terminal", on: `document.querySelector('#s-pr-o-r-8 button[data-term-key="Escape"]')`,
    post: ["/pane/4/keys", { keys: ["Escape"] }],
    // Then the Events tab: the line sent from the prompt is among them, and the terminal gives way to them.
    after: `!b.disabled && (document.querySelector('#s-pr-o-r-8 [data-tab="events"]').click(), true) && ` +
      `document.querySelector('#s-pr-o-r-8 [data-panel="agent"]').hidden && ` +
      `[...document.querySelectorAll('#s-pr-o-r-8 .events .log-you .log-text')].some((t) => t.textContent === "please rebase")` },
  { name: "refresh usage from the scraper pill", on: byId("watchPill"), post: ["/refresh-usage", null],
    after: `!b.disabled && ${byId("watchDot")}.className === "connected on"` },
  { name: "recheck a provider's status page from its pill", on: `document.querySelector("#feedPill-github-status button")`, post: ["/github-status", null],
    after: `b.textContent === "\u27f3" && b.closest(".pill").querySelector(".label a")?.textContent === "Incident with Actions" && ` +
      `b.closest(".pill").querySelector(".label a").href === "https://www.githubstatus.com/"` },
  { name: "set up an agent from its pill", on: byId("agentPill-ringo"), post: ["/agent/setup?name=ringo", null],
    after: `!b.dataset.busy && b.querySelector(".action").textContent === "\u27f3"` },
  // Last, because a reviewer's refresh repaints the rows: the `+` gives way to the pane.
  { name: "add reviewer", on: button("add-reviewer", "7"),
    post: ["/reviewer/assign", { owner: "o", repo: "r", pr: 7, agent: "codex", respawn: false }],
    after: `!b && [...document.querySelectorAll('[data-tab="reviewer"]:not([disabled]) code')].some((c) => c.textContent === "%97")` },
  { name: "respawn a reviewer whose pane has gone", on: button("add-reviewer", "8"),
    post: ["/reviewer/assign", { owner: "o", repo: "r", pr: 8, agent: "codex", respawn: true }],
    after: `!b && [...document.querySelectorAll('[data-tab="reviewer"]:not([disabled]) code')].some((c) => c.textContent === "%98")` },
];

// Both rows drawn and the live counts on the page means the stream and all three polls have landed.
await until("the page to draw", () =>
  evaluate(
    `!!${expand("s-pr-o-r-7")} && !!${expand("s-pr-o-r-8")} && ${byId("bcastCIRed")}.textContent === "CI red (1)" && ` +
      `${byId("watchDot")}.className === "connected off" && ` +
      `!!document.querySelector('#s-pr-o-r-8 .strip.ask')`,
  ),
);

// The pane controls live in the expanded card: expand both, by click and by Enter.
await evaluate(`${expand("s-pr-o-r-7")}.click(); true`);
await until("PR #7 to expand", () => evaluate(`${expand("s-pr-o-r-7")}.getAttribute("aria-expanded") === "true" && !!${button("add-worker")}`));
await evaluate(`${expand("s-pr-o-r-7")}.click(); true`);
await until("PR #7 to collapse", () => evaluate(`${expand("s-pr-o-r-7")}.getAttribute("aria-expanded") === "false" && !${button("add-worker")}`));
await evaluate(`${expand("s-pr-o-r-7")}.click(); document.querySelector('#s-pr-o-r-8 .session-main .session-note').click(); true`);
await until("both rows expanded, the second by a click on the row", () =>
  evaluate(`!!${button("add-worker")} && !!${button("add-reviewer", "8")} && !!document.querySelector('#s-pr-o-r-8 .term-prompt')`),
);
console.log("ok  expand and collapse, and every pane control in the expanded card");

// The Status box: each feed drawn from its read, and a detected agent's pill inert.
await until("the status feeds and agents to draw", () =>
  evaluate(
    `${byId("feedPill-claude-status")}.classList.contains("ok") && ${byId("feedPill-codex-status")}.title === "status.openai.com: fetch status.openai.com: timeout" && ` +
      `${byId("agentPill-conductor")}.getAttribute("aria-disabled") === "true" && ${byId("agentPill-ringo")}.getAttribute("aria-disabled") === "false"`,
  ),
);
const inertBefore = posts.length;
await evaluate(`${byId("agentPill-conductor")}.click(); true`);
await new Promise((resolve) => setTimeout(resolve, 500));
if (posts.length !== inertBefore) throw new Error(`dashboard-e2e: a detected agent's pill posted ${JSON.stringify(posts[inertBefore])}`);
console.log("ok  the provider feeds drawn, and a detected agent's pill inert");

// The loop's toggle cannot know which way to go until ringo has said whether
// the loop runs: it is held, and says why, until the first read answers.
const toggle = byId("slToggle");
await until("the loop's toggle to say ringo has not answered", () =>
  evaluate(`${toggle}.disabled && ${toggle}.title === "ringo has not answered for the loop's state yet"`),
);
loop = { ...LOOP };
// The panel polls every fifteen seconds; `until` waits a minute.
await until("the loop's toggle once ringo answered", () =>
  evaluate(`!${toggle}.disabled && ${toggle}.textContent === "Play" && ${byId("slLiveCap")}.value === "4"`),
);
console.log("ok  spawn loop, the toggle waits for ringo's first answer");

// An empty message sends nothing and puts the cursor in the box.
await evaluate(`${byId("broadcastBtn")}.click(); ${byId("broadcastMessage")}.value = "  "; ${byId("broadcastMessage")}.blur(); ${byId("bcastAll")}.click(); true`);
await new Promise((resolve) => setTimeout(resolve, 300));
if (posts.length > 0 || !(await evaluate(`document.activeElement === ${byId("broadcastMessage")}`))) {
  throw new Error("dashboard-e2e: an empty broadcast did not focus the message box");
}
await evaluate(`${byId("broadcastDialog")}.close(); true`);
console.log("ok  broadcast, empty message focuses the box");

// ⌘K opens search, the top result is selected, ↓ moves, Esc closes.
await evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true })); true`);
await until("the palette to open on ⌘K", () => evaluate(`${byId("palette")}.open && document.activeElement === ${byId("paletteInput")}`));
await evaluate(`${byId("paletteInput")}.value = "pull"; ${byId("paletteInput")}.dispatchEvent(new Event("input")); true`);
await until("results, the top one selected", () =>
  evaluate(`!!document.querySelector('#palette-opt-0[aria-selected="true"] mark') && document.querySelectorAll(".palette-item").length > 1`),
);
await evaluate(`${byId("paletteInput")}.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); true`);
await until("↓ to move the selection", () => evaluate(`document.querySelector('#palette-opt-1').getAttribute("aria-selected") === "true"`));
await pressEscape();
await until("Esc to close the palette", () => evaluate(`!${byId("palette")}.open`));
console.log("ok  palette, ⌘K opens it, ↓ moves, Esc closes");

// The footer's key hints follow the mode: Enter opens in search. Spawn and
// broadcast are their own dialogs, where ⌘↵ sends and ↵ is a newline.
const shownFoot = `[...document.querySelectorAll("#palette .palette-foot")].filter((f) => !f.hidden).map((f) => f.textContent).join("|")`;
const openSearch = `document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }))`;
for (const [opener, hint] of [[openSearch, "↵ open"]] as const) {
  await evaluate(`${opener}; true`);
  await until(`the footer to say "${hint}"`, () => evaluate(`${shownFoot}.includes(${JSON.stringify(hint)}) && !${shownFoot}.includes("|")`));
  await evaluate(`${byId("palette")}.close(); true`);
}
await evaluate(`${byId("spawnBtn")}.click(); true`);
await until("the spawn dialog to open on the task box, trails first, ⌘↵ in its footer", () =>
  evaluate(`${byId("spawnDialog")}.open && document.activeElement === ${byId("spawnTask")} && ` +
    `document.querySelector("#spawnDialog .palette-foot").textContent.includes("⌘ ↵ spawn")`),
);
await evaluate(`${byId("spawnDialog")}.close(); true`);
console.log("ok  spawn dialog opens on its task box");
await evaluate(`${byId("broadcastBtn")}.click(); true`);
await until("the broadcast dialog to open on its message box, ⌘↵ in its footer", () =>
  evaluate(`${byId("broadcastDialog")}.open && document.activeElement === ${byId("broadcastMessage")} && ` +
    `document.querySelector("#broadcastDialog .palette-foot").textContent.includes("⌘ ↵ send to all")`),
);
await evaluate(`${byId("broadcastDialog")}.close(); true`);
console.log("ok  broadcast dialog opens on its message box");
// Message mode, for #8's session, whose card is expanded above and whose
// worker has a pane: the palette's "Message …" action for it.
await until("#8's card to be expanded", () => evaluate(`!!document.querySelector('#s-pr-o-r-8 .term-prompt')`));
await evaluate(`${openSearch}; ${byId("paletteInput")}.value = "r#8"; ${byId("paletteInput")}.dispatchEvent(new Event("input")); true`);
await until("the palette to offer Message", () =>
  evaluate(`[...document.querySelectorAll(".palette-item")].some((i) => i.textContent.includes("Message"))`),
);
await until("the Message action to be selected", async () => {
  if (await evaluate(`(document.querySelector('.palette-item[aria-selected="true"]')?.textContent ?? "").includes("Message")`)) return true;
  await evaluate(`${byId("paletteInput")}.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); true`);
  return false;
});
await evaluate(`${byId("paletteInput")}.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); true`);
await until(`the footer to say only "↵ send"`, () =>
  evaluate(`${shownFoot} === "↵ sendesc close"`),
);
await evaluate(`${byId("palette")}.close(); true`);
console.log("ok  palette footer hints follow the mode");


// A declined confirm sends nothing and leaves the button as it was.
await evaluate(`window.alert = () => {}; window.confirm = () => false; ${button("merge", "7")}.click(); true`);
await new Promise((resolve) => setTimeout(resolve, 500));
if (posts.length > 0 || (await evaluate(`${button("merge", "7")}.disabled`))) {
  throw new Error("dashboard-e2e: a declined confirm still acted");
}
console.log("ok  merge, confirm declined");
await evaluate("window.confirm = () => true; true");

for (const { name, on, act, post, during, after } of CASES) {
  const before = posts.length;
  await evaluate(`${act ?? `${on}.click()`}; true`);
  const sent = await until(`${name}: its POST`, async () => posts[before]);
  if (JSON.stringify(sent) !== JSON.stringify(post)) {
    throw new Error(`dashboard-e2e: ${name} sent ${JSON.stringify(sent)}, not ${JSON.stringify(post)}`);
  }
  if (during && !(await evaluate(during))) throw new Error(`dashboard-e2e: ${name}: not so in flight: ${during}`);
  await until(`${name}: the button afterwards`, () => evaluate(`(() => { const b = ${on}; return ${after}; })()`));
  console.log(`ok  ${name}`);
}
// A poll that started before a control's answer landed is dropped: "spawn
// now" re-reads a second after it answers, that read is held while the toggle
// is clicked and answered, and it then carries the loop as it was before.
loopHeld = true;
await evaluate(`${button("loop-now")}.click(); true`);
await until("the re-read after spawn now", async () => loopHeldReads.length >= 1);
let before = posts.length;
await evaluate(`${toggle}.click(); true`);
await until("the toggle's answer", () => evaluate(`${toggle}.textContent === "Pause"`));
if (JSON.stringify(posts[before]) !== JSON.stringify(["/spawnloop/config", { enabled: true }])) {
  throw new Error(`dashboard-e2e: the toggle sent ${JSON.stringify(posts[before])}`);
}
loopHeld = false;
for (const release of loopHeldReads.splice(0)) release();
await new Promise((resolve) => setTimeout(resolve, 500));
if ((await evaluate(`${toggle}.textContent`)) !== "Pause") {
  throw new Error("dashboard-e2e: a poll that started before the toggle answered drew over it");
}
console.log("ok  spawn loop, a poll older than a control's answer is dropped");

// A refused setting alerts, lets go of the field and re-reads, so the field
// shows ringo's value again rather than the one it refused.
const field = byId("slLiveCap");
before = posts.length;
await evaluate(
  `window.alerted = ""; window.alert = (m) => { window.alerted = m; }; ${field}.focus(); ${field}.value = "99"; ` +
    `${field}.dispatchEvent(new Event("change", { bubbles: true })); true`,
);
await until("the refused setting's POST", async () => posts[before]);
await until("the refused setting to be put back", () =>
  evaluate(
    `window.alerted === "Spawn loop not changed: live_cap must be at most 50" && ` +
      `document.activeElement !== ${field} && ${field}.value === "4"`,
  ),
);
console.log("ok  spawn loop, a refused setting alerts and takes ringo's value back");

// Claude Code's suggestion is the empty prompt's placeholder. Tab takes it
// into the box without sending; Enter sends it; a screen with no suggestion
// puts the plain placeholder back.
const box9 = `document.querySelector('#s-pr-o-r-9 textarea[data-term-input="%11"]')`;
await evaluate(`${expand("s-pr-o-r-9")}.click(); true`);
await until("the suggestion as the prompt's placeholder", () => evaluate(`${box9}?.placeholder === ${JSON.stringify(SUGGESTION)}`));
before = posts.length;
await evaluate(`${box9}.focus(); ${box9}.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })); true`);
await until("Tab to take the suggestion into the box", () => evaluate(`${box9}.value === ${JSON.stringify(SUGGESTION)} && document.activeElement === ${box9}`));
if (posts.length !== before) throw new Error(`dashboard-e2e: Tab sent ${JSON.stringify(posts.slice(before))}`);
await evaluate(`${box9}.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); true`);
const suggested = await until("the suggestion's POST", async () => held11 && posts[before]);
if (JSON.stringify(suggested) !== JSON.stringify(["/pane/11/send", { text: SUGGESTION }])) {
  throw new Error(`dashboard-e2e: the suggestion sent ${JSON.stringify(suggested)}`);
}
await until("the prompt to say it is sending", () => evaluate(`document.getElementById(${box9}.id + "-status").textContent === "sending…"`));
(held11 as (() => void) | null)?.();
held11 = null;
await until("the box to empty once ringo answered", () => evaluate(`${box9}.value === ""`));
screen11 = suggesting(null, "s3");
await until("the plain placeholder without a suggestion", () => evaluate(`${box9}.placeholder === "Message the agent"`));
console.log("ok  suggestion: the empty prompt's placeholder, taken by Tab without sending, sent by Enter");

// The pane page's prompt: a line goes through the relay with the page's
// CSRF token and the box empties on a 204; ringo's refusal is shown as its own
// text; and an exited pane's box and keys are disabled.
const pane = await openTab("/panes/5");
await until("the pane's screen", () => pane(`${byId("paneScreen")}.textContent === "$ " && !${byId("paneMessage")}.disabled`));
await pane(
  `window.sentHeaders = []; const realFetch = window.fetch; window.fetch = (url, init) => ` +
    `{ if (init && init.method === "POST") window.sentHeaders.push(new Headers(init.headers)); return realFetch(url, init); }; true`,
);
const send = (text: string): string =>
  `${byId("paneMessage")}.value = ${JSON.stringify(text)}; ` +
  `${byId("paneMessage")}.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); true`;
before = posts.length;
await pane(send("git status"));
const typed = await until("the pane message's POST", async () => posts[before]);
if (JSON.stringify(typed) !== JSON.stringify(["/pane/5/send", { text: "git status" }])) {
  throw new Error(`dashboard-e2e: the pane message sent ${JSON.stringify(typed)}`);
}
await until("the pane message box to clear", () =>
  pane(
    `${byId("paneMessage")}.value === "" && ${byId("paneMessage-status")}.textContent === "" && ` +
      `window.sentHeaders[0].get("X-CSRF-Token") === document.querySelector('meta[name="csrf-token"]').content && ` +
      `window.sentHeaders[0].get("X-CSRF-Token").length > 0`,
  ),
);
console.log("ok  pane message, sent with the CSRF token and the box cleared");
await pane(send("too late"));
await until("ringo's refusal under the box", () =>
  pane(
    `${byId("paneMessage-status")}.textContent === ${JSON.stringify(PANE_GONE)} && ` +
      `${byId("paneMessage-status")}.classList.contains("bad") && ${byId("paneMessage")}.value === "too late"`,
  ),
);
console.log("ok  pane message, ringo's 410 shown as its own text");
const gone = await openTab("/panes/6");
await until("an exited pane's box to be disabled", () =>
  gone(`${byId("paneMessage")}.disabled && [...document.querySelectorAll("button[data-term-key]")].every((k) => k.disabled)`),
);
console.log("ok  pane message, disabled once the pane has exited");

// A repaint mid-typing leaves the field itself in the page, focused with its
// text, caret and picks: a question's Other box and a choice, then a session's
// message box. The other row's expand flipping proves the list was repainted.
const typing = [
  [`document.querySelectorAll('#s-pr-o-r-8 .ask-other input[type=text]')[0]`, `document.querySelector('#s-pr-o-r-8 input[value="Merge"]')`],
  [`document.querySelector('#s-pr-o-r-8 .term-input')`, null],
] as const;
// The earlier step left PR #8 on its Events tab; its terminal is the Agent tab's.
await evaluate(`document.querySelector('#s-pr-o-r-8 [data-tab="agent"]').click(); true`);
await until("PR #8's Agent tab to show its prompt", () => evaluate(`!document.querySelector('#s-pr-o-r-8 [data-panel="agent"]').hidden`));
// A draft typed on Agent outlives a look at Events.
const agentBox = `document.querySelector('#s-pr-o-r-8 [data-panel="agent"] .term-input')`;
await evaluate(`${agentBox}.value = "a draft"; document.querySelector('#s-pr-o-r-8 [data-tab="events"]').click(); true`);
await until("PR #8's Events tab", () => evaluate(`document.querySelector('#s-pr-o-r-8 [data-panel="agent"]').hidden`));
await evaluate(`document.querySelector('#s-pr-o-r-8 [data-tab="agent"]').click(); true`);
await until("the draft still in PR #8's prompt after Events and back", () =>
  evaluate(`!document.querySelector('#s-pr-o-r-8 [data-panel="agent"]').hidden && ${agentBox}.value === "a draft"`),
);
await evaluate(`${agentBox}.value = ""; true`);
console.log("ok  a draft survives a switch to Events and back");
for (const [field, pick] of typing) {
  await evaluate(
    `(() => { ${pick ? `${pick}.click();` : ""} const f = ${field}; f.focus(); f.value = "half typed"; f.typedIn = true; f.setSelectionRange(4, 4); ` +
      `window.wasExpanded = ${expand("s-pr-o-r-7")}.getAttribute("aria-expanded"); ${expand("s-pr-o-r-7")}.click(); return true; })()`,
  );
  await until(`a repaint to keep ${field} focused, its text, caret${pick ? " and pick" : ""}`, () =>
    evaluate(
      `(() => { const f = ${field}; return !!f && f.typedIn === true && ${expand("s-pr-o-r-7")}.getAttribute("aria-expanded") !== window.wasExpanded && document.activeElement === f && f.value === "half typed" && ` +
        `f.selectionStart === 4${pick ? ` && ${pick}.checked` : ""}; })()`,
    ),
  );
}
console.log("ok  typing survives a repaint, in the same node: a question's Other box, its pick, and a message box");

// At a phone's width the page never scrolls sideways: collapsed, with a card
// expanded (both PR rows are), and with the palette open.
await evaluate.cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
const narrow = `innerWidth === 390 && document.documentElement.scrollWidth === 390`;
await until("390px wide, cards expanded, no sideways scroll", () => evaluate(narrow));
// One at a time: each click repaints the list, so a second button from the same query is a dead node.
await until("390px wide, collapsed, no sideways scroll", () =>
  evaluate(`(() => { const open = document.querySelector('button[data-ui="expand"][aria-expanded="true"]'); if (open) { open.click(); return false; } return ${narrow}; })()`),
);
await evaluate(`${byId("fleetSearchBtn")}.click(); true`);
await until("390px wide, palette open as a sheet, no sideways scroll", () =>
  evaluate(`${byId("palette")}.open && ${byId("palette")}.getBoundingClientRect().width === 390 && ${narrow}`),
);
await evaluate(`${byId("palette")}.close(); true`);
await evaluate.cdp("Emulation.clearDeviceMetricsOverride", {});
console.log("ok  390px: no horizontal scroll collapsed, expanded, or with the palette open");

// The class lists the page drew at run time, against the source scan's rule
// (test/assets/class-collisions.test.ts): rows, cards and toggled classes included.
const rules = boxRules(await getFs().readFile(STYLESHEET, "utf8"));
const drawn = (await evaluate(`[...document.querySelectorAll("[class]")].map((e) => e.getAttribute("class"))`)) as string[];
const collided = [...new Set(drawn.flatMap((list) => collisionsInList(list, rules)))];
if (drawn.length < 50 || collided.length) {
  throw new Error(`dashboard-e2e: ${drawn.length} class lists drawn, colliding: ${collided.join(", ") || "none"}`);
}
console.log(`ok  ${drawn.length} drawn class lists, none wearing two boxes`);
console.log(`dashboard-e2e: ${CASES.length + 14} cases — every control posts what ringo expects and says what happened`);
exit(0);
