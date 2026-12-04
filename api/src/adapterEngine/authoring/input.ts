import { createHash } from "node:crypto";
import { canonicalJson } from "../canonicalJson.js";
import { DefinitionError, limits } from "../limits.js";
import { checkJson } from "../schema.js";
import { validateDefinition } from "../validate.js";
import type { PreviewInput } from "../types.js";

export class AuthoringError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409 | 413 | 422 | 429 | 502, message: string) {
    super(message);
  }
}
export const unavailable = () => new AuthoringError(404, "Proposal or definition unavailable");
export const conflict = () => new AuthoringError(409, "Proposal revision or receipt conflict");
export function invalid(message: string): never { throw new AuthoringError(400, message); }

export function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(k => !keys.includes(k))) invalid("Unexpected authoring input");
  return value as Record<string, unknown>;
}
export function uuid(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) invalid("Expected UUID");
  return value.toLowerCase();
}
export function revision(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value >= 2147483647) invalid("Invalid base revision");
  return value;
}
export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
export function boundedJson(value: unknown, bytes: number) {
  const json = canonicalJson(value);
  if (Buffer.byteLength(json) > bytes) throw new AuthoringError(413, "Authoring data too large");
  JSON.stringify(value, databaseValue);
  return json;
}
// PostgreSQL jsonb cannot store NUL or unpaired UTF-16 surrogates.
export function databaseValue(key: string, value: unknown) {
  if (!databaseText(key) || (typeof value === "string" && !databaseText(value))) invalid("Invalid text in authoring data");
  return value;
}
export function candidate(value: unknown) {
  try {
    const definition = validateDefinition(value);
    const json = boundedJson(definition, 256 * 1024);
    return { definition, json, digest: sha256(json) };
  } catch (err) {
    if (err instanceof DefinitionError) invalid(err.message);
    throw err;
  }
}
const databaseText = (s: string) => !s.includes("\0") && !/[\uD800-\uDFFF]/u.test(s);
function string(value: unknown, limit: number) {
  return typeof value === "string" && Buffer.byteLength(value) <= limit && databaseText(value);
}
function sample(value: unknown): PreviewInput {
  const row = object(value, ["kind", "sender", "subject", "receivedAt", "baseUrl", "body", "url"]);
  if (row.kind === "crawler") {
    object(row, ["kind", "url", "body"]);
    if (!string(row.url, limits.value) || !string(row.body, limits.bodyBytes)) invalid("Invalid recorded crawler response");
  } else {
    object(row, ["kind", "sender", "subject", "receivedAt", "body", "baseUrl"]);
    if (row.kind !== "newsletter" || !string(row.sender, 256) || !string(row.subject, 1024) ||
      (row.receivedAt !== undefined && !string(row.receivedAt, 64)) ||
      (row.baseUrl !== undefined && !string(row.baseUrl, limits.value)) ||
      (row.body !== undefined && !string(row.body, limits.bodyBytes))) invalid("Invalid newsletter sample");
  }
  return row as PreviewInput;
}
export interface Samples { positive: PreviewInput[]; negative: PreviewInput[]; now: number }
export function fixtures(value: unknown) {
  try { checkJson(value, "/samples", 4, 160, limits.bodyBytes); }
  catch (err) { if (err instanceof DefinitionError) invalid("Invalid or oversized samples"); throw err; }
  const fields = object(value, ["positive", "negative", "now"]);
  const group = (v: unknown) => {
    if (!Array.isArray(v) || v.length < 1 || v.length > 8) invalid("Expected 1 to 8 samples in each group");
    return v.map(sample);
  };
  const now = fields.now ?? 0;
  if (typeof now !== "number" || !Number.isSafeInteger(now) || !Number.isFinite(new Date(now).getTime())) invalid("Invalid sample clock");
  const samples: Samples = { positive: group(fields.positive), negative: group(fields.negative), now };
  const json = boundedJson(samples, 256 * 1024);
  return { samples, json, digest: sha256(json) };
}
