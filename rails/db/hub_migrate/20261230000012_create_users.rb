# Who has signed in through Authelia (app/models/user.rb): Devise's `users`,
# with no password columns.
class CreateUsers < ActiveRecord::Migration[8.0]
  def change
    create_table :users do |t|
      t.string :provider, null: false
      t.string :uid, null: false
      t.string :login, null: false
      t.timestamps

      t.index %i[provider uid], name: "index_users_on_provider_and_uid", unique: true
    end
  end
end
