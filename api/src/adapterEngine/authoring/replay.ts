import { extractDefinitionInput } from "../preview.js";
import type { Definition, PreviewInput } from "../types.js";
import { AuthoringError, databaseValue, type Samples } from "./input.js";

// A1 reports optional coercion failures as warnings and required failures on the rejected row.
function fieldErrors(warnings: string[], rejected: { index: number; reason: string }[]) {
  const fields: { index: number; field: string; reason: string }[] = [];
  for (const warning of warnings) {
    const match = /^Item (\d+): invalid field (\w+)$/.exec(warning);
    if (match) fields.push({ index: Number(match[1]), field: match[2], reason: "invalid" });
  }
  for (const { index, reason } of rejected) {
    const prefix = "Missing or invalid fields: ";
    if (reason.startsWith(prefix)) {
      for (const field of reason.slice(prefix.length).split(", ")) fields.push({ index, field, reason: "missingOrInvalid" });
    }
  }
  return fields;
}

export function replaySamples(definition: Definition, samples: Samples) {
  const clock = { now: () => samples.now };
  // Include the enclosing object and the commas between sample reports.
  let bytes = Buffer.byteLength(JSON.stringify({ positive: [], negative: [], passed: false }))
    + samples.positive.length + samples.negative.length - 2;
  function replay(input: PreviewInput, negative: boolean) {
    // A crawler sample's body is the recorded GET response. Preview has no transport.
    const { result: { items, rejected, warnings, outcome } } = extractDefinitionInput(definition, input, { clock });
    const recognized = outcome === "matchedEmpty" || items.length > 0;
    const passed = negative ? !items.length && !warnings.length && !rejected.length : recognized;
    const report = { items, rejected, warnings, fieldErrors: fieldErrors(warnings, rejected), outcome: outcome ?? "unmatched", passed };
    bytes += Buffer.byteLength(JSON.stringify(report, databaseValue));
    if (bytes > 1024 * 1024) throw new AuthoringError(413, "Combined preview result too large");
    return report;
  }
  const positive = samples.positive.map(input => replay(input, false));
  const negative = samples.negative.map(input => replay(input, true));
  return { positive, negative, passed: positive.every(r => r.passed) && negative.every(r => r.passed) };
}
