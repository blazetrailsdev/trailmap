import { describe, expect, it } from "vitest";
import { get } from "./request.ts";

// Each JSON GET goes through the whole stack, so the drift check
// (config/environments/test.ts) compares its body with tmp/openapi.json, and
// test/test-helper.ts fails the file on any drift it logs.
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
});
