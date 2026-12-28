// This file is auto-generated from the current state of the database. Instead
// of editing this file, please use the migrations feature of Active Record to
// incrementally modify your database, and then regenerate this schema definition.
//
// This file is the source Trails uses to define your schema when running `bin/trails
// db:schema:load`. When creating a new database, `bin/trails db:schema:load` tends to
// be faster and is potentially less error prone than running all of your
// migrations from scratch. Old migrations may fail to apply correctly if those
// migrations use external dependencies or application code.
//
// It's strongly recommended that you check this file into your version control system.

import { Schema } from "@blazetrails/activerecord";
import type { SQLite3Adapter } from "@blazetrails/activerecord/connection-adapters/sqlite3-adapter.js";

await Schema.get(8).define<SQLite3Adapter>({ version: 2026_12_28_000001 }, async (ctx) => {
  await ctx.createTable("api_call_args_stats", { force: "cascade" }, (t) => {
    t.string("merge_commit_sha");
    t.integer("pr_number");
    t.string("package");
    t.integer("matched");
    t.integer("total");
    t.float("percent");
    t.integer("mismatched", { default: 0 });
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
    t.string("scope", { default: "full", null: false });
    t.string("coverage_hash");
    t.index(["merge_commit_sha", "package", "scope"], { name: "idx_on_merge_commit_sha_package_scope_68e502045c", unique: true });
    t.index(["repository", "package", "pr_number", "scope", "merge_commit_sha"], { name: "idx_api_call_args_stats_by_package" });
  });

  await ctx.createTable("api_calls_stats", { force: "cascade" }, (t) => {
    t.string("merge_commit_sha");
    t.integer("pr_number");
    t.string("package");
    t.integer("matched");
    t.integer("total");
    t.float("percent");
    t.integer("mismatched", { default: 0 });
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
    t.string("scope", { default: "full", null: false });
    t.string("coverage_hash");
    t.index(["merge_commit_sha", "package", "scope"], { name: "idx_on_merge_commit_sha_package_scope_360831bbaf", unique: true });
    t.index(["repository", "package", "pr_number", "scope", "merge_commit_sha"], { name: "idx_api_calls_stats_by_package" });
  });

  await ctx.createTable("api_compare_privates_stats", { force: "cascade" }, (t) => {
    t.string("merge_commit_sha");
    t.integer("pr_number");
    t.string("package");
    t.integer("matched");
    t.integer("total");
    t.float("percent");
    t.integer("missing", { default: 0 });
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
    t.string("scope", { default: "full", null: false });
    t.string("coverage_hash");
    t.index(["merge_commit_sha", "package", "scope"], { name: "idx_on_merge_commit_sha_package_scope_e1815717b1", unique: true });
    t.index(["repository", "package", "pr_number", "scope", "merge_commit_sha"], { name: "idx_api_compare_privates_stats_by_package" });
  });

  await ctx.createTable("api_compare_stats", { force: "cascade" }, (t) => {
    t.string("merge_commit_sha");
    t.integer("pr_number");
    t.string("package");
    t.integer("matched");
    t.integer("total");
    t.float("percent");
    t.integer("misplaced", { default: 0 });
    t.integer("missing", { default: 0 });
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
    t.string("scope", { default: "full", null: false });
    t.string("coverage_hash");
    t.index(["merge_commit_sha", "package", "scope"], { name: "idx_on_merge_commit_sha_package_scope_11f07a4ffc", unique: true });
    t.index(["repository", "package", "pr_number", "scope", "merge_commit_sha"], { name: "idx_api_compare_stats_by_package" });
  });

  await ctx.createTable("check_annotations", { force: "cascade" }, (t) => {
    t.integer("run_id");
    t.integer("job_id");
    t.string("path");
    t.integer("start_line");
    t.integer("end_line");
    t.string("annotation_level");
    t.text("message");
    t.string("title");
    t.index(["job_id"], { name: "index_check_annotations_on_job_id" });
    t.index(["run_id"], { name: "index_check_annotations_on_run_id" });
  });

  await ctx.createTable("checked_merge_commits", { primaryKey: ["pr_number","repository"], force: "cascade" }, (t) => {
    t.integer("pr_number", { null: false });
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
    t.string("merge_commit_sha");
    t.string("checked_at");
  });

  await ctx.createTable("claude_md_sections", { force: "cascade" }, (t) => {
    t.string("merge_commit_sha");
    t.integer("pr_number");
    t.string("file");
    t.string("heading");
    t.string("anchor");
    t.text("lede");
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
  });

  await ctx.createTable("compare_logs", { force: "cascade" }, (t) => {
    t.string("merge_commit_sha");
    t.integer("pr_number");
    t.string("step_name");
    t.text("log_output");
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
    t.index(["merge_commit_sha", "step_name"], { name: "index_compare_logs_on_merge_commit_sha_and_step_name", unique: true });
  });

  await ctx.createTable("empty_job_annotations", { primaryKey: "job_id", force: "cascade" }, (t) => {
    t.integer("pr_number");
    t.string("checked_at");
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
  });

  await ctx.createTable("expired_job_logs", { primaryKey: "job_id", force: "cascade" }, (t) => {
    t.string("job_name");
    t.integer("pr_number");
    t.string("checked_at");
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
  });

  await ctx.createTable("package_file_stats", { force: "cascade" }, (t) => {
    t.string("merge_commit_sha");
    t.integer("pr_number");
    t.string("package");
    t.string("rails_file");
    t.string("ts_file");
    t.integer("methods_matched");
    t.integer("methods_missing");
    t.integer("tests_matched");
    t.integer("tests_total");
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
    t.index(["merge_commit_sha", "package", "rails_file"], { name: "idx_on_merge_commit_sha_package_rails_file_25cf215e57", unique: true });
  });

  await ctx.createTable("package_mark_stats", { force: "cascade" }, (t) => {
    t.string("merge_commit_sha");
    t.integer("pr_number");
    t.string("package");
    t.string("mark");
    t.integer("value");
    t.integer("matched");
    t.integer("total");
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
    t.index(["merge_commit_sha", "package", "mark"], { name: "idx_on_merge_commit_sha_package_mark_03723efcc0", unique: true });
    t.index(["repository", "package", "mark", "pr_number"], { name: "idx_package_mark_stats_by_package" });
  });

  await ctx.createTable("package_meta", { force: "cascade" }, (t) => {
    t.string("merge_commit_sha");
    t.integer("pr_number");
    t.string("package");
    t.string("rails_counterpart");
    t.text("description");
    t.string("claude_md");
    t.string("compare_keys");
    t.text("coverage");
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
    t.index(["merge_commit_sha", "package"], { name: "index_package_meta_on_merge_commit_sha_and_package", unique: true });
    t.index(["repository", "package", "merge_commit_sha"], { name: "idx_package_meta_by_package" });
    t.index(["repository", "pr_number"], { name: "idx_package_meta_by_pr" });
  });

  await ctx.createTable("package_skip_tests", { force: "cascade" }, (t) => {
    t.string("merge_commit_sha");
    t.integer("pr_number");
    t.string("package");
    t.string("file");
    t.string("test_name");
    t.string("cited_anchor");
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
  });

  await ctx.createTable("package_tag_sites", { force: "cascade" }, (t) => {
    t.string("merge_commit_sha");
    t.integer("pr_number");
    t.string("package");
    t.string("tag");
    t.string("receipt");
    t.string("file");
    t.integer("line");
    t.string("declaration");
    t.string("cited_anchor");
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
  });

  await ctx.createTable("package_tag_stats", { force: "cascade" }, (t) => {
    t.string("merge_commit_sha");
    t.integer("pr_number");
    t.string("package");
    t.string("tag");
    t.string("receipt");
    t.integer("count");
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
    t.index(["merge_commit_sha", "package", "tag", "receipt"], { name: "idx_on_merge_commit_sha_package_tag_receipt_b6f2630c7a", unique: true });
  });

  await ctx.createTable("pr_comments", { force: "cascade" }, (t) => {
    t.integer("pr_number");
    t.string("author");
    t.text("body");
    t.string("created_at");
    t.string("updated_at");
    t.string("comment_type");
    t.string("path");
    t.text("diff_hunk");
    t.integer("in_reply_to_id");
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
    t.index(["pr_number", "repository"], { name: "index_pr_comments_on_pr_number_and_repository" });
  });

  await ctx.createTable("pr_commits", { force: "cascade" }, (t) => {
    t.integer("pr_number");
    t.string("sha");
    t.text("message");
    t.string("author");
    t.string("authored_at");
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
    t.index(["pr_number", "repository", "sha"], { name: "index_pr_commits_on_pr_number_and_repository_and_sha", unique: true });
  });

  await ctx.createTable("pr_files", { force: "cascade" }, (t) => {
    t.integer("pr_number");
    t.string("filename");
    t.string("status");
    t.integer("additions");
    t.integer("deletions");
    t.integer("changes");
    t.text("patch");
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
    t.index(["pr_number", "repository", "filename"], { name: "index_pr_files_on_pr_number_and_repository_and_filename", unique: true });
  });

  await ctx.createTable("pr_linked_issues", { force: "cascade" }, (t) => {
    t.integer("pr_number");
    t.integer("issue_number");
    t.string("issue_title");
    t.string("issue_state");
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
    t.index(["pr_number", "repository", "issue_number"], { name: "idx_on_pr_number_repository_issue_number_f7aa03e38b", unique: true });
  });

  await ctx.createTable("pr_reactions", { primaryKey: "reaction_id", force: "cascade" }, (t) => {
    t.integer("pr_number");
    t.string("user");
    t.string("content");
    t.string("created_at");
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
    t.index(["pr_number", "repository"], { name: "index_pr_reactions_on_pr_number_and_repository" });
    t.index(["reaction_id"], { name: "index_pr_reactions_on_reaction_id", unique: true });
  });

  await ctx.createTable("pr_requested_reviewers", { force: "cascade" }, (t) => {
    t.integer("pr_number");
    t.string("reviewer");
    t.string("reviewer_type");
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
    t.index(["pr_number", "repository", "reviewer", "reviewer_type"], { name: "idx_on_pr_number_repository_reviewer_reviewer_type_2a50c15453", unique: true });
  });

  await ctx.createTable("pr_reviews", { force: "cascade" }, (t) => {
    t.integer("pr_number");
    t.string("author");
    t.string("state");
    t.text("body");
    t.string("submitted_at");
    t.string("source", { default: "github" });
    t.string("source_path");
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
    t.index(["pr_number", "repository"], { name: "index_pr_reviews_on_pr_number_and_repository" });
    t.index(["source_path"], { name: "index_pr_reviews_on_source_path", unique: true });
  });

  await ctx.createTable("pr_timeline_events", { force: "cascade" }, (t) => {
    t.integer("pr_number");
    t.string("event_type");
    t.string("actor");
    t.string("created_at");
    t.string("label_name");
    t.text("body");
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
    t.index(["pr_number", "repository"], { name: "index_pr_timeline_events_on_pr_number_and_repository" });
  });

  await ctx.createTable("pull_requests", { primaryKey: ["number","repository"], force: "cascade" }, (t) => {
    t.integer("number", { null: false });
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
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
    t.index(["merge_commit_sha", "merged_at", "repository"], { name: "idx_pull_requests_by_merge" });
  });

  await ctx.createTable("raw_job_logs", { primaryKey: "job_id", force: "cascade" }, (t) => {
    t.integer("run_id");
    t.string("job_name");
    t.string("merge_commit_sha");
    t.integer("pr_number");
    t.text("log_output");
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
    t.index(["merge_commit_sha"], { name: "index_raw_job_logs_on_merge_commit_sha" });
    t.index(["run_id"], { name: "index_raw_job_logs_on_run_id" });
  });

  await ctx.createTable("run_coverage", { force: "cascade" }, (t) => {
    t.string("merge_commit_sha", { null: false });
    t.integer("pr_number");
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
    t.string("scope", { null: false });
    t.text("packages");
    t.text("excluded");
    t.text("gates");
    t.string("reason");
    t.string("recorded_at");
    t.string("mailed_reason");
    t.index(["merge_commit_sha", "scope"], { name: "index_run_coverage_on_merge_commit_sha_and_scope", unique: true });
  });

  await ctx.createTable("sync_log", { force: "cascade" }, (t) => {
    t.string("synced_at");
    t.integer("prs_synced", { default: 0 });
    t.integer("runs_synced", { default: 0 });
    t.integer("logs_parsed", { default: 0 });
    t.string("missing_artifact");
  });

  await ctx.createTable("test_compare_stats", { force: "cascade" }, (t) => {
    t.string("merge_commit_sha");
    t.integer("pr_number");
    t.string("package");
    t.integer("matched");
    t.integer("total");
    t.float("percent");
    t.integer("skipped", { default: 0 });
    t.integer("files_mapped", { default: 0 });
    t.integer("files_total", { default: 0 });
    t.integer("misplaced", { default: 0 });
    t.integer("assertion_count_mismatch", { default: 0 });
    t.integer("assertion_kind_mismatch", { default: 0 });
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
    t.string("scope", { default: "full", null: false });
    t.string("coverage_hash");
    t.index(["merge_commit_sha", "package", "scope"], { name: "idx_on_merge_commit_sha_package_scope_2c25880077", unique: true });
    t.index(["repository", "package", "pr_number", "scope", "merge_commit_sha"], { name: "idx_test_compare_stats_by_package" });
  });

  await ctx.createTable("workflow_jobs", { force: "cascade" }, (t) => {
    t.integer("run_id");
    t.string("name");
    t.string("status");
    t.string("conclusion");
    t.string("started_at");
    t.string("completed_at");
    t.integer("duration_seconds");
    t.index(["run_id", "name"], { name: "index_workflow_jobs_on_run_id_and_name" });
  });

  await ctx.createTable("workflow_runs", { force: "cascade" }, (t) => {
    t.string("head_sha");
    t.integer("pr_number");
    t.string("event");
    t.string("status");
    t.string("conclusion");
    t.string("created_at");
    t.string("updated_at");
    t.string("run_started_at");
    t.integer("duration_seconds");
    t.string("workflow_name");
    t.integer("run_attempt", { default: 1 });
    t.string("repository", { default: "blazetrailsdev/trails", null: false });
    t.index(["head_sha"], { name: "index_workflow_runs_on_head_sha" });
  });

  await ctx.createTable("workflow_steps", { force: "cascade" }, (t) => {
    t.integer("job_id");
    t.string("name");
    t.string("status");
    t.string("conclusion");
    t.integer("number");
    t.string("started_at");
    t.string("completed_at");
    t.integer("duration_seconds");
    t.index(["job_id", "number"], { name: "index_workflow_steps_on_job_id_and_number", unique: true });
  });
});
