import { IrreversibleMigration, Migration } from "@blazetrails/activerecord";

const TABLES = [
  "test_compare_stats", "api_compare_stats", "api_compare_privates_stats", "api_calls_stats", "api_call_args_stats",
];

/**
 * Every compare row so far came from a full run's log: `scope = 'full'`, and a
 * NULL `coverage_hash`, as its population is not known. A `run_coverage` row
 * holds the file's coverage as JSON, or the `reason` there is none.
 */
export class AddCoverageToCompareStats extends Migration.get(8) {
  async up(): Promise<void> {
    for (const table of TABLES) {
      await this.addColumn(table, "scope", "string", { null: false, default: "full" });
      await this.addColumn(table, "coverage_hash", "string");
      await this.removeIndex(table, { column: ["merge_commit_sha", "package"] });
      await this.addIndex(table, ["merge_commit_sha", "package", "scope"], { unique: true });
    }
    await this.createTable("run_coverage", {}, (t) => {
      t.string("merge_commit_sha", { null: false });
      t.integer("pr_number");
      t.string("repository", { null: false, default: "blazetrailsdev/trails" });
      t.string("scope", { null: false });
      t.text("packages");
      t.text("excluded");
      t.text("gates");
      t.string("reason");
      t.string("recorded_at");
    });
    await this.addIndex("run_coverage", ["merge_commit_sha", "scope"], { unique: true });
  }

  /** Two scopes' rows of one commit cannot share the old keys. */
  async down(): Promise<void> {
    throw new IrreversibleMigration();
  }
}
