import type { ActionController } from "@blazetrails/actionpack";
import { included } from "@blazetrails/activesupport";
import { isOidcConfigured } from "../../../config/oidc.ts";
import { Owner } from "../../models/owner.ts";
import type { User } from "../../models/user.ts";

/** What `viewerOf` reads off a controller: the request, and Devise's `current_user`. */
export interface ViewerHost {
  request: { getHeader(key: string): unknown };
  currentUser(): Promise<User | null>;
}

type SessionHost = ViewerHost & Pick<ActionController.Base, "signOut">;

/** The user Authelia's proxy signed in, or "" on loopback, where nginx is not in the path. */
function remoteUser(host: Pick<ViewerHost, "request">): string {
  return String(host.request.getHeader("HTTP_REMOTE_USER") ?? "").trim();
}

/**
 * Who is looking at the page: an `Owner`, or `null` for nobody in particular.
 *
 * With an OpenID Connect client configured (config/oidc.ts), it is whoever
 * signed in through Devise, and `Remote-User` alone makes nobody a viewer.
 *
 * Without one, it is `Remote-User`. Every request from off the box comes
 * through dokku's nginx, where Authelia authenticates it (`dokku sso:protect`,
 * docs/deploy.md) and the proxy sets that header with `proxy_set_header`,
 * which REPLACES whatever the client sent, so it cannot be forged through the
 * only door a stranger has.
 *
 * Either way the viewer is the `Owner` whose login is the person's Authelia
 * username. Anonymous, and so reading public repositories only, is everything
 * else, a signed-in person with no `Owner` row included. A request on the box
 * can put any name in the header, and that is not a hole this closes: whoever
 * is on the box can read both databases outright.
 */
export async function viewerOf(host: ViewerHost): Promise<Owner | null> {
  const login = isOidcConfigured() ? ((await host.currentUser())?.login ?? "") : remoteUser(host);
  return login === "" ? null : Owner.findByLogin(login);
}

/**
 * `Viewer`, the constant Zeitwerk requires this file to define (RFC 0213).
 *
 * Including it ends a Devise session that belongs to someone other than the
 * person Authelia let through. The session is trailmap's own cookie, so it
 * outlives an Authelia sign-out: without this, the next person to sign in to
 * Authelia in that browser would read trailmap as the last one.
 */
export const Viewer = {
  [included](base: typeof ActionController.Base): void {
    base.beforeAction(":_endAnotherPersonsSession");
  },

  async _endAnotherPersonsSession(this: SessionHost): Promise<void> {
    const remote = remoteUser(this);
    if (!isOidcConfigured() || remote === "") return;
    const user = await this.currentUser();
    if (user != null && user.login.toLowerCase() !== remote.toLowerCase()) await this.signOut("user");
  },
};
