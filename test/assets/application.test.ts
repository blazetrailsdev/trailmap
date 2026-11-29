// @vitest-environment happy-dom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** `application.js`: Turbo Drive, and a fresh module URL for every render. */
vi.mock("@hotwired/turbo", () => ({}));

describe("application.js before a render", () => {
  it("gives the new body's module scripts a fresh URL, so they run again", async () => {
    const { rekeyModuleScripts } = await import("../../app/assets/javascripts/application.js");
    const body = document.createElement("body");
    body.innerHTML = '<script type="module" src="/assets/dashboard.js?turbo=4"></script><script src="/assets/classic.js"></script>';
    rekeyModuleScripts(body, "http://x/", false);
    const first = body.querySelector('script[type="module"]')?.getAttribute("src");
    rekeyModuleScripts(body, "http://x/", false);
    const second = body.querySelector('script[type="module"]')?.getAttribute("src");
    expect(first).toMatch(/^\/assets\/dashboard\.js\?turbo=\d+$/);
    expect(second).not.toBe(first);
    expect(body.querySelector("script:not([type])")?.getAttribute("src")).toBe("/assets/classic.js");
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
