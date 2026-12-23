// @vitest-environment happy-dom
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { duration, loadPlan, mountReleasePane, patchHead, patchLive, patchStep, pollAction, serverClock, supersedePlan, tickClocks, tickElapsed } from "../../app/assets/javascripts/release-live.js";
import { DeploysHelper } from "../../app/helpers/deploys-helper.ts";
import { pageLife } from "../../app/assets/javascripts/page-life.js";

/**
 * The release run page's live parts (release-live.js): a poll's answer
 * patched into the page, or the page reloaded when a patch cannot add what
 * the answer has, and the run's pane mounted as the pane page's terminal.
 */
const html = (markup: string): HTMLElement => {
  const host = document.createElement("div");
  host.innerHTML = markup.trim();
  return host.firstElementChild as HTMLElement;
};
const step = (key: string, state: string, tail = "", open = false): string =>
  `<li class="rs-${state}" data-step="${key}" data-state="${state}"><div><div class="rs-head"><b>${key}</b> ${state}</div>` +
  `<details class="rs-log"${tail === "" ? " hidden" : ""}${open ? " open" : ""}><summary>log</summary><pre class="terminal">${tail}</pre></details></div></li>`;
const live = (shape: string, status: string | null, steps: string): HTMLElement =>
  html(`<div class="release-live"${status ? ` data-run-status="${status}"` : ""} data-shape="${shape}"><div id="releaseAlerts"></div><ol>${steps}</ol></div>`);
const settle = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("patchLive's alerts", () => {
  it("leaves alerts alone when only the clocks' time would differ, and patches the notes", () => {
    const page = html('<div class="release-live"><div id="releaseAlerts"><a href="x">npm</a><span data-since="5"></span></div><div id="releaseNotes">old</div></div>');
    const button = page.querySelector("a")!;
    page.querySelector("[data-since]")!.textContent = "3s";
    patchLive(page, html('<div class="release-live"><div id="releaseAlerts"><a href="x">npm</a><span data-since="5"></span></div><div id="releaseNotes">new</div></div>'));
    expect(page.querySelector("#releaseNotes")!.textContent).toBe("new");
    expect(page.querySelector("a")).toBe(button);
  });
});

describe("pollAction", () => {
  const shape = "pr,ci|%41|log";

  it("patches an answer of the same shape, and keeps asking on one without the run", () => {
    expect(pollAction(live(shape, "running", ""), live(shape, "running", ""))).toBe("patch");
    expect(pollAction(live(shape, "running", ""), live(shape, null, ""))).toBe("keep");
  });

  it("reloads when the run ended", () => {
    expect(pollAction(live(shape, "running", ""), live(shape, "success", ""))).toBe("reload");
  });

  it("patches a run that had already ended while the release is finished elsewhere", () => {
    expect(pollAction(live(shape, "failed", ""), live(shape, "failed", ""))).toBe("patch");
    expect(pollAction(live(shape, "failed", ""), live(shape, "running", ""))).toBe("reload");
  });

  it("reloads when the pane appears after a first load without one", () => {
    expect(pollAction(live("pr,ci||log", "running", ""), live(shape, "running", ""))).toBe("reload");
  });

  it("reloads when the steps arrive after a first load whose log was unreadable", () => {
    expect(pollAction(live("|%41|nolog", null, ""), live(shape, "running", step("pr", "running")))).toBe("reload");
  });
});

describe("patchStep", () => {
  it("opens a step's log when it starts running and closes it once it is done", () => {
    const li = html(step("ci", "pending"));
    document.body.append(li);
    patchStep(li, html(step("ci", "running", "watching checks")));
    const details = li.querySelector("details") as HTMLDetailsElement;
    expect(details.open).toBe(true);
    expect(details.hidden).toBe(false);
    expect(li.querySelector("pre")!.textContent).toBe("watching checks");

    patchStep(li, html(step("ci", "ok", "watching checks\nall green")));
    expect(details.open).toBe(false);
    expect(li.className).toBe("rs-ok");
  });

  it("leaves a log the reader opened alone while its step does not move", () => {
    const li = html(step("pr", "ok", "done"));
    (li.querySelector("details") as HTMLDetailsElement).open = true;
    patchStep(li, html(step("pr", "ok", "done")));
    expect((li.querySelector("details") as HTMLDetailsElement).open).toBe(true);
  });

  it("keeps the tag step's head when nothing in it changed", () => {
    const tagged = `<li class="rs-fail" data-step="tag" data-state="failed"><div><div class="rs-head"><b>tag</b> <button data-release-tag="1.0.0">Tag</button></div></div></li>`;
    const li = html(tagged);
    const button = li.querySelector("button")!;
    patchStep(li, html(tagged));
    expect(li.querySelector("button")).toBe(button);
    // Disabled while its request runs, it is still the same head: not redrawn enabled.
    button.disabled = true;
    patchStep(li, html(tagged));
    expect(li.querySelector("button")).toBe(button);
    expect(button.disabled).toBe(true);
  });
});

describe("patchLive", () => {
  it("patches each step by key and replaces the alerts", () => {
    const page = live("s", "running", step("pr", "ok") + step("ci", "running", "a", true));
    const fresh = live("s", "running", step("pr", "ok") + step("ci", "failed", "a\nred"));
    fresh.querySelector("#releaseAlerts")!.innerHTML = "<p>npm wants you</p>";
    patchLive(page, fresh);
    expect(page.querySelector('[data-step="ci"]')!.className).toBe("rs-failed");
    expect(page.querySelector("#releaseAlerts")!.textContent).toBe("npm wants you");
  });
});

describe("loadPlan", () => {
  const dialog = () => ({ plan: html('<div data-src="/releases/plan"></div>'), start: document.createElement("button") });

  it("keeps Start disabled while it loads, then frees it or gives the reason", async () => {
    const { plan, start } = dialog();
    const loading = loadPlan(plan, start, async () => new Response('<ul data-blocked="main is red"><li>50 commits</li></ul>'));
    expect([start.disabled, plan.textContent]).toEqual([true, "Checking main…"]);
    expect(await loading).toBe("blocked");
    expect(plan.textContent).toBe("50 commits");
    expect([start.disabled, start.title]).toEqual([true, "main is red"]);

    expect(await loadPlan(plan, start, async () => new Response('<ul data-blocked="" data-ci-read></ul>'))).toBe("free");
    expect([start.disabled, start.title]).toEqual([false, ""]);
  });

  it("does not refuse a start because the plan could not be read", async () => {
    const { plan, start } = dialog();
    expect(await loadPlan(plan, start, async () => new Response("no", { status: 502 }))).toBe("unread");
    expect(plan.textContent).toContain("could not be read: HTTP 502");
    expect(start.disabled).toBe(false);
  });
});

describe("the header", () => {
  it("counts the elapsed time up from the server's seconds, and again from a poll's", () => {
    let at = 1_000;
    const head = html('<div><span class="badge">running</span> <span data-elapsed="58">58s</span></div>');
    const tick = tickElapsed(head, () => at);
    tick();
    at += 3_400;
    tick();
    expect(head.querySelector("[data-elapsed]")!.textContent).toBe("1m 1s");

    patchHead(head, html('<div><span class="badge">failed at Bootstrap</span> <span data-elapsed="70">1m 10s</span></div>'));
    expect(head.querySelector(".badge")!.textContent).toBe("failed at Bootstrap");
    tick();
    at += 1_000;
    tick();
    expect(head.querySelector("[data-elapsed]")!.textContent).toBe("1m 11s");
  });

  it("writes a duration as the server does, and leaves a finished run's alone", () => {
    for (const seconds of [0, 59, 60, 4356, 8976]) expect(duration(seconds)).toBe(DeploysHelper.deployDuration(seconds));
    const head = html("<div><span>72m 36s</span></div>");
    tickElapsed(head)();
    expect(head.textContent).toBe("72m 36s");
  });
});

describe("mountReleasePane", () => {
  const posts: Array<{ url: string; body: unknown }> = [];
  let screenAnswer: () => Response;

  beforeAll(() => {
    document.body.innerHTML =
      '<details id="releaseTerminal" open><span id="releasePaneNotice"></span>' +
      '<div class="release-term"><pre id="releasePane" class="terminal" tabindex="0" data-pane="%41" data-screen-path="/fleet/pane/41/screen"></pre></div></details>';
    screenAnswer = () => new Response(JSON.stringify({ exists: true, html: "Proceed? (y/N)", hash: "h" }), { status: 200 });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          posts.push({ url: String(url), body: JSON.parse(String(init.body)) });
          return new Response(null, { status: 204 });
        }
        return screenAnswer();
      }),
    );
  });
  afterAll(() => vi.unstubAllGlobals());

  it("mounts the pane page's terminal once, and presses a focused-screen key through the prompts", async () => {
    const life = pageLife();
    const screen = document.getElementById("releasePane")!;
    const card = document.getElementById("releaseTerminal") as HTMLDetailsElement;
    const notice = document.getElementById("releasePaneNotice")!;
    mountReleasePane(screen, { life, card, notice, storiesPath: "" });
    await settle(10);
    expect(screen.parentElement!.classList.contains("term")).toBe(true);
    expect(screen.textContent).toContain("Proceed?");

    posts.length = 0;
    screen.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    screen.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle(10);
    // The prompts' in-flight guard lets one press through.
    expect(posts).toEqual([{ url: "/fleet/pane/41/keys", body: { keys: ["Enter"] } }]);

    // A restored snapshot is mounted again without a second prompt.
    life.end();
    const again = pageLife();
    mountReleasePane(screen, { life: again, card, notice, storiesPath: "" });
    expect(document.querySelectorAll("textarea[data-term-input]")).toHaveLength(1);
    again.end();
  });

  it("says when the pane has exited, and disables its keys", async () => {
    screenAnswer = () => new Response(JSON.stringify({ exists: false }), { status: 200 });
    const life = pageLife();
    const screen = document.getElementById("releasePane")!;
    const card = document.getElementById("releaseTerminal") as HTMLDetailsElement;
    const notice = document.getElementById("releasePaneNotice")!;
    mountReleasePane(screen, { life, card, notice, storiesPath: "" });
    await settle(10);
    expect(notice.textContent).toContain("exited");
    const keys = [...document.querySelectorAll<HTMLButtonElement>("button[data-term-key]")];
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.every((b) => b.disabled)).toBe(true);
    life.end();
  });
});

describe("tickClocks", () => {
  it("counts from the first sighting on the server's clock, whatever the client's says", () => {
    let mono = 0;
    const clock = serverClock(126_000, () => mono);
    const root = html('<div><span data-since="1000"></span></div>');
    tickClocks(root, clock);
    expect(root.querySelector("[data-since]")!.textContent).toBe("2m 5s");
    mono = 10_000;
    tickClocks(root, clock);
    expect(root.querySelector("[data-since]")!.textContent).toBe("2m 15s");
    clock.at(500_000);
    tickClocks(root, clock);
    expect(root.querySelector("[data-since]")!.textContent).toBe("8m 19s");
  });

  it("counts an npm link down to its expiry, then says it expired", () => {
    const clock = serverClock(100_000, () => 0);
    const root = html('<div><span data-until="400000"></span></div>');
    tickClocks(root, clock);
    expect(root.querySelector("[data-until]")!.textContent).toBe("expires in 5m 0s");
    clock.at(400_000);
    tickClocks(root, clock);
    expect(root.querySelector("[data-until]")!.textContent).toBe("expired");
  });
});

describe("loadPlan with a version", () => {
  it("asks the plan about the version typed, and disables Start with the reason", async () => {
    const plan = html('<div data-src="/releases/plan"></div>');
    const start = document.createElement("button");
    const asked: string[] = [];
    const fetch = async (url: string) => {
      asked.push(url);
      return new Response('<ul class="release-plan" data-blocked="v1.0.0 is already on npm."></ul>');
    };
    await loadPlan(plan, start, fetch, "1.0.0");
    expect(asked).toEqual(["/releases/plan?version=1.0.0"]);
    expect(start.disabled).toBe(true);
    expect(start.title).toBe("v1.0.0 is already on npm.");
  });

  it("drops an answer that lands after the version was edited, before any newer ask", async () => {
    const plan = html('<div data-src="/releases/plan"></div>');
    const start = document.createElement("button");
    let release!: () => void;
    const slow = new Promise<void>((resolve) => (release = resolve));
    const fetch = async () => {
      await slow;
      return new Response('<ul class="release-plan" data-blocked=""></ul>');
    };
    const older = loadPlan(plan, start, fetch, "1.0.0");
    supersedePlan(plan);
    plan.textContent = "Not a release version.";
    release();
    await older;
    expect(plan.textContent).toBe("Not a release version.");
    expect(start.disabled).toBe(true);
  });

  it("drops an older answer that arrives after a newer one", async () => {
    const plan = html('<div data-src="/releases/plan"></div>');
    const start = document.createElement("button");
    let release!: () => void;
    const slow = new Promise<void>((resolve) => (release = resolve));
    const fetch = async (url: string) => {
      if (url.endsWith("1.0.0")) await slow;
      return new Response(`<ul class="release-plan" data-blocked="${url.endsWith("1.0.0") ? "taken" : ""}"><li>${url}</li></ul>`);
    };
    const older = loadPlan(plan, start, fetch, "1.0.0");
    await loadPlan(plan, start, fetch, "1.0.1");
    release();
    await older;
    expect(plan.textContent).toContain("1.0.1");
    expect(start.disabled).toBe(false);
  });
});
