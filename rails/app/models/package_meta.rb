# `package_meta`, written by the stats sync from each merged commit's
# `parity-outputs-<sha>` artifact (RFC 0222).
class PackageMeta < Stats
  self.table_name = "package_meta"

  # The packages of each repository's newest synced commit: PR numbers compare
  # within one repository only.
  scope :latest, -> { where("(repository, pr_number) IN (SELECT repository, MAX(pr_number) FROM package_meta GROUP BY repository)") }

  # The api:compare and test:compare keys this package's rows are written
  # under (`actionpack` -> actiondispatch, ...); NULL keys it by `package`.
  def compare_keys
    self[:compare_keys].presence&.split(",") || [ package ]
  end

  # The marks whose gate goes by another name in `coverage`.
  MARK_GATES = { "extraSurfaceNovel" => "extraSurface", "extraSurfaceTotal" => "extraSurface" }.freeze

  # What a page says in place of `gate`'s missing or zero figure: "not
  # enrolled" or "not run", "0" for an enrolled extra-surface mark with no row,
  # which is pinned at 0, and nil where `coverage` explains nothing, as on a
  # commit synced before trails emitted it. `gate` may be a mark's name.
  def gate_note(gate)
    return if self[:coverage].nil?

    key = MARK_GATES.fetch(gate, gate)
    case JSON.parse(self[:coverage]).dig(key, "state")
    when "not-enrolled" then "not enrolled"
    when "not-run" then "not run"
    when "enrolled" then "0" if key == "extraSurface"
    end
  end
end
