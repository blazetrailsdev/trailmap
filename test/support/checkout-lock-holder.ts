// Run by test/models/checkout-lock.test.ts as a separate process:
// `tsx checkout-lock-holder.ts <checkout> <log> <name>` appends start/end
// lines to <log> while holding the checkout lock.
import { getFs } from "@blazetrails/ruby-compat";
import { withCheckoutLock } from "../../app/models/checkout-lock.ts";

const [dir, log, name] = (globalThis as { process?: { argv: string[] } }).process!.argv.slice(2);
await withCheckoutLock(dir!, async () => {
  await getFs().appendFile!(log!, `start ${name}\n`);
  await new Promise((resolve) => setTimeout(resolve, 700));
  await getFs().appendFile!(log!, `end ${name}\n`);
});
