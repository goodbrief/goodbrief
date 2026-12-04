import { createHmac, timingSafeEqual } from "node:crypto";
import { Readable } from "node:stream";
import { Storage } from "@google-cloud/storage";

export const PODCAST_BUCKET = "goodbrief-podcast";
const objectKey = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\.(?:mp3|wav)$/;
const legacyPrefix = `https://storage.googleapis.com/${PODCAST_BUCKET}/`;
const privatePrefix = `gs://${PODCAST_BUCKET}/`;

/** Legacy records are interpreted as object references, never fetched as URLs. */
export function recapAudioObject(value: string, owner: string): string | null {
  const prefix = [privatePrefix, legacyPrefix].find(candidate => value.startsWith(candidate));
  if (!prefix) return null;
  const key = value.slice(prefix.length);
  return objectKey.test(key) && key.startsWith(`${owner}/`) ? key : null;
}

export function privateRecapAudioReference(key: string): string {
  if (!objectKey.test(key)) throw new Error("Invalid recap audio object");
  return privatePrefix + key;
}

export function recapAudioMime(key: string): string {
  return key.endsWith(".wav") ? "audio/wav" : "audio/mpeg";
}

/** One capability per episode; a leaked enclosure does not reveal the feed token. */
export function recapAudioProof(feedToken: string, digestId: string): string {
  return createHmac("sha256", feedToken).update(`goodbrief-recap-audio:v1:${digestId}`).digest("hex");
}

export function verifyRecapAudioProof(feedToken: string, digestId: string, proof: string): boolean {
  return /^[0-9a-f]{64}$/.test(proof)
    && timingSafeEqual(Buffer.from(proof, "hex"), Buffer.from(recapAudioProof(feedToken, digestId), "hex"));
}

type ByteRange = { start: number; end: number };
export function recapAudioRange(header: string, size: number): ByteRange | null {
  const match = /^bytes=(\d{0,16})-(\d{0,16})$/i.exec(header);
  if (!match || (!match[1] && !match[2]) || size <= 0) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const requestedEnd = match[1] && match[2] ? Number(match[2]) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(requestedEnd)
    || start >= size || requestedEnd < start) return null;
  return { start, end: Math.min(requestedEnd, size - 1) };
}

export const recapAudioHeaders = {
  "Cache-Control": "private, no-store, no-transform",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
};

const storage = new Storage();

export async function serveRecapAudioObject(key: string, request: Request): Promise<Response> {
  const file = storage.bucket(PODCAST_BUCKET).file(key);
  try {
    const [metadata] = await file.getMetadata();
    const size = Number(metadata.size);
    if (!Number.isSafeInteger(size) || size <= 0) throw new Error("Invalid audio size");
    const headers = new Headers(recapAudioHeaders);
    headers.set("Accept-Ranges", "bytes");
    headers.set("Content-Type", recapAudioMime(key));
    const range = request.method === "GET" ? request.headers.get("Range") : null;
    // A failed If-Range validator means serve the whole representation.
    // We don't advertise validators for these private, immutable URLs.
    const partial = range !== null && !request.headers.has("If-Range");
    const bytes = partial ? recapAudioRange(range, size) : null;
    if (partial && !bytes) {
      headers.set("Content-Range", `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    headers.set("Content-Length", String(bytes ? bytes.end - bytes.start + 1 : size));
    if (bytes) headers.set("Content-Range", `bytes ${bytes.start}-${bytes.end}/${size}`);
    if (request.method === "HEAD") return new Response(null, { headers });
    const stream = bytes ? file.createReadStream({ ...bytes, validation: false }) : file.createReadStream();
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status: bytes ? 206 : 200, headers });
  } catch (error) {
    if ((error as { code?: number | string })?.code?.toString() === "404") {
      return new Response(null, { status: 404, headers: recapAudioHeaders });
    }
    console.warn("Recap audio storage lookup failed");
    return new Response(null, { status: 503, headers: recapAudioHeaders });
  }
}
