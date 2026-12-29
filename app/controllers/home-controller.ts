import { ApplicationController } from "./application-controller.ts";
import { Owner } from "../models/owner.ts";
import { hasHubDatabase } from "../../config/database.ts";

export class HomeController extends ApplicationController {
  /**
   * The landing page. It lists the hub's owners, so the owner/repository
   * hierarchy is reachable without knowing an organization's name — the one
   * thing `/:owner` cannot advertise about itself.
   *
   * A process with no hub configured (the suite without Postgres) gets an empty
   * list rather than an error: this page reads a row it does not need, and it
   * was answering `/` long before the hub existed. A wrong URL or a down server
   * still raises and 500s from here; `Setting.findByKey` has the argument.
   */
  async index(): Promise<void> {
    await this.render({ locals: { owners: await ownersOrNone() } });
  }
}

async function ownersOrNone(): Promise<Owner[]> {
  return hasHubDatabase() ? await Owner.order("login").toArray() : [];
}
