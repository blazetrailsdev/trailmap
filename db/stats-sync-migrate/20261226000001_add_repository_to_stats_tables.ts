import { IrreversibleMigration, Migration } from "@blazetrails/activerecord";

const TRAILS = "blazetrailsdev/trails";
const REPOSITORY = { null: false, default: TRAILS } as const;

/** Every other table with a PR number, or holding only the newest commit. */
const TABLES = [
  "pr_files", "pr_commits", "pr_comments", "pr_reviews", "pr_requested_reviewers", "pr_linked_issues",
  "pr_timeline_events", "pr_reactions", "workflow_runs", "raw_job_logs", "expired_job_logs",
  "empty_job_annotations", "compare_logs", "test_compare_stats", "api_compare_stats",
  "api_compare_privates_stats", "api_calls_stats", "api_call_args_stats", "package_meta",
  "package_tag_stats", "package_mark_stats", "package_file_stats", "package_tag_sites",
  "package_skip_tests", "claude_md_sections",
];

const PULL_REQUEST_COLUMNS = [
  "title", "author", "branch", "base_branch", "body", "created_at", "merged_at", "closed_at",
  "merge_commit_sha", "additions", "deletions", "changed_files", "labels", "review_count",
  "comment_count", "commit_count", "time_open_seconds", "review_decision", "state", "is_draft",
  "reviewers_synced", "linked_issues_synced", "timeline_synced", "reactions_synced",
];

/**
 * Which repository a row came from, so `sidekiq#12` cannot overwrite
 * `trails#12`. Every row so far is trails'.
 *
 * Adding a NOT NULL column with a default does not rewrite a SQLite table, so
 * the multi-gigabyte log tables cost nothing. Only the two tables whose primary
 * key was the bare PR number are rebuilt.
 *
 * `repository` comes after the PR number in each key: ringo's queries look a PR
 * up by number alone and still find it through the index.
 */
export class AddRepositoryToStatsTables extends Migration.get(8) {
  async up(): Promise<void> {
    for (const table of TABLES) await this.addColumn(table, "repository", "string", REPOSITORY);

    await this.removeIndex("pr_files", { column: ["pr_number", "filename"] });
    await this.addIndex("pr_files", ["pr_number", "repository", "filename"], { unique: true });
    await this.removeIndex("pr_commits", { column: ["pr_number", "sha"] });
    await this.addIndex("pr_commits", ["pr_number", "repository", "sha"], { unique: true });
    await this.removeIndex("pr_requested_reviewers", { column: ["pr_number", "reviewer", "reviewer_type"] });
    await this.addIndex("pr_requested_reviewers", ["pr_number", "repository", "reviewer", "reviewer_type"], {
      unique: true,
    });
    await this.removeIndex("pr_linked_issues", { column: ["pr_number", "issue_number"] });
    await this.addIndex("pr_linked_issues", ["pr_number", "repository", "issue_number"], { unique: true });
    for (const table of ["pr_comments", "pr_reviews", "pr_timeline_events", "pr_reactions"]) {
      await this.removeIndex(table, { column: ["pr_number"] });
      await this.addIndex(table, ["pr_number", "repository"]);
    }

    await this.renameTable("pull_requests", "old_pull_requests");
    await this.createTable("pull_requests", { primaryKey: ["number", "repository"] }, (t) => {
      t.integer("number", { null: false });
      t.string("repository", REPOSITORY);
      t.string("title");
      t.string("author");
      t.string("branch");
      t.string("base_branch");
      t.text("body");
      t.string("created_at");
      t.string("merged_at");
      t.string("closed_at");
      t.string("merge_commit_sha");
      t.integer("additions");
      t.integer("deletions");
      t.integer("changed_files");
      t.text("labels");
      t.integer("review_count", { default: -1 });
      t.integer("comment_count", { default: -1 });
      t.integer("commit_count", { default: 0 });
      t.integer("time_open_seconds");
      t.string("review_decision");
      t.string("state", { default: "merged" });
      t.integer("is_draft", { default: 0 });
      t.integer("reviewers_synced", { default: 0 });
      t.integer("linked_issues_synced", { default: 0 });
      t.integer("timeline_synced", { default: 0 });
      t.integer("reactions_synced", { default: 0 });
    });
    const columns = PULL_REQUEST_COLUMNS.join(", ");
    await this.execute(
      `INSERT INTO pull_requests (number, repository, ${columns}) SELECT number, '${TRAILS}', ${columns} FROM old_pull_requests ORDER BY number`,
    );
    await this.dropTable("old_pull_requests");

    await this.renameTable("checked_merge_commits", "old_checked_merge_commits");
    await this.createTable("checked_merge_commits", { primaryKey: ["pr_number", "repository"] }, (t) => {
      t.integer("pr_number", { null: false });
      t.string("repository", REPOSITORY);
      t.string("merge_commit_sha");
      t.string("checked_at");
    });
    await this.execute(
      `INSERT INTO checked_merge_commits (pr_number, repository, merge_commit_sha, checked_at) SELECT pr_number, '${TRAILS}', merge_commit_sha, checked_at FROM old_checked_merge_commits ORDER BY pr_number`,
    );
    await this.dropTable("old_checked_merge_commits");
  }

  /** Two repositories' rows cannot share the old keys. */
  async down(): Promise<void> {
    throw new IrreversibleMigration();
  }
}
