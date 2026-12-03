import { queryOne } from "./db.js";
import { decryptProviderKey } from "./providerKeyEncryption.js";
import { assertSafeUrl } from "./ssrf.js";

/** Shared raw REST contract. Monitoring bypasses v2's two-day cache; upstream
 * Cache-Control headers do not bypass Firecrawl's own cache. Strict BYOK
 * resolution stays with the caller, and credentials stay in the HTTP header. */
export async function scrapeFirecrawl(apiKey: string, options: {
  url: string;
  formats: Array<"markdown" | "rawHtml">;
  jsonSchema?: object | null;
  extractionPrompt?: string;
  onlyMainContent?: boolean;
}): Promise<Response> {
  const url = await assertSafeUrl(options.url);
  const formats: Array<string | { type: "json"; schema: object; prompt?: string }> = [...options.formats];
  if (options.jsonSchema) formats.push({ type: "json", schema: options.jsonSchema,
    ...(options.extractionPrompt?.trim() ? { prompt: options.extractionPrompt.trim() } : {}) });
  return fetch("https://api.firecrawl.dev/v2/scrape", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      url, formats, maxAge: 0,
      onlyMainContent: options.onlyMainContent ?? true,
    }),
  });
}

export class FirecrawlKeyRequiredError extends Error {
  provider = "firecrawl";
  credentialContext: {
    userId: string;
    keySource: "custom";
    keyId: "own-firecrawl";
    feature: string;
  };

  constructor(userId: string, feature = "firecrawl") {
    super("Firecrawl requires your own API key. Add it in Settings → AI → API Keys before using Firecrawl fetching.");
    this.name = "FirecrawlKeyRequiredError";
    this.credentialContext = {
      userId,
      keySource: "custom",
      keyId: "own-firecrawl",
      feature,
    };
  }
}

/** Strict BYOK boundary for every Firecrawl scrape. The affected user's key is
 * loaded from their private profile settings; no system or owner key exists as
 * a runtime fallback. */
export async function resolveUserFirecrawlKey(userId: string, feature = "firecrawl"): Promise<string> {
  const row = await queryOne(
    `SELECT preferences->'api_keys'->>'firecrawl' AS api_key
       FROM profiles WHERE user_id = $1`,
    [userId],
  );
  const apiKey = typeof row?.api_key === "string" ? (await decryptProviderKey(userId, "api_keys.firecrawl", row.api_key)).trim() : "";
  if (!apiKey) throw new FirecrawlKeyRequiredError(userId, feature);
  return apiKey;
}
