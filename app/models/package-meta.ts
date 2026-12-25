import { compareKeys } from "./concerns/compare-keys.ts";
import { gateNote } from "./concerns/gate-coverage.ts";
import { Stats } from "./stats.ts";

/**
 * `package_meta`, written by the stats sync from each merged commit's
 * `parity-outputs-<sha>` artifact (RFC 0222).
 *
 * @trails-typegen no-schema
 */
export class PackageMeta extends Stats {
  static {
    this.tableName = "package_meta";
  }

  // The stats-sync cron owns this schema, so trails-tsc has none to read.
  // Story: trails-tsc-type-models-on-unowned-schema.
  declare merge_commit_sha: string;
  declare pr_number: number;
  declare package: string;
  /** The Rails gem this package ports; null for a trails-only package. */
  declare rails_counterpart: string | null;
  declare description: string | null;
  /** `packages/<pkg>/CLAUDE.md` when the package has one. */
  declare claude_md: string | null;
  /** The compare keys its rows are written under, comma-joined; NULL keys it by `package`. */
  declare compare_keys: string | null;
  /** The summary's per-gate `coverage` as JSON; NULL before trails emitted it, absent before the sync's migration. */
  declare coverage: string | null | undefined;

  /** The api:compare and test:compare keys this package's rows are written under. */
  declare compareKeys: typeof compareKeys;

  /** What a page shows for a gate with no figure, or null when `coverage` has no reason. */
  declare gateNote: typeof gateNote;

  static {
    this.prototype.compareKeys = compareKeys;
    this.prototype.gateNote = gateNote;
  }
}
