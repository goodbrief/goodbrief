import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { processingFailureEmail, processingFailureReason } from "../processingFailures.js";
import { PodcastSttInputError } from "../podcastSttModels.js";
import {ReadBudgetError} from '../boundedReadDb.js';
import {storyFailureCode} from '../storyEvidence.js';
import {StoryDeadlineError} from '../storyExecution.js';
import { GeminiSttHttpError } from '../geminiSttRouting.js';

describe("safe processing failure explanations", () => {
  it("preserves the previous story activity URL in text and HTML processing alerts", () => {
    vi.stubEnv("APP_ORIGIN", undefined);
    try {
      const mail = processingFailureEmail({ title: "Example", story_id: "story-id" });
      expect(mail.text).toContain("View story activity in GoodBrief: https://app.goodbrief.co/?story=story-id&storyTab=activity");
      expect(mail.html).toContain('href="https://app.goodbrief.co/?story=story-id&amp;storyTab=activity"');
    } finally { vi.unstubAllEnvs(); }
  });
  it('explains confirmed research truncation without blaming network or billing',()=>{
    const error=new Error('Research generation reached its output limit');
    expect(storyFailureCode(error)).toBe('response_truncated');
    expect(processingFailureReason(error)).toContain('exhausted its output allowance');
    expect(processingFailureReason(error)).toContain('completed chart checks are retained');
  });
  it('explains recap execution deadlines and publication fencing without inventing quota failures',()=>{
    expect(processingFailureReason(new Error('Recap model exceeded its 8-minute processing budget'))).toContain('8-minute call budget');
    expect(processingFailureReason(new Error('Recap generation exceeded its 25-minute work budget'))).toContain('25-minute work budget');
    expect(processingFailureReason(new Error('Recap generation lease expired or was replaced; no recap published'))).toContain('avoid a duplicate recap or email');
  });
  it('does not mislabel transport deadlines as quota or free-tier exhaustion',()=>{
    const error=new TypeError('fetch failed',{cause:{code:'UND_ERR_HEADERS_TIMEOUT'}});
    const reason=processingFailureReason(error);
    expect(reason).toContain('UND_ERR_HEADERS_TIMEOUT');
    expect(reason).toContain('No quota response was received');
  });
  it('distinguishes explicit Gemini capacity replies and describes the actual failed backup', () => {
    expect(processingFailureReason(new GeminiSttHttpError(503, 'audio transcription'))).toContain('provider response, not a confirmed network failure');
    expect(processingFailureReason(new GeminiSttHttpError(429, 'audio transcription'))).toContain('quota or rate limit');
    const mail = processingFailureEmail({ title: 'Episode', stage: 'Audio transcription', reason: processingFailureReason(new GeminiSttHttpError(503, 'audio transcription')), outcome: 'retrying', diagnostics: {
      code: 'provider_unavailable', keyId: 'own-gemini-grounding', primaryKeyTier: 'free', primaryHttpStatus: 429, httpStatus: 503, backupAttempted: true,
    } });
    for (const value of ['Your paid Gemini key (search, stories and optional backup)', 'Main Gemini response: HTTP 429', 'HTTP status: 503', 'tier (declared in settings): free', 'attempted; did not complete']) {
      expect(mail.text).toContain(value); expect(mail.html).toContain(value);
    }
    const unsafe = processingFailureEmail({ title: 'Episode', diagnostics: { keyId: 'private-key', primaryKeyTier: 'secret', primaryHttpStatus: 'secret', backupAttempted: 'secret' } });
    expect(unsafe.text).not.toMatch(/secret|private-key/);
  });
  it('shows safe podcast HTTP and network diagnostics in both email formats', () => {
    const mail = processingFailureEmail({ title: 'Episode', stage: 'Audio transcription', reason: 'Provider unavailable', outcome: 'stopped', diagnostics: {
      code: 'transport_failure', provider: 'gemini', model: 'gemini-3.8-flash', operation: 'transcription', httpStatus: 503,
      transportCode: 'UND_ERR_CONNECT_TIMEOUT', attempt: 4, maxAttempts: 4, elapsedSeconds: 90,
    } });
    for (const value of ['HTTP status: 503', 'Service: gemini', 'UND_ERR_CONNECT_TIMEOUT', '4 of 4', 'Operation: transcription']) {
      expect(mail.html).toContain(value); expect(mail.text).toContain(value);
    }
    const unsafe = processingFailureEmail({ title: 'Episode', diagnostics: { provider: 'secret', operation: 'https://private/?key=x', httpStatus: 123456, transportCode: 'private-key' } });
    expect(unsafe.text).not.toMatch(/secret|private|123456/);
  });
  it('explains run/call deadlines and includes safe stage, model, attempt and retry detail',()=>{
    expect(storyFailureCode(new StoryDeadlineError('call'))).toBe('call_timeout');
    expect(processingFailureReason(new StoryDeadlineError('call'))).toContain('8 minutes');
    expect(processingFailureReason(new StoryDeadlineError('run'))).toContain('25-minute');
    const mail=processingFailureEmail({title:'Rates',stage:'Story research — Research planning',reason:processingFailureReason(new StoryDeadlineError('call')),outcome:'retrying',story_id:'test',next_retry_at:'2026-10-24T09:00:00Z',diagnostics:{code:'call_timeout',model:'openai/gpt-test',attempt:2,maxAttempts:3,elapsedSeconds:480}});
    for(const value of ['Research planning','call_timeout','openai/gpt-test','2 of 3','480 seconds','2026-10-24T09:00:00.000Z']) {
      expect(mail.html).toContain(value);expect(mail.text).toContain(value);
    }
    const unsafe=processingFailureEmail({title:'Test',stage:'Planning',reason:'Fixed safe reason',diagnostics:{code:'secret?token=x',model:'https://private/?token=x',attempt:999,elapsedSeconds:-1}});
    expect(unsafe.html).not.toContain('token=x');expect(unsafe.text).not.toContain('token=x');
  });
  it('distinguishes database time budgets from provider quota and links story retries',()=>{
    expect(processingFailureReason(new ReadBudgetError('timeout'))).toContain('not a provider quota');
    expect(storyFailureCode(new ReadBudgetError('timeout'))).toBe('database_timeout');
    expect(storyFailureCode(new ReadBudgetError('busy'))).toBe('database_busy');
    const email=processingFailureEmail({title:'IQM',stage:'Library',reason:'Database busy',story_id:'story-id',outcome:'retrying',next_retry_at:'2026-10-23T07:05:32Z'});
    expect(email.html).toContain('?story=story-id');expect(email.html).toContain('2026-10-23T07:05:32.000Z');
    expect(email.html).toContain('storyTab=activity');
  });
  it('describes an hourly recap retry as eligibility and points to recaps, not Source Health',()=>{
    const email=processingFailureEmail({job:'recap:evening',title:'Evening recap',stage:'Scheduled news recap',
      reason:'Provider returned HTTP 503',outcome:'retrying',next_retry_at:'2026-12-03T17:05:14.983Z',failure_group:'provider-group'});
    for(const body of [email.html,email.text]){
      expect(body).toContain('eligible to retry at 2026-12-03T17:05:14.983Z');
      expect(body).toContain('next hourly check');
      expect(body).toContain('?view=whatsnew');
      expect(body).not.toContain('story remains enabled');
      expect(body).not.toContain('Source Health');
    }
  });
  it('reports scheduled recap retrying and final stopped alerts for ECONNRESET and EPIPE transport drops',()=>{
    const reset=Object.assign(new TypeError('terminated',{cause:Object.assign(new Error('read ECONNRESET'),{code:'ECONNRESET'})}),{provider:'gemini'});
    const epipe=new TypeError('terminated',{cause:Object.assign(new Error('write EPIPE'),{code:'EPIPE'})});
    expect(processingFailureReason(reset)).toContain('ECONNRESET');
    expect(processingFailureReason(epipe)).toContain('EPIPE');
    const retrying=processingFailureEmail({
      job:'recap:weekly',title:'Weekly recap',stage:'Scheduled news recap',
      reason:processingFailureReason(reset),outcome:'retrying',next_retry_at:'2026-12-03T17:05:00.000Z',
      diagnostics:{provider:'gemini',transportCode:'ECONNRESET',model:'gemini-4-neon',attempt:1,maxAttempts:3,elapsedSeconds:132},
    });
    expect(retrying.subject).toContain('Processing delayed');
    for(const body of [retrying.html,retrying.text]){
      expect(body).toContain('Network code: ECONNRESET');
      expect(body).toContain('Attempt: 1 of 3');
      expect(body).toContain('eligible to retry at 2026-12-03T17:05:00.000Z');
    }
    const stopped=processingFailureEmail({
      job:'recap:weekly',title:'Weekly recap',stage:'Scheduled news recap',
      reason:processingFailureReason(reset),outcome:'stopped',
      diagnostics:{provider:'gemini',transportCode:'ECONNRESET',model:'gemini-4-neon',attempt:3,maxAttempts:3,elapsedSeconds:135},
    });
    expect(stopped.subject).toContain('Processing failed');
    for(const body of [stopped.html,stopped.text]){
      expect(body).toContain('Network code: ECONNRESET');
      expect(body).toContain('Attempt: 3 of 3');
      expect(body).toContain('no further retry is queued');
    }
  });
  it("keeps fixed actionable transcription validation messages in owner emails", () => {
    const message = "Gemini Transcribe supports episodes up to 30 minutes.";
    expect(processingFailureReason(new PodcastSttInputError(message))).toBe(message);
  });
  it("does not treat the word unavailable as a provider UNAVAILABLE status", () => {
    const video = "The video is unavailable to Gemini. Check the original video; a new upload or livestream may still be processing.";
    expect(processingFailureReason(new Error(video))).toBe("The video is unavailable to the model. Check that the original video is public and accessible.");
    expect(processingFailureReason(new Error("Unavailable video"))).toContain("unavailable to the model");
    expect(processingFailureReason(new Error("Gemini status UNAVAILABLE"))).toContain("temporarily unavailable");
    expect(processingFailureReason(new Error("Gemini 503 high demand"))).toContain("temporarily unavailable");
  });
  it("distinguishes publisher 403 nested inside an xAI 400 from credentials", () => {
    const reason = processingFailureReason(new Error('xAI STT 400: {"error":"URL returned 403 Forbidden","url":"https://secret/?token=private"}'));
    expect(reason).toContain("publisher blocked");
    expect(reason).toContain("not an API key");
    expect(reason).not.toContain("private");
  });
  it("explains oversized video input without exposing the provider body", () => {
    const reason = processingFailureReason(new Error('Gemini stream error 400: The input token count exceeds the maximum number of tokens allowed 1048576. PRIVATE'));
    expect(reason).toContain("context limit");
    expect(reason).not.toContain("PRIVATE");
    expect(reason).not.toContain("API key");
  });
  it.each([
    ["xAI STT 401 secret-key", "credential"],
    ["RESOURCE_EXHAUSTED secret-key", "quota"],
    ["Gemini 503 high demand secret-key", "temporarily unavailable"],
    ["Podcast audio returned 404 secret-key", "not found"],
    ["Empty recap secret-key", "no usable"],
    ["Invalid structured result secret-key", "invalid structured"],
    ["xAI STT 400 secret-key", "HTTP 400"],
    ["unknown secret-key", "could not finish"],
  ])("classifies %s without leaking input", (raw, expected) => {
    expect(processingFailureReason(new Error(raw))).toContain(expected);
    expect(processingFailureReason(new Error(raw))).not.toContain("secret-key");
  });
  it("escapes titles/stages and creates only an app-owned link", () => {
    const email = processingFailureEmail({ title: '<img src=x onerror="evil">', stage: "<script>", reason: "A & B",
      article_id: 'x" onclick="evil', outcome: "stopped" });
    expect(email.html).not.toContain("<img");
    expect(email.html).not.toContain("<script>");
    expect(email.html).toContain("A &amp; B");
    expect(email.html).toContain("https://app.goodbrief.co/?article=x%22");
    expect(email.html).toContain("no further retry");
  });
  it("distinguishes retrying, stopped and partial results", () => {
    for (const [outcome, expected] of [["retrying", "will retry"], ["stopped", "no further retry"], ["partial", "Some content"]]) {
      expect(processingFailureEmail({ title: "Test", stage: "Summary", reason: "Test", outcome }).html).toContain(expected);
    }
  });
});

describe("notification wiring regression guards", () => {
  it("drains the durable email queue from the existing hourly cron and covers recap failure catches", () => {
    const code = readFileSync(new URL("../../routes/digests.ts", import.meta.url), "utf8");
    expect(code).toMatch(/if \(isCron && !body.userId\) \{\s*await flushProcessingFailureEmails\(\)/);
    expect(code).toContain("await reportFailure(e)");
    expect(code).toContain("await reportFailure(dtErr)");
    expect(code).toContain('reportFailure(new Error("Empty recap after retry"),{code:\'empty_result\'');
    expect(code).toContain('outcome: "partial"');
  });
  it("covers exhausted, empty and unavailable YouTube summaries", () => {
    const code = readFileSync(new URL("../../feeds/adapters/youtube.ts", import.meta.url), "utf8");
    expect(code.match(/await reportProcessingFailure\(/g)).toHaveLength(1);
    expect(code).toContain("a.ai_summary_attempts");
    expect(code).toContain("throw new Error('Unavailable video')");
    expect(code).toContain("throw new Error('Empty YouTube summary')");
    expect(code).toContain('await recordYouTubeSummaryFailure(userId,article.id,failure)');
    expect(code).toContain("await resolveProcessingFailure");
  });
  it("covers every podcast stage and preserves actionable manual errors", () => {
    const code = readFileSync(new URL("../podcastProcessing.ts", import.meta.url), "utf8");
    expect(code).toContain('stage = "Speaker identification"');
    expect(code).toContain('stage = "Episode summary"');
    expect(code).toContain('automatic: opts.executionMode === "automatic"');
    expect(code).toContain("Number(lock.attempts) < 4");
    expect(code).toContain('outcome: error instanceof PodcastSttInputError || error instanceof PodcastSummaryBudgetError ? "stopped"');
    expect(code).toContain('CASE WHEN $5 THEN greatest(attempts, 4)');
    const route = readFileSync(new URL("../../routes/podcast.ts", import.meta.url), "utf8");
    expect(route).toContain("status === 500 ? publicProcessingError(error)");
  });
});
