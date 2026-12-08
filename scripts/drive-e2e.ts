/**
 * THE RFC AND STORY PAGES UNDER TURBO DRIVE, in a real browser. Run by
 * `scripts/dashboard-e2e.sh` after the dashboard's check, against the same
 * boot, with an RFC and a story it seeded.
 *
 * One tab, one JavaScript session: every step below is a Drive visit, a form
 * submitted by fetch, or a restore from Turbo's snapshot cache, and none is a
 * page load. A marker set on `window` at the start proves it at the end, and
 * any uncaught exception (`Runtime.exceptionThrown`, the page's `pageerror`)
 * fails the run.
 */
import { env, exit } from "@blazetrails/ruby-compat";

const APP = String(env.E2E_APP);
const RFC = String(env.E2E_RFC);
const STORY = String(env.E2E_STORY);

let evaluate: (expression: string) => Promise<unknown> = async () => "";
async function until<T>(what: string, probe: () => Promise<T | false | null | undefined>): Promise<T> {
  for (let attempt = 0; attempt < 300; attempt++) {
    const value = await probe().catch(() => null);
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const page = await evaluate(`location.href + " confirmed=" + window.confirmed + "\\n" + document.body.innerText.slice(0, 600)`).catch(() => "");
  throw new Error(`drive-e2e: timed out waiting for ${what}; the page:\n${page}`);
}

const tab = await until("chrome", async () => {
  const opened = await fetch(`${env.E2E_CDP}/json/new?${APP}/rfcs`, { method: "PUT" });
  return (await opened.json()) as { webSocketDebuggerUrl: string };
});
const devtools = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((resolve) => devtools.addEventListener("open", resolve));
const errors: string[] = [];
let calls = 0;
devtools.addEventListener("message", (event) => {
  const message = JSON.parse(String(event.data));
  if (message.method !== "Runtime.exceptionThrown") return;
  const details = message.params.exceptionDetails;
  const where = (details.stackTrace?.callFrames ?? []).map((frame: { functionName: string; url: string; lineNumber: number }) => `${frame.functionName}@${frame.url}:${frame.lineNumber}`);
  errors.push([details.exception?.description ?? details.text, ...where].join("\n    "));
});
const cdp = (method: string, params: object = {}): Promise<{ result?: { value: unknown }; exceptionDetails?: unknown }> => {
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
evaluate = async (expression: string): Promise<unknown> => {
  const result = await cdp("Runtime.evaluate", { expression, returnByValue: true });
  if (result.exceptionDetails) throw new Error(`${expression}: threw in the page`);
  return result.result?.value;
};
await cdp("Runtime.enable");
/** `act` is retried until its element is there: Drive moves the URL before it swaps the body. */
const step = async (what: string, act: string, done: string): Promise<void> => {
  await until(`${what}: its control`, () => evaluate(`(() => { try { ${act}; return true; } catch { return false; } })()`));
  await until(what, () => evaluate(done));
  console.log(`ok  ${what}${errors.length ? ` (${errors.length} uncaught so far)` : ""}`);
};
// Arrived means the visit finished: a cached page's preview moves the URL and
// shows the body while the real request is still out, and a click then would
// cancel that request mid-read.
const at = (path: string): string =>
  `location.pathname === ${JSON.stringify(path)} && document.readyState === "complete" && !document.documentElement.hasAttribute("aria-busy") && !document.documentElement.hasAttribute("data-turbo-preview")`;
const back = (path: string): string => `(() => { if (!(${at(path)})) history.back(); return true; })()`;

await until("/rfcs", () => evaluate(`${at("/rfcs")} && !!window.Turbo`));
// The session marker, and a confirm that says yes and counts: the page's own
// confirm handler (rfc-actions.js) is what calls it.
await evaluate(`window.driveSession = "one"; window.confirmed = 0; window.confirm = () => (window.confirmed++, true); true`);

const rfcLink = `document.querySelector('a[href$="/rfc/${RFC}"]').click()`;
const storyLink = `document.querySelector('a[href$="/story/${STORY}"]').click()`;
const readyDrafts = `form[data-confirm][action$="/rfc/${RFC}/ready-drafts"]`;
await step("a link to the RFC page is a Drive visit", rfcLink, at(`/rfc/${RFC}`));
const storiesTab = `document.querySelector('a.tab[href$="/rfc/${RFC}/stories"]').click()`;
await step("the Stories tab is a Drive visit", storiesTab, `!!document.querySelector('a[href$="/story/${STORY}"]')`);
await step("a link to the story page is a Drive visit", storyLink, at(`/story/${STORY}`));
await step(
  "Back to draft confirms, lands (303), and the page says draft",
  `document.querySelector('form[action$="/story/${STORY}/draft"]').requestSubmit()`,
  `${at(`/story/${STORY}`)} && window.confirmed === 1 && !document.querySelector('form[action$="/story/${STORY}/draft"]') && !document.querySelector(".flash-error")`,
);
await step("the story page links back to its RFC, now with a draft", rfcLink, `${at(`/rfc/${RFC}`)} && !!document.querySelector('${readyDrafts}')`);
await step(
  "a refused priority (422) renders its message on the RFC page",
  `(() => { const form = document.querySelector("form.rfc-priority-form"); form.querySelector('[name="priority"]').add(new Option("x", "-1"), 0); form.querySelector('[name="priority"]').value = "-1"; form.requestSubmit(); })()`,
  `document.querySelector(".flash-error")?.textContent.includes("priority must be a non-negative integer")`,
);
await step("and on to the story page again", `${storiesTab}`, `!!document.querySelector('a[href$="/story/${STORY}"]')`);
await step("…by its link", storyLink, at(`/story/${STORY}`));

// Back to the RFC page, a snapshot Turbo restores: its confirm form still asks.
await until(`Back to /rfc/${RFC}`, () => evaluate(`${back(`/rfc/${RFC}`)} && ${at(`/rfc/${RFC}`)}`));
await step(
  "after Back, the RFC page's Mark drafts ready still confirms and lands",
  `document.querySelector('${readyDrafts}').requestSubmit()`,
  `window.confirmed === 2 && ${at(`/rfc/${RFC}`)} && !document.querySelector('${readyDrafts}') && !document.querySelector(".flash-error")`,
);
// Back to the list, and its sort menu still follows the option's link.
await until("Back to /rfcs", () => evaluate(`${back("/rfcs")} && ${at("/rfcs")}`));
await step(
  "after Back, the RFC list's sort menu still sorts",
  `(() => { const select = document.querySelector("select[data-sort-menu]"); select.selectedIndex = (select.selectedIndex + 1) % select.options.length; select.dispatchEvent(new Event("change")); })()`,
  `${at("/rfcs")} && location.search.includes("sort=")`,
);

// The pages whose scripts own sockets and timers, by the nav's links, and back
// (/graphs/parity is ringo's vendored chart, in a module, seeded with one row;
// the nav no longer links it, so it is reached by `Turbo.visit`, still a Drive visit):
// each script runs again on arrival and is ended on the way out (page-life.js).
// Each visit starts its page once: one rekeyed module load, even on the second
// /dashboard, whose cached preview renders first and is not rekeyed.
const runs = `performance.getEntriesByType("resource").filter((entry) => entry.name.includes("?turbo=")).length`;
for (const path of ["/dashboard", "/deploys", "/audits", "/dashboard", "/graphs/parity", "/rfcs"]) {
  const before = Number(await evaluate(runs));
  const go = path === "/graphs/parity" ? `Turbo.visit("${path}")` : `document.querySelector('nav a[href="${path}"], header a[href="${path}"], a[href="${path}"]').click()`;
  await step(`the nav's ${path} is a Drive visit`, go, at(path));
  await new Promise((resolve) => setTimeout(resolve, 500));
  const started = Number(await evaluate(runs)) - before;
  // /audits carries its script only beside an open report, and this run has none.
  if (path === "/graphs/parity") await until("the parity chart", () => evaluate(`!!document.querySelector(".card-body svg")`));
  if (started > 1 || ((path === "/dashboard" || path === "/graphs/parity") && started !== 1)) throw new Error(`drive-e2e: ${path} started its page script ${started} times`);
}

if ((await evaluate("window.driveSession")) !== "one") throw new Error("drive-e2e: a step was a full page load");
if (errors.length) throw new Error(`drive-e2e: uncaught in the page:\n${errors.join("\n")}`);
console.log("drive-e2e: one JavaScript session, no uncaught errors, across visits, submits, a refusal and Back");
exit(0);
