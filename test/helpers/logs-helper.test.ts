import { describe, expect, it } from "vitest";
import { LogsHelper } from "../../app/helpers/logs-helper.ts";

const { describeAction, actionSucceeded, actionDay, actionAgo } = LogsHelper;
const row = (controller: string, action: string, params: Record<string, unknown> = {}) => ({ controller, action, params });

describe("describeAction", () => {
  it("says what a message to a pane was, and links the pane", () => {
    expect(describeAction(row("fleet", "message", { id: "42", text: " rebase " }))).toEqual({
      verb: "Sent a message to", subject: { label: "pane %42", href: "/panes/42" }, quote: "rebase",
    });
  });

  it("says what an RFC session message was, and links the RFC", () => {
    expect(describeAction(row("rfc_sessions", "create", { id: "0061-ci", text: "hi" }))).toEqual({
      verb: "Messaged the session for", subject: { label: "RFC 0061-ci", href: "/rfc/0061-ci" }, quote: "hi",
    });
  });

  it("reads trails' camelCase and Rails' snake_case action names alike", () => {
    const expected = { verb: "Moved to the top of the queue:", subject: { label: "s1", href: "/story/s1" }, quote: null };
    expect(describeAction(row("story_pages", "topQueue", { id: "s1" }))).toEqual(expected);
    expect(describeAction(row("story_pages", "top_queue", { id: "s1" }))).toEqual(expected);
  });

  it("says which way release notifications were switched", () => {
    expect(describeAction(row("release_subscriptions", "create")).verb).toBe("Turned on release notifications in a browser");
    expect(describeAction(row("release_subscriptions", "destroy")).verb).toBe("Turned off release notifications in a browser");
  });

  it("names the keys pressed, which arrive as an array", () => {
    expect(describeAction(row("fleet", "keys", { id: "3", keys: ["Enter"] })).verb).toBe("Pressed Enter in");
    expect(describeAction(row("fleet", "keys", { id: "3", keys: ["C-c", "Enter"] })).verb).toBe("Pressed C-c Enter in");
  });

  it("tells a session start from a message", () => {
    expect(describeAction(row("rfc_sessions", "create", { id: "r" }))).toEqual({ verb: "Started the session for", subject: { label: "RFC r", href: "/rfc/r" }, quote: null });
  });

  it("names a broadcast's audience, a dismissed branch, and a review's PR before its id", () => {
    expect(describeAction(row("fleet", "control", { path: "broadcast", target: "all", message: "m" })).verb).toBe("Broadcast a message to every agent");
    expect(describeAction(row("fleet", "control", { path: "broadcast", target: "ci-red", message: "m" })).verb).toBe("Broadcast a message to the CI-red agents");
    expect(describeAction(row("fleet", "control", { path: "spawnloop/dismiss", branch: "fix-x" })).subject).toEqual({ label: "fix-x", href: null });
    expect(describeAction(row("fleet", "control", { path: "external-review/forward", repo: "trails", pr: 7, id: "a", text: "t" })).subject).toEqual({ label: "trails#7", href: null });
  });

  it("links a story only for story-spawn, never ringo's own ids", () => {
    expect(describeAction(row("fleet", "control", { path: "ask/answer", id: "q7", answer: "yes" }))).toEqual({ verb: "Answered an agent's question", subject: null, quote: "yes" });
    expect(describeAction(row("fleet", "control", { path: "spawnloop/story-spawn", id: "s1" })).subject).toEqual({ label: "s1", href: "/story/s1" });
  });

  it("names a cleanup's pane, the CI fixer's repo, and quotes a review's focus", () => {
    expect(describeAction(row("fleet", "control", { path: "cancel-cleanup", pane: "%12" })).subject).toEqual({ label: "pane %12", href: "/panes/12" });
    expect(describeAction(row("fleet", "control", { path: "ci-fixer/spawn", owner: "blazetrailsdev", repo: "trails" })).subject).toEqual({ label: "blazetrailsdev/trails", href: null });
    expect(describeAction(row("fleet", "control", { path: "external-review/start", repo: "trails", pr: 9, focus: "check the migrations" })).quote).toBe("check the migrations");
  });

  it("quotes a block's reason", () => {
    expect(describeAction(row("story_pages", "blockStory", { id: "s1", reason: "waiting" })).quote).toBe("waiting");
  });

  it("names a priority, and a cleared one", () => {
    expect(describeAction(row("rfc_pages", "priority", { id: "r", priority: "2" })).verb).toBe("Set priority P2 on");
    expect(describeAction(row("rfc_pages", "priority", { id: "r", priority: "clear" })).verb).toBe("Cleared the priority of");
  });

  it("names a fleet control and its subject, and tells a sunset from a refine", () => {
    expect(describeAction(row("fleet", "control", { path: "spawnloop/rfc-refine", slug: "r", mode: "refine" })).verb).toBe("Started a refine of");
    expect(describeAction(row("fleet", "control", { path: "spawnloop/rfc-refine", slug: "r", mode: "sunset" })).verb).toBe("Started a sunset of");
    expect(describeAction(row("fleet", "control", { path: "merge-pr", repo: "trails", pr: 12 })).subject).toEqual({ label: "trails#12", href: null });
    expect(describeAction(row("fleet", "control", { path: "broadcast", text: "hello" })).quote).toBe("hello");
    expect(describeAction(row("fleet", "control", { path: "something-new" })).verb).toBe("Pressed “something-new”");
  });

  it("names the agent a setup was for, and the status page a recheck read", () => {
    expect(describeAction(row("fleet", "control", { path: "agent/setup", name: "conductor" }))).toEqual({
      verb: "Set up the agent", subject: { label: "conductor", href: null }, quote: null,
    });
    expect(describeAction(row("fleet", "control", { path: "github-status" })).verb).toBe("Rechecked githubstatus.com");
    expect(describeAction(row("fleet", "control", { path: "claude-status" })).verb).toBe("Rechecked status.claude.com");
    expect(describeAction(row("fleet", "control", { path: "codex-status" })).verb).toBe("Rechecked status.openai.com");
  });

  it("falls back to controller#action for an action with no sentence", () => {
    expect(describeAction(row("widgets", "frob", { text: "x" }))).toEqual({ verb: "widgets#frob", subject: null, quote: "x" });
  });
});

describe("actionSucceeded", () => {
  it("is a 2xx or a 3xx, and not an error or no answer", () => {
    expect([200, 303, 409, 502, null].map(actionSucceeded)).toEqual([true, true, false, false, false]);
  });
});

describe("actionDay and actionAgo", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  it("heads a day as Today, Yesterday, or its date", () => {
    expect(actionDay("2026-12-10T01:00:00.000Z", now)).toBe("Today");
    expect(actionDay("2026-12-09T23:00:00.000Z", now)).toBe("Yesterday");
    expect(actionDay("2026-12-08T10:00:00.000Z", now)).toBe("Tuesday, 8 December");
    expect(actionDay("2025-12-08T10:00:00.000Z", now)).toBe("Monday, 8 December 2025");
  });
  it("says how long ago", () => {
    expect(["2026-12-10T11:59:30Z", "2026-12-10T11:56:00Z", "2026-12-10T09:00:00Z", "2026-12-08T12:00:00Z"].map((at) => actionAgo(at, now)))
      .toEqual(["just now", "4m ago", "3h ago", "2d ago"]);
  });
});
