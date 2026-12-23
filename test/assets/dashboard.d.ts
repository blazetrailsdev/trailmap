// dashboard.js is plain browser JavaScript, served as is; it exports nothing.
declare module "*/app/assets/javascripts/dashboard.js" {}

// pane.js too: page code that exports nothing.
declare module "*/app/assets/javascripts/pane.js" {}

// audits.js too: page code that exports nothing.
declare module "*/app/assets/javascripts/audits.js" {}

// application.js: the layout's Turbo Drive script, and what it does before a render.
declare module "*/app/assets/javascripts/application.js" {
  export function rekeyModuleScripts(body: Element, base?: string, preview?: boolean): void;
}

// external-prs.js: the DOM test imports it only to boot it.
declare module "*/app/assets/javascripts/external-prs.js" {}

// fleet-memory.js: what the dashboard keeps across Turbo visits.
declare module "*/app/assets/javascripts/fleet-memory.js" {
  export const memory: { answers: Map<string, { body: unknown; started: number; at: number }>; ctx: unknown; reviewersAt: number };
}

// dashboard.js under a Drive render's fresh query: the same page code, run again.
declare module "*/app/assets/javascripts/dashboard.js?turbo=2" {}
declare module "*/app/assets/javascripts/dashboard.js?turbo=3" {}
declare module "*/app/assets/javascripts/dashboard.js?turbo=4" {}

// page-life.js: the revisit test ends a run as a Drive render does, and
// parity-draw.test.ts ends one while the chart's data is in flight.
declare module "*/app/assets/javascripts/page-life.js" {
  export function endAll(): void;
  export function pageLife(): import("../../vendor/ringo/parity-draw.js").ParityLife & { end(): void };
}

// rfc-session.js too: the Session tab's page code, imported only to boot it.
declare module "*/app/assets/javascripts/rfc-session.js" {}

// release-live.js: the release run page's live parts, tested apart from releases.js.
declare module "*/app/assets/javascripts/release-live.js" {
  export const opens: (state: string) => boolean;
  export function toBottom(details: Element): void;
  export function patchStep(li: Element, fresh: Element): void;
  export function pollAction(live: Element | null, fresh: Element | null): "keep" | "reload" | "patch";
  export function patchLive(live: Element, fresh: Element): void;
  export function loadPlan(plan: HTMLElement, start: HTMLButtonElement, fetch: (url: string, init?: RequestInit) => Promise<Response>, version?: string): Promise<void>;
  export const duration: (seconds: number) => string;
  export function patchHead(head: Element | null, fresh: Element | null): void;
  export function tickElapsed(head: Element, now?: () => number): () => void;
  export function supersedePlan(plan: HTMLElement): void;
  export function tickClocks(root: ParentNode, serverNow: () => number): void;
  export function serverClock(serverNow: number, now?: () => number): (() => number) & { at(server: number): void };
  export function mountReleasePane(
    screen: HTMLElement,
    options: { life: unknown; card: HTMLDetailsElement; notice: HTMLElement | null; storiesPath?: string },
  ): unknown;
}

// header-search.js: the header's search modal.
declare module "*/app/assets/javascripts/header-search.js" {
  export const HEADER_SEARCH_MAX: number;
  export const SEARCH_KINDS: [string, string][];
  export function searchRows(html: string, max?: number): { rows: string[]; kinds: string[]; count: string; empty: string };
  export function markMatches(root: Element, query: string): void;
  export function draw(dialog: Element): void;
  export function installHeaderSearch(root?: Document): void;
  export function run(dialog: Element, fetcher?: typeof fetch): Promise<void>;
}

/** Imported for its effects: test/assets/releases-dialog-dom.test.ts. */
declare module "*/app/assets/javascripts/releases.js" {}
