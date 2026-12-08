require "test_helper"

class PackageMetaTest < ActiveSupport::TestCase
  test "parses the parity config the package summary carried" do
    meta = PackageMeta.new(package: "arel", parity_config: '{"units":[{"name":"arel","tsRoot":"packages/arel/src"}]}')
    assert_equal [ { "name" => "arel", "tsRoot" => "packages/arel/src" } ], meta.parity_config_parsed["units"]
  end

  test "has no parity config on a commit synced before trails emitted it" do
    assert_nil PackageMeta.new(package: "arel").parity_config_parsed
  end
end
