# One action taken through a page: the `/log` page's row, written by
# ActionLog around every state-changing page request. The params are the
# request's filtered parameters.
class UiAction < Hub
  NOISE = %w[controller action authenticity_token format].freeze
  PARAM_MAX_CHARS = 4_000

  # `/log`'s tabs, in order: a label and the SQL that selects each slice.
  KINDS = {
    "all" => [ "All", nil ],
    "messages" => [ "Messages", "(controller = 'fleet' AND action = 'message') OR (controller = 'rfc_sessions' AND action = 'create')" ],
    "stories" => [ "Stories", "controller = 'story_pages'" ],
    "rfcs" => [ "RFCs", "controller = 'rfc_pages'" ],
    "fleet" => [ "Fleet", "controller = 'fleet' AND action IN ('control', 'keys')" ],
    "failed" => [ "Failed", "status >= 400" ]
  }.freeze

  def self.of_kind(kind)
    where_sql = KINDS.fetch(kind).last
    where_sql ? where(where_sql) : all
  end

  scope :newest_first, -> { order(created_at: :desc, id: :desc) }

  # Routing noise dropped, long strings cut, and the copy wrap_parameters makes
  # of a JSON body (`fleet: { text }` beside `text`) left out.
  def self.kept_params(params)
    params = params.to_h
    wrapper_copy = ->(value) { value.is_a?(Hash) && value.all? { |k, v| params.key?(k) && params[k] == v } }
    params.except(*NOISE).reject { |_, value| wrapper_copy.(value) }.transform_values do |value|
      value.is_a?(String) && value.length > PARAM_MAX_CHARS ? "#{value[0, PARAM_MAX_CHARS]}…" : value
    end
  end

  # Write one row: true, or false on a process with no hub connection.
  def self.record(**attrs)
    create!(**attrs, params: kept_params(attrs[:params] || {}))
    true
  rescue ActiveRecord::ConnectionNotEstablished, ActiveRecord::AdapterNotSpecified
    false
  end
end
