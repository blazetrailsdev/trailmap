# An RFC's discussion session, one per RFC: the Claude session id trailmap
# owns, and what ringo last said of its pane.
class CreateRfcSessions < ActiveRecord::Migration[8.0]
  def change
    create_table :rfc_sessions do |t|
      t.string :rfc_id, null: false
      t.string :session_id, null: false
      t.string :pane
      t.string :state, null: false, default: "starting"
      t.datetime :last_dialog_at
      t.timestamps

      t.index %i[rfc_id], unique: true
    end
  end
end
