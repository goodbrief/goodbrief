import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { legacyPodcastRedirect, publicPodcastEnclosureUrl, publicPodcastFeedUrl } from "../publicPodcastUrl.js";

const token = "00000000-0000-4000-8000-000000000001";
const serviceHost = ["goodbrief-api-fixture", "run.app"].join(".");
const origin = `https://${serviceHost}`;
const publicUrl = `https://api-app.goodbrief.co/api/podcast/${token}`;
beforeEach(() => { vi.stubEnv("NODE_ENV", "production"); vi.stubEnv("API_BASE_URL", "https://api-app.goodbrief.co"); });
afterEach(() => vi.unstubAllEnvs());

describe("Canonical public podcast URL", () => {
  it("uses the configured public origin and a safe production default", () => {
    expect(publicPodcastFeedUrl(token)).toBe(publicUrl);
    expect(publicPodcastEnclosureUrl("episode", "proof")).toBe("https://api-app.goodbrief.co/api/podcast/audio/episode/proof");
    vi.stubEnv("API_BASE_URL", "");
    expect(publicPodcastFeedUrl(token)).toBe(publicUrl);
  });
  it.each([
    origin, "https://*.example.com", "http://reader.example.com",
    "https://user:@api-app.goodbrief.co", "https://api-app.goodbrief.co/prefix",
    "https://api-app.goodbrief.co?next=evil", "https://api-app.goodbrief.co#evil", "http://localhost:8080",
  ])("fails closed for an unsafe production destination: %s", (base) => {
    vi.stubEnv("API_BASE_URL", base);
    expect(() => publicPodcastFeedUrl(token)).toThrow();
    expect(legacyPodcastRedirect("GET", `${origin}/api/podcast/${token}`)).toBeNull();
  });
  it("allows explicit loopback development without exposing a production feed", () => {
    vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("API_BASE_URL", "http://localhost:8080");
    expect(publicPodcastFeedUrl(token)).toBe(`http://localhost:8080/api/podcast/${token}`);
  });
  it("encodes the token as a single path component", () => {
    expect(publicPodcastFeedUrl("a/b?next=evil#fragment")).toBe("https://api-app.goodbrief.co/api/podcast/a%2Fb%3Fnext%3Devil%23fragment");
  });
});

describe("Legacy origin repair is a fixed-destination redirect, never access", () => {
  it.each([["GET", "https:"], ["HEAD", "https:"], ["GET", "http:"], ["HEAD", "http:"]])("migrates %s over %s and discards attacker-controlled query parameters", (method, scheme) => {
    expect(legacyPodcastRedirect(method, `${origin.replace("https:", scheme)}/api/podcast/${token}?next=https://attacker.example&token=evil`)).toBe(publicUrl);
    expect(legacyPodcastRedirect(method, `https://${["goodbrief-api-fixture", "region", "run.app"].join(".")}/api/podcast/${token}`)).toBe(publicUrl);
  });
  it.each([
    ["POST", `${origin}/api/podcast/${token}`], ["OPTIONS", `${origin}/api/podcast/${token}`],
    ["GET", `${origin}/api/articles`], ["GET", `${origin}/api/podcast/token`],
    ["GET", `${origin}/api/podcast/process-pending`], ["GET", `${origin}/api/podcast/generate-token`],
    ["GET", `${origin}/api/podcast/not-a-uuid`], ["GET", `${origin}/api/podcast/${token}/extra`],
    ["GET", `${origin}/api/podcast/%2F${token}`], ["GET", publicUrl],
    ["GET", `https://attacker.example/api/podcast/${token}`],
    ["GET", `https://${serviceHost}.attacker.example/api/podcast/${token}`],
    ["GET", `ftp://${serviceHost}/api/podcast/${token}`],
  ])("does not redirect unsupported requests: %s %s", (method, url) => {
    expect(legacyPodcastRedirect(method, url)).toBeNull();
  });
});

it("repairs saved subscriptions to the configured public API without trusting the request host", () => {
  const api = "https://api.example.net";
  const native = ["renamed-fixture", "run.app"].join(".");
  vi.stubEnv("API_BASE_URL", api);
  vi.stubEnv("CLOUD_RUN_API_URL", `https://${native}`);
  expect(publicPodcastEnclosureUrl("id/1", "proof")).toBe(api + "/api/podcast/audio/id%2F1/proof");
  for (const host of [native, serviceHost]) {
    expect(legacyPodcastRedirect("GET", `http://${host}/api/podcast/${token}?next=elsewhere`)).toBe(api + "/api/podcast/" + token);
  }
  expect(legacyPodcastRedirect("GET", `https://other-${native}/api/podcast/${token}`)).toBeNull();
  expect(legacyPodcastRedirect("GET", `https://${native}:8443/api/podcast/${token}`)).toBeNull();
  vi.stubEnv("CLOUD_RUN_API_URL", "invalid");
  expect(() => publicPodcastFeedUrl(token)).toThrow(/CLOUD_RUN_API_URL: expected an HTTPS origin/);
});
