import { Migration } from "@blazetrails/activerecord";

const COMPARE_TABLES = [
  "test_compare_stats", "api_compare_stats", "api_compare_privates_stats", "api_calls_stats", "api_call_args_stats",
];

/**
 * What the package pages and `/graphs/parity` read by. Every index so far led
 * with `merge_commit_sha`, so a read by package, or a join from a merge commit
 * to its PR, scanned the table. A compare index covers its page's grouping and
 * joins, so those never leave it. `scope` is not its leading column: SQLite
 * would then answer a probe by commit from it, scanning every full run.
 */
export class IndexStatsReads extends Migration.get(8) {
  async change(): Promise<void> {
    for (const table of COMPARE_TABLES) {
      await this.addIndex(table, ["repository", "package", "pr_number", "scope", "merge_commit_sha"], {
        name: `idx_${table}_by_package`,
      });
    }
    await this.addIndex("package_meta", ["repository", "pr_number"], { name: "idx_package_meta_by_pr" });
    await this.addIndex("package_meta", ["repository", "package", "merge_commit_sha"], { name: "idx_package_meta_by_package" });
    await this.addIndex("package_mark_stats", ["repository", "package", "mark", "pr_number"], { name: "idx_package_mark_stats_by_package" });
    await this.addIndex("pull_requests", ["merge_commit_sha", "merged_at", "repository"], { name: "idx_pull_requests_by_merge" });
  }
}
