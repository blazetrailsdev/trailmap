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

await Schema.get(8).define<SQLite3Adapter>({ version: 2026_12_05_000016 }, async (ctx) => {
  await ctx.createTable("active_storage_attachments", { force: "cascade" }, (t) => {
    t.string("name", { null: false });
    t.string("record_type", { null: false });
    t.bigint("record_id", { null: false });
    t.bigint("blob_id", { null: false });
    t.datetime("created_at", { null: false });
    t.index(["blob_id"], { name: "index_active_storage_attachments_on_blob_id" });
    t.index(["record_type", "record_id", "name", "blob_id"], { name: "index_active_storage_attachments_uniqueness", unique: true });
  });

  await ctx.createTable("active_storage_blobs", { force: "cascade" }, (t) => {
    t.string("key", { null: false });
    t.string("filename", { null: false });
    t.string("content_type");
    t.text("metadata");
    t.string("service_name", { null: false });
    t.bigint("byte_size", { null: false });
    t.string("checksum");
    t.datetime("created_at", { null: false });
    t.index(["key"], { name: "index_active_storage_blobs_on_key", unique: true });
  });

  await ctx.createTable("active_storage_variant_records", { force: "cascade" }, (t) => {
    t.bigint("blob_id", { null: false });
    t.string("variation_digest", { null: false });
    t.index(["blob_id", "variation_digest"], { name: "index_active_storage_variant_records_uniqueness", unique: true });
  });

  await ctx.createTable("audits", { force: "cascade" }, (t) => {
    t.string("slug", { null: false });
    t.string("title");
    t.string("format");
    t.string("repo");
    t.datetime("written_at", { null: false });
    t.datetime("created_at", { null: false });
    t.datetime("updated_at", { null: false });
    t.index(["repo", "slug", "written_at"], { name: "index_audits_on_repo_and_slug_and_written_at", unique: true });
  });

  await ctx.createTable("events", { force: "cascade" }, (t) => {
    t.string("at", { null: false });
    t.string("verb", { null: false });
    t.string("story_id");
    t.string("rfc_id");
    t.string("pr");
    t.string("actor");
    t.text("detail");
    t.index(["at"], { name: "index_events_on_at" });
    t.index(["rfc_id"], { name: "index_events_on_rfc_id" });
    t.index(["story_id"], { name: "index_events_on_story_id" });
    t.index(["verb"], { name: "index_events_on_verb" });
  });

  await ctx.createTable("meta", { primaryKey: "key", id: "string", force: "cascade" }, (t) => {
    t.text("value");
    t.datetime("created_at", { null: false });
    t.datetime("updated_at", { null: false });
  });

  await ctx.createTable("pr_states", { primaryKey: ["owner","repo","pr"], force: "cascade" }, (t) => {
    t.string("owner", { null: false });
    t.string("repo", { null: false });
    t.integer("pr", { null: false });
    t.string("branch", { default: "", null: false });
    t.string("title", { default: "", null: false });
    t.text("labels", { default: "", null: false });
    t.boolean("draft", { default: false, null: false });
    t.boolean("merge_conflict", { default: false, null: false });
    t.boolean("behind", { default: false, null: false });
    t.integer("comment_count", { default: 0, null: false });
    t.integer("review_cycles", { default: 0, null: false });
    t.integer("open_findings", { default: 0, null: false });
    t.boolean("open_findings_known", { default: false, null: false });
    t.string("pane_status", { default: "", null: false });
    t.string("ci_status", { default: "", null: false });
    t.string("last_action", { default: "", null: false });
    t.string("last_time", { default: "", null: false });
    t.string("next_action", { default: "", null: false });
    t.string("pane", { default: "", null: false });
    t.boolean("pane_manual", { default: false, null: false });
    t.boolean("notified", { default: false, null: false });
    t.boolean("ci_failure_notified", { default: false, null: false });
    t.boolean("ci_success_notified", { default: false, null: false });
    t.boolean("cycles_exhausted_notified", { default: false, null: false });
    t.string("closed_seen_at", { default: "", null: false });
    t.boolean("merged", { default: false, null: false });
    t.string("teardown_at", { default: "", null: false });
    t.boolean("merged_checked", { default: false, null: false });
    t.index(["pane"], { name: "index_pr_states_on_pane" });
  });

  await ctx.createTable("refinements", { force: "cascade" }, (t) => {
    t.string("rfc_id", { null: false });
    t.string("outcome", { null: false });
    t.integer("stories");
    t.datetime("created_at", { null: false });
    t.datetime("updated_at", { null: false });
    t.index(["rfc_id", "created_at"], { name: "index_refinements_on_rfc_id_and_created_at", unique: true });
  });

  await ctx.createTable("rfc_sessions", { force: "cascade" }, (t) => {
    t.string("rfc_id", { null: false });
    t.string("session_id", { null: false });
    t.string("pane");
    t.string("state", { default: "starting", null: false });
    t.datetime("last_dialog_at");
    t.datetime("created_at", { null: false });
    t.datetime("updated_at", { null: false });
    t.text("last_screen");
    t.index(["rfc_id"], { name: "index_rfc_sessions_on_rfc_id", unique: true });
  });

  await ctx.createTable("rfcs", { id: "string", force: "cascade" }, (t) => {
    t.integer("number");
    t.string("slug");
    t.string("title");
    t.string("status", { default: "draft", null: false });
    t.string("owner");
    t.string("superseded_by");
    t.integer("priority");
    t.string("file_path");
    t.text("body");
    t.datetime("created_at", { null: false });
    t.datetime("updated_at", { null: false });
    t.string("created_on");
    t.string("updated_on");
    t.text("packages");
    t.text("clusters");
    t.text("related_rfcs");
    t.index(["status"], { name: "index_rfcs_on_status" });
  });

  await ctx.createTable("stories", { id: "string", force: "cascade" }, (t) => {
    t.string("rfc_id", { null: false });
    t.string("title");
    t.string("cluster");
    t.integer("priority");
    t.integer("est_loc");
    t.string("file_path");
    t.text("body");
    t.string("status", { default: "draft", null: false });
    t.string("pr");
    t.string("assignee");
    t.string("blocked_by");
    t.text("closed_reason");
    t.string("claim_at");
    t.datetime("created_at", { null: false });
    t.datetime("updated_at", { null: false });
    t.string("updated_on");
    t.string("stage");
    t.index(["rfc_id", "status"], { name: "index_stories_on_rfc_id_and_status" });
    t.index(["status"], { name: "index_stories_on_status" });
  });

  await ctx.createTable("story_deps", { id: false, force: "cascade" }, (t) => {
    t.string("story_id", { null: false });
    t.string("depends_on_id", { null: false });
    t.index(["depends_on_id"], { name: "index_story_deps_on_depends_on_id" });
    t.index(["story_id", "depends_on_id"], { name: "index_story_deps_on_story_id_and_depends_on_id", unique: true });
    t.index(["story_id"], { name: "index_story_deps_on_story_id" });
  });

  await ctx.createTable("story_packages", { id: false, force: "cascade" }, (t) => {
    t.string("story_id", { null: false });
    t.string("package", { null: false });
    t.index(["package"], { name: "index_story_packages_on_package" });
    t.index(["story_id"], { name: "index_story_packages_on_story_id" });
  });

  await ctx.createTable("story_paths", { id: false, force: "cascade" }, (t) => {
    t.string("story_id", { null: false });
    t.string("path", { null: false });
    t.index(["path"], { name: "index_story_paths_on_path" });
    t.index(["story_id"], { name: "index_story_paths_on_story_id" });
  });

  await ctx.createTable("story_rfc_deps", { id: false, force: "cascade" }, (t) => {
    t.string("story_id", { null: false });
    t.string("rfc_id", { null: false });
    t.index(["story_id", "rfc_id"], { name: "index_story_rfc_deps_on_story_id_and_rfc_id", unique: true });
    t.index(["story_id"], { name: "index_story_rfc_deps_on_story_id" });
  });

  await ctx.addForeignKey("active_storage_attachments", "active_storage_blobs", { column: "blob_id" });
  await ctx.addForeignKey("active_storage_variant_records", "active_storage_blobs", { column: "blob_id" });
});
