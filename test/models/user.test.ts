import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { User } from "../../app/models/user.ts";
import {
  connectHubTestDatabase,
  HUB_SETUP_TIMEOUT,
  hasHubTestDatabase,
  releaseHubTestDatabase,
  truncateHub,
} from "../support/hub-schema.ts";

const auth = (uid: string, nickname: string | null) => ({ provider: "authelia", uid, info: { nickname } });

describe.skipIf(!hasHubTestDatabase())("User.fromOmniauth", () => {
  beforeAll(connectHubTestDatabase, HUB_SETUP_TIMEOUT);
  beforeEach(truncateHub);
  afterAll(releaseHubTestDatabase);

  it("creates a person once per subject, and follows a renamed login", async () => {
    const ada = await User.fromOmniauth(auth("subject-1", "ada"));
    const renamed = await User.fromOmniauth(auth("subject-1", "ada-l"));
    const grace = await User.fromOmniauth(auth("subject-2", "grace"));
    expect(renamed.id).toBe(ada.id);
    expect(grace.id).not.toBe(ada.id);
    expect(await User.order("uid").pluck("uid", "login")).toEqual([
      ["subject-1", "ada-l"],
      ["subject-2", "grace"],
    ]);
  });

  it("answers an unsaved user with errors when there is no username", async () => {
    const user = await User.fromOmniauth(auth("subject-1", null));
    expect(user.isPersisted()).toBe(false);
    expect(user.errors.fullMessages).toEqual(["Login can't be blank"]);
    expect(await User.count()).toBe(0);
  });
});
