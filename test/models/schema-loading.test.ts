import { describe, expect, it } from "vitest";
import { Story } from "../../app/models/story.ts";

describe("loadModelSchemas", () => {
  it("lets an association be the first thing that touches a model", async ({ testCase }) => {
    const rfc = await testCase.rfcs("trailmap");

    // Story has not been queried directly in this worker. Without the warm-up
    // this throws "Undeclared attribute type for enum 'status' in Story".
    expect((await rfc.stories.toArray()).map((s) => s.id).sort()).toEqual(["shipped", "stuck", "working"]);

    await Story.create({ id: "s", rfc_id: "0136-trailmap", status: "ready" });
    const reloaded = await testCase.rfcs("trailmap", true);
    expect((await reloaded.stories.toArray()).map((s) => s.id).sort()).toEqual(["s", "shipped", "stuck", "working"]);
  });
});
