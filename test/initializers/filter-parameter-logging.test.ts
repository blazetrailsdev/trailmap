import { describe, expect, it } from "vitest";
import { ParameterFilter } from "@blazetrails/activesupport";
import { Trails } from "@blazetrails/trailties";
import "../../config/initializers/filter-parameter-logging.ts";

describe("filter-parameter-logging", () => {
  it("keeps a push subscription out of the request log", () => {
    const filter = new ParameterFilter(Trails.application!.config.filterParameters);
    expect(filter.filter({ endpoint: "https://fcm.googleapis.com/x", p256dh: "B", auth: "k", author: "dean" })).toEqual({
      endpoint: "[FILTERED]",
      p256dh: "[FILTERED]",
      auth: "[FILTERED]",
      author: "dean",
    });
  });
});
