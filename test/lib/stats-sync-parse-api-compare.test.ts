import { describe, expect, it } from "vitest";
import { parseApiCompareFromLogs } from "../../lib/stats-sync/parse-api-compare.ts";

describe("parseApiCompareFromLogs", () => {
  it("reads a package whose key has a hyphen", () => {
    const log = [
      "  arel  —  335/442 methods (75.8%)  |  files: 50/80",
      "  et-orbi  —  110/110 methods (100%)  |  files: 5/5  |  inheritance: 1/1 (100%)",
      "  solid-queue  —  667/703 methods (94.9%)  |  files: 55/56",
    ].join("\n");
    const stats = parseApiCompareFromLogs(log);
    expect([...stats.keys()]).toEqual(["arel", "et-orbi", "solid-queue"]);
    expect(stats.get("solid-queue")).toMatchObject({ matched: 667, total: 703, percent: 94.9, missing: 36 });
  });

  it("reads the misplaced cell of a row that has one", () => {
    const log = [
      "  nokogiri  —  340/447 methods (76.1%)  |  files: 28/41  |  1 misplaced  |  inheritance: 13/25 (52%)  |  arity: 234/234 (100%)",
      "  activerecord-test-support  —  43/58 methods (74.1%)  |  files: 10/10  |  inheritance: 2/2 (100%)",
      "  turbo-rails  —  223/223 methods (100%)  |  files: 27/27  |  6 misplaced",
    ].join("\n");
    const stats = parseApiCompareFromLogs(log);
    expect(Object.fromEntries(stats)).toEqual({
      nokogiri: { matched: 340, total: 447, percent: 76.1, misplaced: 1, missing: 107 },
      "activerecord-test-support": { matched: 43, total: 58, percent: 74.1, misplaced: 0, missing: 15 },
      "turbo-rails": { matched: 223, total: 223, percent: 100, misplaced: 6, missing: 0 },
    });
  });

  it("reads a hyphenated package in the classes/modules format", () => {
    const log = [
      "  arel  —  40/50 classes/modules (80%)  |  3 misplaced  |  7 missing",
      "  rack-session  —  3/4 classes/modules (75%)  |  0 misplaced  |  1 missing",
    ].join("\n");
    const stats = parseApiCompareFromLogs(log);
    expect([...stats.keys()]).toEqual(["arel", "rack-session"]);
    expect(stats.get("rack-session")).toMatchObject({ matched: 3, total: 4, percent: 75, missing: 1 });
  });

  it("reads a hyphenated package in the earliest format and skips class-level lines", () => {
    const log = [
      "  arel: 100% (152/152)",
      "  rack-session: 50% (2/4)",
      "  SelectManager: 100% (10/10)",
    ].join("\n");
    const stats = parseApiCompareFromLogs(log);
    expect([...stats.keys()]).toEqual(["arel", "rack-session"]);
    expect(stats.get("rack-session")).toMatchObject({ matched: 2, total: 4, percent: 50, missing: 2 });
  });
});
