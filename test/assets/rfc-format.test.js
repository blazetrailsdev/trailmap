import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readScreens, relayBody, relayed, rfcEventMark, runText, sessionLabel, sessionTakesText, tailLines, writeScreens } from "../../app/assets/javascripts/rfc-format.js";

describe("relayed", () => {
  it("names the story and pane of a story spawn", () => {
    expect(relayed("spawnloop/story-spawn", { story: "a-story", pane: "%7" })).toBe("Spawned a-story in pane %7");
  });

  it("falls back on a story spawn with a null body", () => {
    expect(relayed("spawnloop/story-spawn", null)).toBe("Spawned story in pane ?");
  });

  it("lists a batch's stories", () => {
    expect(relayed("spawnloop/rfc-batch-spawn", { stories: ["a", "b"], pane: "%7" })).toBe(
      "Spawned 2 stories in pane %7: a, b",
    );
    expect(relayed("spawnloop/rfc-batch-spawn", { stories: ["a"], pane: "%7" })).toBe(
      "Spawned 1 story in pane %7: a",
    );
  });

  it("falls back on a batch with a null body", () => {
    expect(relayed("spawnloop/rfc-batch-spawn", null)).toBe("Spawned 0 stories in pane ?: ");
  });

  it("says the same of a refine with JSON and with a null body", () => {
    const text = "Agent spawned — its summary will appear on ringo's Refinements tab when it finishes.";
    expect(relayed("spawnloop/rfc-refine", { ok: true })).toBe(text);
    expect(relayed("spawnloop/rfc-refine", null)).toBe(text);
  });
});

describe("relayBody", () => {
  it("sends the note with a refine or a sunset", () => {
    expect(JSON.parse(relayBody('{"slug":"r","note":"","mode":"sunset"}', "re-home to 0002"))).toEqual({
      slug: "r",
      note: "re-home to 0002",
      mode: "sunset",
    });
  });

  it("leaves a payload that takes no note alone", () => {
    expect(relayBody('{"slug":"r"}', "ignored")).toBe('{"slug":"r"}');
  });
});

describe("the Session tab", () => {
  it("names each state, and takes text only for a session that is live or parked", () => {
    expect(sessionLabel("parked")).toBe("paused — the next message reopens it");
    expect(sessionLabel("resuming")).toBe("resuming…");
    expect(["none", "starting", "live", "parked", "resuming"].filter(sessionTakesText)).toEqual(["live", "parked"]);
  });

  it("marks the newest rfc event about this RFC, and nothing else", () => {
    const events = [
      { type: "rfc-spawn-started", at: "2026-12-01T10:00:00Z", fields: { slug: "0136-trailmap" } },
      { type: "rfc-session-parked", at: "2026-12-01T10:05:00Z", fields: { slug: "0136-trailmap" } },
      { type: "rfc-spawn-done", at: "2026-12-01T10:09:00Z", fields: { slug: "0002-other" } },
      { type: "merge", at: "2026-12-01T10:10:00Z", fields: { slug: "0136-trailmap" } },
    ];
    expect(rfcEventMark({ events }, "0136-trailmap")).toBe("2026-12-01T10:05:00Z rfc-session-parked");
    expect(rfcEventMark({ prs: [] }, "0136-trailmap")).toBe("");
  });

  it("says what a run is doing and where", () => {
    expect(runText({ mode: "refine", state: "running", pane: "%42" })).toBe("refine running in %42");
    expect(runText({ mode: "sunset", state: "done", pane: "%40" })).toBe("sunset finished in %40");
  });
});

describe("stored session screens", () => {
  const store = new Map();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("window", { localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) } });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the last 200 lines of a screen", () => {
    const html = Array.from({ length: 250 }, (_, i) => "line " + i).join("\n");
    expect(tailLines(html).split("\n")).toHaveLength(200);
    expect(tailLines(html).startsWith("line 50\n")).toBe(true);
  });

  it("keeps the five newest RFCs under one key, and removes the key when none is left", () => {
    const screens = Object.fromEntries(Array.from({ length: 7 }, (_, i) => ["r" + i, { sessionId: "s", html: "x", at: i }]));
    writeScreens(screens);
    expect(Object.keys(readScreens()).sort()).toEqual(["r2", "r3", "r4", "r5", "r6"]);
    writeScreens({ r6: undefined });
    expect(store.has("rfc-session-screens")).toBe(false);
  });

  it("reads nothing from a corrupt value, and survives a full store", () => {
    store.set("rfc-session-screens", "{not json");
    expect(readScreens()).toEqual({});
    window.localStorage.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    expect(() => writeScreens({ a: { html: "x", at: 1 } })).not.toThrow();
  });
});
