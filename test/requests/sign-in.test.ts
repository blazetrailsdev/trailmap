import { ActionController } from "@blazetrails/actionpack";
import { IntegrationTest } from "@blazetrails/actionpack/testing";
import { OmniAuth } from "@blazetrails/omniauth";
import { Trails } from "@blazetrails/trailties";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Owner } from "../../app/models/owner.ts";
import { Repository } from "../../app/models/repository.ts";
import { User } from "../../app/models/user.ts";
import {
  connectHubTestDatabase,
  HUB_SETUP_TIMEOUT,
  hasHubTestDatabase,
  releaseHubTestDatabase,
  truncateHub,
} from "../support/hub-schema.ts";
import { signInDisabled, signInEnabled } from "../support/sign-in.ts";

/**
 * One browser, with its own cookies. `app` is named because its default
 * overflows the stack until the alpha after 0.21 (trails#12077).
 */
class Browser extends IntegrationTest {
  override get app() {
    return Trails.application! as never;
  }
}

const START = "/users/auth/authelia";
const PRIVATE = "/ada/secrets";

/**
 * Signing in through the whole application: Devise's routes, Warden and the
 * session cookie. OmniAuth's test mode stands in for Authelia.
 */
describe.skipIf(!hasHubTestDatabase())("signing in with Authelia", () => {
  let t: Browser;

  /** What Authelia answers with next. */
  const autheliaSays = (uid: string, nickname: string | null) =>
    OmniAuth.config().addMock("authelia", { provider: "authelia", uid, info: { nickname } });

  const signIn = async (headers: Record<string, string> = {}) => {
    await t.post(START, { headers });
    expect(t.response.status).toBe(302);
    await t.get(`${START}/callback`, { headers });
  };

  const statusOf = async (path: string, headers: Record<string, string> = {}) => {
    await t.get(path, { headers });
    return t.response.status;
  };

  beforeAll(connectHubTestDatabase, HUB_SETUP_TIMEOUT);
  afterAll(releaseHubTestDatabase);

  beforeEach(async () => {
    await truncateHub();
    const ada = await Owner.create({ login: "ada", kind: "user" });
    await Repository.create({ owner_id: ada.id, name: "secrets", visibility: "private" });
    signInEnabled();
    OmniAuth.config().testMode = true;
    autheliaSays("subject-1", "ada");
    t = new Browser("sign-in");
  });

  afterEach(() => {
    signInDisabled();
    OmniAuth.config().testMode = false;
    ActionController.Base.allowForgeryProtection = false;
  });

  it("shows the owner their private repository, until they sign out", async () => {
    expect(await statusOf(PRIVATE)).toBe(404);
    await signIn();
    expect(await statusOf(PRIVATE)).toBe(200);
    expect(t.response.body).toContain('title="Signed in as ada"');
    expect(t.response.body).toContain("Successfully authenticated from Authelia account.");

    await t.delete("/users/sign-out");
    expect(t.response.status).toBe(303);
    expect(await statusOf(PRIVATE)).toBe(404);
  });

  it("keeps one user per subject, and follows a renamed login", async () => {
    await signIn();
    autheliaSays("subject-1", "ada-l");
    t = new Browser("sign-in");
    await signIn();
    expect((await User.all()).map((user) => [user.provider, user.uid, user.login])).toEqual([
      ["authelia", "subject-1", "ada-l"],
    ]);
  });

  it("refuses a person Authelia gives no username for", async () => {
    autheliaSays("subject-1", null);
    await signIn();
    expect(new URL(t.response.location!).pathname).toBe("/users/sign-in");
    expect(await statusOf("/users/sign-in")).toBe(200);
    expect(t.response.body).toContain("Could not authenticate you from Authelia");
    expect(await User.count()).toBe(0);
  });

  it("returns to the page sign-in started on, and never to another site", async () => {
    await signIn({ Referer: "http://www.example.com/rfcs?status=draft" });
    expect(t.response.location).toBe("http://www.example.com/rfcs?status=draft");

    t = new Browser("sign-in");
    await t.post(`${START}?origin=${encodeURIComponent("https://evil.example//evil.example/x")}`);
    await t.get(`${START}/callback`);
    expect(new URL(t.response.location!).host).toBe("www.example.com");
  });

  it("ends the session when Authelia lets someone else through", async () => {
    await signIn({ HTTP_REMOTE_USER: "ada" });
    expect(await statusOf(PRIVATE, { HTTP_REMOTE_USER: "ada" })).toBe(200);
    expect(await statusOf(PRIVATE, { HTTP_REMOTE_USER: "grace" })).toBe(404);
    // Ended, not hidden. A page, because a 404 is an exception that writes no
    // cookie, in Rails too; the check runs again on every request until one does.
    expect(await statusOf("/rfcs", { HTTP_REMOTE_USER: "grace" })).toBe(200);
    expect(await statusOf(PRIVATE, { HTTP_REMOTE_USER: "ada" })).toBe(404);
  });

  it("has a page of its own, without the header bar", async () => {
    expect(await statusOf("/users/sign-in")).toBe(200);
    expect(t.response.body).toContain("Sign in with Authelia");
    expect(t.response.body).not.toContain('class="nav"');
  });

  it("does not start from a link", async () => {
    expect(await statusOf(START)).toBe(404);
  });

  // `fails` until the framework is at alpha0.20: before it, Devise hands the
  // failed request to its controller as `this`, and the answer is a 404 page
  // instead of the sign-in page. The sign-in is refused either way.
  it.fails("comes back to the sign-in page from a POST without the page's token", async () => {
    OmniAuth.config().testMode = false;
    ActionController.Base.allowForgeryProtection = true;
    await t.post(START);
    expect(new URL(t.response.location!).pathname).toBe("/users/sign-in");
    expect(await User.count()).toBe(0);
  });
});
