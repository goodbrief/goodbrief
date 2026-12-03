// Bright Data Web Unlocker client. Routes a URL through Bright Data's residential
// proxy pool (their /request REST API). Used for hosts that blanket-block known
// datacenter ASNs (AS15169 / AS13335 / AS31898 — see AGENTS.md "Blocked Sources").
//
// One zone, two response shapes:
//   fetchTextViaBrightData(url)    → string  (XML / HTML / text content)
//   fetchBinaryViaBrightData(url)  → { bytes: Buffer; contentType: string }
//
// Cost: ~$0.0015 per successful request at the entry CPM tier. Bright Data
// charges only successful responses (per their docs).

import { queryOne } from "./db.js";
import { decryptProviderKey } from "./providerKeyEncryption.js";
import { assertSafeUrl } from "./ssrf.js";

const BD_REQUEST_URL = "https://api.brightdata.com/request";

interface BDOptions {
  /** Optional country hint (e.g. "us", "ch"). Bright Data auto-picks otherwise. */
  country?: string;
  timeoutMs?: number;
}

export interface BrightDataCredential {
  apiKey: string;
  zone: string;
}

export class BrightDataKeyRequiredError extends Error {
  provider = "brightdata";
  credentialContext: {
    userId: string;
    keySource: "custom";
    keyId: "own-brightdata";
    feature: string;
  };

  constructor(userId: string, feature = "brightdata") {
    super("Bright Data requires your own API key. Add it in Settings → AI → API Keys before enabling proxy fetch.");
    this.name = "BrightDataKeyRequiredError";
    this.credentialContext = {
      userId,
      keySource: "custom",
      keyId: "own-brightdata",
      feature,
    };
  }
}

/** Strict BYOK boundary: cost-bearing proxy requests never use a shared
 * GoodBrief credential. The zone is user-scoped as well because Bright Data
 * API tokens can belong to different accounts with different zone names. */
export async function resolveUserBrightDataCredential(userId: string, feature = "brightdata"): Promise<BrightDataCredential> {
  const row = await queryOne(
    `SELECT preferences->'api_keys'->>'brightdata' AS api_key,
            preferences->'api_keys'->>'brightdata_zone' AS zone
       FROM profiles WHERE user_id = $1`,
    [userId],
  );
  const apiKey = typeof row?.api_key === "string" ? (await decryptProviderKey(userId, "api_keys.brightdata", row.api_key)).trim() : "";
  if (!apiKey) throw new BrightDataKeyRequiredError(userId, feature);
  const zone = typeof row?.zone === "string" && row.zone.trim() ? row.zone.trim() : "web_unlocker1";
  return { apiKey, zone };
}

async function bdRequest(url: string, credential: BrightDataCredential, opts: BDOptions = {}): Promise<Response> {
  const body: Record<string, unknown> = {
    zone: credential.zone,
    url: await assertSafeUrl(url),
    format: "raw",
  };
  if (opts.country) body.country = opts.country;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 45_000);
  try {
    return await fetch(BD_REQUEST_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${credential.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchTextViaBrightData(url: string, credential: BrightDataCredential, opts: BDOptions = {}): Promise<string> {
  const res = await bdRequest(url, credential, opts);
  if (!res.ok) {
    const errBody = (await res.text().catch(() => "")).slice(0, 200);
    throw new Error(`Bright Data ${res.status}${errBody ? ` — ${errBody}` : ""}`);
  }
  return await res.text();
}

export async function fetchBinaryViaBrightData(
  url: string,
  credential: BrightDataCredential,
  opts: BDOptions = {},
): Promise<{ bytes: Buffer; contentType: string }> {
  const res = await bdRequest(url, credential, opts);
  if (!res.ok) {
    const errBody = (await res.text().catch(() => "")).slice(0, 200);
    throw new Error(`Bright Data ${res.status}${errBody ? ` — ${errBody}` : ""}`);
  }
  const contentType = res.headers.get("content-type") || "application/octet-stream";
  const ab = await res.arrayBuffer();
  const bytes = Buffer.from(ab);
  // BD sometimes returns 200 with an empty body when the upstream image fetch
  // silently failed (timeout, blocked, etc.) — we previously stored those as
  // zero-byte ".bin" objects in GCS and pinned them as article thumbnails,
  // resulting in broken images in the article list. Reject these explicitly
  // so the caller's catch falls back to the RSS thumbnail or skips the article.
  if (bytes.length === 0) {
    throw new Error("Bright Data returned empty body");
  }
  if (!/^image\//i.test(contentType)) {
    throw new Error(`Bright Data returned non-image content-type: ${contentType.slice(0, 80)}`);
  }
  return { bytes, contentType };
}
