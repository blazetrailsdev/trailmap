// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setX } from "../support/config-x.ts";
import { DashboardController } from "../../app/controllers/dashboard-controller.ts";
import { controllerTestCase } from "../support/controller-test-case.ts";
import { endAll } from "../../app/assets/javascripts/page-life.js";
import { memory } from "../../app/assets/javascripts/fleet-memory.js";

/**
 * dashboard.js across Turbo Drive visits: what one run paints and asks, and
 * what the next run, sharing `fleet-memory.js`, does instead.
 */
const archive = JSON.parse(readFileSync("test/fixtures/ringo-archive/dashboard.json", "utf8"));
const envelope = archive.events as { prs: Array<{ title: string }> };

const asked: string[] = [];
const sockets: Array<{ onmessage: ((event: { data: string }) => void) | null }> = [];
const frames: Array<() => void> = [];
let hidden = false;
let pageHtml = "";

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

let feedDown = false;
let cpu: unknown = {};

/** ringo's loop models, and stand-ins a test can hold back or fail. */
let models: Record<string, unknown> = {};
let readModels: (() => Promise<Response>) | null = null;
let writeModels: () => Promise<Response> = async () => json(models);

function answer(url: string): Response | Promise<Response> {
  asked.push(url);
  if (url === "/fleet/control/reviewer/config") return writeModels();
  if (url === "/fleet/read/reviewer-config") return readModels ? readModels() : json(models);
  if (url === "/fleet/control/github-status") return json({ state: "incident", title: "Incident with Actions" });
  if (url === "/fleet/control/claude-status") return json({ state: "operational" });
  if (url.startsWith("/fleet/read/github-status") && feedDown) return new Response("ringo did not answer", { status: 502 });
  if (url.startsWith("/fleet/read/cpu") && cpu) return json(cpu);
  if (url.startsWith("/fleet/read/cpu")) return new Response("ringo did not answer", { status: 502 });
  if (url.startsWith("/fleet/read/usage")) return json({ queue: [] });
  if (url.startsWith("/fleet/read/asks")) return json({ pending: [] });
  if (url.startsWith("/fleet/read/broadcast-targets")) return json({ all: 1 });
  if (url.startsWith("/fleet/reviewers")) return json([]);
  // Every other poll answers, so each one has an answer a revisit can keep.
  return json({});
}

/** The page as the controller renders it, as a fresh body, as Drive swaps one in. */
function freshBody(): void {
  const page = new DOMParser().parseFromString(pageHtml, "text/html");
  for (const script of page.body.querySelectorAll("script[src]")) script.remove();
  document.body.replaceChildren(...page.body.childNodes);
}

const readPolls = (): string[] => asked.filter((url) => url.startsWith("/fleet/read/") || url.startsWith("/fleet/reviewers"));
// The page's timers and clock are fake: a test moves time, and waits for nothing.
const settle = async (ms = 0): Promise<void> => void (await vi.advanceTimersByTimeAsync(ms));
const frame = (data: unknown): void => sockets.at(-1)!.onmessage!({ data: JSON.stringify(data) });
const repoSections = (): string => document.getElementById("repoSections")!.textContent ?? "";

beforeAll(async () => {
  setX("fleet", "repoPaths", "blazetrailsdev/trails=/srv/trails");
  const tc = await controllerTestCase(DashboardController);
  await tc.get("index");
  setX("fleet", "repoPaths", undefined);
  pageHtml = tc.response.body;
  freshBody();

  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => answer(String(url))));
  vi.stubGlobal("requestAnimationFrame", (fn: () => void) => frames.push(fn));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal(
    "WebSocket",
    class {
      onmessage = null;
      constructor() {
        sockets.push(this);
      }
      close(): void {}
    },
  );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  await import("../../app/assets/javascripts/dashboard.js");
  await vi.waitFor(() => expect(memory.answers.size).toBe(10));
  await vi.waitFor(() => expect(memory.reviewersAt).toBeGreaterThan(0));
  // Turbo's progress bar asked for one when Turbo loaded; only the page's own count.
  frames.length = 0;
});

afterAll(() => {
  endAll();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("painting", () => {
  it("draws a burst of frames once, from the newest, on the next animation frame", () => {
    for (let n = 0; n < 5; n++) frame({ ...envelope, n });
    expect(frames).toHaveLength(1);
    expect(repoSections()).toBe("");

    frames.shift()!();
    expect(repoSections()).toContain(envelope.prs[0]!.title);
  });

  it("does not parse or paint a frame identical to the last", () => {
    frame({ ...envelope, n: 4 });
    expect(frames).toHaveLength(0);
  });
});

describe("a hidden tab", () => {
  it("skips its poll ticks, and asks nothing on being hidden", async () => {
    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    asked.length = 0;
    // `asks` ticks every five seconds.
    await settle(5500);
    expect(readPolls()).toEqual([]);
  });

  it("on being shown, runs only the polls that fell due", async () => {
    // Hidden for 5.5 s: past `asks`' five seconds, short of the others' fifteen or more.
    asked.length = 0;
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(readPolls()).toEqual(["/fleet/read/asks"]);
  });
});

describe("a revisit", () => {
  it("paints the last frame at once and asks ringo nothing younger than its interval", async () => {
    endAll();
    freshBody();
    asked.length = 0;
    await import("../../app/assets/javascripts/dashboard.js?turbo=2");

    // Drawn before any frame arrives on the new socket.
    expect(repoSections()).toContain(envelope.prs[0]!.title);
    // The usage queue is drawn on the new body from the kept answer.
    expect(document.getElementById("queueSection")!.dataset.drawn).toBe("1");
    await settle();
    expect(readPolls()).toEqual([]);
  });

  it("waits out the rest of a kept answer's interval, then asks on every one after", async () => {
    const count = (poll: string): number => readPolls().filter((url) => url.startsWith(poll)).length;
    asked.length = 0;
    // The reviewer list was kept about 5.5 s ago: due inside 30 s; usage, at 60 s, is not.
    await settle(30_000);
    expect(count("/fleet/reviewers")).toBe(1);
    expect(count("/fleet/read/broadcast-targets")).toBe(1);
    expect(count("/fleet/read/usage")).toBe(0);

    await settle(30_000);
    expect(count("/fleet/reviewers")).toBe(2);
    expect(count("/fleet/read/usage")).toBe(1);
  });
});

describe("the Status box's provider feeds", () => {
  const github = () => document.getElementById("feedPill-github-status")!;

  it("keeps a recheck's answer, so a revisit draws it and not the older poll's", async () => {
    github().querySelector("button")!.click();
    await settle();
    expect(github().querySelector(".label a")!.textContent).toBe("Incident with Actions");

    endAll();
    freshBody();
    await import("../../app/assets/javascripts/dashboard.js?turbo=3");
    expect(github().querySelector(".label a")!.textContent).toBe("Incident with Actions");
  });

  it("goes red when the relay cannot read a feed, rather than staying green", async () => {
    feedDown = true;
    await settle(60_000);
    expect(github().classList.contains("ok")).toBe(false);
    expect(github().querySelector(".connected")!.className).toBe("connected off");
    expect(github().title).toBe("githubstatus.com: trailmap could not read it from ringo");
    feedDown = false;
  });
});

describe("the Status box's summary line", () => {
  const summary = (): string => document.getElementById("statusSummary")!.textContent ?? "";

  it("names each provider by its site, and leaves out a pill nothing has answered yet", () => {
    // events has had no socket open yet; the incident is named by its provider.
    expect(document.getElementById("eventsPill")!.dataset.pending).toBe("");
    expect(summary()).toBe("5 need attention: usage scraper, status.claude.com, githubstatus.com, status.openai.com, ringo");
    expect(summary()).not.toContain("events");
    expect(summary()).not.toContain("Incident with Actions");
  });

  it("follows a repaint, and leaves out a hidden pill", async () => {
    document.getElementById("watchPill")!.style.display = "none";
    // A ⟳ whose answer says operational repaints its pill, and the line with it.
    document.querySelector<HTMLButtonElement>("#feedPill-claude-status button")!.click();
    await settle();
    expect(summary()).toBe("3 need attention: githubstatus.com, status.openai.com, ringo");
    // An incident's pill shows its title; the line still names the provider.
    document.querySelector<HTMLButtonElement>("#feedPill-github-status button")!.click();
    await settle();
    expect(document.querySelector("#feedPill-github-status .label")!.textContent).toBe("Incident with Actions");
    expect(summary()).toBe("3 need attention: githubstatus.com, status.openai.com, ringo");
  });
});

describe("the host CPU pill", () => {
  const pill = () => document.getElementById("cpuPill")!;
  const summary = (): string => document.getElementById("statusSummary")!.textContent ?? "";

  it("is hidden until ringo has a reading, shown while it has one, and hidden again when the read fails", async () => {
    expect(pill().style.display).toBe("none");
    cpu = { hot: true, busyPct: 97.4, load1: 61, load5: 52.8, load15: 40, cores: 24, hotSince: new Date().toISOString() };
    await settle(60_000);
    expect(pill().style.display).toBe("");
    expect(pill().textContent).toBe("CPU 97% · load 53/24");
    expect(summary()).toContain("host CPU");

    cpu = null;
    await settle(60_000);
    expect(pill().style.display).toBe("none");
    expect(summary()).not.toContain("host CPU");
  });
});

describe("the Loop box's models, a write and a poll overlapping", () => {
  const agent = (): HTMLSelectElement => document.getElementById("slAgentModel") as HTMLSelectElement;
  const reviewer = (): HTMLSelectElement => document.getElementById("slReviewer") as HTMLSelectElement;
  const config = (spawn: string) => ({
    next_reviewer: "codex", reviewer_model: "opus", spawn_model: spawn,
    supported_agents: ["claude", "codex"], supported_models: ["opus", "sonnet", "haiku"],
  });
  const pick = (value: string): void => {
    agent().focus();
    agent().value = value;
    agent().dispatchEvent(new Event("change", { bubbles: true }));
  };
  const reads = (): number => asked.filter((url) => url === "/fleet/read/reviewer-config").length;
  const deferred = () => {
    let resolve!: (response: Response) => void;
    const promise = new Promise<Response>((done) => (resolve = done));
    return { promise, resolve };
  };

  it("keeps the pick and the lock when a poll lands during the write", async () => {
    models = config("opus");
    await settle(30_000);
    expect(agent().value).toBe("opus");

    const write = deferred();
    writeModels = () => write.promise;
    pick("sonnet");
    asked.length = 0;
    await settle(30_000);
    expect(reads()).toBe(1);
    expect([agent().value, agent().disabled, reviewer().disabled]).toEqual(["sonnet", true, true]);

    models = config("sonnet");
    write.resolve(json(models));
    await settle();
    expect([agent().value, agent().disabled, reviewer().disabled]).toEqual(["sonnet", false, false]);
  });

  it("drops an answer from before the write, on the page and for a revisit, and asks again", async () => {
    const read = deferred();
    readModels = () => read.promise;
    await settle(30_000);
    writeModels = async () => json(config("haiku"));
    pick("haiku");
    await settle();

    readModels = null;
    models = config("haiku");
    asked.length = 0;
    read.resolve(json(config("sonnet")));
    await settle();
    expect(agent().value).toBe("haiku");
    expect(reads()).toBe(1);
    expect(memory.answers.get("reviewer-config")!.body).toEqual(config("haiku"));
  });

  it("re-reads after a write with no usable answer, even past a poll already out", async () => {
    vi.stubGlobal("alert", vi.fn());
    // The relay gave up, but ringo had applied the change.
    models = config("opus");
    writeModels = async () => new Response("timed out", { status: 504 });
    pick("opus");
    await settle();
    expect(window.alert).toHaveBeenCalled();
    expect(agent().value).toBe("opus");

    const read = deferred();
    readModels = () => read.promise;
    await settle(30_000);
    writeModels = async () => new Response("not json", { status: 200 });
    pick("sonnet");
    await settle();
    readModels = null;
    models = config("sonnet");
    read.resolve(json(config("opus")));
    await settle();
    expect(agent().value).toBe("sonnet");
  });

  it("draws a change made elsewhere while a select has focus", async () => {
    agent().focus();
    models = config("opus");
    await settle(30_000);
    expect(document.activeElement).toBe(agent());
    expect(agent().value).toBe("opus");
  });
});

describe("a Back to a cached snapshot", () => {
  it("reuses the painted pills rather than drawing a second set, and puts back a ⟳ left busy", async () => {
    const button = document.querySelector<HTMLButtonElement>("#feedPill-github-status button")!;
    button.dataset.busy = "1";
    button.textContent = "\u2026";
    const snapshot = document.body.cloneNode(true) as HTMLElement;

    endAll();
    document.body.replaceChildren(...snapshot.childNodes);
    await import("../../app/assets/javascripts/dashboard.js?turbo=4");

    expect(document.querySelectorAll('[id^="feedPill-"]')).toHaveLength(3);
    const reused = document.querySelector<HTMLButtonElement>("#feedPill-github-status button")!;
    expect(reused.dataset.busy).toBeUndefined();
    expect(reused.textContent).toBe("\u27f3");
  });

  it("locks the model selects until ringo has said what they are set to", async () => {
    const selects = () => ["slAgentModel", "slReviewer"].map((id) => document.getElementById(id) as HTMLSelectElement);
    readModels = null;
    models = { next_reviewer: "codex", spawn_model: "opus", supported_agents: ["codex"], supported_models: ["opus", "sonnet"] };
    await settle(30_000);
    expect(selects().map((select) => select.disabled)).toEqual([false, false]);
    const snapshot = document.body.cloneNode(true) as HTMLElement;

    endAll();
    // Past the kept answer's interval, with ringo not answering.
    await settle(31_000);
    readModels = async () => new Response("ringo did not answer", { status: 502 });
    document.body.replaceChildren(...snapshot.childNodes);
    await import("../../app/assets/javascripts/dashboard.js?turbo=5");
    await settle();
    expect(selects().map((select) => select.disabled)).toEqual([true, true]);

    readModels = null;
    await settle(30_000);
    expect(selects().map((select) => [select.value, select.disabled])).toEqual([["opus", false], ["codex", false]]);
  });
});
