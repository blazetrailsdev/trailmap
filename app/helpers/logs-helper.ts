/** What `/log` says about one action: a sentence, what it acted on, and what was said. */
export interface ActionDescription {
  /** The sentence, without its subject: "Sent a message to". */
  verb: string;
  /** What it acted on, shown as a link when there is a page for it. */
  subject: { label: string; href: string | null } | null;
  /** Text the action carried — a message, a reason, a note — shown as a quote. */
  quote: string | null;
}

/** The shape of a `UiAction` row this helper reads. */
interface Row {
  controller: string;
  action: string;
  params: Record<string, unknown>;
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** The first of `keys` the params carry as non-blank text. */
function said(params: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) if (text(params[key])) return text(params[key]);
  return null;
}

/** The keys a `fleet#keys` request pressed: always an array (`paneKeysProblem`), joined. */
function pressed(keys: unknown): string | null {
  const names = (Array.isArray(keys) ? keys : [keys]).map(text).filter(Boolean);
  return names.length > 0 ? names.join(" ") : null;
}

const story = (id: string) => (id ? { label: id, href: `/story/${encodeURIComponent(id)}` } : null);
const rfc = (id: string) => (id ? { label: `RFC ${id}`, href: `/rfc/${encodeURIComponent(id)}` } : null);
const pane = (id: string) => (id ? { label: `pane %${id}`, href: `/panes/${encodeURIComponent(id)}` } : null);

/** `/fleet/control/<path>`'s buttons, in words. */
const FLEET_CONTROL_VERBS: Readonly<Record<string, string>> = {
  "merge-pr": "Merged",
  "spawnloop/dismiss": "Dismissed a spawn for",
  "spawnloop/dismiss-failed": "Dismissed the failed spawns",
  "spawnloop/config": "Changed the spawn loop's settings",
  "spawnloop/skip": "Skipped in the spawn loop",
  "spawnloop/spawn-now": "Spawned a worker now",
  "ci-fixer/spawn": "Spawned the CI fixer",
  "reviewer/assign": "Assigned a reviewer to",
  "worker/spawn": "Spawned a worker for",
  broadcast: "Broadcast a message to every agent",
  drain: "Toggled drain on the fleet",
  "drain-one": "Drained",
  "poke-stalled": "Poked the stalled agents",
  "cancel-cleanup": "Cancelled a cleanup",
  "ask/answer": "Answered an agent's question",
  "reviewer/config": "Changed the loop's models",
  "reviewer/drain-codex": "Drained the Codex reviewers",
  "reviewer/drain-claude": "Drained the Claude reviewers",
  pause: "Toggled the spawn loop's pause",
  "refresh-usage": "Refreshed usage",
  "agent/setup": "Set up the agent",
  "claude-status": "Rechecked status.claude.com",
  "github-status": "Rechecked githubstatus.com",
  "codex-status": "Rechecked status.openai.com",
  "spawnloop/rfc-batch-spawn": "Spawned a batch worker for",
  "spawnloop/rfc-refine": "Started a refine of",
  "spawnloop/dashboard-spawn": "Spawned a worker from the dashboard",
  "spawnloop/story-spawn": "Spawned a worker for",
  "external-review/start": "Started a review of",
  "api/pr-trust": "Trusted",
  "external-review/forward": "Forwarded a review of",
  "release/start": "Started a release",
  "release/tag": "Tagged a release by hand",
  "release/resume": "Resumed a release run",
};

function pullRequest(params: Record<string, unknown>) {
  const pr = text(params.pr) || (typeof params.pr === "number" ? String(params.pr) : "");
  if (!pr) return null;
  const repo = text(params.repo);
  const label = repo ? `${repo}#${pr.replace(/^.*#/, "")}` : pr.includes("#") ? pr : `#${pr}`;
  return { label, href: null };
}

function fleetControl(params: Record<string, unknown>): ActionDescription {
  const path = text(params.path);
  let verb = FLEET_CONTROL_VERBS[path] ?? `Pressed “${path || "a fleet control"}”`;
  if (path === "broadcast" && text(params.target) && text(params.target) !== "all") verb = "Broadcast a message to the CI-red agents";
  const mode = text(params.mode);
  const subject =
    // `id` is a story only for story-spawn; elsewhere it is ringo's own id
    // (a question, a review item) and names nothing with a page here.
    rfc(text(params.slug)) ?? pullRequest(params) ?? (path === "spawnloop/story-spawn" ? story(text(params.id)) : null) ??
    pane(text(params.pane).replace(/^%/, "")) ??
    (text(params.owner) && text(params.repo) ? { label: `${text(params.owner)}/${text(params.repo)}`, href: null } : null) ??
    (text(params.branch) ? { label: text(params.branch), href: null } : null) ??
    (text(params.agent) ? { label: text(params.agent), href: null } : null) ??
    (path === "agent/setup" && text(params.name) ? { label: text(params.name), href: null } : null) ??
    (text(params.version) ? { label: text(params.version), href: `/releases/${encodeURIComponent(text(params.version))}` } : null);
  return {
    verb: path === "spawnloop/rfc-refine" && mode === "sunset" ? "Started a sunset of" : verb,
    subject,
    quote: said(params, "text", "message", "answer", "note", "focus"),
  };
}

/** Spelled out rather than `toLocaleDateString`, whose punctuation varies with the ICU build: Ruby's `%A, %-d %B`. */
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export const LogsHelper = {
  /**
   * One logged action in words. Every page action has a sentence here; one
   * that does not yet reads as its `controller#action`, so a new button is
   * logged legibly, if plainly, before anyone writes its sentence.
   */
  describeAction(row: Row): ActionDescription {
    const p = row.params ?? {};
    const id = text(p.id);
    // snake_case, as the Rails twin names its actions: both apps write this table.
    switch (`${row.controller}#${row.action.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}`) {
      case "fleet#message":
        return { verb: "Sent a message to", subject: pane(id), quote: said(p, "text") };
      case "fleet#keys":
        return { verb: `Pressed ${pressed(p.keys) ?? "keys"} in`, subject: pane(id), quote: null };
      case "fleet#control":
        return fleetControl(p);
      case "rfc_sessions#create":
        // The same POST with no text starts the session.
        return said(p, "text") === null
          ? { verb: "Started the session for", subject: rfc(id), quote: null }
          : { verb: "Messaged the session for", subject: rfc(id), quote: said(p, "text") };
      case "rfc_pages#move":
        return { verb: `Moved to ${said(p, "status") ?? "a new status"}:`, subject: rfc(id), quote: said(p, "reason") };
      case "rfc_pages#priority": {
        const priority = said(p, "priority");
        return { verb: priority && priority !== "clear" ? `Set priority P${priority} on` : "Cleared the priority of", subject: rfc(id), quote: null };
      }
      case "rfc_pages#ready_drafts":
        return { verb: "Marked every draft ready in", subject: rfc(id), quote: null };
      case "story_pages#mark_ready":
        return { verb: "Marked ready:", subject: story(id), quote: null };
      case "story_pages#back_to_draft":
        return { verb: "Sent back to draft:", subject: story(id), quote: null };
      case "story_pages#top_queue":
        return { verb: "Moved to the top of the queue:", subject: story(id), quote: null };
      case "story_pages#block_story":
        return { verb: "Blocked", subject: story(id), quote: said(p, "reason") };
      case "story_pages#close_story":
        return { verb: "Closed", subject: story(id), quote: said(p, "reason") };
      case "story_pages#release_claim":
        return { verb: "Released the claim on", subject: story(id), quote: null };
      case "repo_settings#update": {
        const repo = [text(p.owner), text(p.repo)].filter(Boolean).join("/");
        return { verb: "Changed the settings of", subject: repo ? { label: repo, href: `/${repo}/settings` } : null, quote: null };
      }
      case "push_tests#deliver":
        return { verb: "Sent a test push notification", subject: null, quote: null };
      case "release_subscriptions#create":
        return { verb: "Turned on release notifications in a browser", subject: null, quote: null };
      case "release_subscriptions#destroy":
        return { verb: "Turned off release notifications in a browser", subject: null, quote: null };
      case "mail_tests#deliver":
        return { verb: "Sent a test email", subject: null, quote: null };
      case "mail_tests#enqueue":
        return { verb: "Enqueued a job that fails, to test the failure mail", subject: null, quote: null };
      default:
        return { verb: `${row.controller}#${row.action}`, subject: null, quote: said(p, "text", "message", "reason") };
    }
  },

  /** Whether the action did what was asked: any 2xx, or a 3xx back to the page. */
  actionSucceeded(status: number | null): boolean {
    return status !== null && status < 400;
  },

  /** "Today", "Yesterday", or "Tuesday, 8 December" — the heading above a day's actions, in UTC. */
  actionDay(iso: string, now: Date = new Date()): string {
    const at = new Date(iso);
    const day = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    const days = Math.round((day(now) - day(at)) / 86_400_000);
    if (days === 0) return "Today";
    if (days === 1) return "Yesterday";
    const date = `${WEEKDAYS[at.getUTCDay()]}, ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}`;
    return at.getUTCFullYear() === now.getUTCFullYear() ? date : `${date} ${at.getUTCFullYear()}`;
  },

  /** "just now", "4m ago", "3h ago", "2d ago". */
  actionAgo(iso: string, now: Date = new Date()): string {
    const seconds = Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / 1000));
    if (seconds < 60) return "just now";
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
    return `${Math.floor(seconds / 86_400)}d ago`;
  },
};
