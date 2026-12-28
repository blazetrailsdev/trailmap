# Which repository a charted package, and the PR its numbers came from, are of.
# Every existing row is trails'.
class AddRepositoryToParityDays < ActiveRecord::Migration[8.0]
  def change
    add_column :parity_days, :repository, :string, null: false, default: "blazetrailsdev/trails"
  end
end
