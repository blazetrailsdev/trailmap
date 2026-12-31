require "test_helper"

class OidcTest < ActiveSupport::TestCase
  VALUES = { issuer: " https://auth.example.com/\n", client_id: "trailmap", client_secret: "test", redirect_uri: "http://localhost/cb" }.freeze

  def set(values) = values.each { |name, value| Rails.configuration.x.oidc.public_send(:"#{name}=", value) }

  teardown { set(VALUES.transform_values { nil }) }

  test "is not configured with nothing set, or with any one setting blank" do
    assert_not Oidc.configured?
    VALUES.each_key do |name|
      set(VALUES.merge(name => " "))
      assert_not Oidc.configured?
      assert_raises(RuntimeError) { Oidc.client }
    end
  end

  test "reads the four settings, trimmed" do
    set(VALUES)
    assert Oidc.configured?
    assert_equal VALUES.merge(issuer: "https://auth.example.com/"), Oidc.client
  end
end
