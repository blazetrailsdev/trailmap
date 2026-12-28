import { Stats } from "./stats.ts";

/**
 * A merged PR, as the stats cron recorded it.
 *
 * Only two of its columns matter to the parity page, and they are the reason
 * this model exists at all: the comparison tables carry no timestamp, so the
 * time axis of every chart comes from `merged_at` here.
 *
 * `(number, repository)` is the primary key, not `id`: a PR number is unique
 * only within its repository, and the table has no `id` column. `primaryKey`
 * says so; without it trails looks for `id` and every lookup fails.
 *
 * The comparison tables are joined on `merge_commit_sha`, not on
 * `pr_number`, even though both columns exist and `pr_number` is the obvious
 * one: the sha leads each comparison table's unique index, and
 * `idx_pull_requests_by_merge` here, so either side can be probed by it.
 *
 * @trails-typegen no-schema
 */
export class PullRequest extends Stats {
  static {
    this.primaryKey = ["number", "repository"];
  }

  // The stats-sync cron owns this schema, so trails-tsc has none to read.
  // Story: trails-tsc-type-models-on-unowned-schema.
  declare number: number;
  /** `owner/name`. */
  declare repository: string;
  declare title: string | null;
  declare author: string | null;
  declare branch: string | null;
  declare merge_commit_sha: string | null;
  /** ISO 8601, or null/"" for a PR that was closed without merging. */
  declare merged_at: string | null;
}
