import { describe, expect, it } from "vitest";
import { setX } from "../support/config-x.ts";
import { ActionController } from "@blazetrails/actionpack";
import { setEnv } from "@blazetrails/ruby-compat";
import { DashboardController } from "../../app/controllers/dashboard-controller.ts";
import { Rfc } from "../../app/models/rfc.ts";
import { Story } from "../../app/models/story.ts";
import { controllerTestCase } from "../support/controller-test-case.ts";

/**
 * `/dashboard`, the fleet dashboard ported from ringo's `/`.
 *
 * The fleet's rows arrive over ringo's SSE stream, so most of what there is to assert is the shell: that it is a template
 * rendered through the layout, that its two configured pieces (the repo list
 * and the SSE endpoint) come from the environment, and that it declares the
 * sections the live envelope fills in.
 */
async function index(params: Record<string, string> = {}): Promise<string> {
  const tc = await controllerTestCase(DashboardController);
  await tc.get("index", { params });
  return tc.response.body;
}

describe("DashboardController", () => {
  it("renders through the application layout", async () => {
    const body = await index();

    expect(body).toContain("<!DOCTYPE html>");
    // Logical name only; scripts/smoke-boot.sh guards the digested link.
    expect(body).toMatch(/<link rel="stylesheet" href="\/vite-test\/assets\/application-[\w-]+\.css"/);
    expect(body).toContain('<nav class="nav">');
  });

  it("declares every section the SSE envelope fills in", async () => {
    const body = await index();

    expect(body).toContain('id="repoSections"');
    expect(body).not.toContain('id="ciFixerPanel"');
    expect(body).not.toContain('id="askPanel"');
    for (const id of ["queueSection", "fleetSearchBtn", "spawnBtn", "palette", "paletteInput", "bcastAll", "spawn", "usageBar", "codexUsageBar", "pokeBtn", "drainCodexStatus", "drainClaudeField"]) {
      expect(body).toContain(`id="${id}"`);
    }
    expect(body).toContain('id="mainCIPills"');
    expect(body).toContain('id="pullFailPill"');
    expect(body).toContain('id="agentPills"');
    expect(body).toContain('id="tmuxPill"');
    expect(body).toContain('id="eventsPill"');
  });

  it("gives the palette a close button beside its esc hint", async () => {
    const body = await index();

    expect(body).toMatch(/<button type="button" class="palette-x" data-ui="palette-close" aria-label="Close"/);
  });

  it("reuses the shell's status vocabulary rather than re-declaring it", async () => {
    const body = await index();

    expect(body).not.toContain(":root");
    expect(body).not.toContain("--green-bg");
  });

  it("points the page at trailmap for both its stream and its controls", async () => {
    const body = await index();

    expect(body).toContain('data-socket-path="/fleet/socket"');
    expect(body).toContain('data-control-path="/fleet/control"');
    expect(body).toContain('data-reviewers-path="/fleet/reviewers"');
    expect(body).toContain('data-read-path="/fleet/read"');
    expect(body).toContain('id="slControls"');
    expect(body).not.toContain("ringo.example.com");
  });

  // The token itself is the layout's `csrf_meta_tags`, which render only with
  // forgery protection on, and a controller test runs with it off. So the tag
  // and the token are asserted by `scripts/smoke-boot.sh`, on a production
  // boot; here, only that the page no longer carries its own copy.
  it("does not hand the page a CSRF token of its own", async () => {
    expect(await index()).not.toContain("data-csrf-token");
  });

  it("says so on the page when no ringo is configured, and not otherwise", async () => {
    expect(await index()).toContain("No fleet data");

    setEnv("RINGO_BASE", "http://btwhooks.web:8080");
    try {
      const body = await index();

      expect(body).not.toContain("No fleet data");
      expect(body).not.toContain("btwhooks.web");
    } finally {
      setEnv("RINGO_BASE", undefined);
    }
  });

  it("renders the repo options from configuration, trails, trailmap and tasks first, then by name", async () => {
    setX("fleet", "repoPaths", "acme/zed=/srv/zed, acme/abc=/srv/abc, blazetrailsdev/tasks=/srv/tasks, blazetrailsdev/trails=/srv/trails, blazetrailsdev/trailmap=/srv/trailmap");
    try {
      const body = await index();

      expect(body).toContain('<option value="/srv/tasks">blazetrailsdev/tasks</option>');
      expect(body).toContain('<option value="/srv/trails">blazetrailsdev/trails</option>');
      const order = ["/srv/trails", "/srv/trailmap", "/srv/tasks", "/srv/abc", "/srv/zed"].map((path) => body.indexOf(`value="${path}"`));
      expect(order).toEqual([...order].sort((a, b) => a - b));
    } finally {
      setX("fleet", "repoPaths", undefined);
    }
  });

  it("says so rather than offering an empty select when no repos are configured", async () => {
    const body = await index();

    expect(body).toContain("no repos configured (FLEET_REPO_PATHS)");
    expect(body).not.toContain("<option value=\"/srv");
  });

  it("loads the client half as an external script, not an inline one", async () => {
    const body = await index();

    // Logical name only; scripts/smoke-boot.sh guards the digested link.
    expect(body).toMatch(/<script src="\/vite-test\/assets\/dashboard-[\w-]+\.js" type="module"><\/script>/);
  });
});

describe("the RFCs waiting for promotion", () => {
  /** Each entry: its RFC id, and its text with the markup collapsed. */
  function entries(body: string): [string, string][] {
    const section = body.split('id="waitingRfcs"')[1]?.split('id="queueSection"')[0] ?? "";
    return [...section.matchAll(/href="\/rfc\/([^"]+)">([\s\S]*?)<\/div>/g)].map((m) => [
      m[1]!,
      m[2]!.replace(/<[^>]+>/g, " ").replace(/&middot;/g, "·").replace(/\s+/g, " ").trim(),
    ]);
  }
  const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();

  it("lists both gates, oldest first, and says which one is closed", async () => {
    await (await Rfc.find("0002-draft")).update({ created_on: daysAgo(10) });
    await Rfc.create({ id: "0300-both", status: "draft", title: "Both", created_on: daysAgo(30) });
    await Story.create({ id: "both-one", rfc_id: "0300-both", status: "draft" });
    await Story.create({ id: "both-ready", rfc_id: "0300-both", status: "ready" });
    await Rfc.create({ id: "0301-started", status: "active", title: "Started", created_on: daysAgo(20) });
    await Story.create({ id: "started-ready", rfc_id: "0301-started", status: "ready" });
    await Story.create({ id: "started-one", rfc_id: "0301-started", status: "draft" });
    await Story.create({ id: "started-two", rfc_id: "0301-started", status: "draft" });

    // The active `trailmap` fixture has no draft story, so it is not waiting.
    expect(entries(await index())).toEqual([
      ["0300-both", "Both RFC is draft stories are draft 0300-both · 1 draft story · 1 ready, held by the RFC · open 30d"],
      ["0301-started", "Started stories are draft 0301-started · 2 draft stories · open 20d"],
      ["0002-draft", "Draft RFC is draft 0002-draft · 0 draft stories · open 10d"],
    ]);
  });

  it("leaves out every other status, and is absent when nothing waits", async () => {
    await (await Rfc.find("0002-draft")).update({ status: "postponed" });
    for (const status of ["backlog", "postponed", "closed", "superseded"]) {
      await Rfc.create({ id: `0400-${status}`, status, title: status });
      await Story.create({ id: `${status}-draft`, rfc_id: `0400-${status}`, status: "draft" });
    }

    const body = await index();

    expect(body).not.toContain("waitingRfcs");
    expect(body).not.toContain("Waiting for promotion");
  });

  it("caps the list at five and links to the rest, undated last", async () => {
    for (let i = 1; i <= 6; i++) {
      await Rfc.create({ id: `050${i}-idea`, status: "draft", title: `Idea ${i}`, created_on: daysAgo(i) });
    }

    const capped = await index();
    expect(entries(capped).map(([id]) => id)).toEqual(["0506-idea", "0505-idea", "0504-idea", "0503-idea", "0502-idea"]);
    expect(capped).toContain('<a href="/dashboard?waiting=all#waitingRfcs">Show all 7</a>');

    const all = await index({ waiting: "all" });
    expect(entries(all).map(([id]) => id).slice(5)).toEqual(["0501-idea", "0002-draft"]);
    expect(all).not.toContain("Show all");
  });
});
