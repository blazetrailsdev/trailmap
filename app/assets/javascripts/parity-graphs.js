// /parity-graphs/<id>: ringo's chart engine (parity-draw.js, vendored), run
// once per Turbo Drive render with a page life that ends its resize listener,
// debounce timer and fetch on the next render.
import { pageLife } from "./page-life.js";
import { drawParity } from "./parity-draw.js";

drawParity(pageLife());
