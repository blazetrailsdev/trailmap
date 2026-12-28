class Rfc < ApplicationRecord
  # Only `/search` reads it, in SQL; a loaded row should not carry 3 KB of markdown.
  self.ignored_columns = %w[body]

  # JavaScript's Number.MAX_SAFE_INTEGER: the trails twin refuses anything
  # above it, so both apps accept the same priorities.
  MAX_PRIORITY = 2**53 - 1

  STATUSES = %w[draft active closed postponed superseded backlog].freeze

  # An RFC the spawn loop skips until a person promotes it, or its stories.
  AwaitingPromotion = Data.define(:id, :title, :rfc_draft, :draft_stories, :held_stories, :open_days)

  has_many :stories

  serialize :packages, coder: JsonArray
  serialize :clusters, coder: JsonArray
  serialize :related_rfcs, coder: JsonArray

  enum :status, STATUSES.index_by(&:itself)

  # A closed RFC may not hold an unfinished story. Runs in the `ingest`
  # context only; the auto-close rule (RfcClose) maintains it on the mutation
  # path.
  validate on: :ingest do
    SemanticValidation.closed_rfc_errors(self, stories.to_a).each { |m| errors.add(:base, m) }
  end

  # `created_on`/`updated_on` are markdown's date-only `created:`/`updated:`
  # fields. Rails' update timestamps are `updated_at` AND `updated_on`, so the
  # touch must be held to the real row timestamp. The create touch fills any
  # nil timestamp column, so an RFC without `created:` would get an instant.
  def self.timestamp_attributes_for_create
    [ "created_at" ]
  end
  private_class_method :timestamp_attributes_for_create

  def self.timestamp_attributes_for_update
    [ "updated_at" ]
  end
  private_class_method :timestamp_attributes_for_update

  # Every RFC waiting on a person, oldest first, undated last: a `draft` one,
  # or an `active` one with `draft` stories. A `backlog` RFC's drafts are
  # intended, and `postponed` is how an RFC is parked, so neither is here.
  # `held_stories` are the `ready` ones that wait on no dep, so only a draft
  # RFC holds them back.
  def self.awaiting_promotion
    drafts = Story.where(status: "draft").group(:rfc_id).count
    ready = Story.where(status: "ready", rfc_id: draft.select(:id)).pluck(:id, :rfc_id)
    dep_held = Story.dep_held_ids(ready.map(&:first))
    held = ready.reject { |id, _| dep_held.include?(id) }.map(&:last).tally
    where(status: %w[draft active]).pluck(:id, :title, :status, :created_on)
      .select { |id, _, status, _| status == "draft" || drafts.key?(id) }
      .sort_by { |id, _, _, created_on| [ created_on.presence || "~", id ] }
      .map do |id, title, status, created_on|
        AwaitingPromotion.new(id: id, title: title.presence || id, rfc_draft: status == "draft",
                              draft_stories: drafts.fetch(id, 0),
                              held_stories: held.fetch(id, 0),
                              open_days: Elapsed.days_since(created_on))
      end
  end

  # `tasks rfc-priority <rfc> <n|clear>` (tasks/src/verbs.ts `setRfcPriority`):
  # the priority every story without its own inherits in the ready queue.
  # DB-owned, so a row write and an `rfc-priority` event; `update_all`, as the
  # CLI's, touches no timestamp.
  def priority_set(new_priority)
    unless new_priority.nil? || (new_priority.is_a?(Integer) && new_priority.between?(0, MAX_PRIORITY))
      raise VerbExit.new(1, %(priority must be a non-negative integer or "clear"))
    end
    label = new_priority.nil? ? "(clear)" : new_priority.to_s
    transaction do
      written = Rfc.where(id: id).update_all(priority: new_priority)
      raise VerbExit.new(1, %(no such RFC "#{id}")) if written.zero?
      Event.create!(at: Story.now_iso, verb: "rfc-priority", rfc_id: id, detail: { arg: label }.to_json)
    end
    self.priority = new_priority
    clear_attribute_change(:priority)
    "rfc-priority #{label}: #{id}"
  end
end
