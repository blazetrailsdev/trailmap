import { isSkip, utcTime, type ReleaseRun, type StepState } from "../models/release.ts";
import { isPaneId } from "../../config/fleet.ts";
import { DeploysHelper } from "./deploys-helper.ts";

export const ReleasesHelper = {
  /** One release's page. */
  releasePagePath(version: string): string {
    return `/releases/${encodeURIComponent(version)}`;
  },

  /** One run's page: its version's page, naming the run, since a version can have several (a retry, a tag run). */
  releaseRunPath(run: Pick<ReleaseRun, "id" | "version">): string {
    return `/releases/${encodeURIComponent(run.version)}?run=${encodeURIComponent(run.id)}`;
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

  releaseTime: utcTime,

  releaseSkipped: isSkip,

  /** How long since `since`, as the page's own clock (release-live.js `tickClocks`) goes on to count it. */
  releaseSince(since: number, now: number): string {
    return DeploysHelper.deployDuration(Math.max(0, Math.floor((now - since) / 1000)));
  },

  /** How long an npm link has left, as `tickClocks` goes on to count it. */
  releaseLeft(until: number, now: number): string {
    const left = Math.floor((until - now) / 1000);
    return left > 0 ? `expires in ${DeploysHelper.deployDuration(left)}` : "expired";
  },

  /** The live pane page for tmux pane `%n`. */
  paneLink(pane: string): string {
    return pane.startsWith("%") && isPaneId(pane.slice(1)) ? `/panes/${pane.slice(1)}` : "#";
  },

  /** trailmap's relay of ringo's screen for tmux pane `%n`. */
  paneScreenPath(pane: string): string {
    return `/fleet/pane/${pane.replace(/^%/, "")}/screen`;
  },

  /** A trails PR's URL. */
  trailsPrUrl(pr: number): string {
    return `https://github.com/blazetrailsdev/trails/pull/${pr}`;
  },

  /** A trailmap PR's URL. */
  trailmapPrUrl(pr: number): string {
    return `https://github.com/blazetrailsdev/trailmap/pull/${pr}`;
  },

  /** The release's `v<version>` tag on GitHub. */
  trailsTagUrl(version: string): string {
    return `https://github.com/blazetrailsdev/trails/tree/v${encodeURIComponent(version)}`;
  },

  /** release.yml's runs on the release's tag, which is what release-tag.yml dispatches it on. */
  releaseWorkflowUrl(version: string): string {
    return `https://github.com/blazetrailsdev/trails/actions/workflows/release.yml?query=${encodeURIComponent(`branch:v${version}`)}`;
  },

  /** A trails commit's URL. */
  trailsCommitUrl(sha: string): string {
    return `https://github.com/blazetrailsdev/trails/commit/${encodeURIComponent(sha)}`;
  },
};
