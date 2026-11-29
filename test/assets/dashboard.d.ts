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
