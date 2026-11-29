// @vitest-environment happy-dom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `application.js`: Turbo Drive, and a full load whenever the page being left
 * opted out with turbo-visit-control "reload".
 */
vi.mock("@hotwired/turbo", () => ({}));

const reload = vi.fn();

const optOut = (on: boolean): void => {
  document.head.innerHTML = on ? '<meta name="turbo-visit-control" content="reload">' : "";
};
const visit = (action: string): void => {
  document.dispatchEvent(new CustomEvent("turbo:visit", { detail: { url: "/x", action } }));
};

describe("application.js", () => {
  beforeAll(async () => {
    Object.defineProperty(window, "location", { value: { reload }, configurable: true });
    optOut(true);
    await import("../../app/assets/javascripts/application.js");
  });
  beforeEach(() => reload.mockClear());

  it("hands a reload page's links and forms to the browser", () => {
    // Turbo skips any link or form under data-turbo="false", so a form on a
    // reload page POSTs natively instead of by fetch.
    document.body.innerHTML = '<form action="/rfc/1/status" method="post"><button>Go</button></form>';
    expect(document.body.dataset.turbo).toBe("false");
    expect(document.querySelector("form")?.closest('[data-turbo="false"]')).toBe(document.body);
  });

  it("reloads a Back or Forward away from a reload page", () => {
    optOut(true);
    visit("restore");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("leaves advance visits and ordinary restores alone", () => {
    optOut(true);
    visit("advance");
    optOut(false);
    visit("restore");
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("application.js on a Drive page", () => {
  it("leaves <body> to Turbo", async () => {
    vi.resetModules();
    optOut(false);
    delete document.body.dataset.turbo;
    await import("../../app/assets/javascripts/application.js");
    expect(document.body.dataset.turbo).toBeUndefined();
  });
});

describe("application.js before a render", () => {
  it("gives the new body's module scripts a fresh URL, so they run again", async () => {
    vi.resetModules();
    optOut(false);
    const { rekeyModuleScripts } = await import("../../app/assets/javascripts/application.js");
    const body = document.createElement("body");
    body.innerHTML = '<script type="module" src="/assets/dashboard.js?turbo=4"></script><script src="/assets/parity-draw.js"></script>';
    rekeyModuleScripts(body, "http://x/", false);
    const first = body.querySelector('script[type="module"]')?.getAttribute("src");
    rekeyModuleScripts(body, "http://x/", false);
    const second = body.querySelector('script[type="module"]')?.getAttribute("src");
    expect(first).toMatch(/^\/assets\/dashboard\.js\?turbo=\d+$/);
    expect(second).not.toBe(first);
    expect(body.querySelector("script:not([type])")?.getAttribute("src")).toBe("/assets/parity-draw.js");
  });
});

describe("application.js before a render, other cases", () => {
  it("keeps a vite dev server's origin on a cross-origin module", async () => {
    const { rekeyModuleScripts } = await import("../../app/assets/javascripts/application.js");
    const body = document.createElement("body");
    body.innerHTML = '<script type="module" src="http://localhost:5173/assets/dashboard.js"></script>';
    rekeyModuleScripts(body, "http://x/", false);
    expect(body.querySelector("script")?.getAttribute("src")).toMatch(/^http:\/\/localhost:5173\/assets\/dashboard\.js\?turbo=\d+$/);
  });

  it("leaves a cache preview's scripts alone, so the page starts once, on the real body", async () => {
    const { rekeyModuleScripts } = await import("../../app/assets/javascripts/application.js");
    const body = document.createElement("body");
    body.innerHTML = '<script type="module" src="/assets/dashboard.js?turbo=3"></script>';
    rekeyModuleScripts(body, "http://x/", true);
    expect(body.querySelector("script")?.getAttribute("src")).toBe("/assets/dashboard.js?turbo=3");
  });
});
