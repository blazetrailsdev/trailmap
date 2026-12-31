import { Devise } from "@blazetrails/devise";
import { OmniAuth } from "@blazetrails/omniauth";
import "@blazetrails/omniauth-openid-connect";
import { Trails } from "@blazetrails/trailties";
import { isOidcConfigured, oidcClient } from "../oidc.ts";

// Devise signs people in through Authelia's OpenID Connect provider and no
// other way: `User` is `omniauthable` only, so there is no password here.
//
// The suite registers a client of its own, so the routes and the middleware
// are there to test. It never calls the provider (OmniAuth's test mode).
const TEST_CLIENT = {
  issuer: "https://auth.example.com",
  clientId: "trailmap",
  clientSecret: "test",
  redirectUri: "http://localhost/users/auth/authelia/callback",
};
const configured = isOidcConfigured();

const settings = Object.values(Trails.application!.config.x.oidc.toH() as Record<string, unknown>);
if (!configured && settings.some((value) => value)) {
  Trails.logger?.warn("Only some of the OIDC_* settings are set, so nobody can sign in (see docs/deploy.md)");
}

Devise.setup((config) => {
  // As `devise:install` writes them: Turbo follows a redirect from a DELETE
  // only when it is a 303, and renders a refused form only when it is a 422.
  config.responder.errorStatus = ":unprocessable_content";
  config.responder.redirectStatus = ":see_other";

  if (!configured && !Trails.env.isTest()) return;
  const client = configured ? oidcClient() : TEST_CLIENT;
  // Never the request's Host header, which the client chooses.
  OmniAuth.config().fullHost = new URL(client.redirectUri).origin;
  config.omniauth("openid_connect", {
    // Names the routes, the callback action and `User#provider`.
    name: "authelia",
    issuer: client.issuer,
    // Asked for on the first sign-in, not at boot.
    discovery: true,
    clientSigningAlg: "RS256",
    pkce: true,
    // `profile` is where `preferred_username`, the Authelia login, comes from.
    scope: ["openid", "profile"],
    // How `dokku sso:oidc:add-client` registers a client: the secret in the body.
    clientAuthMethod: "client_secret_post",
    clientOptions: { identifier: client.clientId, secret: client.clientSecret, redirectUri: client.redirectUri },
  });
});
