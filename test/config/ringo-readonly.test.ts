import { describe, expect, it } from "vitest";
import { getFs } from "@blazetrails/ruby-compat";
import { FLEET_READS } from "../../config/fleet.ts";

const CONF = "config/ringo-readonly/default.conf";

async function conf(): Promise<string> {
  return String(await getFs().readFile(CONF, "utf8"));
}

/** The paths the proxy's regex `location` lets through, as written. */
async function allowed(): Promise<string[]> {
  const match = /location ~ \^\/\(([^)]+)\)\$/.exec(await conf());
  expect(match, "the allowing location").not.toBeNull();
  return match![1]!.split("|");
}

/**
 * The reads outside FLEET_READS, each with the file that asks ringo for it,
 * so a relay that moves to another path fails here rather than on a preview.
 */
const RELAYED: Record<string, string> = {
  "pane/[0-9]+/screen": "app/controllers/fleet-controller.ts",
  "api/sessions": "app/models/session-archive.ts",
  "api/sessions/status": "app/models/session-archive.ts",
  "api/sessions/timeline": "app/models/session-archive.ts",
  "sessions/file": "app/controllers/sessions-controller.ts",
  "api/deploys": "app/controllers/deploys-controller.ts",
  "deploys/output": "app/controllers/deploys-controller.ts",
  "api/releases": "app/controllers/releases-controller.ts",
  "releases/output": "app/controllers/releases-controller.ts",
  "reviewer/list": "app/controllers/fleet-controller.ts",
};

describe("ringo-readonly", () => {
  it("lets through every read the fleet pages relay", async () => {
    const paths = await allowed();
    for (const path of Object.values(FLEET_READS)) expect(paths).toContain(path);
  });

  it("lets through the screen, archive, deploy and reviewer reads, each where its relay asks for it", async () => {
    const paths = await allowed();
    const fs = getFs();
    for (const [path, source] of Object.entries(RELAYED)) {
      expect(paths).toContain(path);
      const literal = path.startsWith("pane/") ? "/screen" : `/${path}`;
      expect(String(await fs.readFile(source, "utf8")), `${source} asks for ${path}`).toContain(literal);
    }
    expect(paths.sort()).toEqual([...new Set([...Object.values(FLEET_READS), ...Object.keys(RELAYED)])].sort());
  });

  it("holds the event stream open on a location of its own", async () => {
    const text = await conf();
    const start = text.indexOf("location = /events {");
    expect(start).toBeGreaterThan(-1);
    const block = text.slice(start, text.indexOf("\n  }\n", start));
    expect(block).toContain("limit_except GET { deny all; }");
    expect(block).toContain("proxy_read_timeout 1h;");
    expect(text.split("proxy_read_timeout").length - 1).toBe(1);
    expect(String(await getFs().readFile("app/controllers/fleet-controller.ts", "utf8"))).toContain("/events`");
  });

  it("lets nothing through but GET, and refuses every other path", async () => {
    const text = await conf();
    expect(text.match(/limit_except GET \{ deny all; \}/g)).toHaveLength(2);
    expect(text).toMatch(/location \/ \{\s*return 403/);
  });
});
