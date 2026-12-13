# The browsers "Notify me" on the trails app's `/releases` subscribed: one row
# per push endpoint. `public_key` is the VAPID key the browser subscribed
# with, the only key a push to it can be signed for.
class CreatePushSubscriptions < ActiveRecord::Migration[8.0]
  def change
    create_table :push_subscriptions do |t|
      t.text :endpoint, null: false
      t.string :p256dh, null: false
      t.string :auth, null: false
      t.string :public_key, null: false
      t.timestamps

      t.index :endpoint, name: "index_push_subscriptions_on_endpoint", unique: true
    end
  end
end
