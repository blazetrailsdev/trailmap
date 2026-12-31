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

/** The client, or null when any of its four settings is unset or blank. */
export function oidcClient(): OidcClient | null {
  const x = Trails.application!.config.x.oidc;
  const [issuer, clientId, clientSecret, redirectUri] = [x.issuer, x.clientId, x.clientSecret, x.redirectUri].map(
    (value) => (typeof value === "string" ? value.trim() : ""),
  );
  if (!issuer || !clientId || !clientSecret || !redirectUri) return null;
  return { issuer, clientId, clientSecret, redirectUri };
}
