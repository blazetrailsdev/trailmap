import { afterEach, describe, expect, it } from "vitest";
import { oidcClient } from "../../config/oidc.ts";
import { setX } from "../support/config-x.ts";
import { signInDisabled, signInEnabled } from "../support/sign-in.ts";

afterEach(signInDisabled);

describe("oidcClient", () => {
  it("is null with nothing set, and with any one setting blank", () => {
    expect(oidcClient()).toBeNull();
    for (const key of ["issuer", "clientId", "clientSecret", "redirectUri"]) {
      signInEnabled();
      setX("oidc", key, " ");
      expect(oidcClient()).toBeNull();
    }
  });

  it("reads the four settings, trimmed", () => {
    signInEnabled();
    setX("oidc", "issuer", " https://auth.example.com/\n");
    expect(oidcClient()).toEqual({
      issuer: "https://auth.example.com/",
      clientId: "trailmap",
      clientSecret: "test",
      redirectUri: "http://localhost/users/auth/authelia/callback",
    });
  });
});
