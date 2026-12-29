import { describe, expect, it, vi } from "vitest";
import { Base } from "@blazetrails/activerecord";
import { ApiCompareStat } from "../../app/models/api-compare-stat.ts";

describe("Stats across a development reload", () => {
  it("the reloaded models keep the stats connection", async () => {
    const pool = ApiCompareStat.connectionPool();

    vi.resetModules();
    const { ApiCompareStat: reloaded } = await import("../../app/models/api-compare-stat.ts");

    expect(reloaded).not.toBe(ApiCompareStat);
    expect(reloaded.connectionSpecificationName).toBe("Stats");
    expect(reloaded.connectionPool()).toBe(pool);
    expect(reloaded.connectionPool()).not.toBe(Base.connectionPool());
  });
});
