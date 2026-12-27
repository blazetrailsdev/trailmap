import { IrreversibleMigration, Migration } from "@blazetrails/activerecord";

const TABLES = [
  "test_compare_stats", "api_compare_stats", "api_compare_privates_stats", "api_calls_stats", "api_call_args_stats",
];

/**
 * What the run behind each compare row covered (trails RFC 0423, "What
 * `parity-stats.v1.json` holds"). Every row so far was read from the log of a
 * full run, so it becomes `scope = 'full'`; `coverage_hash` stays NULL, which
 * says its population is not known. A column added with a default does not
 * rewrite the table.
 *
 * `run_coverage` has one row per commit and scope: `packages`, `excluded` and
 * `gates` are the file's, as JSON, and NULL on a `not-run` row, which has a
 * `reason` instead.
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
