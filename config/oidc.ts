/**
 * trailmap's OpenID Connect client at Authelia, which Devise signs people in
 * through (config/initializers/devise.ts, docs/deploy.md "Signing in").
 *
 * The `OIDC_*` variables are read once, into `config.x.oidc`
 * (config/application.ts), and this is their only reader. All four or none:
 * with any of them blank there is no sign-in, and `Remote-User` names the
 * viewer (app/controllers/concerns/viewer.ts).
 */
import { Trails } from "@blazetrails/trailties";

export interface OidcClient {
  /** Exactly as the provider spells it, a trailing slash included. */
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** `https://<host>/users/auth/authelia/callback`, as registered with the provider. */
  redirectUri: string;
}

function settings(): OidcClient {
  const x = Trails.application!.config.x.oidc;
  const read = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
  return {
    issuer: read(x.issuer),
    clientId: read(x.clientId),
    clientSecret: read(x.clientSecret),
    redirectUri: read(x.redirectUri),
  };
}

/** Whether all four settings are present, and so whether people can sign in. */
export function isOidcConfigured(): boolean {
  return Object.values(settings()).every((value) => value !== "");
}

/** The client. Raises when any of its settings is unset or blank: ask `isOidcConfigured` first. */
export function oidcClient(): OidcClient {
  if (!isOidcConfigured()) throw new Error("Sign-in is not configured: set all four OIDC_* settings (docs/deploy.md)");
  return settings();
}
