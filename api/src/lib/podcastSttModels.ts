import type { PodcastSttResult, SttWord } from "./podcastStt.js";
import { fitPodcastTimestamps, type PodcastTimingDiagnostics } from "./podcastTimingDiagnostics.js";

export const GEMINI_TRANSCRIBE_MODEL = "gemini-3.5-transcribe";
export class IncompleteTranscriptError extends Error {}
export class PodcastSttInputError extends Error {
  constructor(message: string, public readonly timingDiagnostics?: PodcastTimingDiagnostics) { super(message); }
}

export function geminiTranscribeRequest(uri: string, mimeType: string, language?: string | null) {
  return {
    model: GEMINI_TRANSCRIBE_MODEL, store: false,
    input: [{ type: "audio", uri, mime_type: mimeType }],
    generation_config: { transcription_config: {
      ...(language ? { language_codes: [language.replace(/_/g, "-")] } : {}),
      // Vocabulary hints cannot be combined with diarization/timestamps.
      mode: { type: "verbatim", diarization_mode: "speaker", timestamp_granularities: ["word"] },
    } },
  };
}

export function parseGeminiTranscribe(data: { status?: string; steps?: { content?: { type?: string; annotations?: Record<string, unknown>[]; [key: string]: unknown }[]; [key: string]: unknown }[]; usage?: Record<string, unknown>; [key: string]: unknown }, language?: string | null, duration?: number | null): PodcastSttResult {
  if (data?.status !== "completed") throw new IncompleteTranscriptError("Gemini transcription did not complete");
  const content = (Array.isArray(data?.steps) ? data.steps : []).flatMap((step) =>
    (Array.isArray(step?.content) ? step.content : []).filter((c) => c.type === "text"));
  const labels = new Map<string, number>();
  const seconds = (value: unknown) => Number(String(value ?? "").replace(/s$/, ""));
  const words: SttWord[] = content.flatMap((c) => (Array.isArray(c.annotations) ? c.annotations : [])
    .filter((a) => a.type === "word_info").map((a) => {
      const label = a.speaker == null ? null : String(a.speaker);
      if (label !== null && !labels.has(label)) labels.set(label, labels.size);
      return { word: String(a.text || "").trim(), start: seconds(a.start_offset), end: seconds(a.end_offset),
        speaker: label === null ? null : labels.get(label)! };
    }));
  const fitted = fitPodcastTimestamps(words, duration);
  if (fitted.ok === false || !words.length || words.some(w => !w.word)) {
    throw new PodcastSttInputError("Gemini Transcribe returned invalid timestamped words. No partial transcript was saved. Try xAI or another speech model for this episode.", fitted.ok === false ? fitted.diagnostics : undefined);
  }
  words.splice(0, words.length, ...fitted.items);
  return { provider: "gemini", model: GEMINI_TRANSCRIBE_MODEL,
    text: words.map(w => w.word).join(" "), words, segments: [],
    language: language || null, duration: duration || words.reduce((end, w) => Math.max(end, w.end), 0),
    diarized: words.some(w => w.speaker !== null), usage: data.usage || null };
}

/** Only request optional fields for models with a documented compatible route.
 * Unknown/custom models use the portable JSON contract, not guessed capabilities. */
export function openRouterTranscriptionOptions(model: string): Record<string, unknown> {
  if (["openai/whisper-1", "openai/whisper-large-v3", "openai/whisper-large-v3-turbo", "mistralai/voxtral-mini-transcribe"].includes(model)) {
    return { response_format: "verbose_json", timestamp_granularities: ["word", "segment"] };
  }
  if (model === "deepgram/nova-3") return {
    response_format: "verbose_json", timestamp_granularities: ["word", "segment"],
    provider: { options: { deepgram: { diarize: true, punctuate: true } } },
  };
  return { response_format: "json" };
}
