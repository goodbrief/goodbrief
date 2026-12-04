import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const storage = vi.hoisted(() => ({ bucket: vi.fn(), getMetadata: vi.fn(), createReadStream: vi.fn(), file: vi.fn() }));
vi.mock("@google-cloud/storage", () => ({
  Storage: class { bucket = storage.bucket; },
}));
import { privateRecapAudioReference, recapAudioObject, recapAudioProof, serveRecapAudioObject, verifyRecapAudioProof } from "../recapAudioStorage.js";

describe("private recap audio storage", () => {
  const key = "test-user/episode.mp3";
  const request = (method: string, range?: string) =>
    new Request("https://example.com/podcast", { method, headers: range ? { Range: range } : {} });
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("STORAGE_BUCKET_AUDIO", undefined);
    storage.bucket.mockReturnValue(storage);
    storage.file.mockReturnValue(storage);
    storage.getMetadata.mockResolvedValue([{ size: "10" }]);
    storage.createReadStream.mockImplementation((range?: { start: number; end: number }) =>
      Readable.from([Buffer.from("0123456789").subarray(range?.start ?? 0, range ? range.end + 1 : 10)]));
  });

  afterEach(() => vi.unstubAllEnvs());

  it("retains the original gs and HTTPS audio references and reads only the selected bucket", async () => {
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
      expect((await serveRecapAudioObject(key, request("HEAD"))).status).toBe(200);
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

  it("supports HEAD without opening a media stream", async () => {
    const result = await serveRecapAudioObject(key, request("HEAD"));
    expect(result.status).toBe(200);
    expect(result.headers.get("content-length")).toBe("10");
    expect(result.headers.get("accept-ranges")).toBe("bytes");
    expect(result.headers.get("cache-control")).toContain("no-store");
    expect(result.headers.get("content-type")).toBe("audio/mpeg");
    expect(result.body).toBeNull();
    expect(storage.createReadStream).not.toHaveBeenCalled();
  });

  it.each([["bytes=0-1", "01", "bytes 0-1/10"], ["bytes=7-", "789", "bytes 7-9/10"],
    ["bytes=-2", "89", "bytes 8-9/10"], ["bytes=8-100", "89", "bytes 8-9/10"]])(
    "streams a single requested range %s", async (range, body, contentRange) => {
      const result = await serveRecapAudioObject(key, request("GET", range));
      expect(result.status).toBe(206);
      expect(result.headers.get("content-range")).toBe(contentRange);
      expect(result.headers.get("content-length")).toBe(String(body.length));
      expect(await result.text()).toBe(body);
    },
  );

  it("streams the complete object and rejects unsatisfiable reads", async () => {
    const ok = await serveRecapAudioObject(key, request("GET"));
    expect(await ok.text()).toBe("0123456789");
    expect(ok.status).toBe(200);
    storage.createReadStream.mockClear();
    const range = await serveRecapAudioObject(key, request("GET", "bytes=10-"));
    expect(range.status).toBe(416);
    expect(range.headers.get("content-range")).toBe("bytes */10");
    expect(storage.createReadStream).not.toHaveBeenCalled();
  });
});
