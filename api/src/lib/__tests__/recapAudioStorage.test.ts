import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const storage = vi.hoisted(() => ({ bucket: vi.fn(), file: vi.fn(), getSignedUrl: vi.fn() }));
vi.mock("@google-cloud/storage", () => ({
  Storage: class { bucket = storage.bucket; },
}));
import {
  RECAP_AUDIO_SIGNED_URL_TTL_MS,
  privateRecapAudioReference,
  recapAudioObject,
  recapAudioProof,
  signRecapAudioUrl,
  verifyRecapAudioProof,
} from "../recapAudioStorage.js";

describe("private recap audio storage", () => {
  const key = "test-user/episode.mp3";
  const signedUrl = "https://storage.example.com/signed?X-Goog-Signature=test-signature";

  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("STORAGE_BUCKET_AUDIO", undefined);
    storage.bucket.mockReturnValue(storage);
    storage.file.mockReturnValue(storage);
    storage.getSignedUrl.mockResolvedValue([signedUrl]);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("retains the original gs and HTTPS audio references and signs only the selected bucket", async () => {
    for (const value of [undefined, "", "example-audio"]) {
      vi.stubEnv("STORAGE_BUCKET_AUDIO", value);
      const bucket = value || "goodbrief-podcast";
      expect(privateRecapAudioReference(key)).toBe(`gs://${bucket}/${key}`);
      for (const prefix of ["gs://", "https://storage.googleapis.com/"]) {
        expect(recapAudioObject(`${prefix}${bucket}/${key}`, "test-user")).toBe(key);
        expect(recapAudioObject(`${prefix}${bucket}/${key}`, "other-user")).toBeNull();
        const otherBucket = value ? "goodbrief-podcast" : "example-audio";
        expect(recapAudioObject(`${prefix}${otherBucket}/${key}`, "test-user")).toBeNull();
      }
      expect(await signRecapAudioUrl(key)).toBe(signedUrl);
      expect(storage.bucket).toHaveBeenLastCalledWith(bucket);
      expect(storage.file).toHaveBeenLastCalledWith(key);
    }
  });

  it("accepts private references and the legacy form only for the same owner", () => {
    const reference = privateRecapAudioReference(key);
    expect(recapAudioObject(reference, "test-user")).toBe(key);
    expect(recapAudioObject("https://storage.googleapis.com/goodbrief-podcast/" + key, "test-user")).toBe(key);
    expect(recapAudioObject(reference, "other-user")).toBeNull();
    expect(recapAudioObject(reference + "?query=value", "test-user")).toBeNull();
    expect(recapAudioObject("gs://goodbrief-podcast/test-user/../thing.wav", "test-user")).toBeNull();
    expect(recapAudioObject("https://example.com/" + key, "test-user")).toBeNull();
  });

  it("binds a reusable enclosure URL to one episode and the current feed token", () => {
    const proof = recapAudioProof("synthetic-feed", "first");
    expect(verifyRecapAudioProof("synthetic-feed", "first", proof)).toBe(true);
    expect(verifyRecapAudioProof("replacement-feed", "first", proof)).toBe(false);
    expect(verifyRecapAudioProof("synthetic-feed", "second", proof)).toBe(false);
  });

  it.each([
    ["test-user/episode.mp3", "audio/mpeg"],
    ["test-user/episode.wav", "audio/wav"],
  ])("signs %s with V4 read options, a 1-hour expiry and pinned content type", async (object, mime) => {
    const now = Date.UTC(2026, 5, 1, 12, 0, 0);
    vi.useFakeTimers();
    vi.setSystemTime(now);
    vi.stubEnv("STORAGE_BUCKET_AUDIO", "example-audio");

    expect(RECAP_AUDIO_SIGNED_URL_TTL_MS).toBe(60 * 60 * 1000);
    const result = await signRecapAudioUrl(object);
    expect(result).toBe(signedUrl);
    expect(storage.bucket).toHaveBeenCalledWith("example-audio");
    expect(storage.file).toHaveBeenCalledWith(object);
    expect(storage.getSignedUrl).toHaveBeenCalledWith({
      version: "v4",
      action: "read",
      expires: now + 60 * 60 * 1000,
      responseType: mime,
    });
  });

  it("rejects malformed object keys before calling Cloud Storage", async () => {
    await expect(signRecapAudioUrl("test-user/../other.wav")).rejects.toThrow("Invalid recap audio object");
    await expect(signRecapAudioUrl("test-user/episode.txt")).rejects.toThrow("Invalid recap audio object");
    expect(storage.bucket).not.toHaveBeenCalled();
    expect(storage.getSignedUrl).not.toHaveBeenCalled();
  });

  it("produces a real V4 signed URL completely offline with a throwaway RSA key", async () => {
    vi.stubEnv("STORAGE_BUCKET_AUDIO", "example-audio");
    vi.stubGlobal("fetch", () => { throw new Error("Offline signing must not touch the network"); });
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    const { Storage: RealStorage } = await vi.importActual<typeof import("@google-cloud/storage")>("@google-cloud/storage");
    const realClient = new RealStorage({
      projectId: "example-project",
      credentials: {
        client_email: "signer@example.com",
        private_key: privateKey,
      },
    });

    const url = await signRecapAudioUrl("test-user/episode.wav", realClient);
    const parsed = new URL(url);
    expect(parsed.origin).toBe("https://storage.googleapis.com");
    expect(parsed.pathname).toBe("/example-audio/test-user/episode.wav");
    expect(parsed.searchParams.get("X-Goog-Algorithm")).toBe("GOOG4-RSA-SHA256");
    expect(parsed.searchParams.get("X-Goog-Credential")).toMatch(/^signer@example\.com\/\d{8}\/auto\/storage\/goog4_request$/);
    expect(parsed.searchParams.get("X-Goog-SignedHeaders")).toBe("host");
    const expires = Number(parsed.searchParams.get("X-Goog-Expires"));
    expect(expires).toBeGreaterThanOrEqual(3595);
    expect(expires).toBeLessThanOrEqual(3600);
    expect(parsed.searchParams.get("response-content-type")).toBe("audio/wav");
    expect(parsed.searchParams.get("X-Goog-Signature")).toMatch(/^[0-9a-f]{512}$/);
  });
});
