import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import golden from "./fixtures/e2e.expected.json" with { type: "json" };

interface Result { fixture: string; items: number; identityKeys: number; articles: number; outcome: string }
type Scenario = keyof typeof golden;
const report: Partial<Record<Scenario, Result[]>> = {};

export function record(scenario: Scenario, result: Result) {
  (report[scenario] ??= []).push(result);
}
export function verifyScenario(scenario: Scenario) {
  expect(report[scenario], scenario).toEqual(golden[scenario]);
}
export async function writeReport() {
  const path = join(await mkdtemp(join(tmpdir(), "adapter-parity-")), "report.json");
  await writeFile(path, JSON.stringify(report, null, 2) + "\n");
  console.info("Adapter parity report", path);
}
