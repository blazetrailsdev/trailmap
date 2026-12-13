import { Migration } from "@blazetrails/activerecord";

/**
 * The browsers "Notify me" on `/releases` subscribed: one row per push
 * endpoint. `public_key` is the VAPID key the browser subscribed with, the
 * only key a push to it can be signed for.
 */
export class CreatePushSubscriptions extends Migration.get(8) {
  async change() {
    await this.createTable("push_subscriptions", (t) => {
      t.text("endpoint", { null: false });
      t.string("p256dh", { null: false });
      t.string("auth", { null: false });
      t.string("public_key", { null: false });
      t.datetime("created_at", { null: false });
      t.datetime("updated_at", { null: false });

      t.index(["endpoint"], { name: "index_push_subscriptions_on_endpoint", unique: true });
    });
  }
}
