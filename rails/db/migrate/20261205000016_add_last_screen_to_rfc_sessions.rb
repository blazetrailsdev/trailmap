# A parked RFC session's last screen, which ringo captures before it parks.
class AddLastScreenToRfcSessions < ActiveRecord::Migration[8.0]
  def change
    add_column :rfc_sessions, :last_screen, :text
  end
end
