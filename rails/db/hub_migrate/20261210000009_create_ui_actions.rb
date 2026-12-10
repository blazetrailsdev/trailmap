# Every action taken through the pages: one row per state-changing page
# request, read newest first by `/log`.
class CreateUiActions < ActiveRecord::Migration[8.0]
  def change
    create_table :ui_actions do |t|
      t.string :actor
      t.string :verb, null: false
      t.string :path, null: false
      t.string :controller, null: false
      t.string :action, null: false
      t.jsonb :params, null: false, default: {}
      t.integer :status
      t.datetime :created_at, null: false

      t.index :created_at, name: "index_ui_actions_on_created_at"
    end
  end
end
