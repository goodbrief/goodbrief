// Caches images from hosts that block our Cloud Run egress (AS15169) by routing
// them through Bright Data once on insert and storing the bytes in our existing
// GCS bucket. Subsequent reads come from GCS direct (no Bright Data cost).
//
// Pattern: SHA-1 the source URL → cached-images/<hash><ext> in the attachments bucket.
// The article's image_url is rewritten to a public Cloud Run route that streams
// the GCS object. Idempotent — re-uploading the same URL is a no-op (we check
// existence before fetching).

import { storageBuckets } from "./storageBuckets.js";
import { createHash } from "crypto";
import { fetchBinaryViaBrightData, type BrightDataCredential } from "./brightdata.js";
import { safeFetch } from "./ssrf.js";

const PUBLIC_BASE = process.env.PUBLIC_API_BASE || "https://api-app.goodbrief.co";

async function getStorage() {
  const { Storage } = await import("@google-cloud/storage");
  return new Storage();
}

function extFromContentType(ct: string): string {
  const main = ct.split(";")[0].trim().toLowerCase();
  switch (main) {
    case "image/jpeg": return ".jpg";
    case "image/png":  return ".png";
    case "image/webp": return ".webp";
    case "image/gif":  return ".gif";
    case "image/avif": return ".avif";
    case "image/svg+xml": return ".svg";
    default: return ".bin";
  }
}

function extFromUrl(url: string): string | null {
  const m = url.match(/\.(jpg|jpeg|png|webp|gif|avif|svg)(?:$|\?)/i);
  if (!m) return null;
  const e = m[1].toLowerCase();
  return e === "jpeg" ? ".jpg" : `.${e}`;
}

function cacheKey(sourceUrl: string): string {
  // NetCarShow integrity handling was added after some decoys had already been
  // cached behind 30-day immutable Cloudflare URLs. Version this source's key
  // space so a repaired record can never resolve to those poisoned edge-cache
  // entries even if the upstream URL itself is unchanged.
  const material = /(^|\.)netcarshow\.com$/i.test(new URL(sourceUrl).hostname)
    ? `${sourceUrl}\nnetcarshow-image-integrity-v3`
    : sourceUrl;
  return createHash("sha1").update(material).digest("hex");
}

const NETCARSHOW_REAL_1280_QUANT_PREFIXES = new Set([
  // NetCarShow's two production encoders across 1,122 inventoried 1280px
  // gallery objects. Keep signed gallery validation fail-closed: a new encoder
  // is safer to skip than to publish another syntactically valid decoy.
  "0e0a0b0d0b090e0d",
  "0503040404030504",
]);

function firstJpegQuantizationPrefix(bytes: Buffer): string | null {
  const dqt = bytes.subarray(0, 256).indexOf(Buffer.from([0xff, 0xdb]));
  // marker (2) + length (2) + table-info (1) + eight table bytes
  if (dqt < 0 || bytes.length < dqt + 13) return null;
  return bytes.subarray(dqt + 5, dqt + 13).toString("hex");
}

/** NetCarShow's anti-scraping response is a syntactically valid JPEG, so the
 * usual content-type/empty-body checks cannot distinguish it from a photo.
 *
 * Two observed decoy families need separate source-scoped guards:
 * - the original family advertises an unspecified 1x1 JFIF density;
 * - the newer family mimics a normal 1280x960 / 96dpi JPEG, but uses the junk
 *   generator's distinct quantization table. Signed 1280px gallery images are
 *   therefore accepted only when they match one of NetCarShow's inventoried
 *   real-photo encoders. Thumbnails/wallpapers keep the narrower density guard
 *   because their legitimate encoders differ. */
export function isKnownSourceImageDecoy(sourceUrl: string, bytes: Buffer): boolean {
  let parsed: URL;
  try { parsed = new URL(sourceUrl); } catch { return false; }
  const host = parsed.hostname;
  if (!/(^|\.)netcarshow\.com$/i.test(host)) return false;

  const jfif = bytes.subarray(0, 64).indexOf(Buffer.from("JFIF\0", "ascii"));
  if (jfif < 0 || bytes.length < jfif + 12) return false;
  const units = bytes[jfif + 7];
  const xDensity = bytes.readUInt16BE(jfif + 8);
  const yDensity = bytes.readUInt16BE(jfif + 10);
  if (units === 0 && xDensity === 1 && yDensity === 1) return true;

  const signed1280Gallery = /-1280-[a-f0-9]+\.jpe?g$/i.test(parsed.pathname);
  if (!signed1280Gallery) return false;
  const quantizationPrefix = firstJpegQuantizationPrefix(bytes);
  return quantizationPrefix === null
    || !NETCARSHOW_REAL_1280_QUANT_PREFIXES.has(quantizationPrefix);
}

function assertNotKnownSourceDecoy(sourceUrl: string, bytes: Buffer): void {
  if (isKnownSourceImageDecoy(sourceUrl, bytes)) {
    throw new Error("NetCarShow returned a colorful anti-scraping JPEG decoy");
  }
}

/** Returns the GCS object path for a given hash + extension. */
function objectPath(hash: string, ext: string): string {
  return `cached-images/${hash.slice(0, 2)}/${hash}${ext}`;
}

/** Returns the public URL we want browsers to load. */
function publicUrl(hash: string, ext: string): string {
  return `${PUBLIC_BASE}/api/storage/cached-image/${hash}${ext}`;
}

type BinaryFetcher = (url: string) => Promise<{ bytes: Buffer; contentType: string }>;

/** Plain HTTPS fetch for hosts that do NOT block our Cloud Run egress (e.g. the
 *  public SRF / Rokka image CDN) — skips Bright Data entirely, so it costs
 *  nothing. SSRF-protected via safeFetch (validates the URL + every redirect
 *  hop). Same integrity guards as fetchBinaryViaBrightData: reject an empty body
 *  or non-image content-type so a silent upstream failure isn't cached as a
 *  poisoned 0-byte object. */
async function fetchBinaryDirect(url: string): Promise<{ bytes: Buffer; contentType: string }> {
  const res = await safeFetch(url, {
    maxBytes: 12 * 1024 * 1024,
    timeoutMs: 15_000,
    headers: { "User-Agent": "Mozilla/5.0 (compatible; GoodBriefBot/1.0)" },
  });
  if (!res.ok) throw new Error(`direct image fetch failed: HTTP ${res.status}`);
  const contentType = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length === 0) throw new Error("direct image fetch returned empty body");
  if (!/^image\//.test(contentType)) throw new Error(`direct image fetch returned non-image content-type: ${contentType || "unknown"}`);
  return { bytes, contentType };
}

/** Cache-or-upload core shared by every fetch strategy. Idempotent — if the
 *  object already exists, no network call is made. */
async function cacheImage(sourceUrl: string, fetcher: BinaryFetcher): Promise<string> {
  const hash = cacheKey(sourceUrl);
  const probableExt = extFromUrl(sourceUrl) || ".jpg";

  const storage = await getStorage();
  const bucket = storage.bucket(storageBuckets.notesAndImages());

  // If the object already exists at the probable extension, reuse it (skip the
  // network round-trip entirely on re-sync).
  const probableFile = bucket.file(objectPath(hash, probableExt));
  const [existsProbable] = await probableFile.exists();
  if (existsProbable) {
    if (!/(^|\.)netcarshow\.com$/i.test(new URL(sourceUrl).hostname)) {
      return publicUrl(hash, probableExt);
    }
    // Older GoodBrief versions cached NetCarShow's valid-looking decoys. Check
    // those existing objects once on repair/backfill; remove only a positively
    // identified poison object so it cannot be reused indefinitely.
    const [cachedBytes] = await probableFile.download();
    if (!isKnownSourceImageDecoy(sourceUrl, cachedBytes)) {
      return publicUrl(hash, probableExt);
    }
    await probableFile.delete({ ignoreNotFound: true });
  }

  const { bytes, contentType } = await fetcher(sourceUrl);
  assertNotKnownSourceDecoy(sourceUrl, bytes);
  const ext = extFromContentType(contentType);
  await bucket.file(objectPath(hash, ext)).save(bytes, {
    contentType,
    metadata: {
      cacheControl: "public, max-age=2592000",
      metadata: { sourceUrl: sourceUrl.slice(0, 1000) },
    },
    resumable: false,
  });
  return publicUrl(hash, ext);
}

/** Caches one image via Bright Data and returns its public URL. Idempotent.
 *  For hosts that block our datacenter egress (NetCarShow). Costs BD credits. */
export function cacheImageViaBrightData(sourceUrl: string, credential: BrightDataCredential): Promise<string> {
  return cacheImage(sourceUrl, (url) => fetchBinaryViaBrightData(url, credential));
}

/** Caches one image via a plain HTTPS fetch (no Bright Data, no cost). For
 *  hosts that serve images publicly (SRF / Rokka). Same cache layout + public
 *  URL as the BD path, so downstream (carousel, recap thumbnails) is identical. */
export function cacheImageViaDirectFetch(sourceUrl: string): Promise<string> {
  return cacheImage(sourceUrl, fetchBinaryDirect);
}

/** Streaming read for the public /cached-image route. Throws if not found. */
export async function readCachedImage(hash: string, ext: string): Promise<{ stream: NodeJS.ReadableStream; contentType: string }> {
  const storage = await getStorage();
  const file = storage.bucket(storageBuckets.notesAndImages()).file(objectPath(hash, ext));
  const [exists] = await file.exists();
  if (!exists) throw new Error("not found");
  const [metadata] = await file.getMetadata();
  const ct = (metadata.contentType as string) || "application/octet-stream";
  return { stream: file.createReadStream(), contentType: ct };
}
