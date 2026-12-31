import { setX } from "./config-x.ts";

const SETTINGS = {
  issuer: "https://auth.example.com",
  clientId: "trailmap",
  clientSecret: "test",
  redirectUri: "http://localhost/users/auth/authelia/callback",
};

/**
 * Set trailmap's OpenID Connect client up, as the `OIDC_*` variables do for a
 * served process. The suite starts without one, so a test that wants sign-in
 * asks for it, and undoes it with `signInDisabled` in `afterEach`.
 */
export function signInEnabled(): void {
  for (const [key, value] of Object.entries(SETTINGS)) setX("oidc", key, value);
}

export function signInDisabled(): void {
  for (const key of Object.keys(SETTINGS)) setX("oidc", key, undefined);
}
