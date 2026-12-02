import { Migration } from "@blazetrails/activerecord";

/**
 * An RFC's discussion session, one per RFC: the Claude session id trailmap
 * owns, and what ringo last said of its pane. Same version as the CLI's
 * migration, which is the one that reaches the live database.
 */
export class CreateRfcSessions extends Migration.get(8) {
  async change() {
    await this.createTable("rfc_sessions", (t) => {
      t.string("rfc_id", { null: false });
      t.string("session_id", { null: false });
      t.string("pane");
      t.string("state", { null: false, default: "starting" });
      t.datetime("last_dialog_at");
      t.timestamps();

      t.index(["rfc_id"], { unique: true });
    });
  }
}
