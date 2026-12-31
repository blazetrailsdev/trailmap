require_relative "boot"

require "rails"
require "active_model/railtie"
require "active_job/railtie"
require "action_mailer/railtie"
require "active_record/railtie"
require "active_storage/engine"
require "action_controller/railtie"
require "action_view/railtie"
require "rails/test_unit/railtie"

Bundler.require(*Rails.groups)

module Trailmap
  class Application < Rails::Application
    config.load_defaults 8.0

    config.autoload_lib(ignore: %w[assets tasks oidc.rb])

    # trailmap's own settings, read from the environment ONCE, here; their
    # readers take them from `config.x`. TASKS_DATABASE is database.yml's.
    config.x.fleet.repo_paths = ENV["FLEET_REPO_PATHS"]
    config.x.tasks.dir = ENV["TASKS_DIR"]
    config.x.deploys.logs_dir = ENV["DEPLOY_LOGS_DIR"]
    config.x.preview.pr = ENV["TRAILMAP_PREVIEW"]
    config.x.oidc.issuer = ENV["OIDC_ISSUER"]
    config.x.oidc.client_id = ENV["OIDC_CLIENT_ID"]
    config.x.oidc.client_secret = ENV["OIDC_CLIENT_SECRET"]
    config.x.oidc.redirect_uri = ENV["OIDC_REDIRECT_URI"]
    config.x.web_push.public_key = ENV["VAPID_PUBLIC_KEY"]
    config.x.web_push.private_key = ENV["VAPID_PRIVATE_KEY"]
    config.x.web_push.subject = ENV["VAPID_SUBJECT"]

    # ringo's chart engine, vendored by ../scripts/vendor-ringo.sh.
    config.assets.paths << Rails.root.join("vendor/ringo")

    # Log to STDOUT in every environment, as the TypeScript app does.
    config.logger = ActiveSupport::Logger.new($stdout)
  end
end
