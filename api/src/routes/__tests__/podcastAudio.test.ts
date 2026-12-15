import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  queryOne: vi.fn(),
  queryRows: vi.fn(),
  query: vi.fn(),
  delegatedAccountStatus: vi.fn(),
  signRecapAudioUrl: vi.fn(),
}));

vi.mock("../../lib/db.js", () => ({
  query: (...args: unknown[]) => mocks.query(...args),
  queryOne: (...args: unknown[]) => mocks.queryOne(...args),
  queryRows: (...args: unknown[]) => mocks.queryRows(...args),
}));
vi.mock("../../lib/delegatedAccess.js", () => ({
  delegatedAccountStatus: (...args: unknown[]) => mocks.delegatedAccountStatus(...args),
}));
vi.mock("../../lib/podcastProcessing.js", () => ({
  processPodcastEpisode: vi.fn(),
  publicProcessingError: () => "Processing failed",
}));
vi.mock("../../lib/recapAudioStorage.js", async (original) => ({
  ...await original<typeof import("../../lib/recapAudioStorage.js")>(),
  signRecapAudioUrl: (...args: unknown[]) => mocks.signRecapAudioUrl(...args),
}));

import { recapAudioProof } from "../../lib/recapAudioStorage.js";
import { app } from "../../app.js";

const digestId = "00000000-0000-4000-8000-000000000004";
const feedToken = "00000000-0000-4000-8000-000000000001";
const validProof = recapAudioProof(feedToken, digestId);
const fakeSignedUrl = "https://storage.example.com/signed?X-Goog-Signature=test-signature";

function spyConsole() {
  return [
    vi.spyOn(console, "log").mockImplementation(() => {}),
    vi.spyOn(console, "info").mockImplementation(() => {}),
    vi.spyOn(console, "warn").mockImplementation(() => {}),
    vi.spyOn(console, "error").mockImplementation(() => {}),
  ];
}

function assertNotLogged(spies: ReturnType<typeof spyConsole>, secrets: string[]) {
  const logged = spies.flatMap(spy => spy.mock.calls.flatMap(args => args.map(String)));
  for (const secret of secrets) {
    for (const entry of logged) {
      expect(entry).not.toContain(secret);
    }
  }
}

describe("GET/HEAD /api/podcast/audio/:digestId/:proof", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("EDGE_GATE", "");
    vi.stubEnv("STORAGE_BUCKET_AUDIO", undefined);
    mocks.queryOne.mockResolvedValue({
      user_id: "alice",
      audio_url: "gs://goodbrief-podcast/alice/episode.wav",
      podcast_feed_token: feedToken,
    });
    mocks.delegatedAccountStatus.mockResolvedValue("active");
    mocks.signRecapAudioUrl.mockResolvedValue(fakeSignedUrl);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it.each([
    ["GET", {}],
    ["GET", { Range: "bytes=0-1", "Accept-Encoding": "gzip" }],
    ["HEAD", { "Accept-Encoding": "gzip" }],
  ])("redirects %s with a valid proof to the signed URL without logging it", async (method, headers) => {
    const spies = spyConsole();
    const response = await app.request(`/api/podcast/audio/${digestId}/${validProof}`, { method, headers });

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(fakeSignedUrl);
    expect(response.headers.get("cache-control")).toBe("private, no-store, no-transform");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive");
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(await response.text()).toBe("");
    expect(mocks.signRecapAudioUrl).toHaveBeenCalledTimes(1);
    expect(mocks.signRecapAudioUrl).toHaveBeenCalledWith("alice/episode.wav");
    assertNotLogged(spies, [fakeSignedUrl, "test-signature", feedToken, validProof]);
  });

  it("rejects malformed digest ID or proof shape before DB lookup and signing", async () => {
    for (const path of [
      `/api/podcast/audio/not-a-uuid/${validProof}`,
      `/api/podcast/audio/${digestId}/invalid`,
      `/api/podcast/audio/${digestId}/${"g".repeat(64)}`,
    ]) {
      const response = await app.request(path);
      expect(response.status).toBe(404);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("cache-control")).toBe("private, no-store, no-transform");
    }
    expect(mocks.queryOne).not.toHaveBeenCalled();
    expect(mocks.delegatedAccountStatus).not.toHaveBeenCalled();
    expect(mocks.signRecapAudioUrl).not.toHaveBeenCalled();
  });

  it("returns 404 without signing when the episode is missing or the proof mismatches", async () => {
    const mismatched = recapAudioProof("00000000-0000-4000-8000-000000000099", digestId);
    const badProof = await app.request(`/api/podcast/audio/${digestId}/${mismatched}`);
    expect(badProof.status).toBe(404);
    expect(badProof.headers.get("location")).toBeNull();

    mocks.queryOne.mockResolvedValueOnce(null);
    const missing = await app.request(`/api/podcast/audio/${digestId}/${validProof}`);
    expect(missing.status).toBe(404);
    expect(missing.headers.get("location")).toBeNull();

    expect(mocks.delegatedAccountStatus).not.toHaveBeenCalled();
    expect(mocks.signRecapAudioUrl).not.toHaveBeenCalled();
  });

  it("returns 404 for an inactive owner and 503 for an unavailable owner without signing", async () => {
    mocks.delegatedAccountStatus.mockResolvedValueOnce("inactive");
    const inactive = await app.request(`/api/podcast/audio/${digestId}/${validProof}`);
    expect(inactive.status).toBe(404);
    expect(inactive.headers.get("location")).toBeNull();
    expect(inactive.headers.get("cache-control")).toBe("private, no-store, no-transform");

    mocks.delegatedAccountStatus.mockResolvedValueOnce("unavailable");
    const unavailable = await app.request(`/api/podcast/audio/${digestId}/${validProof}`, { method: "HEAD" });
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get("location")).toBeNull();
    expect(unavailable.headers.get("cache-control")).toBe("private, no-store, no-transform");

    expect(mocks.signRecapAudioUrl).not.toHaveBeenCalled();
  });

  it.each([
    "gs://goodbrief-podcast/bob/episode.wav",
    "gs://other-bucket/alice/episode.wav",
    "gs://goodbrief-podcast/alice/../bob/episode.wav",
    "https://storage.googleapis.com/goodbrief-podcast/alice/episode.wav?extra=1",
    "https://example.com/alice/episode.wav",
  ])("returns 404 without signing for foreign or malformed audio reference %s", async (audioUrl) => {
    mocks.queryOne.mockResolvedValueOnce({
      user_id: "alice",
      audio_url: audioUrl,
      podcast_feed_token: feedToken,
    });
    const response = await app.request(`/api/podcast/audio/${digestId}/${validProof}`);
    expect(response.status).toBe(404);
    expect(response.headers.get("location")).toBeNull();
    expect(mocks.signRecapAudioUrl).not.toHaveBeenCalled();
  });

  it("returns 503 with a bounded log message when signing throws and never logs sensitive data", async () => {
    const spies = spyConsole();
    mocks.signRecapAudioUrl.mockRejectedValueOnce(
      new Error(`provider failure ${fakeSignedUrl} alice/episode.wav ${feedToken} ${validProof}`),
    );
    const response = await app.request(`/api/podcast/audio/${digestId}/${validProof}`);

    expect(response.status).toBe(503);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("private, no-store, no-transform");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive");
    expect(await response.text()).toBe("");
    expect(spies[2]).toHaveBeenCalledWith("Recap audio signing failed");
    assertNotLogged(spies, [fakeSignedUrl, "test-signature", "alice/episode.wav", feedToken, validProof, "provider failure"]);
  });
});
