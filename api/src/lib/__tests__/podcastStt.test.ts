import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  resolve: vi.fn(), prefs: vi.fn(), reserve: vi.fn(), record: vi.fn(), release: vi.fn(), safeFetch: vi.fn(), lookup: vi.fn(),
}));
vi.mock("../llmCredentials.js", async importOriginal => ({ ...await importOriginal<typeof import('../llmCredentials.js')>(), resolveLLMCredential: mocks.resolve, getUserAIPreferences: mocks.prefs }));
vi.mock("../llmUsage.js", () => ({ reserveLLMBudget: mocks.reserve, recordLLMUsage: mocks.record,
  releaseLLMBudget: mocks.release, normalizeUsage: () => ({ inputTokens: 0, outputTokens: 0, totalTokens: 0 }) }));
vi.mock("dns", () => ({ promises: { lookup: mocks.lookup } }));
vi.mock("../ssrf.js", async importOriginal => ({ ...await importOriginal<typeof import("../ssrf.js")>(), safeFetch: mocks.safeFetch }));
import { isXaiAudioDownloadBlocked, transcribePodcast } from "../podcastStt.js";

const opts = { userId: "reader", provider: "xai" as const, model: "xai-stt",
  audioUrl: "https://publisher.example/episode.mp3", audioMimeType: "audio/mpeg", durationSeconds: 3064,
  language: "en", keyterms: ["Joerg Wuttke", "Trivium"] };
const transcript = () => new Response(JSON.stringify({ text: "Hello world", duration: 3064,
  words: [{ word: "Hello", start: 0, end: 1, speaker: 0 }, { word: "world", start: 1, end: 2, speaker: 1 }] }), { status: 200 });
const blocked = () => new Response(JSON.stringify({ error: "URL returned 403 Forbidden" }), { status: 400 });
beforeEach(() => mocks.lookup.mockReset().mockResolvedValue([{ address: "8.8.8.8", family: 4 }]));

describe("xAI source-download fallback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolve.mockResolvedValue({ key: "fake-user-key", keySource: "custom", keyId: "own-xai" });
    mocks.reserve.mockResolvedValue({ id: "reservation" });
    mocks.record.mockResolvedValue(undefined);
    mocks.release.mockResolvedValue(undefined);
    mocks.safeFetch.mockResolvedValue(new Response(new Uint8Array([73, 68, 51, 1, 2, 3]), { headers: { "Content-Type": "audio/mpeg" } }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(transcript()));
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("sends in-memory verification audio as a bounded upload, without an external URL", async()=>{
    const bytes=Buffer.from([1,2,3,4]);
    const result=await transcribePodcast({userId:"fixture",provider:"xai",model:"xai-stt",audioMimeType:"audio/wav",audioBytes:bytes});
    expect(result.inputMode).toBe("upload");
    const form=vi.mocked(fetch).mock.calls[0][1]?.body as FormData;
    expect(form.has("url")).toBe(false);
    expect(Buffer.from(await (form.get("file") as Blob).arrayBuffer())).toEqual(bytes);
    expect(mocks.safeFetch).not.toHaveBeenCalled();
    expect(mocks.record).toHaveBeenCalledTimes(1);
    await expect(transcribePodcast({...opts,audioBytes:bytes})).rejects.toThrow("Invalid verification audio");
    expect(mocks.reserve).toHaveBeenCalledTimes(1);
  });
  it("leaves successful URL transcription unchanged and records usage once", async () => {
    const result = await transcribePodcast({ ...opts, audioUrl: opts.audioUrl.replace("publisher", "PUBLISHER") });
    expect(result.inputMode).toBe("url");
    expect(mocks.safeFetch).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
    const form = vi.mocked(fetch).mock.calls[0][1]?.body as FormData;
    expect(form.get("url")).toBe(opts.audioUrl);
    expect(mocks.record).toHaveBeenCalledTimes(1);
    expect(mocks.release).not.toHaveBeenCalled();
  });
  it("rejects a mixed DNS answer before reserving budget or submitting audio to xAI", async () => {
    mocks.lookup.mockResolvedValueOnce([{ address: "8.8.8.8", family: 4 }, { address: "fd00::1", family: 6 }]);
    await expect(transcribePodcast(opts)).rejects.toMatchObject({ name: "SsrfError", code: "unsafe" });
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("uploads audio once with the same own key after an explicit URL block", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(blocked()).mockResolvedValueOnce(transcript());
    const result = await transcribePodcast(opts);
    expect(result).toMatchObject({ inputMode: "upload", text: "Hello world", diarized: true });
    expect(mocks.safeFetch).toHaveBeenCalledWith(opts.audioUrl, expect.objectContaining({
      headers: { "User-Agent": "GoodBrief/1.0" }, maxBytes: 100 * 1024 * 1024,
    }));
    const calls = vi.mocked(fetch).mock.calls;
    expect(calls).toHaveLength(2);
    expect(new Headers(calls[1][1].headers).get("Authorization")).toBe(new Headers(calls[0][1].headers).get("Authorization"));
    const form = calls[1][1].body as FormData;
    expect(form.has("url")).toBe(false);
    expect(form.get("diarize")).toBe("true");
    expect(form.getAll("keyterm")).toEqual(opts.keyterms);
    expect(Array.from(form.keys()).at(-1)).toBe("file");
    expect((form.get("file") as File).name).toBe("episode.mp3");
    expect((form.get("file") as File).size).toBe(6);
    expect(mocks.reserve).toHaveBeenCalledTimes(1);
    expect(mocks.record).toHaveBeenCalledTimes(1);
    expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({ userId: "reader", keyId: "own-xai", audioSeconds: 3064 }));
  });
  it("normalizes the episode's RSS language for xAI on both attempts", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(blocked()).mockResolvedValueOnce(transcript());
    await transcribePodcast({ ...opts, language: "en-US" });
    for (const call of vi.mocked(fetch).mock.calls) expect((call[1].body as FormData).get("language")).toBe("en");
  });
  it("cancels a stalled download without making the upload call", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    vi.mocked(fetch).mockResolvedValueOnce(blocked());
    mocks.safeFetch.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { headers: { "Content-Type": "audio/mpeg" } }));
    const result = expect(transcribePodcast(opts)).rejects.toThrow("download timed out");
    await vi.advanceTimersByTimeAsync(120_001);
    await result;
    expect(cancel).toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it.each([401, 403, 429, 500, 503])("never retries provider HTTP %s as a source block", async (status) => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('{"error":"URL returned 403 Forbidden"}', { status }));
    await expect(transcribePodcast(opts)).rejects.toThrow(`xAI STT ${status}`);
    expect(mocks.safeFetch).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(mocks.release).toHaveBeenCalledTimes(1);
  });
  it("does not turn model/input errors or uncertain network failures into another billable call", async () => {
    expect(isXaiAudioDownloadBlocked(400, '{"error":"Invalid language"}')).toBe(false);
    expect(isXaiAudioDownloadBlocked(400, "URL returned 403 Forbidden")).toBe(false);
    vi.mocked(fetch).mockRejectedValueOnce(new Error("fetch failed"));
    await expect(transcribePodcast(opts)).rejects.toThrow("fetch failed");
    expect(mocks.safeFetch).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("preserves SSRF protection for the publisher and every redirect", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(blocked());
    mocks.safeFetch.mockRejectedValueOnce(new Error("Blocked redirect host"));
    await expect(transcribePodcast(opts)).rejects.toThrow("Blocked redirect host");
    expect(mocks.lookup).toHaveBeenCalledWith("publisher.example", { all: true });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it.each(["text/html", "application/json"])("never uploads a %s error page", async (mime) => {
    vi.mocked(fetch).mockResolvedValueOnce(blocked());
    mocks.safeFetch.mockResolvedValueOnce(new Response("challenge page", { headers: { "Content-Type": mime } }));
    await expect(transcribePodcast(opts)).rejects.toThrow("non-audio");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("stops when GoodBrief itself cannot download audio", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(blocked());
    mocks.safeFetch.mockResolvedValueOnce(new Response("blocked", { status: 403 }));
    await expect(transcribePodcast(opts)).rejects.toThrow("Podcast audio returned 403");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("does not recurse if the upload fails", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(blocked()).mockResolvedValueOnce(blocked());
    await expect(transcribePodcast(opts)).rejects.toThrow("xAI STT 400");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(mocks.safeFetch).toHaveBeenCalledTimes(1);
    expect(mocks.record).not.toHaveBeenCalled();
    expect(mocks.release).toHaveBeenCalledTimes(1);
  });
  it("enforces the streamed cap when Content-Length is missing", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(blocked());
    let sent = false;
    mocks.safeFetch.mockResolvedValueOnce(new Response(new ReadableStream({ pull(controller) {
      if (!sent) { sent = true; controller.enqueue(new Uint8Array(100 * 1024 * 1024 + 1)); }
      else controller.close();
    } }), { headers: { "Content-Type": "audio/mpeg" } }));
    await expect(transcribePodcast(opts)).rejects.toThrow("100 MB safety limit");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("rejects an empty audio response", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(blocked());
    mocks.safeFetch.mockResolvedValueOnce(new Response(new Uint8Array(), { headers: { "Content-Type": "audio/mpeg" } }));
    await expect(transcribePodcast(opts)).rejects.toThrow("empty body");
  });
});

describe("Gemini transcription transport and accounting", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prefs.mockResolvedValue({ api_keys: { gemini: 'own-gemini-key', gemini_free_tier: true } });
    mocks.resolve.mockResolvedValue({ key: "own-gemini-key", keySource: "custom", keyId: "own-gemini" });
    mocks.reserve.mockResolvedValue({ id: "reservation" });
    mocks.record.mockResolvedValue(undefined); mocks.release.mockResolvedValue(undefined);
    mocks.safeFetch.mockImplementation(async () => new Response(new Uint8Array([1, 2, 3])));
  });
  afterEach(() => vi.unstubAllGlobals());
  const geminiOpts = { ...opts, provider: "gemini" as const, model: "gemini-3.8-flash", durationSeconds: 120 };
  const response = (reason = "STOP", end = 2) => ({ candidates: [{ finishReason: reason, content: { parts: [{ text: JSON.stringify({
    turns: [{ start_seconds: 0, end_seconds: end, speaker: "Speaker 0", text: "Hello world" }],
  }) }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4 } });
  function mockTransport(data: unknown, status = 200) {
    const f = vi.fn().mockResolvedValueOnce(new Response("", { headers: { "x-goog-upload-url": "https://generativelanguage.googleapis.com/upload/one" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ file: { name: "files/one", uri: "https://generativelanguage.googleapis.com/v1beta/files/one", state: "ACTIVE" } })))
      .mockResolvedValueOnce(new Response(JSON.stringify(data), { status }))
      .mockResolvedValueOnce(new Response(""));
    vi.stubGlobal("fetch", f); return f;
  }
  function paidBackup() {
    mocks.prefs.mockResolvedValue({ api_keys: { gemini: 'own-gemini-key', gemini_free_tier: true, gemini_grounding: 'paid-key', openrouter: 'or-key' },
      ai_fallback: { gemini_paid_on_429: true, openrouter_on_429: true, openrouter_model: 'openai/text-only' } });
  }
  function appendPaid(f: ReturnType<typeof mockTransport>, data: unknown = response(), status = 200) {
    f.mockResolvedValueOnce(new Response('', { headers: { 'x-goog-upload-url': 'https://generativelanguage.googleapis.com/upload/two' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ file: { name: 'files/two', uri: 'https://generativelanguage.googleapis.com/v1beta/files/two', state: 'ACTIVE' } })))
      .mockResolvedValueOnce(new Response(JSON.stringify(data), { status }))
      .mockResolvedValueOnce(new Response(''));
  }
  it.each([402, 429, 503])('immediately retries Gemini HTTP%s with the enabled paid key and accounts only to that route', async status => {
    paidBackup(); const f = mockTransport({ error: 'private provider payload' }, status); appendPaid(f);
    const result = await transcribePodcast(geminiOpts);
    expect(result.routing).toEqual({ keyId: 'own-gemini-grounding', primaryKeyTier: 'free', primaryHttpStatus: status, backupAttempted: true });
    expect(f).toHaveBeenCalledTimes(8);
    expect(f.mock.calls[0][1].headers['x-goog-api-key']).toBe('own-gemini-key');
    expect(f.mock.calls[4][1].headers['x-goog-api-key']).toBe('paid-key');
    expect(f.mock.calls[3][1].method).toBe('DELETE'); expect(f.mock.calls[7][1].method).toBe('DELETE');
    expect(mocks.reserve.mock.calls.map(c => c[0].keyId)).toEqual(['own-gemini', 'own-gemini-grounding']);
    expect(mocks.release).toHaveBeenCalledTimes(1);
    expect(mocks.record).toHaveBeenCalledTimes(1);
    expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({ keyId: 'own-gemini-grounding', userId: 'reader' }));
    expect(JSON.stringify(result.routing)).not.toMatch(/paid-key|or-key|private provider/);
  });
  it('retains both statuses when paid also fails; never uses the OpenRouter text backup', async () => {
    paidBackup(); const f = mockTransport({}, 429); appendPaid(f, {}, 503);
    const error = await transcribePodcast(geminiOpts).catch(e => e);
    expect(error).toMatchObject({ status: 503, sttRouting: { keyId: 'own-gemini-grounding', primaryHttpStatus: 429, backupAttempted: true } });
    expect(f).toHaveBeenCalledTimes(8); expect(mocks.release).toHaveBeenCalledTimes(2);
    expect(mocks.record).not.toHaveBeenCalled();
  });
  it.each(['disabled', 'missing', 'same'])('does not infer a paid fallback when %s', async config => {
    mocks.prefs.mockResolvedValue({ api_keys: { gemini_grounding: config === 'same' ? 'own-gemini-key' : config === 'missing' ? '' : 'paid-key' }, ai_fallback: { gemini_paid_on_429: config !== 'disabled' } });
    const f = mockTransport({}, 503);
    await expect(transcribePodcast(geminiOpts)).rejects.toMatchObject({ sttRouting: { keyId: 'own-gemini', backupAttempted: false } });
    expect(f).toHaveBeenCalledTimes(4); expect(mocks.reserve).toHaveBeenCalledTimes(1);
  });
  it.each([400, 401, 403, 500])('does not switch to paid on HTTP%s', async status => {
    paidBackup(); const f = mockTransport({}, status);
    await expect(transcribePodcast(geminiOpts)).rejects.toMatchObject({ status, sttRouting: { backupAttempted: false } });
    expect(f).toHaveBeenCalledTimes(4);
  });
  it('does not switch for publisher503, uncertain transport or invalid transcripts', async () => {
    paidBackup(); const f = mockTransport(response());
    mocks.safeFetch.mockResolvedValueOnce(new Response('', { status: 503 }));
    await expect(transcribePodcast(geminiOpts)).rejects.toThrow('Podcast audio returned 503');
    expect(f).not.toHaveBeenCalled();
    mocks.safeFetch.mockRejectedValueOnce(new Error('fetch failed', { cause: { code: 'ECONNRESET' } }));
    await expect(transcribePodcast(geminiOpts)).rejects.toThrow('fetch failed');
    expect(f).not.toHaveBeenCalled();
    mockTransport(response('MAX_TOKENS'));
    await expect(transcribePodcast(geminiOpts)).rejects.toThrow('No partial transcript');
    expect(fetch).toHaveBeenCalledTimes(4);
  });
  it('respects the paid-route budget before uploading', async () => {
    paidBackup(); const f = mockTransport({}, 503);
    mocks.reserve.mockResolvedValueOnce({ id: 'main' }).mockRejectedValueOnce(new Error('Budget denied'));
    await expect(transcribePodcast(geminiOpts)).rejects.toMatchObject({ sttRouting: { keyId: 'own-gemini-grounding', primaryHttpStatus: 503 } });
    expect(f).toHaveBeenCalledTimes(4); expect(mocks.release).toHaveBeenCalledTimes(1);
  });
  it('uses a shared time budget rather than restarting the clock for paid fallback', async () => {
    vi.useFakeTimers();
    try {
      paidBackup(); const f = mockTransport({}, 503); appendPaid(f);
      mocks.release.mockImplementationOnce(async () => { vi.setSystemTime(Date.now() + 26 * 60_000); });
      await expect(transcribePodcast(geminiOpts)).rejects.toThrow('timed out');
      expect(f).toHaveBeenCalledTimes(4);
    } finally { vi.useRealTimers(); }
  });
  it.each([402, 429, 503])('also falls back on a Gemini upload-start HTTP%s', async status => {
    paidBackup();
    const f = vi.fn().mockResolvedValueOnce(new Response('', { status }));
    appendPaid(f); vi.stubGlobal('fetch', f);
    const result = await transcribePodcast(geminiOpts);
    expect(result.routing?.primaryHttpStatus).toBe(status); expect(result.routing?.backupAttempted).toBe(true);
    expect(f).toHaveBeenCalledTimes(5);
  });
  it('falls back for dedicated Transcribe and reuploads into the paid key project', async () => {
    paidBackup(); const f = mockTransport({}, 503);
    appendPaid(f, { status: 'completed', steps: [{ content: [{ type: 'text', annotations: [
      { type: 'word_info', text: 'Hello', start_offset: '0s', end_offset: '1s', speaker: 's0' },
    ] }] }] });
    const result = await transcribePodcast({ ...geminiOpts, model: 'gemini-3.5-transcribe' });
    expect(result.routing?.backupAttempted).toBe(true);
    expect(f.mock.calls[6][0]).toContain('/interactions');
    expect(JSON.stringify(JSON.parse(f.mock.calls[6][1].body))).toContain('/files/two');
  });
  it("omits unsupported audioTimestamp and deletes the temporary upload", async () => {
    const fetchMock = mockTransport(response());
    const result = await transcribePodcast(geminiOpts);
    expect(result.text).toBe("Hello world");
    const payload = JSON.parse(fetchMock.mock.calls[2][1].body);
    expect(payload.generationConfig).not.toHaveProperty("audioTimestamp");
    expect(payload.contents[0].parts[1].text).toContain('episode is 120 seconds long');
    expect(payload.contents[0].parts[1].text).toContain('0 <= start_seconds <= end_seconds <= 120');
    expect(payload.contents[0].parts[1].text).toContain('never milliseconds, word counts');
    expect(fetchMock.mock.calls[3][1].method).toBe("DELETE");
    expect(mocks.record).toHaveBeenCalledTimes(1);
    expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({ keyId: "own-gemini", audioSeconds: 120 }));
  });
  it.each(["MAX_TOKENS", "SAFETY"])("rejects incomplete %s output but still records billed usage and cleans up", async reason => {
    const fetchMock = mockTransport(response(reason));
    await expect(transcribePodcast(geminiOpts)).rejects.toThrow("No partial transcript");
    expect(mocks.record).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls.at(-1)?.[1].method).toBe("DELETE");
  });
  it("rejects a single turn that runs far past the stored audio", async () => {
    mockTransport(response("STOP", 180));
    await expect(transcribePodcast(geminiOpts)).rejects.toThrow("outside the episode");
  });
  it("keeps a long transcript whose clock runs past the episode but stays within twice its length", async () => {
    const turns = Array.from({ length: 12 }, (_, index) => ({
      start_seconds: index * 15, end_seconds: (index + 1) * 15, speaker: "Speaker 0", text: `Segment ${index}`,
    }));
    mockTransport({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({ turns }) }] } }] });
    const result = await transcribePodcast(geminiOpts);
    expect(result.text).toContain("Segment 0");
    expect(result.text).toContain("Segment 11");
    expect(result.segments.at(-1)?.end).toBeCloseTo(120, 5);
    expect(result.duration).toBe(120);
  });
  it("attaches safe numeric duration evidence while preserving billing and cleanup", async () => {
    const f = mockTransport(response("STOP", 180));
    const error = await transcribePodcast(geminiOpts).catch(e => e);
    expect(error.timingDiagnostics).toMatchObject({ expectedDurationSeconds: 120, invalidItemCount: 1,
      maximumEndSeconds: 180, maximumOverrunSeconds: 60, reasons: { beyondDuration: 1 } });
    expect(JSON.stringify(error.timingDiagnostics)).not.toContain("Hello world");
    expect(mocks.record).toHaveBeenCalledTimes(1);
    expect(f.mock.calls.at(-1)?.[1].method).toBe("DELETE");
  });
  it("cleans up files on provider failures without retrying a paid call", async () => {
    const f = mockTransport({ error: "busy" }, 503);
    await expect(transcribePodcast(geminiOpts)).rejects.toThrow("503");
    expect(f).toHaveBeenCalledTimes(4); expect(f.mock.calls[3][1].method).toBe("DELETE");
    expect(mocks.record).not.toHaveBeenCalled();
  });
  it("routes the dedicated model through Interactions and persists normalized word data", async () => {
    const f = mockTransport({ status: "completed", usage: { total_input_tokens: 10 }, steps: [{ content: [{ type: "text", annotations: [
      { type: "word_info", text: "Hello", start_offset: "0.2s", end_offset: "0.6s", speaker: "spk:0" },
    ] }] }] });
    const result = await transcribePodcast({ ...geminiOpts, model: "gemini-3.5-transcribe" });
    expect(f.mock.calls[2][0]).toContain("/interactions");
    expect(JSON.parse(f.mock.calls[2][1].body).store).toBe(false);
    expect(result.words[0]).toMatchObject({ word: "Hello", start: 0.2, end: 0.6, speaker: 0 });
    expect(mocks.record).toHaveBeenCalledTimes(1);
  });
  it.each([null, 1801])("guards the dedicated duration limit (%s) before provider charges", async durationSeconds => {
    await expect(transcribePodcast({ ...geminiOpts, model: "gemini-3.5-transcribe", durationSeconds })).rejects.toThrow("30 minutes");
    expect(mocks.resolve).not.toHaveBeenCalled(); expect(mocks.reserve).not.toHaveBeenCalled();
    expect(mocks.safeFetch).not.toHaveBeenCalled();
  });
});

describe("OpenRouter model-specific requests", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolve.mockResolvedValue({ key: "own-or-key", keySource: "custom", keyId: "own-openrouter" });
    mocks.reserve.mockResolvedValue({ id: "r" }); mocks.record.mockResolvedValue(undefined);
    mocks.safeFetch.mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ text: "hello", usage: { seconds: 12 } }))));
  });
  afterEach(() => vi.unstubAllGlobals());
  it("does not request unsupported verbose output from the default mini model", async () => {
    const result = await transcribePodcast({ ...opts, provider: "openrouter", model: "openai/gpt-4o-mini-transcribe" });
    const payload = JSON.parse(vi.mocked(fetch).mock.calls[0][1].body as string);
    expect(payload.response_format).toBe("json"); expect(payload).not.toHaveProperty("timestamp_granularities");
    expect(result.duration).toBe(12);
    expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({ keyId: "own-openrouter", audioSeconds: 12 }));
  });
  it("bounds non-OpenAI uploads at 25 MB and requests Whisper/Voxtral timestamps", async () => {
    await transcribePodcast({ ...opts, provider: "openrouter", model: "mistralai/voxtral-mini-transcribe" });
    expect(mocks.safeFetch).toHaveBeenCalledWith(opts.audioUrl, expect.objectContaining({ maxBytes: 25 * 1024 * 1024 }));
    expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1].body as string).response_format).toBe("verbose_json");
  });
});
