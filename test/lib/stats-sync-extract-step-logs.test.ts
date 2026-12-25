import { describe, expect, it } from "vitest";
import { extractStepLogs } from "../../lib/stats-sync/extract-step-logs.ts";

const T = "2026-12-24T22:47:43.7578098Z ";
const log = (...lines: string[]) => lines.map((line) => T + line).join("\n");

describe("extractStepLogs", () => {
  it("keys each compare step's log by its name and strips the timestamps", () => {
    const steps = extractStepLogs(
      log(
        "##[group]Run pnpm build",
        "built",
        "##[group]Run pnpm exec tsx packages/parity/lib/api-compare/compare.ts",
        "  arel  —  1/2 methods (50%)  |  files: 1/1",
        "##[group]Run pnpm exec tsx packages/parity/lib/api-compare/compare.ts --privates",
        "privates",
      ),
    );
    expect([...steps.keys()]).toEqual(["api_compare", "api_compare_privates"]);
    expect(steps.get("api_compare")).toBe(
      "##[group]Run pnpm exec tsx packages/parity/lib/api-compare/compare.ts\n" +
        "  arel  —  1/2 methods (50%)  |  files: 1/1",
    );
  });

  it("ends a step at the next group of any kind", () => {
    const steps = extractStepLogs(
      log("##[group]Run x/api-compare/compare.ts --calls", "calls", "##[group]Post", "noise"),
    );
    expect(steps.get("api_calls")).toBe("##[group]Run x/api-compare/compare.ts --calls\ncalls");
  });

  it("ends the last step at the post-job cleanup, or at the end of the log", () => {
    const step = ["##[group]Run x/test-compare/compare.ts", "tests"];
    expect(extractStepLogs(log(...step, "Post job cleanup.", "noise")).get("test_compare")).not.toContain("noise");
    expect(extractStepLogs(log(...step)).get("test_compare")).toBe(step.join("\n"));
  });

  it("is empty for a log with no compare step", () => {
    expect(extractStepLogs(log("##[group]Run pnpm lint", "ok")).size).toBe(0);
  });
});
