import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setEnv } from "@blazetrails/ruby-compat";
import { createScratchStatsDatabase } from "../models/stats-schema.ts";
import { connectHubTestDatabase, HUB_SETUP_TIMEOUT, hasHubTestDatabase, releaseHubTestDatabase, truncateHub } from "../support/hub-schema.ts";
import { ParityDay } from "../../app/models/parity-day.ts";
import { get } from "./request.ts";

// Each JSON GET goes through the whole stack, so the drift check
// (config/environments/test.ts) compares its body with tmp/openapi.json, and
// test/test-helper.ts fails the file on any drift it logs.
beforeAll(async () => {
  await createScratchStatsDatabase();
  setEnv("STATS_DB", ":memory:");
});

describe("JSON responses match tmp/openapi.json", () => {
  for (const path of [
    "/index",
    "/stories/next-bundle",
    "/rfc-refines",
    "/audit-reports",
    "/events",
  ]) {
    it(`GET ${path}.json`, async () => {
      const { status } = await get(`${path}.json`, "application/json");
      expect(status).toBe(200);
    });
  }

  // The projection lives in the hub, and is read with one row in it: an empty
  // one answers `{ error }`, which matches every one of the schema's identical
  // `oneOf` error branches at once.
  describe.skipIf(!hasHubTestDatabase())("with a parity projection", () => {
    beforeAll(async () => {
      await connectHubTestDatabase();
      await truncateHub();
      await ParityDay.insertAll([
        { metric: "api", package: "arel", day: "2026-05-01", pr_number: 11, matched: 15, total: 20, percent: 75, gaps: { missing: 5 } },
      ]);
    }, HUB_SETUP_TIMEOUT);
    afterAll(async () => {
      await truncateHub();
      await releaseHubTestDatabase();
    });

    it("GET /graphs/parity/data.json", async () => {
      const { status } = await get("/graphs/parity/data.json", "application/json");
      expect(status).toBe(200);
    });
  });
});
