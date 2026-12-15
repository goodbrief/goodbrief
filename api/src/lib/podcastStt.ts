import { readerOrigin } from "./publicOrigins.js";
import type { UsageResponse } from "./llmUsage.js";
import type { GeminiCandidate } from "./llm.js";
import { resolveLLMCredential, getUserAIPreferences, resolveGeminiQuotaFallbacks } from "./llmCredentials.js";
import { GeminiSttHttpError, SttTransportError, attachSttRouting, type SttRouting } from './geminiSttRouting.js';
import { normalizeUsage, recordLLMUsage, releaseLLMBudget, reserveLLMBudget } from "./llmUsage.js";
import { assertSafeUrl, safeFetch } from "./ssrf.js";
import { DEFAULT_AI_MODEL } from "./aiModels.js";
import { IncompleteTranscriptError, GEMINI_TRANSCRIBE_MODEL, geminiTranscribeRequest, parseGeminiTranscribe, openRouterTranscriptionOptions, PodcastSttInputError } from "./podcastSttModels.js";
import { fitPodcastTimestamps } from "./podcastTimingDiagnostics.js";

export type PodcastSttProvider = "xai" | "gemini" | "openrouter";
const OPENROUTER_AUDIO_LIMIT = 100 * 1024 * 1024;
const GEMINI_AUDIO_LIMIT = 200 * 1024 * 1024;
// Keep the exceptional download/upload path bounded on the 1 GiB worker.
// xAI's normal URL path retains its own larger provider limit.
const XAI_UPLOAD_LIMIT = 100 * 1024 * 1024;

export function isXaiAudioDownloadBlocked(status: number, body: string): boolean {
  if (status !== 400) return false;
  try {
    const parsed = JSON.parse(body);
    const message = typeof parsed?.error === "string" ? parsed.error : parsed?.error?.message;
    return typeof message === "string" && /^URL returned (?:401 Unauthorized|403 Forbidden)\b/i.test(message);
  } catch { return false; }
}

/** Read a remote audio body with a real streamed byte limit. safeFetch rejects
 * oversized Content-Length headers, but publishers may omit that header. */
async function readAudioBytes(response: Response, maxBytes: number, timeoutMs: number): Promise<Buffer> {
  if (!response.body) throw new Error("Podcast audio returned an empty body");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const deadline = Date.now() + timeoutMs;
  try {
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error("Podcast audio download timed out");
      let timer: ReturnType<typeof setTimeout> | undefined;
      const next = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Podcast audio download timed out")), remaining);
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });
      if (next.done) break;
      if (!next.value?.byteLength) continue;
      total += next.value.byteLength;
      if (total > maxBytes) throw new Error(`Podcast audio exceeds the ${Math.floor(maxBytes / 1024 / 1024)} MB safety limit`);
      chunks.push(next.value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), total);
}

export interface SttWord {
  word: string;
  start: number;
  end: number;
  speaker: number | null;
}

export interface SttSegment {
  text: string;
  start: number;
  end: number;
  speaker: number | null;
}

export interface PodcastSttResult {
  provider: PodcastSttProvider;
  model: string;
  text: string;
  language: string | null;
  duration: number | null;
  words: SttWord[];
  segments: SttSegment[];
  diarized: boolean;
  usage: Record<string, unknown> | null;
  inputMode?: "url" | "upload";
  routing?: SttRouting;
}

function numberOr(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeSpeaker(value: unknown, labels: Map<string, number>): number | null {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  if (Number.isFinite(Number(value))) return Number(value);
  const label = String(value).trim();
  if (!labels.has(label)) labels.set(label, labels.size);
  return labels.get(label)!;
}

function normalizeWords(data: { words?: Record<string, unknown>[] }, labels = new Map<string, number>()): SttWord[] {
  return (Array.isArray(data?.words) ? data.words : [])
    .map((word) => ({
      word: String(word?.word ?? word?.text ?? "").trim(),
      start: numberOr(word?.start ?? word?.start_time),
      end: numberOr(word?.end ?? word?.end_time, numberOr(word?.start ?? word?.start_time)),
      speaker: normalizeSpeaker(word?.speaker ?? word?.speaker_id, labels),
    }))
    .filter((word: SttWord) => word.word);
}

function normalizeSegments(data: { segments?: Record<string, unknown>[] }, labels = new Map<string, number>()): SttSegment[] {
  return (Array.isArray(data?.segments) ? data.segments : [])
    .map((segment) => ({
      text: String(segment?.text ?? "").trim(),
      start: numberOr(segment?.start),
      end: numberOr(segment?.end, numberOr(segment?.start)),
      speaker: normalizeSpeaker(segment?.speaker ?? segment?.speaker_id, labels),
    }))
    .filter((segment: SttSegment) => segment.text);
}

function audioFormat(audioUrl: string, mimeType?: string | null): string {
  const fromMime = mimeType?.split("/")[1]?.split(";")[0]?.toLowerCase();
  if (fromMime === "mpeg") return "mp3";
  if (fromMime) return fromMime.replace("x-", "");
  const ext = new URL(audioUrl).pathname.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase();
  return ext || "mp3";
}

function secondsFromTimestamp(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const clean = String(value ?? "").replace(/[[\]]/g, "").trim();
  if (!clean) return NaN;
  if (/^\d+(?:\.\d+)?$/.test(clean)) return Number(clean);
  const parts = clean.split(":").map(Number);
  if (parts.some((part) => !Number.isFinite(part))) return NaN;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return NaN;
}

function parseJsonText(value: string): { turns?: Record<string, unknown>[] } {
  const clean = value.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  return JSON.parse(clean);
}

function geminiSegments(data: { candidates?: GeminiCandidate[] }, duration?: number | null): SttSegment[] {
  if (data?.candidates?.[0]?.finishReason !== "STOP") throw new PodcastSttInputError("Gemini stopped before completing the transcript. No partial transcript was saved. Try a dedicated speech model or xAI for this episode.");
  const text = String(data?.candidates?.[0]?.content?.parts?.filter((part) => !part?.thought).map((part) => part?.text || "").join("") || "");
  const parsed = parseJsonText(text);
  const raw = Array.isArray(parsed?.turns) ? parsed.turns : [];
  const speakerIds = new Map<string, number>();
  const turns: SttSegment[] = raw.map((turn) => {
    const label = String(turn?.speaker ?? turn?.speaker_label ?? "Speaker").trim() || "Speaker";
    if (!speakerIds.has(label)) speakerIds.set(label, speakerIds.size);
    return {
      text: String(turn?.text || "").trim(),
      start: secondsFromTimestamp(turn?.start_seconds ?? turn?.start),
      end: secondsFromTimestamp(turn?.end_seconds ?? turn?.end ?? turn?.start_seconds ?? turn?.start),
      speaker: speakerIds.get(label)!,
    };
  }).filter((turn: SttSegment) => turn.text);
  const fitted = fitPodcastTimestamps(turns, duration);
  if (fitted.ok === false) {
    const timing = fitted.diagnostics;
    const reason = timing.reasons.nonfinite || timing.reasons.negative || timing.reasons.reversed
      ? "Gemini returned invalid transcript timestamps."
      : "Gemini returned transcript timestamps outside the episode's stored duration.";
    throw new PodcastSttInputError(`${reason} No partial transcript was saved. Try a dedicated speech model or xAI for this episode.`, timing);
  }
  return fitted.items;
}

async function transcriptionBytes(url:string,limit:number,timeout:number,readTimeout:number) {
  const response=await safeFetch(url,{headers:{"User-Agent":"GoodBrief/1.0"},timeoutMs:timeout,maxBytes:limit});
  if (!response.ok) throw new Error(`Podcast audio returned ${response.status}`);
  return readAudioBytes(response,limit,readTimeout);
}

async function transcribeWithGemini(opts: {
  key: string;
  model: string;
  audioUrl?: string;
  audioBytes?: Buffer;
  audioMimeType?: string | null;
  language?: string | null;
  keyterms?: string[];
  durationSeconds?: number | null;
  onResponse: (data: UsageResponse) => Promise<void>;
  deadlineMs: number;
}): Promise<{ data: UsageResponse; result: PodcastSttResult }> {
  const remaining = (cap: number) => {
    const ms = Math.min(cap, opts.deadlineMs - Date.now());
    if (ms <= 0) throw new DOMException('Podcast transcription timed out', 'TimeoutError');
    return ms;
  };
  let phase='audio_download';
  try {
  const audio = opts.audioBytes ?? await transcriptionBytes(opts.audioUrl,GEMINI_AUDIO_LIMIT,remaining(5*60_000),remaining(10*60_000));
  const mimeType = opts.audioMimeType || `audio/${audioFormat(opts.audioUrl, opts.audioMimeType) === "mp3" ? "mpeg" : audioFormat(opts.audioUrl, opts.audioMimeType)}`;

  phase='file_upload_start';
  const start = await fetch("https://generativelanguage.googleapis.com/upload/v1beta/files", {
    method: "POST",
    headers: {
      "x-goog-api-key": opts.key,
      "X-Goog-Upload-Protocol": "resumable",
      "X-Goog-Upload-Command": "start",
      "X-Goog-Upload-Header-Content-Length": String(audio.byteLength),
      "X-Goog-Upload-Header-Content-Type": mimeType,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ file: { display_name: "GoodBrief podcast transcription" } }),
    signal: AbortSignal.timeout(remaining(30_000)),
  });
  if (!start.ok) { await start.body?.cancel(); throw new GeminiSttHttpError(start.status, 'file upload start'); }
  const uploadUrl = start.headers.get("x-goog-upload-url");
  if (!uploadUrl) throw new Error("Gemini Files API returned no upload URL");
  const uploadTarget = new URL(uploadUrl);
  if (uploadTarget.protocol !== "https:" || uploadTarget.hostname !== "generativelanguage.googleapis.com") throw new Error("Gemini Files API returned an invalid upload URL");
  // Node's Buffer is binary-compatible at runtime, but the DOM fetch type only
  // accepts an ArrayBuffer BodyInit. Copy into an exact-length standard buffer.
  const uploadBody = new ArrayBuffer(audio.byteLength);
  new Uint8Array(uploadBody).set(audio);
  phase='file_upload';
  const upload = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      "Content-Length": String(audio.byteLength),
      "X-Goog-Upload-Offset": "0",
      "X-Goog-Upload-Command": "upload, finalize",
      "Content-Type": mimeType,
    },
    body: uploadBody,
    signal: AbortSignal.timeout(remaining(10 * 60_000)),
  });
  if (!upload.ok) { await upload.body?.cancel(); throw new GeminiSttHttpError(upload.status, 'file upload'); }
  let file = (await upload.json())?.file;
  if (!file?.name || !file?.uri) throw new Error("Gemini Files API returned no file reference");

  try {
    phase='file_processing';
    const deadline = Math.min(Date.now() + 10 * 60_000, opts.deadlineMs);
    while (String(file.state || "ACTIVE").toUpperCase() === "PROCESSING" && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const status = await fetch(`https://generativelanguage.googleapis.com/v1beta/${file.name}`, {
        headers: { "x-goog-api-key": opts.key }, signal: AbortSignal.timeout(remaining(30_000)),
      });
      if (!status.ok) { await status.body?.cancel(); throw new GeminiSttHttpError(status.status, 'file status'); }
      file = await status.json();
    }
    if (String(file.state || "ACTIVE").toUpperCase() !== "ACTIVE") throw new Error(`Gemini audio processing ended in state ${file.state || "unknown"}`);

    phase='transcription';
    const terms = (opts.keyterms || []).slice(0, 100).join(", ");
    const prompt = `Produce a complete, verbatim podcast transcript. Return every spoken segment in chronological order with start and end times in seconds and a stable generic speaker label. Times are elapsed seconds from the beginning of the attached audio, never milliseconds, word counts or an estimated reading duration. Measure them against the audio; preserve real pauses and do not invent speech to fill gaps. ${Number.isFinite(opts.durationSeconds) && opts.durationSeconds!>0 ? `The publisher reports this episode is ${opts.durationSeconds} seconds long. Check that each 0 <= start_seconds <= end_seconds <= ${opts.durationSeconds}; do not append turns beyond the audio or stretch the timeline to match text length.` : ''} Preserve filler words and false starts when intelligible. Do not summarize, omit sponsor reads, invent speech, or assign real names. ${opts.language ? `Expected language: ${opts.language}.` : ""} ${terms ? `Spelling context only: ${terms}.` : ""}`;
    const model = opts.model.replace(/^models\//, "");
    if (model === GEMINI_TRANSCRIBE_MODEL) {
      const response = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
        method: "POST", headers: { "x-goog-api-key": opts.key, "Content-Type": "application/json" },
        body: JSON.stringify(geminiTranscribeRequest(file.uri, mimeType, opts.language)),
        signal: AbortSignal.timeout(remaining(25 * 60_000)),
      });
      if (!response.ok) { await response.body?.cancel(); throw new GeminiSttHttpError(response.status, 'audio transcription'); }
      const data = await response.json();
      await opts.onResponse(data);
      return { data, result: parseGeminiTranscribe(data, opts.language, opts.durationSeconds) };
    }
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "x-goog-api-key": opts.key, "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ fileData: { fileUri: file.uri, mimeType } }, { text: prompt }] }],
        generationConfig: {
          responseMimeType: "application/json",
          maxOutputTokens: 65536,
          responseSchema: {
            type: "OBJECT",
            properties: {
              turns: { type: "ARRAY", items: { type: "OBJECT", properties: {
                start_seconds: { type: "NUMBER" }, end_seconds: { type: "NUMBER" },
                speaker: { type: "STRING" }, text: { type: "STRING" },
              }, required: ["start_seconds", "end_seconds", "speaker", "text"] } },
            }, required: ["turns"],
          },
        },
      }),
      signal: AbortSignal.timeout(remaining(25 * 60_000)),
    });
    if (!response.ok) { await response.body?.cancel(); throw new GeminiSttHttpError(response.status, 'audio transcription'); }
    const data = await response.json();
    await opts.onResponse(data);
    const segments = geminiSegments(data, opts.durationSeconds);
    if (!segments.length) throw new IncompleteTranscriptError("Gemini returned no transcript turns");
    const text = segments.map((turn) => turn.text).join(" ");
    return { data, result: {
      provider: "gemini", model, text, language: opts.language || null,
      duration: opts.durationSeconds || segments.reduce((max, turn) => Math.max(max, turn.end), 0) || null,
      words: [], segments, diarized: new Set(segments.map((turn) => turn.speaker)).size > 1,
      usage: data?.usageMetadata || null,
    } };
  } finally {
    const deleted = await fetch(`https://generativelanguage.googleapis.com/v1beta/${file.name}`, {
      method: "DELETE", headers: { "x-goog-api-key": opts.key }, signal: AbortSignal.timeout(30_000),
    }).catch(() => undefined);
    if (!deleted?.ok) console.warn("Gemini temporary podcast file cleanup failed", { status: deleted?.status });
  }
  } catch(error) {
    const e=error as {name?:string;message?:string};
    if(Date.now()>=opts.deadlineMs&&['TimeoutError','AbortError'].includes(e?.name||''))
      throw new DOMException('Podcast transcription timed out','TimeoutError');
    if(['TimeoutError','AbortError'].includes(e?.name||'') || /fetch failed|download timed out/i.test(e?.message||''))
      throw new SttTransportError(phase==='audio_download'?'publisher':'gemini',phase,error);
    throw error;
  }
}

export async function transcribePodcast(opts: {
  userId: string;
  provider: PodcastSttProvider;
  model: string;
  audioUrl?: string;
  audioBytes?: Buffer;
  audioMimeType?: string | null;
  durationSeconds?: number | null;
  language?: string | null;
  keyterms?: string[];
}): Promise<PodcastSttResult> {
  if (opts.audioBytes && (opts.audioUrl || !opts.audioBytes.length || opts.audioBytes.length > 24*1024*1024 ||
      !["audio/mpeg","audio/wav"].includes(opts.audioMimeType))) throw new PodcastSttInputError("Invalid verification audio");
  const audioUrl = opts.audioBytes ? undefined : await assertSafeUrl(opts.audioUrl);
  if (opts.provider === "gemini" && opts.model === GEMINI_TRANSCRIBE_MODEL && (!Number.isFinite(opts.durationSeconds) || opts.durationSeconds <= 0 || opts.durationSeconds > 1800)) {
    throw new PodcastSttInputError("Gemini Transcribe supports episodes up to 30 minutes with speaker labels and word timestamps. Choose xAI or normal Gemini for longer episodes or episodes with unknown duration.");
  }
  const preferences = opts.provider === 'gemini' ? await getUserAIPreferences(opts.userId) : undefined;
  const credential = await resolveLLMCredential({
    provider: opts.provider,
    userId: opts.userId,
    capability: "stt",
    model: opts.model,
    feature: "podcast-stt",
  }, preferences);
  if (opts.provider === 'gemini') {
    // Both routes share one budget, below the30-minute processing lease.
    const deadlineMs = Date.now() + 25 * 60_000;
    const model = opts.model || DEFAULT_AI_MODEL;
    const routes = [credential, ...resolveGeminiQuotaFallbacks({ preferences, currentKey: credential.key,
      currentModel: model, allowOpenRouter: false }).map(route => route.credential)];
    let primaryHttpStatus: number | undefined;
    const primaryKeyTier = preferences?.api_keys?.gemini_free_tier === true ? 'free'
      : preferences?.api_keys?.gemini_free_tier === false ? 'paid' : 'unspecified';
    for (let index = 0; index < routes.length; index++) {
      const route = routes[index];
      const routing: SttRouting = { keyId: route.keyId, primaryKeyTier, primaryHttpStatus, backupAttempted: index > 0 };
      let reservation: Awaited<ReturnType<typeof reserveLLMBudget>> | undefined;
      try {
        reservation = await reserveLLMBudget({ userId: opts.userId, provider: 'gemini', model,
          feature: 'podcast-stt', keySource: route.keySource, keyId: route.keyId,
          estimatedTokens: opts.durationSeconds ? Math.ceil(opts.durationSeconds * 32) + 32_000 : 0 });
        const { result } = await transcribeWithGemini({
          key: route.key, model, deadlineMs, audioUrl, audioBytes: opts.audioBytes, audioMimeType: opts.audioMimeType,
          language: opts.language, keyterms: opts.keyterms, durationSeconds: opts.durationSeconds,
          onResponse: async data => { await recordLLMUsage({ userId: opts.userId, feature: 'podcast-stt', model,
            provider: 'gemini', keySource: route.keySource, keyId: route.keyId,
            usage: normalizeUsage(data), audioSeconds: opts.durationSeconds, reservation }); },
        });
        return { ...result, routing };
      } catch (error) {
        if (reservation) await releaseLLMBudget(reservation);
        // An explicit payment/quota/service rejection is safe to fail over.
        // Never duplicate an uncertain transcription after a transport failure
        // or retry an invalid, potentially already-billed transcript.
        if (error instanceof GeminiSttHttpError && [402, 429, 503].includes(error.status) && index + 1 < routes.length) {
          primaryHttpStatus = error.status;
          continue; // Immediate, once-only paid failover; no sleep on main key.
        }
        throw attachSttRouting(error, routing);
      }
    }
    throw new Error('No Gemini transcription route');
  }
  const reservation = await reserveLLMBudget({
    userId: opts.userId,
    keySource: credential.keySource,
    keyId: credential.keyId,
    provider: opts.provider,
    model: opts.model,
    feature: "podcast-stt",
    estimatedTokens: 0,
  });

  try {
    if (opts.provider === "xai") {
      const deadline = Date.now() + 25 * 60_000;
      const remainingMs = () => {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error("Podcast transcription timed out");
        return remaining;
      };
      const makeForm = () => {
        const form = new FormData();
        form.append("diarize", "true");
        form.append("format", "true");
        // RSS commonly uses BCP-47 (en-US); xAI expects the base language (en).
        if (opts.language?.trim()) form.append("language", opts.language.trim().toLowerCase().split(/[-_]/)[0]);
        for (const term of (opts.keyterms || []).slice(0, 100)) {
          const clean = term.trim().slice(0, 50);
          if (clean) form.append("keyterm", clean);
        }
        return form;
      };
      const send = (form: FormData) => fetch("https://api.x.ai/v1/stt", {
        method: "POST",
        headers: { Authorization: `Bearer ${credential.key}` },
        body: form,
        signal: AbortSignal.timeout(remainingMs()),
      });
      const form = makeForm();
      if (opts.audioBytes) form.append("file",new Blob([new Uint8Array(opts.audioBytes)],{type:opts.audioMimeType}),
        "turn."+audioFormat("",opts.audioMimeType));
      else form.append("url", audioUrl);
      let response = await send(form);
      let inputMode: "url" | "upload" = opts.audioBytes ? "upload" : "url";
      if (!response.ok && !opts.audioBytes) {
        const failure = (await response.text()).slice(0, 1000);
        if (!isXaiAudioDownloadBlocked(response.status, failure)) {
          throw new Error(`xAI STT ${response.status}: ${failure.slice(0, 500)}`);
        }
        // Some publishers accept GoodBrief's identified download client but
        // reject xAI's URL fetcher. Upload once, only after that explicit source
        // rejection; never retry auth/quota/model errors or ambiguous timeouts.
        const audioResponse = await safeFetch(audioUrl, {
          headers: { "User-Agent": "GoodBrief/1.0" }, timeoutMs: 30_000, maxBytes: XAI_UPLOAD_LIMIT,
          signal: AbortSignal.timeout(remainingMs()),
        });
        if (!audioResponse.ok) {
          await audioResponse.body?.cancel().catch(() => undefined);
          throw new Error(`Podcast audio returned ${audioResponse.status}`);
        }
        const mime = (audioResponse.headers.get("content-type") || opts.audioMimeType || "audio/mpeg").split(";")[0].trim().toLowerCase();
        if (!mime.startsWith("audio/") && !["application/octet-stream", "video/mp4"].includes(mime)) {
          await audioResponse.body?.cancel().catch(() => undefined);
          throw new Error("Podcast audio download returned a non-audio response");
        }
        const audio = await readAudioBytes(audioResponse, XAI_UPLOAD_LIMIT, Math.min(120_000, remainingMs()));
        if (!audio.length) throw new Error("Podcast audio returned an empty body");
        const uploadForm = makeForm();
        // xAI requires file to be the last multipart field; do not send url too.
        uploadForm.append("file", new Blob([new Uint8Array(audio)], { type: mime }), `episode.${audioFormat(opts.audioUrl, opts.audioMimeType)}`);
        console.info("Podcast STT using upload after publisher blocked URL download", { userId: opts.userId });
        response = await send(uploadForm);
        inputMode = "upload";
      }
      if (!response.ok) throw new Error(`xAI STT ${response.status}: ${(await response.text()).slice(0, 500)}`);
      const data = await response.json();
      const labels = new Map<string, number>();
      const words = normalizeWords(data, labels);
      const segments = normalizeSegments(data, labels);
      const result: PodcastSttResult = {
        provider: "xai",
        model: opts.model || "xai-stt",
        text: String(data?.text || "").trim(),
        language: data?.language || opts.language || null,
        duration: Number.isFinite(Number(data?.duration)) ? Number(data.duration) : null,
        words,
        segments,
        diarized: words.some((word) => word.speaker !== null) || segments.some((segment) => segment.speaker !== null),
        usage: data?.usage || null,
        inputMode,
      };
      await recordLLMUsage({
        userId: opts.userId, feature: "podcast-stt", model: result.model,
        provider: "xai", keySource: credential.keySource, keyId: credential.keyId,
        usage: normalizeUsage(data), audioSeconds: result.duration || opts.durationSeconds, reservation,
      });
      return result;
    }

    // Large JSON audio is supported by OpenAI/Groq routes; other providers
    // remain capped at 25 MB. Never send a 100 MB JSON request indiscriminately.
    const audioLimit = opts.model.startsWith("openai/") ? OPENROUTER_AUDIO_LIMIT : 25 * 1024 * 1024;
    const audio = opts.audioBytes ?? await transcriptionBytes(audioUrl,audioLimit,5*60_000,10*60_000);
    const response = await fetch("https://openrouter.ai/api/v1/audio/transcriptions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${credential.key}`,
        "Content-Type": "application/json",
        "HTTP-Referer": readerOrigin(),
        "X-Title": "GoodBrief",
      },
      body: JSON.stringify({
        model: opts.model,
        input_audio: { data: audio.toString("base64"), format: audioFormat(opts.audioUrl, opts.audioMimeType) },
        ...(opts.language ? { language: opts.language.toLowerCase().split(/[-_]/)[0] } : {}),
        ...openRouterTranscriptionOptions(opts.model),
      }),
      signal: AbortSignal.timeout(25 * 60_000),
    });
    if (!response.ok) throw new Error(`OpenRouter STT ${response.status}: ${(await response.text()).slice(0, 500)}`);
    const data = await response.json();
    const labels = new Map<string, number>();
    const words = normalizeWords(data, labels);
    const segments = normalizeSegments(data, labels);
    const result: PodcastSttResult = {
      provider: "openrouter",
      model: opts.model,
      text: String(data?.text || "").trim(),
      language: data?.language || opts.language || null,
      duration: Number(data?.duration || data?.usage?.seconds) || opts.durationSeconds || null,
      words,
      segments,
      diarized: words.some((word) => word.speaker !== null) || segments.some((segment) => segment.speaker !== null),
      usage: data?.usage || null,
    };
    await recordLLMUsage({
      userId: opts.userId, feature: "podcast-stt", model: result.model,
      provider: "openrouter", keySource: credential.keySource, keyId: credential.keyId,
      usage: normalizeUsage(data), audioSeconds: result.duration || opts.durationSeconds, reservation,
    });
    if (!result.text && !result.words.length && !result.segments.length) throw new IncompleteTranscriptError("OpenRouter returned an empty transcript");
    return result;
  } catch (error) {
    void releaseLLMBudget(reservation);
    throw error;
  }
}
