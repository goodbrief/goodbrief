import { readFile } from "node:fs/promises";

// Cloud Run fetches the latest Secret Manager version when the mounted file is
// read. Keep the existing bounded cache, never startup-only env values in prod.
export const SERVICE_SECRET_NAMES = [
  "CRON_SECRET", "EDGE_TOKEN", "SIGNUP_DECISION_KEY", "RESEND_API_KEY", "RESEND_WEBHOOK_SECRET",
  "YOUTUBE_API_KEY", "X_CLIENT_ID", "X_CLIENT_SECRET",
] as const;
const names = new Set<string>(SERVICE_SECRET_NAMES);
const SECRET_ROOT = "/etc/goodbrief-secrets";
const CACHE_TTL_MS = 5 * 60_000;
const cache = new Map<string, { value: string; exp: number }>();

/**
 * Read an explicitly mounted service credential; BYOK is NEVER resolved here.
 * Native mount access needs no SDK, token request or broad secret enumeration.
 * Missing/empty/oversized values fail closed without logging provider data.
 */
export function getSecret(name: string): Promise<string>;
export function getSecret(name: "RESEND_API_KEY", mode: "optional"): Promise<string>;
export async function getSecret(name: string, mode?: "optional"): Promise<string> {
  if (!names.has(name)) throw new Error("Unsupported service secret");
  const optionalMail = mode === "optional" && name === "RESEND_API_KEY";
  if (process.env.NODE_ENV !== "production") {
    return process.env[name] || "";
  }

  const hit = cache.get(name);
  if (hit && hit.exp > Date.now()) {
    return hit.value;
  }

  cache.delete(name);
  let value: string;
  try {
    value = await readFile(`${SECRET_ROOT}/${name}/value`, "utf8");
    if (!value.length && optionalMail) return "";
    if (!value.length || Buffer.byteLength(value, "utf8") > 65536) throw new Error();
  } catch (error) {
    if (optionalMail && (error as NodeJS.ErrnoException).code === "ENOENT") return "";
    // Do not fall back to potentially stale startup env values or old cache.
    throw new Error(`Required service secret is unavailable: ${name}`);
  }
  cache.set(name, { value, exp: Date.now() + CACHE_TTL_MS });
  return value;
}

/** Preload frequently used secrets at startup. */
export async function preloadSecrets(names: string[]): Promise<void> {
  await Promise.all(names.map((n) => getSecret(n)));
}
