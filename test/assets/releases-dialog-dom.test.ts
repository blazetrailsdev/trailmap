// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { endAll } from "../../app/assets/javascripts/page-life.js";

/** The New release dialog and a run page's load, through releases.js itself. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const FREE = '<ul data-blocked="" data-ci-read data-server-now="1"></ul>';
const byId = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

let posts: string[];
let answer: () => Promise<Response>;

beforeEach(() => {
  posts = [];
  answer = async () => new Response(FREE);
  vi.stubGlobal("fetch", async (url: string, options?: { method?: string; body?: string }) => {
    if (options?.method !== "POST") return answer();
    posts.push(`${url} ${options.body}`);
    return new Response("no", { status: 500 });
  });
  vi.resetModules();
});

afterEach(() => {
  endAll();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

async function openDialog(): Promise<void> {
  document.body.innerHTML = `<button id="newRelease"></button>
    <dialog id="newReleaseDialog"><form method="dialog" id="newReleaseForm">
      <input id="releaseVersion" value="1.0.0"><div id="releasePlan" data-src="/releases/plan"></div>
      <p id="newReleaseStatus"></p><button type="button" id="cancelRelease"></button><button id="startRelease"></button>
    </form></dialog>`;
  await import("../../app/assets/javascripts/releases.js");
  byId("newRelease").click();
  await tick();
}
const submit = () => byId("newReleaseForm").dispatchEvent(new Event("submit", { cancelable: true }));

describe("Start in the New release dialog", () => {
  it("reads the plan again, then posts", async () => {
    await openDialog();
    submit();
    await tick();
    expect(posts).toEqual(['/fleet/control/release/start {"version":"1.0.0"}']);
  });

  it("posts nothing when main went red, or its CI could not be read again", async () => {
    await openDialog();
    answer = async () => new Response('<ul data-blocked="main is red" data-ci-read></ul>');
    submit();
    await tick();
    expect(byId("newReleaseStatus").textContent).toBe("Not started: see above.");
    for (const unread of [new Response("no", { status: 502 }), new Response('<ul data-blocked=""></ul>')]) {
      answer = async () => unread;
      submit();
      await tick();
      expect(byId("newReleaseStatus").textContent).toContain("CI could not be read again");
    }
    expect(posts).toEqual([]);
  });

  it("is called off by Cancel while the plan is read, also once the dialog is open again", async () => {
    await openDialog();
    for (const reopen of [false, true]) {
      let release!: () => void;
      const slow = new Promise<void>((resolve) => (release = resolve));
      answer = async () => {
        await slow;
        return new Response(FREE);
      };
      submit();
      byId("cancelRelease").click();
      if (reopen) byId("newRelease").click();
      release();
      await tick();
      expect(posts).toEqual([]);
      if (!reopen) byId("newRelease").click();
      await tick();
    }
    expect(byId("newReleaseStatus").textContent).toBe("");
  });
});

describe("a run page opened without a fragment", () => {
  it("stays at its header: loading it neither scrolls the page nor moves the focus", async () => {
    document.body.innerHTML = `<div id="releaseHead"><h1>Release v1.0.0</h1></div>
      <div class="release-live"><div id="releaseAlerts"></div><details class="rs-log" open><pre>line</pre></details></div>`;
    const moved = [vi.spyOn(window, "scrollTo"), vi.spyOn(Element.prototype, "scrollIntoView"), vi.spyOn(HTMLElement.prototype, "focus")];
    await import("../../app/assets/javascripts/releases.js");
    await tick();
    for (const spy of moved) expect(spy).not.toHaveBeenCalled();
  });
});
