import { entry, localRegistry, type Catalogue } from "./localRegistry.js";
import { compileResolver } from "./resolveRedirects.js";
export { compileHelper } from "./localRegistry.js";

export const registry: Catalogue = {
  resolveRedirects: entry("resolveRedirects", (p, path, network) => ({ kind: "network", run: compileResolver(p, path, network) })),
  ...localRegistry,
};
