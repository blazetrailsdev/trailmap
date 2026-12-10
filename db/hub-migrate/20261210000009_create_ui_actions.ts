import { Migration } from "@blazetrails/activerecord";

/**
 * Every action taken through trailmap's pages: one row per state-changing
 * request a page makes (a message to a pane or an RFC session, a story verb,
 * a fleet control, a settings write), read newest first by `/log`. In the hub
 * because trailmap owns it: the tasks database's schema is the CLI's.
 */
export class CreateUiActions extends Migration.get(8) {
  async change() {
    await this.createTable("ui_actions", (t) => {
      t.string("actor");
      t.string("verb", { null: false });
      t.string("path", { null: false });
      t.string("controller", { null: false });
      t.string("action", { null: false });
      t.column("params", "jsonb", { null: false, default: {} });
      t.integer("status");
      t.datetime("created_at", { null: false });

      t.index(["created_at"], { name: "index_ui_actions_on_created_at" });
    });
  }
}
