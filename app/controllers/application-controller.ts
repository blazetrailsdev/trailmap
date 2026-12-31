import { ActionController } from "@blazetrails/actionpack";
import { include } from "@blazetrails/activesupport";
import type { User } from "../models/user.ts";
import { ActionLog } from "./concerns/action-log.ts";
import { Viewer } from "./concerns/viewer.ts";

type RouteHelper = (...args: unknown[]) => string;

export class ApplicationController extends ActionController.Base {
  static {
    include(this, ActionLog);
    include(this, Viewer);
  }

  /** Devise's, for the `users` scope config/routes.ts draws. */
  declare currentUser: () => Promise<User | null>;

  // The route helpers controllers call, installed when config/routes.ts draws.
  declare rfcsPath: RouteHelper;
  declare rfcPath: RouteHelper;
  declare rfcRefinementsPath: RouteHelper;
  declare rfcStoriesPath: RouteHelper;
  declare rfcSessionPath: RouteHelper;
  declare storyPath: RouteHelper;
  declare backlogPath: RouteHelper;
  declare searchPath: RouteHelper;
  declare auditsPath: RouteHelper;
  declare auditPath: RouteHelper;
  declare deploysPath: RouteHelper;
  declare releasesPath: RouteHelper;
  declare releasePath: RouteHelper;
  declare releasesScreenPath: RouteHelper;
  declare releasesLogPath: RouteHelper;
  declare sessionsPath: RouteHelper;
  declare sessionsTranscriptPath: RouteHelper;
  declare repoCodePath: RouteHelper;
  declare repoIssuesPath: RouteHelper;
  declare repoPullsPath: RouteHelper;
  declare repoActionsPath: RouteHelper;
  declare repoProjectsPath: RouteHelper;
  declare repoWikiPath: RouteHelper;
  declare repoPulsePath: RouteHelper;
  declare repoSettingsPath: RouteHelper;
  declare pushTestPath: RouteHelper;
  declare logPath: RouteHelper;
  declare packagesPath: RouteHelper;
}
