import { compareKeys } from "./concerns/compare-keys.ts";
import { Stats } from "./stats.ts";

/** One unit of the package's `parity.config.ts`, as the package summary carries it. */
export interface ParityUnit {
  name: string;
  tsRoot: string;
  testRoot?: string;
  testGlobs?: string[];
  privates?: boolean;
  rubyRoot?: string;
}

/** The package's `parity.config.ts` default export, as JSON. */
export interface ParityConfig {
  units: ParityUnit[];
  unportedFiles?: { pattern?: string; testFile?: string; reason: string }[];
  exempt?: Record<string, string>;
  conventions?: Record<string, unknown[]>;
}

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
  /** The package's `parity.config.ts` as JSON; null before trails emitted it. */
  declare parity_config: string | null;

  /** `parity_config` parsed, or null when the synced commit carries none. */
  parityConfig(): ParityConfig | null {
    return this.parity_config ? (JSON.parse(this.parity_config) as ParityConfig) : null;
  }

  /** The api:compare and test:compare keys this package's rows are written under. */
  declare compareKeys: typeof compareKeys;

  static {
    this.prototype.compareKeys = compareKeys;
  }
}
