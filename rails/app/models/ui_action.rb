# One action taken through a page: the `/log` page's row, written by
# ActionLog around every state-changing page request. The params are the
# request's filtered parameters.
class UiAction < Hub
  NOISE = %w[controller action authenticity_token format].freeze
  # Never stored, at any depth: a push subscription and a test email's address.
  # Exact names (ui-action.ts REDACTED_KEYS).
  REDACTED_KEYS = %w[endpoint p256dh auth to].freeze
  PARAM_MAX_CHARS = 4_000

  # `/log`'s tabs, in order: a label and the SQL that selects each slice.
  KINDS = {
    "all" => [ "All", nil ],
    "messages" => [ "Messages", "(controller = 'fleet' AND action = 'message') OR (controller = 'rfc_sessions' AND action = 'create' AND btrim(COALESCE(params->>'text', '')) <> '')" ],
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

  # Routing noise dropped, REDACTED_KEYS hidden, long strings cut at any
  # depth, and the copy wrap_parameters makes of a JSON body (`fleet: { text }`
  # beside `text`) left out.
  def self.kept_params(params)
    params = params.to_h
    wrapper_copy = ->(value) { value.is_a?(Hash) && value.all? { |k, v| params.key?(k) && params[k] == v } }
    params.except(*NOISE).reject { |_, value| wrapper_copy.(value) }.to_h { |key, value| [ key, kept(key, value) ] }
  end

  def self.kept(key, value)
    return "[FILTERED]" if REDACTED_KEYS.include?(key.to_s)

    case value
    when String then value.length > PARAM_MAX_CHARS ? "#{value[0, PARAM_MAX_CHARS]}…" : value
    when Array then value.map { |v| kept(nil, v) }
    when Hash then value.to_h { |k, v| [ k, kept(k, v) ] }
    else value
    end
  end
  private_class_method :kept

  # Write one row: true, or false on a process with no hub connection.
  def self.record(**attrs)
    create!(**attrs, params: kept_params(attrs[:params] || {}))
    true
  rescue ActiveRecord::ConnectionNotDefined, ActiveRecord::AdapterNotSpecified
    false
  end
end
