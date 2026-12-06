import { validateControl, type Schema } from "../../lib/mcpControlSchema.js";
import { assertSafeUrl, SsrfError } from "../../lib/ssrf.js";
import { databaseText } from "../../lib/controlCharacters.js";
import { AuthoringError } from "../authoring/mcp.js";
import { createInput, crawlUrl } from "./schemas.js";

export function validate<T>(input: unknown, schema: Schema): T {
  try { validateControl(input, schema); }
  catch { throw new AuthoringError(400, "Invalid classifieds arguments. Check required fields, types and limits."); }
  return input as T;
}

export function createFields(input: unknown) {
  return validate<{ title: string; category?: string; kind: "crawl" | "email"; url?: string }>(input, createInput);
}

export async function checkCrawlUrl(value: unknown) {
  const url = validate<string>(value, crawlUrl);
  if (!databaseText(url)) throw new AuthoringError(400, "Invalid crawler URL");
  try { await assertSafeUrl(url); }
  catch (err) {
    if (err instanceof SsrfError) throw new AuthoringError(400, "Crawler URL must resolve to a public HTTPS destination");
    throw err;
  }
}

export async function sourceInput(input: unknown) {
  const args = createFields(input);
  if (!databaseText(args.title) || !databaseText(args.category ?? "")) throw new AuthoringError(400, "Invalid source text");
  if (args.kind === "crawl") await checkCrawlUrl(args.url);
  return { ...args, title: args.title.trim() };
}
