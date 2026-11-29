import { describe, expect, it } from "vitest";
import { isStoryStatus, STORY_STATUSES } from "../../app/models/story.ts";

describe("isStoryStatus", () => {
  it("accepts every stored status", () => {
    for (const status of STORY_STATUSES) expect(isStoryStatus(status)).toBe(true);
  });

  it("refuses a label the enum lacks, including the camelCase spelling", () => {
    for (const status of ["inProgress", "open", "", "DONE"]) expect(isStoryStatus(status)).toBe(false);
  });
});
