import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/firebase-auth", () => ({
  getIdToken: vi.fn(async () => "test-user-token"),
}));

// Exercise the real HTTP client: component mocks cannot catch a missing /api prefix.
import { listTtsVoices, previewTts } from "./ttsApi";

afterEach(() => vi.restoreAllMocks());

describe("TTS browser request contracts", () => {
  it("searches the authenticated API route with filters and pagination", async () => {
    const result = { voices: [], next_page_token: "next-page" };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true, status: 200, text: async () => JSON.stringify(result),
    } as Response);

    expect(await listTtsVoices({
      search: "calm narrator", language: "en", accent: "British", page_token: "page+2",
    })).toEqual(result);

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][0]).toBe(
      "/api/tts/voices?search=calm+narrator&language=en&accent=British&page_token=page%2B2",
    );
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: "GET", headers: { Authorization: "Bearer test-user-token" },
    });
  });

  it("posts preview settings to the authenticated API route and preserves audio bytes", async () => {
    const blob = new Blob([new Uint8Array([82, 73, 70, 70, 0, 255])], { type: "audio/wav" });
    const text = vi.fn();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true, status: 200, blob: async () => blob, text,
    } as unknown as Response);
    const settings = { provider: "gemini" as const, model: "gemini-3.8-flash-tts", voice: "puck", style: "Calm" };

    expect(await previewTts(settings, "Your morning recap.")).toBe(blob);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][0]).toBe("/api/tts/preview");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: "POST",
      headers: { Authorization: "Bearer test-user-token", "Content-Type": "application/json" },
      body: JSON.stringify({ ...settings, text: "Your morning recap." }),
    });
    expect(text).not.toHaveBeenCalled();
  });
});
