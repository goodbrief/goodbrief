import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// brightdata.ts regression guards.
//
// (a) fetchBinaryViaBrightData must reject the two ways a 200 response can still
//     be garbage, so they never reach GCS as a pinned thumbnail:
//       - 200 with an EMPTY body  → throws "Bright Data returned empty body"
//         (the original 0-byte ".bin" cache-poisoning bug)
//       - 200 with a non-image content-type (e.g. text/html block page) →
//         throws "Bright Data returned non-image content-type: ..."
//     and the happy path (200 + image/jpeg + bytes) returns { bytes, contentType }.
//
// (b) The feeds schedule + skip-stamping guards are covered ELSEWHERE — see the
//     `// Coverage note` block at the bottom of this file. We do NOT duplicate
//     them here.
//
// Seams mocked:
//   - queryOne (../db.js) → supplies only the authenticated user's saved key.
//   - global fetch        → returns a real WHATWG Response so .ok,
//     .headers.get(), .arrayBuffer() behave exactly like production.
// ---------------------------------------------------------------------------

const queryOne = vi.fn(async () => ({ api_key: "test-api-key", zone: "personal-zone" }));
vi.mock("../db.js", () => ({ queryOne }));
const lookup = vi.hoisted(() => vi.fn());
vi.mock("dns", () => ({ promises: { lookup } }));

const { fetchBinaryViaBrightData, fetchTextViaBrightData, resolveUserBrightDataCredential } = await import("../brightdata.js");
const credential = { apiKey: "test-api-key", zone: "personal-zone" };

// Hold the next Response that the mocked global fetch should resolve with.
let nextResponse: Response;
const fetchMock = vi.fn(async () => nextResponse);

beforeEach(() => {
  lookup.mockReset().mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
  queryOne.mockClear();
  fetchMock.mockClear();
  // Install the fetch mock fresh each test. brightdata.ts calls the global
  // `fetch` (no import), so we stub it on globalThis.
  vi.stubGlobal("fetch", fetchMock);
});

it.each([fetchBinaryViaBrightData, fetchTextViaBrightData])("checks every DNS answer before the Bright Data request", async (fetchViaBrightData) => {
  lookup.mockResolvedValueOnce([{ address: "8.8.8.8", family: 4 }, { address: "fd00::1", family: 6 }]);
  await expect(fetchViaBrightData("https://example.com/feed", credential))
    .rejects.toMatchObject({ name: "SsrfError", code: "unsafe" });
  expect(fetchMock).not.toHaveBeenCalled();
});

describe("fetchBinaryViaBrightData — 0-byte / non-image guards", () => {
  it("throws on a 200 response with an EMPTY body (cache-poisoning guard)", async () => {
    // 200, image content-type, but ZERO bytes — the exact shape of the bug:
    // BD reported success yet the upstream image fetch silently failed.
    // The empty-body check runs BEFORE the content-type check, so even with a
    // valid image/* header this must throw "empty body".
    nextResponse = new Response(null, {
      status: 200,
      headers: { "content-type": "image/jpeg" },
    });

    await expect(fetchBinaryViaBrightData("https://example.com/x.jpg", credential)).rejects.toThrow(
      "Bright Data returned empty body",
    );
  });

  it("throws on a 200 response with a non-image content-type (text/html block page)", async () => {
    nextResponse = new Response("<html>blocked</html>", {
      status: 200,
      headers: { "content-type": "text/html" },
    });

    await expect(fetchBinaryViaBrightData("https://example.com/x.jpg", credential)).rejects.toThrow(
      "Bright Data returned non-image content-type: text/html",
    );
  });

  it("returns { bytes, contentType } on a 200 image/jpeg response with bytes", async () => {
    const payload = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]); // JPEG SOI + APP0 marker
    nextResponse = new Response(payload, {
      status: 200,
      headers: { "content-type": "image/jpeg" },
    });

    const result = await fetchBinaryViaBrightData("https://example.com/x.jpg", credential);

    expect(Buffer.isBuffer(result.bytes)).toBe(true);
    expect(result.bytes.length).toBe(4);
    expect(Array.from(result.bytes)).toEqual([0xff, 0xd8, 0xff, 0xe0]);
    expect(result.contentType).toBe("image/jpeg");
  });

  it("requires a user-owned key and never falls back to a shared secret", async () => {
    queryOne.mockResolvedValueOnce({ api_key: "", zone: "" });
    await expect(resolveUserBrightDataCredential("user-1")).rejects.toThrow(
      "Bright Data requires your own API key",
    );
    expect(queryOne).toHaveBeenCalledWith(expect.stringContaining("preferences->'api_keys'"), ["user-1"]);
  });

  it("accepts case-insensitive image content-types (e.g. IMAGE/PNG)", async () => {
    // The guard uses /^image\//i — assert the case-insensitivity is real, not
    // accidental, so a future refactor can't quietly drop the `i` flag.
    nextResponse = new Response(Uint8Array.from([0x89, 0x50]), {
      status: 200,
      headers: { "content-type": "IMAGE/PNG" },
    });

    const result = await fetchBinaryViaBrightData("https://example.com/x.png", credential);
    expect(result.bytes.length).toBe(2);
    // WHATWG Headers lowercases header *names*, not values; content-type value
    // is preserved as sent.
    expect(result.contentType).toBe("IMAGE/PNG");
  });
});

// ---------------------------------------------------------------------------
// Coverage note (do NOT duplicate here):
//   - Feed schedule gating (shouldRunNow / zurichClock: hourly/daily/weekly/
//     every_x_days/monthly day_of_month + week_ordinal) is covered by
//     api/src/feeds/__tests__/schedule.test.ts.
//   - The skip-vs-success stamping invariant — i.e. a "skipped" sync stamps
//     NEITHER success NOR failure (the feed-starvation-loop guard) — is covered
//     by api/src/feeds/__tests__/status.test.ts.
// Both guards exist and are asserted in those files; this file owns only the
// Bright Data binary-fetch guards above.
// ---------------------------------------------------------------------------
