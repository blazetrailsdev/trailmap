import type { ReleaseRun, StepState } from "../models/release.ts";

export const ReleasesHelper = {
  /** One release's page. */
  releasePagePath(version: string): string {
    return `/releases/${encodeURIComponent(version)}`;
  },

  /** A run's log replayed through the terminal emulator; the controller finds the file from the run. */
  releaseScreenPath(run: Pick<ReleaseRun, "id">): string {
    return `/releases/screen?id=${encodeURIComponent(run.id)}`;
  },

  /** The same log verbatim. */
  releaseLogPath(run: Pick<ReleaseRun, "id">): string {
    return `/releases/log?id=${encodeURIComponent(run.id)}`;
  },

  /** The class a timeline step's dot takes: done, live, broken or waiting. */
  releaseStepClass(state: StepState): string {
    return { ok: "rs-ok", running: "rs-run", failed: "rs-fail", skipped: "rs-skip", pending: "rs-wait" }[state];
  },

  /** A trails PR's URL. */
  trailsPrUrl(pr: number): string {
    return `https://github.com/blazetrailsdev/trails/pull/${pr}`;
  },

  /** A trails commit's URL. */
  trailsCommitUrl(sha: string): string {
    return `https://github.com/blazetrailsdev/trails/commit/${encodeURIComponent(sha)}`;
  },
};
