import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from 'node:fs';
const mocks = vi.hoisted(() => ({ one: vi.fn(), query: vi.fn(), transcribe: vi.fn(), log: vi.fn(), report: vi.fn() }));
vi.mock("../db.js", () => ({ queryOne: mocks.one, query: mocks.query, queryRows: vi.fn() }));
vi.mock("../gemini.js", () => ({
  getUserPrefs: async () => ({ api_keys: { gemini: "private-test-key" }, podcast_stt: { provider: "gemini", model: "gemini-3.8-flash" } }),
  getModelPref: async () => "summary-model", getPodcastSummaryPrompt: async () => "Summarize",
}));
vi.mock("../podcastStt.js", () => ({ transcribePodcast: mocks.transcribe }));
vi.mock("../errorLogger.js", () => ({ logError: mocks.log }));
vi.mock("../processingFailures.js", () => ({ processingFailureReason: () => "Failure", reportProcessingFailure: mocks.report, resolveProcessingFailure: vi.fn() }));
import { processPodcastEpisode } from "../podcastProcessing.js";
import { PodcastSttInputError } from "../podcastSttModels.js";
import { podcastTimingDiagnostics } from "../podcastTimingDiagnostics.js";
import { podcastFailureDiagnostics } from '../podcastFailureDiagnostics.js';
import { attachSttRouting, GeminiSttHttpError,SttTransportError } from '../geminiSttRouting.js';
beforeEach(() => {
  vi.clearAllMocks(); mocks.query.mockResolvedValue({});
  mocks.one.mockResolvedValueOnce({ id: "episode", title: "Test", feed_title: "Podcast", feed_url: "https://example.test/rss",
    audio_url: "https://example.test/audio?private=1", duration_seconds: 100, transcript_status: "pending", extraction_config: {}, metadata: {} })
    .mockResolvedValueOnce({ article_id: "episode", attempts: 1 });
});
describe("persistent podcast failure diagnostics", () => {
  it('retains the exact failed transport stage and distinguishes publisher from Gemini',()=>{
    for(const [provider,operation] of [['publisher','audio_download'],['gemini','file_upload_start'],['gemini','file_upload'],['gemini','transcription']] as const){
      const e=new SttTransportError(provider,operation,new Error('private provider payload'));
      const result=podcastFailureDiagnostics(e,{stage:'Audio transcription',provider:'gemini',model:'gemini-3.8-flash',attempt:1,elapsedSeconds:55});
      expect(result).toMatchObject({provider,operation,code:'transport_failure'});
      expect(JSON.stringify(result)).not.toContain('private');
    }
  });
  it('reports a confirmed HTTP402 as payment required, not a network outage',()=>{
    const result=podcastFailureDiagnostics(new GeminiSttHttpError(402,'file upload start'),{stage:'Audio transcription',provider:'gemini',model:'gemini-3.8-flash',attempt:1,elapsedSeconds:35});
    expect(result).toMatchObject({code:'provider_billing',httpStatus:402,operation:'file_upload_start'});
  });
  it('persists the primary status and failed paid route without reclassifying503 as network', async () => {
    const error = attachSttRouting(new GeminiSttHttpError(503, 'audio transcription'), {
      keyId: 'own-gemini-grounding', primaryKeyTier: 'free', primaryHttpStatus: 429, backupAttempted: true,
    });
    mocks.transcribe.mockRejectedValueOnce(error);
    await expect(processPodcastEpisode({ articleId: 'episode', userId: 'alice', executionMode: 'automatic' })).rejects.toBe(error);
    const diagnostic = { code: 'provider_unavailable', keyId: 'own-gemini-grounding', primaryKeyTier: 'free', primaryHttpStatus: 429, httpStatus: 503, backupAttempted: true };
    expect(mocks.log).toHaveBeenCalledWith(expect.objectContaining({ details: expect.objectContaining({ diagnostics: expect.objectContaining(diagnostic) }) }));
    expect(mocks.report).toHaveBeenCalledWith(expect.objectContaining({ diagnostics: expect.objectContaining(diagnostic), outcome: 'retrying' }));
  });
  it('does not re-emit raw provider errors through route logs or cron results', () => {
    const source = readFileSync(new URL('../../routes/podcast.ts', import.meta.url), 'utf8');
    expect(source).toContain('console.error("podcast process error:", publicProcessingError(error))');
    expect(source).toContain('error: publicProcessingError(error).slice(0, 240)');
    expect(source).not.toContain('console.error("podcast process error:", message)');
  });
  it('includes native STT backup in coverage and resolves each probe to its actual key', () => {
    const source = readFileSync(new URL('../../routes/auth.ts', import.meta.url), 'utf8');
    expect(source).not.toContain('provider === "gemini" && capability !== "stt"');
    expect(source).toContain("allowOpenRouter: capability !== 'stt' && opts.allowOpenRouterFallback !== false");
    expect(source).toContain('primary.keyId === step.key_id ? primary');
    expect(source).toContain('route.credential.keyId === step.key_id');
  });
  it('retains HTTP failure evidence without retaining the upstream payload', async () => {
    const error = new Error('Gemini audio transcription 503: private-test-key https://private.test/?token=secret');
    mocks.transcribe.mockRejectedValueOnce(error);
    await expect(processPodcastEpisode({ articleId: 'episode', userId: 'alice', executionMode: 'automatic' })).rejects.toBe(error);
    const [, values] = mocks.query.mock.calls[0];
    const expected = { code: 'provider_unavailable', httpStatus: 503, provider: 'gemini', model: 'gemini-3.8-flash', operation: 'transcription', attempt: 1, maxAttempts: 4 };
    expect(JSON.parse(values[5]).last_processing_failure).toMatchObject(expected);
    expect(mocks.log).toHaveBeenCalledWith(expect.objectContaining({ details: expect.objectContaining({ diagnostics: expect.objectContaining(expected) }) }));
    expect(mocks.report).toHaveBeenCalledWith(expect.objectContaining({ diagnostics: expect.objectContaining(expected), outcome: 'retrying' }));
    expect(JSON.stringify([values, mocks.log.mock.calls])).not.toMatch(/private-test-key|private.test|token=secret/);
  });
  it('records bounded nested network codes and distinguishes publisher status from provider authentication', () => {
    const context = { stage: 'Audio transcription', provider: 'gemini', model: 'gemini-3.8-flash', attempt: 4, elapsedSeconds: 60 };
    const error = new Error('fetch failed', { cause: Object.assign(new Error('private URL'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) });
    expect(podcastFailureDiagnostics(error, context)).toMatchObject({ code: 'transport_failure', transportCode: 'UND_ERR_CONNECT_TIMEOUT', attempt: 4 });
    expect(podcastFailureDiagnostics(new Error('Podcast audio returned 403'), context)).toMatchObject({ code: 'audio_source_http_error', provider: 'publisher', operation: 'audio_download', httpStatus: 403 });
    expect(podcastFailureDiagnostics(new Error('Gemini file upload start 401: secret'), context)).toMatchObject({ code: 'provider_authentication', operation: 'file_upload_start', httpStatus: 401 });
    expect(podcastFailureDiagnostics(new Error('Input includes 503 apples'), context).httpStatus).toBeUndefined();
    const cycle: {message:string;code:string;cause?:unknown} = { message: 'fetch failed', code: 'secret-key' }; cycle.cause = cycle;
    expect(podcastFailureDiagnostics(cycle, context).transportCode).toBeUndefined();
  });
  it('uses the failed fallback route and keeps summary failures separate from transcription', () => {
    const error = { provider: 'openrouter', status: 400, message: 'private payload', credentialContext: { model: 'openai/test-model', key: 'secret-key' } };
    const result = podcastFailureDiagnostics(error, { stage: 'Episode summary', provider: 'gemini', model: 'gemini-3.8-flash', attempt: 1, elapsedSeconds: 5 });
    expect(result).toMatchObject({ provider: 'openrouter', model: 'openai/test-model', operation: 'summary', httpStatus: 400, code: 'provider_request_rejected' });
    expect(JSON.stringify(result)).not.toMatch(/secret-key|private payload/);
  });
  it("stores numeric evidence with model, keeps tenant bounds and sends the usual stopped notification", async () => {
    const timing = podcastTimingDiagnostics([{ start: 0, end: 200 }], 100);
    const error = new PodcastSttInputError("Invalid timestamps. No partial transcript was saved.", timing);
    mocks.transcribe.mockRejectedValueOnce(error);
    await expect(processPodcastEpisode({ articleId: "episode", userId: "alice", executionMode: "automatic" })).rejects.toBe(error);
    const [sql, values] = mocks.query.mock.calls[0];
    expect(sql).toContain("WHERE article_id = $2 AND user_id = $3");
    expect(values.slice(1, 5)).toEqual(["episode", "alice", false, true]);
    expect(JSON.parse(values[5])).toMatchObject({ last_stt_validation_failure: { stt_provider: "gemini", stt_model: "gemini-3.8-flash", timing } });
    expect(mocks.log).toHaveBeenCalledWith(expect.objectContaining({ details: expect.objectContaining({ stt_validation: expect.objectContaining({ timing }) }) }));
    expect(mocks.report).toHaveBeenCalledWith(expect.objectContaining({ userId: "alice", outcome: "stopped", automatic: true }));
    expect(JSON.stringify([values, mocks.log.mock.calls])).not.toContain("private-test-key");
    expect(JSON.stringify([values, mocks.log.mock.calls])).not.toContain("https://example.test/audio");
  });
});
