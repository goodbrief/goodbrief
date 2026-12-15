import { storageBuckets } from "./storageBuckets.js";
import { createHmac, timingSafeEqual } from "node:crypto";
import { Storage } from "@google-cloud/storage";

const objectKey = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\.(?:mp3|wav)$/;

/** Legacy records are interpreted as object references, never fetched as URLs. */
export function recapAudioObject(value: string, owner: string): string | null {
  const bucket = storageBuckets.audio();
  const prefix = [`gs://${bucket}/`, `https://storage.googleapis.com/${bucket}/`].find(candidate => value.startsWith(candidate));
  if (!prefix) return null;
  const key = value.slice(prefix.length);
  return objectKey.test(key) && key.startsWith(`${owner}/`) ? key : null;
}

export function privateRecapAudioReference(key: string): string {
  if (!objectKey.test(key)) throw new Error("Invalid recap audio object");
  return `gs://${storageBuckets.audio()}/${key}`;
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

export const recapAudioHeaders = {
  "Cache-Control": "private, no-store, no-transform",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
};

// Matches the existing signed-URL cap in routes/storage.ts and covers a full
// episode's ranged playback; the proof holder can mint a new one anyway.
export const RECAP_AUDIO_SIGNED_URL_TTL_MS = 60 * 60 * 1000;

const storage = new Storage();

export async function signRecapAudioUrl(
  key: string,
  client: Pick<Storage, "bucket"> = storage,
): Promise<string> {
  if (!objectKey.test(key)) throw new Error("Invalid recap audio object");
  const [url] = await client.bucket(storageBuckets.audio()).file(key).getSignedUrl({
    version: "v4",
    action: "read",
    expires: Date.now() + RECAP_AUDIO_SIGNED_URL_TTL_MS,
    responseType: recapAudioMime(key),
  });
  if (typeof url !== "string" || !url) throw new Error("Signed URL missing");
  return url;
}
