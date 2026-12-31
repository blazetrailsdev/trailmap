import { OmniauthCallbacksController as DeviseOmniauthCallbacksController } from "@blazetrails/devise/app/controllers/devise/omniauth-callbacks-controller.js";
import { User, type OmniauthIdentity } from "../../models/user.ts";

/** Where Authelia sends a person back to: one action, named after the provider (config/initializers/devise.ts). */
export class OmniauthCallbacksController extends DeviseOmniauthCallbacksController {
  declare signInAndRedirect: (user: User, options: { event: string }) => Promise<void>;
  declare storeLocationFor: (scope: string, location: string) => Promise<void>;
  declare newUserSessionPath: () => string;

  static {
    // OmniAuth calls this in place of a sign-in it refused, a POST with no
    // token included. It only redirects.
    this.skipForgeryProtection({ only: ["failure"] });
  }

  async authelia(): Promise<void> {
    const env = this.request.env as Record<string, unknown>;
    const user = await User.fromOmniauth(env["omniauth.auth"] as OmniauthIdentity);
    if (!user.errors.isEmpty()) {
      await this.setFlashMessage("alert", "failure", { kind: "Authelia", reason: user.errors.fullMessages.join(", ") });
      await this.redirectTo(this.newUserSessionPath());
      return;
    }

    // Back to the page they pressed "Sign in" on. Devise stores only the path,
    // so an `origin` naming another site cannot send them there.
    const origin = env["omniauth.origin"];
    if (typeof origin === "string" && !origin.includes(this.newUserSessionPath())) {
      await this.storeLocationFor("user", origin);
    }
    await this.setFlashMessage("notice", "success", { kind: "Authelia" });
    await this.signInAndRedirect(user, { event: "authentication" });
  }

  /** Named here because Devise's own `newSessionPath` exists only for a model with a password. */
  protected override afterOmniauthFailurePathFor(_scope: string): string {
    return this.newUserSessionPath();
  }
}
