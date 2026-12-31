// Defines `devise` on Active Record. Here and not in the initializer: the gate
// and other scripts load the models without booting the application.
import "@blazetrails/devise";
import { Hub } from "./hub.ts";

/** What `User.fromOmniauth` reads off OmniAuth's auth hash. */
export interface OmniauthIdentity {
  provider: string;
  uid: string;
  info: { nickname?: string | null };
}

/**
 * A person who has signed in through Authelia, and so Devise's `user` scope.
 *
 * `uid` is the provider's stable subject and the key. `login` is their Authelia
 * username, refreshed on every sign-in because it can be renamed. It is what
 * matches them to an `Owner`, as `Remote-User` does (concerns/viewer.ts).
 *
 * No password and no email: Authelia keeps both.
 */
export class User extends Hub {
  /** Devise's macro, which its Active Record adapter defines without a type. */
  declare static devise: (...modules: string[]) => void;

  declare provider: string;
  declare uid: string;
  declare login: string;

  static {
    this.devise("omniauthable");
    this.validates("provider", { presence: true });
    this.validates("uid", { presence: true, uniqueness: { scope: "provider" } });
    this.validates("login", { presence: true });
  }

  /** The user an auth hash names, created or renamed to match it; unsaved, with errors, when it has no username. */
  static async fromOmniauth(auth: OmniauthIdentity): Promise<User> {
    const user = await User.findOrInitializeBy({ provider: auth.provider, uid: auth.uid });
    await user.update({ login: auth.info.nickname ?? "" });
    return user;
  }
}
