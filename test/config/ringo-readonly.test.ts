import { describe, expect, it } from "vitest";
import { getFs } from "@blazetrails/ruby-compat";
import { FLEET_READS } from "../../config/fleet.ts";

const CONF = "config/ringo-readonly/default.conf";

/** The paths the proxy's one allowing `location` lets through, as written. */
async function allowed(): Promise<string[]> {
  const conf = String(await getFs().readFile(CONF, "utf8"));
  const match = /location ~ \^\/\(([^)]+)\)\$/.exec(conf);
  expect(match, "the allowing location").not.toBeNull();
  return match![1]!.split("|");
}

describe("ringo-readonly", () => {
  it("lets through every read the fleet pages relay", async () => {
    const paths = await allowed();
    for (const path of Object.values(FLEET_READS)) expect(paths).toContain(path);
  });

  it("lets through the stream, the screen and the archive, deploy and reviewer reads", async () => {
    const paths = await allowed();
    for (const path of ["events", "pane/[0-9]+/screen", "api/sessions", "api/sessions/status", "api/sessions/timeline", "sessions/file", "api/deploys", "deploys/output", "reviewer/list"]) {
      expect(paths).toContain(path);
    }
  });

  it("lets nothing through but GET, and refuses every other path", async () => {
    const conf = String(await getFs().readFile(CONF, "utf8"));
    expect(conf).toContain("limit_except GET { deny all; }");
    expect(conf).toMatch(/location \/ \{\s*return 403/);
  });
});
