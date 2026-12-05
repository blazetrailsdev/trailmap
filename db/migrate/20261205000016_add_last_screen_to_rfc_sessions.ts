import { Migration } from "@blazetrails/activerecord";

/**
 * A parked RFC session's last screen, which ringo captures before it parks.
 * Same version as the CLI's migration, which is the one that reaches the live
 * database.
 */
export class AddLastScreenToRfcSessions extends Migration.get(8) {
  async change() {
    await this.addColumn("rfc_sessions", "last_screen", "text");
  }
}
