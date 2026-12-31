import { Migration } from "@blazetrails/activerecord";

/** Who has signed in through Authelia (app/models/user.ts): Devise's `users`, with no password columns. */
export class CreateUsers extends Migration.get(8) {
  async change() {
    await this.createTable("users", (t) => {
      t.string("provider", { null: false });
      t.string("uid", { null: false });
      t.string("login", { null: false });
      t.datetime("created_at", { null: false });
      t.datetime("updated_at", { null: false });

      t.index(["provider", "uid"], { name: "index_users_on_provider_and_uid", unique: true });
    });
  }
}
