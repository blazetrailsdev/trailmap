import { beforeAll, describe, expect, it } from "vitest";
import { setEnv } from "@blazetrails/ruby-compat";
import { createScratchStatsDatabase } from "../models/stats-schema.ts";
import { Stats } from "../../app/models/stats.ts";
import { get } from "./request.ts";

beforeAll(async () => {
  await createScratchStatsDatabase();
  setEnv("STATS_DB", ":memory:");
  const adapter = await Stats.connectionPool().leaseConnection();
  await adapter.execute(
    `INSERT INTO package_meta (merge_commit_sha, pr_number, package, rails_counterpart)
     VALUES ('sha1', 1, 'arel', 'arel')`,
  );
});

describe("GET /packages and each package's pages", () => {
  it("answers the index, linking each card to the package's page", async () => {
    const { status, body } = await get("/packages");
    expect(status).toBe(200);
    expect(body).toContain('href="/packages/arel"');
  });

  it("links the nav to the index, marked as the current page there and as the section on its pages", async () => {
    expect((await get("/packages")).body).toContain('<a href="/packages" class="active" aria-current="page">Packages</a>');
    expect((await get("/packages/arel")).body).toContain('<a href="/packages" class="active">Packages</a>');
  });

  it("opts the nav's ringo-backed links out of Turbo's hover prefetch, and only those", async () => {
    const nav = (await get("/packages")).body.match(/<nav class="nav-links">([\s\S]*?)<\/nav>/)![1];
    const optedOut = [...nav.matchAll(/<a [^>]*data-turbo-prefetch="false"[^>]*>([^<]+)<\/a>/g)].map((m) => m[1]);
    expect(optedOut).toEqual(["Audits", "Releases", "Deploys", "Sessions"]);
  });

  it("names the current section beside the brand, for a phone", async () => {
    expect((await get("/packages")).body).toContain('<a class="nav-current" href="/packages" aria-current="page">Packages</a>');
    expect((await get("/packages/arel")).body).toContain('<a class="nav-current" href="/packages">Packages</a>');
  });

  it("opts the phone's current-section link out of hover prefetch on a ringo-backed section", async () => {
    expect((await get("/audits")).body).toContain('<a class="nav-current" href="/audits" aria-current="page" data-turbo-prefetch="false">Audits</a>');
  });

  it("answers a package's page with links to its tabs", async () => {
    const { status, body } = await get("/packages/arel");
    expect(status).toBe(200);
    expect(body).toContain('href="/packages/arel/files"');
    expect(body).toContain('href="/packages/arel/deviations"');
  });

  for (const path of ["/packages/arel/files", "/packages/arel/deviations", "/packages/arel/work"]) {
    it(`answers ${path}`, async () => {
      expect((await get(path)).status).toBe(200);
    });
  }

  for (const path of ["/packages/nope", "/packages/nope/files", "/packages/nope/deviations", "/packages/nope/work"]) {
    it(`answers ${path} for an unknown package with a 404`, async () => {
      expect((await get(path)).status).toBe(404);
    });
  }
});
