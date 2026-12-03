import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ lookup: vi.fn(), agents: [] as {destroy: ReturnType<typeof vi.fn>}[] }));
vi.mock("dns", () => ({ promises: { lookup: (...args: unknown[]) => mocks.lookup(...args) } }));
vi.mock("undici", () => ({ fetch: (...args: Parameters<typeof fetch>) => vi.mocked(globalThis.fetch)(...args), Agent: class {
  destroy = vi.fn(async () => {});
  constructor(public options: import("undici").Agent.Options) { mocks.agents.push(this); }
} }));
import { assertSafeUrl, safeFetch, isPublicAddress } from "../ssrf.js";
import { fetchPodcastRss, PODCAST_RSS_MAX_BYTES, podcastFetchFailure } from "../podcastRssFetch.js";
import { parsePodcastFeed } from "../podcastRss.js";
beforeEach(() => {
  vi.stubEnv("SAFE_FETCH_ALLOWED_PORTS", "");
  mocks.lookup.mockReset().mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  mocks.agents.length = 0;
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); });

describe("public addresses", () => {
  it.each([
    "100.127.255.255", "198.19.255.255", "192.0.0.255", "192.0.2.1",
    "::", "::ffff:7f00:1", "::ffff:a9fe:a9fe", "fe90::1", "febf::1", "fc00::1", "ff02::1",
    "64:ff9b::a00:1", "2002:0a00:0001::", "2001:db8::1", "::7f00:1", "4000::1",
  ])("rejects %s", ip => {
    expect(isPublicAddress(ip)).toBe(false);
  });
  it("allows real public IPv4 and IPv6", () => {
    expect(isPublicAddress("8.8.8.8")).toBe(true);
    expect(isPublicAddress("2606:4700:4700::1111")).toBe(true);
  });
});
describe("bounded and pinned fetch", () => {
  it("allows web ports for both schemes and only explicitly listed extra ports", async () => {
    vi.stubEnv("SAFE_FETCH_ALLOWED_PORTS", "8080x, 8443, 0, *");
    for (const url of ["http://example.com:443/", "https://example.com:80/", "https://example.com:8443/"]) {
      await expect(assertSafeUrl(url)).resolves.toBe(url);
    }
    for (const port of [0, 8080]) {
      await expect(assertSafeUrl(`https://example.com:${port}/`)).rejects.toMatchObject({ code: "unsafe" });
    }
    expect(mocks.lookup).toHaveBeenCalledTimes(3);
  });
  it("checks the port before transport on the initial URL and every redirect", async () => {
    const url = "https://example.com:8080/feed";
    const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: url } }));
    vi.stubGlobal("fetch", fetch);
    await expect(safeFetch(url)).rejects.toThrow("Disallowed destination port");
    expect(fetch).not.toHaveBeenCalled();
    await expect(safeFetch("https://example.com")).rejects.toThrow("Disallowed destination port");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(mocks.lookup).toHaveBeenCalledTimes(1);
  });
  it("rejects a redirect in error mode before resolving or contacting another host", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 307, headers: { location: "https://other.example/" } }));
    vi.stubGlobal("fetch", fetch);
    await expect(safeFetch("https://example.com", { redirect: "error" })).rejects.toThrow("Redirects are not allowed");
    expect(mocks.lookup).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(mocks.agents[0].destroy).toHaveBeenCalledOnce();
  });
  it("allows manual redirect inspection without touching the target", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 302, headers: { location: "https://example.com/unsubscribe" } }));
    vi.stubGlobal("fetch", fetch);
    const response = await safeFetch("https://example.com", { method: "HEAD", redirect: "manual" });
    expect(response.status).toBe(302);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(mocks.agents[0].destroy).toHaveBeenCalled();
  });
  it("pins socket lookup, without resolving a second changing DNS answer", async () => {
    mocks.lookup.mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }])
      .mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      const cb = vi.fn();
      init.dispatcher.options.connect.lookup("example.com", {}, cb);
      expect(cb).toHaveBeenCalledWith(null, "93.184.216.34", 4);
      return new Response("ok");
    }));
    expect(await (await safeFetch("https://example.com/")).text()).toBe("ok");
    expect(mocks.lookup).toHaveBeenCalledTimes(1);
    expect(mocks.agents[0].destroy).toHaveBeenCalled();
  });
  it("caps decoded bytes even with no or misleading content length", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("123456", { headers: { "content-length": "1", "content-encoding": "gzip" } })));
    const response = await safeFetch("https://example.com", { maxBytes: 5 });
    expect(response.headers.has("content-encoding")).toBe(false);
    await expect(response.text()).rejects.toMatchObject({ code: "size" });
  });
  it("keeps timeout active after headers and while the reader is stalled", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new ReadableStream({ start() {} }))));
    const response = await safeFetch("https://example.com", { timeoutMs: 50 });
    const result = expect(response.text()).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(51); await result;
  });
  it("bounds DNS stalls before opening a socket", async () => {
    vi.useFakeTimers(); mocks.lookup.mockReturnValue(new Promise(() => {}));
    const result = expect(safeFetch("https://example.com", { timeoutMs: 50 })).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(51); await result;
    expect(mocks.agents).toHaveLength(0);
  });
  it("retains caller cancellation through body consumption", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new ReadableStream({ start() {} }))));
    const ctrl = new AbortController();
    const response = await safeFetch("https://example.com", { signal: ctrl.signal });
    const result = expect(response.text()).rejects.toThrow("stop");
    ctrl.abort(new Error("stop")); await result;
  });
  it("revalidates redirects and never forwards authorization across origins", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://other.example/" } }))
      .mockImplementationOnce(async (_url, init) => {
        expect(new Headers(init.headers).has("authorization")).toBe(false);
        expect(new Headers(init.headers).has("cookie")).toBe(false);
        return new Response("ok");
      });
    vi.stubGlobal("fetch", fetch);
    const response = await safeFetch("https://example.com", { headers: { Authorization: "test", Cookie: "test" } });
    expect(await response.text()).toBe("ok"); expect(mocks.lookup).toHaveBeenCalledTimes(2);
    expect(response.url).toBe("https://other.example/");
  });
  it("blocks redirect to mapped loopback before the next request", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 302, headers: { location: "http://[::ffff:7f00:1]/" } }));
    vi.stubGlobal("fetch", fetch);
    await expect(safeFetch("https://example.com")).rejects.toThrow("public IP");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("podcast RSS download policy", () => {
  it("accepts a valid archive above the old 12 MiB cap without changing general fetch limits", async () => {
    const xml = '<rss><channel><title>Archive</title><!--' + ' '.repeat(13*1024*1024) +
      '--><item><title>Latest</title><enclosure type="audio/mpeg" url="https://example.com/audio.mp3"/></item></channel></rss>';
    vi.stubGlobal("fetch", vi.fn(async () => new Response(xml, {headers: {"content-length":String(Buffer.byteLength(xml))}})));
    const parsed = parsePodcastFeed(await (await fetchPodcastRss("https://example.com/feed")).text());
    expect(parsed.episodes).toHaveLength(1);
    await expect(safeFetch("https://example.com/feed")).rejects.toMatchObject({code:"size"});
  });
  it("rejects a larger declared archive with an actionable size error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("unused", {headers:{"content-length":String(PODCAST_RSS_MAX_BYTES+1)}})));
    const error = await fetchPodcastRss("https://example.com/feed").catch(e => e);
    expect(error.code).toBe("size");
    expect(podcastFetchFailure(error)).toMatchObject({httpStatus:413,message:expect.stringContaining("32 MiB")});
  });
  it("keeps private destinations blocked", async () => {
    await expect(fetchPodcastRss("http://169.254.169.254/")).rejects.toMatchObject({code:"unsafe"});
  });
  it("does not mislabel DNS errors as unsafe URLs", async () => {
    mocks.lookup.mockRejectedValue(new Error("not found"));
    const error = await fetchPodcastRss("https://example.com/feed").catch(e => e);
    expect(podcastFetchFailure(error)).toMatchObject({httpStatus:502,message:expect.stringContaining("resolved")});
  });
});
