/** Where one repository's CI leaves what the sync reads, and since when. */
export interface RepositoryLayout {
  /** Where a `parity-outputs-<sha>` artifact may hold `package-summary.json`, tried in order. */
  summaryPaths: string[];
  /** The first PR whose artifact holds a summary: one without it from here on is reported. */
  firstSummaryPr: number;
  /** Where the artifact holds `parity-stats.v1.json`. */
  statsPath: string;
  /**
   * When the first push run to upload that file was created, a time because PRs
   * do not merge in number order. `null`: none has, so every commit's compare
   * stats come from its job log.
   */
  statsSince: string | null;
}

/**
 * The layout of a repository that runs the published `@blazetrails/parity`,
 * which writes under `parity/output/`. Its CI does not run `parity stats` yet:
 * give the repository an entry of its own, with a `statsSince`, once it does.
 */
const PUBLISHED: RepositoryLayout = {
  // `upload-artifact` strips the path it is given, so one that uploads `parity/output` itself has the second.
  summaryPaths: ["parity/output/comparison/package-summary.json", "comparison/package-summary.json"],
  firstSummaryPr: 1,
  statsPath: "parity/output/comparison/parity-stats.v1.json",
  statsSince: null,
};

const LAYOUTS: Record<string, RepositoryLayout> = {
  "blazetrailsdev/trails": {
    // trails#11028 moved the summary, which trails#9743 added, from the second to the first.
    summaryPaths: [
      "packages/parity/lib/output/package-summary.json",
      "scripts/parity/output/package-summary.json",
    ],
    firstSummaryPr: 9743,
    statsPath: "packages/parity/lib/output/parity-stats.v1.json",
    // The push run of trails#11883.
    statsSince: "2026-12-26T13:39:36Z",
  },
};

export function layoutOf(repository: string): RepositoryLayout {
  return LAYOUTS[repository] ?? PUBLISHED;
}
