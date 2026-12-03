// Cloud CI only. No installation or lifecycle scripts. Keep full results/SBOMs.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { enforceBracesPatch } from "./patch-braces.mjs";

export function blockingPackages(vulnerabilities, lock) {
  const packages = lock?.packages || {};
  const failures = [];
  for (const [name, item] of Object.entries(vulnerabilities || {})) {
    if (item?.severity !== "critical") continue;
    const nodes = Array.isArray(item.nodes) ? item.nodes : [];
    const paths = nodes.length ? nodes : Object.keys(packages).filter(path => path.split("node_modules/").pop() === name);
    const runtime = paths.some(node => {
      const pkg = packages[node];
      return pkg && !pkg.dev && !pkg.devOptional;
    });
    if (runtime) failures.push(name);
  }
  return failures;
}

function main() {
  const workspace = process.argv[2];
  if (![".", "api"].includes(workspace)) throw new Error("Expected . or api");
  // The braces registry exception is not sufficient: verify those installed bytes.
  if (workspace === ".") enforceBracesPatch();
  const lock = JSON.parse(readFileSync(resolve(workspace === "." ? "." : workspace, "package-lock.json"), "utf8"));
  const audit = spawnSync("npm", ["audit", "--json"], { cwd: workspace, encoding: "utf8", timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
  if (audit.error) throw audit.error;
  const result = JSON.parse(audit.stdout);
  if (result.error || !result.vulnerabilities || ![0, 1].includes(audit.status)) throw new Error("Dependency audit unavailable");
  writeFileSync(workspace + "/dependency-audit.json", JSON.stringify(result, null, 2));
  const sbom = spawnSync("npm", ["sbom", "--sbom-format=cyclonedx"], { cwd: workspace, encoding: "utf8", timeout: 120_000, maxBuffer: 32 * 1024 * 1024 });
  if (sbom.status !== 0 || sbom.error) throw new Error("SBOM generation failed");
  writeFileSync(workspace + "/dependency-sbom.json", sbom.stdout);
  const failures = blockingPackages(result.vulnerabilities, lock);
  console.log("Dependency audit totals:", JSON.stringify(result.metadata.vulnerabilities));
  if (failures.length) throw new Error("Critical runtime production dependencies: " + failures.join(", "));
  console.log("No critical runtime production dependencies.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
