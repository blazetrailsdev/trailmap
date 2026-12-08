# `package_meta`, written by the stats sync from each merged commit's
# `parity-outputs-<sha>` artifact (RFC 0222).
class PackageMeta < Stats
  self.table_name = "package_meta"

  # The api:compare and test:compare keys this package's rows are written
  # under (`actionpack` -> actiondispatch, ...); NULL keys it by `package`.
  def compare_keys
    self[:compare_keys].presence&.split(",") || [ package ]
  end

  # The package's `parity.config.ts` default export, parsed; nil on a commit
  # synced before trails emitted it.
  def parity_config_parsed
    self[:parity_config].presence && JSON.parse(self[:parity_config])
  end
end
