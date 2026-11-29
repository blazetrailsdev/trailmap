// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { pageLife } from "../../app/assets/javascripts/page-life.js";

describe("page-life.js", () => {
  it("ends timers, listeners and cleanups on turbo:before-render", () => {
    vi.useFakeTimers();
    const life = pageLife();
    const tick = vi.fn();
    const key = vi.fn();
    const ended = vi.fn();
    life.every(tick, 100);
    life.later(tick, 50);
    life.listen(document, "keydown", key);
    life.onEnd(ended);
    document.dispatchEvent(new Event("turbo:before-render"));
    vi.advanceTimersByTime(1000);
    document.dispatchEvent(new Event("keydown"));
    expect(tick).not.toHaveBeenCalled();
    expect(key).not.toHaveBeenCalled();
    expect(ended).toHaveBeenCalledTimes(1);
    expect(life.alive).toBe(false);
    vi.useRealTimers();
  });

  it("starts nothing once ended, so a late callback cannot reschedule", () => {
    vi.useFakeTimers();
    const life = pageLife();
    life.end();
    const late = vi.fn();
    expect(life.every(late, 10)).toBeUndefined();
    life.later(late, 10);
    life.listen(document, "click", late);
    vi.advanceTimersByTime(100);
    document.dispatchEvent(new Event("click"));
    expect(late).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("leaves a life started after the render alone", () => {
    pageLife();
    document.dispatchEvent(new Event("turbo:before-render"));
    const next = pageLife();
    expect(next.alive).toBe(true);
    next.end();
  });
});

describe("page-life.js fetch", () => {
  it("never settles a fetch, or its body, once the page has gone", async () => {
    let answer;
    vi.stubGlobal("fetch", () => new Promise((resolve) => (answer = resolve)));
    const life = pageLife();
    const settled = vi.fn();
    life.fetch("/x").then(settled, settled);
    life.end();
    answer(new Response("{}"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe("page-life.js socket and endAll", () => {
  it("closes a page's socket without its onclose, so it cannot reconnect", async () => {
    const closed = vi.fn();
    class FakeSocket {
      onclose = null;
      close() {
        closed(this.onclose);
      }
    }
    vi.stubGlobal("WebSocket", FakeSocket);
    const { pageLife: freshLife, endAll } = await import("../../app/assets/javascripts/page-life.js");
    const life = freshLife();
    const ws = life.socket("ws://x/");
    ws.onclose = () => {};
    endAll();
    expect(closed).toHaveBeenCalledWith(null);
    expect(ws.onmessage).toBeNull();
    expect(ws.onerror).toBeNull();
    expect(life.alive).toBe(false);
    vi.unstubAllGlobals();
  });
});

describe("page-life.js socket on a dead life", () => {
  it("opens no socket once the page has gone", () => {
    const opened = vi.fn();
    vi.stubGlobal("WebSocket", opened);
    const life = pageLife();
    life.end();
    expect(life.socket("ws://x/")).toBeUndefined();
    expect(opened).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
