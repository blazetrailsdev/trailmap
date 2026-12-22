// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * `/deploys` and a release's page re-read themselves while something runs, and
 * the title says what is running, so each re-read carries its title across.
 */
const POLL_MS = 5;

function draw(title, body) {
  document.title = title;
  document.body.innerHTML = body;
}

function answer(title, body) {
  const html = `<!DOCTYPE html><html><head><title>${title}</title></head><body>${body}</body></html>`;
  vi.stubGlobal("fetch", vi.fn(async () => new Response(html, { status: 200 })));
}

afterEach(() => {
  document.dispatchEvent(new Event("turbo:before-render"));
  vi.unstubAllGlobals();
});

describe("a polled page's title", () => {
  it("drops 'deploy running' once the deploy has finished", async () => {
    draw(
      "Deploys (1) · deploy running · trailmap",
      `<div id="deploysConfig" data-refresh-ms="${POLL_MS}"></div><div class="deploys-history">running</div>`,
    );
    answer("Deploys (1) · trailmap", '<div class="deploys-history">done</div>');
    await import("../../app/assets/javascripts/deploys.js");

    await vi.waitFor(() => expect(document.title).toBe("Deploys (1) · trailmap"));
    expect(document.querySelector(".deploys-history")?.textContent).toBe("done");
  });

  it("follows a running release from step to step", async () => {
    const page = `<div id="releaseConfig" data-refresh-ms="${POLL_MS}" data-server-now="0"></div><div class="release-live" data-run-status="running" data-shape="s"></div>`;
    draw("Release v1.0.0 · running · trailmap", page);
    answer("Release v1.0.0 · running · trails#7 · trailmap", page);
    await import("../../app/assets/javascripts/releases.js");

    await vi.waitFor(() => expect(document.title).toBe("Release v1.0.0 · running · trails#7 · trailmap"));
  });
});
