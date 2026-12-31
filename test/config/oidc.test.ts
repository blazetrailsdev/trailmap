import { afterEach, describe, expect, it } from "vitest";
import { isOidcConfigured, oidcClient } from "../../config/oidc.ts";
import { setX } from "../support/config-x.ts";
import { signInDisabled, signInEnabled } from "../support/sign-in.ts";

afterEach(signInDisabled);

describe("the OpenID Connect settings", () => {
  it("are not a client with nothing set, or with any one blank", () => {
    expect(isOidcConfigured()).toBe(false);
    for (const key of ["issuer", "clientId", "clientSecret", "redirectUri"]) {
      signInEnabled();
      setX("oidc", key, " ");
      expect(isOidcConfigured()).toBe(false);
      expect(() => oidcClient()).toThrow(/OIDC_/);
    }
  });

  it("are read trimmed", () => {
    signInEnabled();
    setX("oidc", "issuer", " https://auth.example.com/\n");
    expect(isOidcConfigured()).toBe(true);
    expect(oidcClient()).toEqual({
      issuer: "https://auth.example.com/",
      clientId: "trailmap",
      clientSecret: "test",
      redirectUri: "http://localhost/users/auth/authelia/callback",
    });
  });
});
