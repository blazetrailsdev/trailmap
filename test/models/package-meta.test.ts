import { describe, expect, it } from "vitest";
import { PackageMeta } from "../../app/models/package-meta.ts";
import { createScratchStatsDatabase } from "./stats-schema.ts";

describe("PackageMeta#parityConfig", () => {
  it("parses the parity config the package summary carried", async () => {
    await createScratchStatsDatabase();
    const meta = new PackageMeta({ package: "arel", parity_config: '{"units":[{"name":"arel","tsRoot":"packages/arel/src"}]}' });
    expect(meta.parityConfig()?.units).toEqual([{ name: "arel", tsRoot: "packages/arel/src" }]);
  });

  it("has no parity config on a commit synced before trails emitted it", async () => {
    await createScratchStatsDatabase();
    expect(new PackageMeta({ package: "arel" }).parityConfig()).toBeNull();
  });
});
