// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { sentLogEntry, sessionDetail, sessionKey } from "../../app/assets/javascripts/fleet-sessions.js";
import { reviewerKey } from "../../app/assets/javascripts/fleet-format.js";

const PR = { owner: "o", repo: "r", pr: 8, branch: "b", pane: "%4", paneStatus: "idle" };
const key = sessionKey(PR);
const reviewers = { [reviewerKey("o", "r", 8)]: { agent: "codex", pane_id: "%98", pane_status: "idle" } };
const ctx = { now: Date.now(), fixers: [], reviewers, queue: [], stories: {}, asks: [], panes: new Map(), open: new Set([key]), log: new Map(), steps: new Map(), tabs: new Map([[key, "reviewer"]]), since: "" };

function row() {
  document.body.innerHTML = '<article class="session" id="' + key + '">' + sessionDetail(PR, ctx, null) + "</article>";
  return document.body;
}

describe("sentLogEntry", () => {
  it("logs a line sent from the reviewer's prompt under its session's key, marked as the reviewer's", () => {
    const box = row().querySelector('textarea[data-term-input="%98"]');

    expect(box.id).toBe("compose-" + key + "-rev");
    expect(sentLogEntry(box, "please re-review")).toEqual({ key, text: "to reviewer: please re-review" });
  });

  it("logs a line sent from the worker's prompt under the same key, unmarked", () => {
    const box = row().querySelector('textarea[data-term-input="%4"]');

    expect(sentLogEntry(box, "please rebase")).toEqual({ key, text: "please rebase" });
  });

  it("logs nothing for a prompt outside a session row", () => {
    document.body.innerHTML = '<textarea id="compose-x"></textarea>';
    expect(sentLogEntry(document.querySelector("textarea"), "hi")).toBeNull();
  });
});
