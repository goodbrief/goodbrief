import { createRequire } from "node:module";
import type { JSDOM as Dom } from "jsdom";

const require = createRequire(import.meta.url);
let dom: typeof Dom | undefined;
/** jsdom20 is the existing locked CommonJS dependency. Loading its large inert
 * parser tree is needed for content processing, not auth or first-page reads.
 * Options/callers remain unchanged: no scripts or external resources enabled. */
export function inertDom(): typeof Dom {
  return dom ??= (require("jsdom") as typeof import("jsdom")).JSDOM;
}
