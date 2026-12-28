import { afterEach, describe, expect, it } from "vitest";
import { setX } from "../support/config-x.ts";
import { setEnv } from "@blazetrails/ruby-compat";
import { agentSetupQuery, FLEET_CONTROLS, FLEET_PANE_PATH, FLEET_REVIEWERS_PATH, SCREEN_HASH_MAX, fleetRepos, isPaneId, isScreenHash, PANE_KEYS_MAX, PANE_MESSAGE_MAX_BYTES, paneKeysProblem, paneMessageProblem } from "../../config/fleet.ts";

/**
 * The dashboard's two configured pieces, unit-tested rather than only through
 * the page. `FLEET_REPO_PATHS` is a hand-written pair list, which is exactly
 * the sort of input a page assertion only ever exercises the happy path of.
 */
afterEach(() => {
  setX("fleet", "repoPaths", undefined);
  setEnv("RINGO_BASE", undefined);
});

describe("fleetRepos", () => {
  it("parses `owner/repo=path` pairs", () => {
    setX("fleet", "repoPaths", "blazetrailsdev/trails=/srv/trails");

    expect(fleetRepos()).toEqual([{ name: "blazetrailsdev/trails", path: "/srv/trails" }]);
  });

  it("sorts by name, so the list does not reorder between requests", () => {
    setX("fleet", "repoPaths",
      "blazetrailsdev/trails=/srv/trails,blazetrailsdev/tasks=/srv/tasks,blazetrailsdev/trailmap=/srv/trailmap",
    );

    expect(fleetRepos().map((repo) => repo.name)).toEqual([
      "blazetrailsdev/tasks",
      "blazetrailsdev/trailmap",
      "blazetrailsdev/trails",
    ]);
  });

  it("tolerates the spacing a hand-written list actually has", () => {
    setX("fleet", "repoPaths", " blazetrailsdev/tasks = /srv/tasks , blazetrailsdev/trails=/srv/trails ");

    expect(fleetRepos()).toEqual([
      { name: "blazetrailsdev/tasks", path: "/srv/tasks" },
      { name: "blazetrailsdev/trails", path: "/srv/trails" },
    ]);
  });

  it("splits on the FIRST `=`, so a path containing one survives", () => {
    setX("fleet", "repoPaths", "acme/app=/srv/a=b");

    expect(fleetRepos()).toEqual([{ name: "acme/app", path: "/srv/a=b" }]);
  });

  it("drops an entry with no `=`, or with either side empty", () => {
    setX("fleet", "repoPaths", "blazetrailsdev/trails,=/srv/nameless,acme/app=,acme/ok=/srv/ok");

    expect(fleetRepos()).toEqual([{ name: "acme/ok", path: "/srv/ok" }]);
  });

  it("is empty when the variable is unset or blank", () => {
    expect(fleetRepos()).toEqual([]);

    setX("fleet", "repoPaths", "   ");
    expect(fleetRepos()).toEqual([]);
  });
});

// `ringoBase` is NOT here. There is one ringo and one resolver for it,
// `Setting.ringoBase()` (app/models/setting.ts); its cases live with it in
// test/models/hub-models.test.ts, including the ones that used to be this
// file's — an unset variable, a blank one, and the trailing slash.

describe("FLEET_CONTROLS", () => {
  it("lists exactly the endpoints the page has a button for", () => {
    expect([...FLEET_CONTROLS].sort()).toEqual([
      "agent/setup",
      "api/pr-trust",
      "ask/answer",
      "broadcast",
      "cancel-cleanup",
      "ci-fixer/spawn",
      "claude-status",
      "codex-status",
      "drain",
      "drain-one",
      "external-review/forward",
      "external-review/start",
      "github-status",
      "merge-pr",
      "pause",
      "poke-stalled",
      "refresh-usage",
      "release/resume",
      "release/start",
      "release/tag",
      "reviewer/assign",
      "reviewer/config",
      "reviewer/drain-claude",
      "reviewer/drain-codex",
      "spawnloop/config",
      "spawnloop/dashboard-spawn",
      "spawnloop/dismiss",
      "spawnloop/dismiss-failed",
      "spawnloop/rfc-batch-spawn",
      "spawnloop/rfc-refine",
      "spawnloop/skip",
      "spawnloop/spawn-now",
      "spawnloop/story-spawn",
      "worker/spawn",
    ]);
  });
});

describe("isPaneId", () => {
  it("accepts a tmux pane id's digits, and nothing else", () => {
    for (const id of ["0", "42", "1234567890"]) expect(isPaneId(id), id).toBe(true);
    for (const id of ["", "%42", "4x", " 42", "42\n", "-1", "4.2", "../42", "12345678901", "٤٢"]) {
      expect(isPaneId(id), JSON.stringify(id)).toBe(false);
    }
  });

  it("names the relay's prefix on trailmap's own origin", () => {
    expect(FLEET_PANE_PATH).toBe("/fleet/pane");
  });
});

describe("FLEET_REVIEWERS_PATH", () => {
  // The page reads this off `#fleetConfig` and the route draws it; the three
  // have to be the same string, and this is the one they are all taken from.
  it("is where the page polls for each PR's reviewer, on trailmap's own origin", () => {
    expect(FLEET_REVIEWERS_PATH).toBe("/fleet/reviewers");
  });
});

describe("isScreenHash", () => {
  it("accepts any hash up to the cap, and the absence of one", () => {
    expect(isScreenHash("")).toBe(true);
    expect(isScreenHash("abc+/=1")).toBe(true);
    expect(isScreenHash("a".repeat(SCREEN_HASH_MAX))).toBe(true);
    expect(isScreenHash("a".repeat(SCREEN_HASH_MAX + 1))).toBe(false);
  });
});

describe("paneMessageProblem", () => {
  it("accepts one line up to ringo's cap, counted in UTF-8 bytes", () => {
    expect(paneMessageProblem("yes, go ahead")).toBeNull();
    expect(paneMessageProblem("a".repeat(PANE_MESSAGE_MAX_BYTES))).toBeNull();
    expect(paneMessageProblem("é".repeat(PANE_MESSAGE_MAX_BYTES / 2))).toBeNull();
  });

  it("refuses an empty message and one over the cap", () => {
    expect(paneMessageProblem("")).toBe("message is empty");
    expect(paneMessageProblem("é".repeat(PANE_MESSAGE_MAX_BYTES / 2 + 1))).toBe("message is longer than 4096 bytes");
  });
});

describe("paneKeysProblem", () => {
  it("passes ringo's allowlisted key names", () => {
    expect(paneKeysProblem(["Enter", "Up", "Down", "Left", "Right", "Escape", "Tab"])).toBeNull();
  });

  it("refuses no keys, too many, and any other name", () => {
    expect(paneKeysProblem([])).toBe("no keys given");
    expect(paneKeysProblem("Enter")).toBe("no keys given");
    expect(paneKeysProblem(Array(PANE_KEYS_MAX + 1).fill("Up"))).toBe("at most 16 keys at a time");
    expect(paneKeysProblem(["Up", "C-c"])).toBe("key C-c is not one of Enter, Up, Down, Left, Right, Escape, Tab");
  });
});

describe("agentSetupQuery", () => {
  it("forwards a bare agent name and nothing else", () => {
    expect(agentSetupQuery("conductor")).toBe("?name=conductor");
    expect(agentSetupQuery("usage_scraper-2")).toBe("?name=usage_scraper-2");
    for (const bad of ["", "../x", "a b", "a&b=c", "x".repeat(65)]) expect(agentSetupQuery(bad)).toBe("");
  });
});
