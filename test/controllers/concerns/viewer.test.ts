import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Owner } from "../../../app/models/owner.ts";
import { Viewer, viewerOf, type ViewerHost } from "../../../app/controllers/concerns/viewer.ts";
import type { User } from "../../../app/models/user.ts";
import { signInDisabled, signInEnabled } from "../../support/sign-in.ts";
import {
  connectHubTestDatabase,
  HUB_SETUP_TIMEOUT,
  hasHubTestDatabase,
  releaseHubTestDatabase,
} from "../../support/hub-schema.ts";

/** A controller whose request carries `Remote-User`, as Authelia's proxy sets it, and whose Devise session is `login`'s. */
function host(remoteUser?: string, login?: string) {
  const signedOut: string[] = [];
  return {
    request: { getHeader: (key: string) => (key === "HTTP_REMOTE_USER" ? remoteUser : undefined) },
    currentUser: async () => (login === undefined ? null : ({ login } as User)),
    signedOut,
    signOut: async (scope: unknown) => signedOut.push(String(scope)) > 0,
  } satisfies ViewerHost & Record<string, unknown>;
}

afterEach(signInDisabled);

describe("viewerOf, anonymous", () => {
  it("is nobody for a request with no Remote-User, as on loopback", async () => {
    expect(await viewerOf(host())).toBeNull();
  });

  it("is nobody for a blank Remote-User", async () => {
    expect(await viewerOf(host("   "))).toBeNull();
  });
});

describe("the Devise session and Remote-User", () => {
  const ended = async (h: ReturnType<typeof host>) => {
    await Viewer._endAnotherPersonsSession.call(h);
    return h.signedOut;
  };

  it("ends a session that is not the person Authelia let through", async () => {
    signInEnabled();
    expect(await ended(host("grace", "ada"))).toEqual(["user"]);
  });

  it("keeps their own, whatever its case, and any session on loopback", async () => {
    signInEnabled();
    expect(await ended(host(" Ada ", "ada"))).toEqual([]);
    expect(await ended(host(undefined, "ada"))).toEqual([]);
    expect(await ended(host("grace"))).toEqual([]);
  });

  it("does nothing where sign-in is not set up", async () => {
    expect(await ended(host("grace", "ada"))).toEqual([]);
  });
});

describe.skipIf(!hasHubTestDatabase())("viewerOf, signed in", () => {
  beforeAll(async () => {
    await connectHubTestDatabase();
    await Owner.create({ login: "viewer-test", kind: "user" });
  }, HUB_SETUP_TIMEOUT);
  // Hands the hub to the next test file; see `releaseHubTestDatabase`.
  afterAll(releaseHubTestDatabase);

  it("is the Owner whose login the proxy names, whatever its case", async () => {
    expect((await viewerOf(host("viewer-test")))?.login).toBe("viewer-test");
    expect((await viewerOf(host(" Viewer-Test ")))?.login).toBe("viewer-test");
  });

  it("is the Owner the Devise session names, and not Remote-User's, once sign-in is set up", async () => {
    signInEnabled();
    expect((await viewerOf(host(undefined, "Viewer-Test")))?.login).toBe("viewer-test");
    expect(await viewerOf(host("viewer-test"))).toBeNull();
  });

  it("is nobody for a signed-in user the hub does not know", async () => {
    expect(await viewerOf(host("stranger"))).toBeNull();
    signInEnabled();
    expect(await viewerOf(host(undefined, "stranger"))).toBeNull();
  });
});
