import type { UserPreferences } from "./userPreferences.js";
import { query, queryOne } from "./db.js";
import { getModelPref, getPodcastSummaryPrompt, getUserPrefs } from "./gemini.js";
import { appendRecapOutputLanguage, recapOutputLanguageInstruction } from "./recapLanguage.js";
import { callLLM, isRetryableLLMError } from "./llm.js";
import { LLMKeyRequiredError } from "./llmCredentials.js";
import { LLMBudgetError } from "./llmUsage.js";
import { transcribePodcast, type SttSegment, type SttWord } from "./podcastStt.js";
import { resolvePodcastSttSelection } from "./podcastSttConfig.js";
import { PodcastSttInputError } from "./podcastSttModels.js";
import { stripHtml } from "./xml.js";
import { getSecret } from "./secrets.js";
import { getAuth } from "./firebase.js";
import { escapeHtml, renderEmailMarkdown, safeExternalUrl } from "./html.js";
import { logError } from "./errorLogger.js";
import { processingFailureReason, reportProcessingFailure, resolveProcessingFailure } from "./processingFailures.js";
import { podcastFailureDiagnostics } from './podcastFailureDiagnostics.js';
import { c0Controls } from "./controlCharacters.js";
import { UNTRUSTED_DATA_RULE, withUntrustedSystemRule } from "./promptFence.js";

export const MAX_SPEAKER_NAME_LENGTH = 80;
export const MAX_PODCAST_SUMMARY_CHUNKS = 20;

const SPEAKER_CONTROL_RE = new RegExp(String.raw`[${c0Controls}\x7F]`);
const SPEAKER_INVISIBLE_RE = /(?:\p{Cf}|\u034F)/gu;
const SPEAKER_NAME_RE = /^[\p{L}\p{N} .,'’()&-]{1,80}$/u;

export class PodcastSummaryBudgetError extends Error {
  constructor(detail: string) {
    super(`Podcast summary could not be prepared safely: ${detail}`);
    this.name = "PodcastSummaryBudgetError";
  }
}

export function sanitizeSpeakerName(raw: unknown, id: number): string {
  const fallback = `Speaker ${id}`;
  if (typeof raw !== "string" || SPEAKER_CONTROL_RE.test(raw)) return fallback;
  const cleaned = raw.replace(SPEAKER_INVISIBLE_RE, "").replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned.length > MAX_SPEAKER_NAME_LENGTH || !SPEAKER_NAME_RE.test(cleaned)) {
    return fallback;
  }
  return cleaned;
}

export interface PodcastTurn {
  speaker_id: number | null;
  speaker_name: string;
  start: number;
  end: number;
  text: string;
}

function hms(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds || 0));
  return [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
}

function joinWords(words: SttWord[]): string {
  let output = "";
  for (const item of words) {
    const token = item.word.trim();
    if (!token) continue;
    if (!output || /^[,.;:!?%)\]}]/.test(token) || /^['’](?:s|t|re|ve|ll|d|m)$/i.test(token)) output += token;
    else output += ` ${token}`;
  }
  return output.trim();
}

export function buildPodcastTurns(words: SttWord[], segments: SttSegment[]): PodcastTurn[] {
  const wordSpeakers = words.some((word) => word.speaker !== null);
  if (!words.length || (!wordSpeakers && segments.length)) {
    return segments.map((segment) => ({
      speaker_id: segment.speaker,
      speaker_name: segment.speaker === null ? "Speaker" : `Speaker ${segment.speaker}`,
      start: segment.start,
      end: segment.end,
      text: segment.text,
    }));
  }
  const turns: PodcastTurn[] = [];
  let current: { speaker: number | null; start: number; end: number; words: SttWord[] } | null = null;
  for (const word of words) {
    const gap = current ? word.start - current.end : 0;
    if (!current || current.speaker !== word.speaker || gap > 2.5 || current.words.length >= 260) {
      if (current) {
        turns.push({
          speaker_id: current.speaker,
          speaker_name: current.speaker === null ? "Speaker" : `Speaker ${current.speaker}`,
          start: current.start,
          end: current.end,
          text: joinWords(current.words),
        });
      }
      current = { speaker: word.speaker, start: word.start, end: word.end, words: [word] };
    } else {
      current.words.push(word);
      current.end = word.end;
    }
  }
  if (current) {
    turns.push({
      speaker_id: current.speaker,
      speaker_name: current.speaker === null ? "Speaker" : `Speaker ${current.speaker}`,
      start: current.start,
      end: current.end,
      text: joinWords(current.words),
    });
  }
  return turns.filter((turn) => turn.text);
}

interface PodcastSource { title: string; extraction_config?: { speaker_names?: string[]; author?: string; custom_prompt?: string; language?: string } }
interface PodcastArticle { id: string; title: string; content?: string; url?: string; published_at?: string }
interface SpeakerMapping { speaker_id?: number; name?: string; confidence?: number; evidence?: string }

interface PodcastEpisodeRow extends PodcastArticle {
  ai_summary: string | null;
  audio_url: string;
  audio_mime_type: string;
  duration_seconds: number | null;
  extraction_config: PodcastSource["extraction_config"];
  feed_title: string;
  feed_url: string;
  metadata: { speaker_mapping_attempted?: boolean } | null;
  processing_started_at: Date | null;
  speaker_map: SpeakerMapping[];
  transcript_status: string;
  transcript_text: string;
  turns: PodcastTurn[];
}

function extractKeyterms(feed: PodcastSource, article: PodcastArticle): string[] {
  const configured = Array.isArray(feed.extraction_config?.speaker_names) ? feed.extraction_config.speaker_names : [];
  const source = [feed.title, feed.extraction_config?.author, article.title, stripHtml(article.content || "").slice(0, 5000)].filter(Boolean).join("\n");
  const candidates = [
    ...configured,
    feed.extraction_config?.author,
    ...(source.match(/\b(?:[A-Z][\p{L}'’.-]+|[A-Z]{2,})(?:\s+(?:[A-Z][\p{L}'’.-]+|[A-Z]{2,})){0,3}\b/gu) || []),
    ...(source.match(/\b[A-Z][A-Z0-9.-]{1,12}\b/g) || []),
  ];
  const blocked = new Set(["The", "This", "That", "With", "From", "About", "Episode", "Podcast", "Today"]);
  const unique = new Map<string, string>();
  for (const raw of candidates) {
    const value = String(raw || "").replace(/\s+/g, " ").trim().slice(0, 50);
    if (value.length < 2 || blocked.has(value)) continue;
    unique.set(value.toLowerCase(), value);
    if (unique.size >= 100) break;
  }
  return [...unique.values()];
}

function mappingEvidence(turns: PodcastTurn[], candidates: string[]): string {
  const first = turns.filter((turn) => turn.start <= 7 * 60);
  const names = candidates
    .flatMap((name) => name.split(/\s+/).filter((part) => part.length >= 3))
    .slice(0, 40)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = names.length ? new RegExp(`\\b(?:${names.join("|")})\\b`, "i") : null;
  const addressed: PodcastTurn[] = [];
  if (pattern) {
    for (let i = 0; i < turns.length; i++) {
      if (!pattern.test(turns[i].text)) continue;
      for (let j = Math.max(0, i - 1); j <= Math.min(turns.length - 1, i + 1); j++) addressed.push(turns[j]);
    }
  }
  const unique = new Map([...first, ...addressed].map((turn) => [`${turn.speaker_id}:${turn.start}`, turn]));
  return [...unique.values()]
    .sort((a, b) => a.start - b.start)
    .map((turn) => `[${hms(turn.start)}] ${turn.speaker_name}: ${turn.text}`)
    .join("\n")
    .slice(0, 24_000);
}

async function identifySpeakers(opts: {
  userId: string;
  model: string;
  feed: PodcastSource;
  article: PodcastArticle;
  turns: PodcastTurn[];
  candidates: string[];
  executionMode?: "interactive" | "automatic";
}): Promise<SpeakerMapping[]> {
  const ids = [...new Set(opts.turns.map((turn) => turn.speaker_id).filter((id): id is number => id !== null))].sort((a, b) => a - b);
  if (!ids.length) return [];
  const result = await callLLM({
    model: opts.model,
    userId: opts.userId,
    credentialPolicy: "user-only",
    feature: "podcast-speaker-map",
    system: UNTRUSTED_DATA_RULE,
    maxTokens: 3000,
    executionMode: opts.executionMode,
    responseSchema: {
      type: "object",
      properties: {
        mappings: {
          type: "array",
          items: {
            type: "object",
            properties: {
              speaker_id: { type: "integer" },
              name: { type: "string" },
              confidence: { type: "number" },
              evidence: { type: "string" },
            },
            required: ["speaker_id", "name", "confidence", "evidence"],
          },
        },
      },
      required: ["mappings"],
    },
    messages: [{
      role: "user",
      content: `Identify diarized podcast speakers using explicit linguistic evidence only.\n\nPodcast: ${opts.feed.title}\nEpisode: ${opts.article.title}\nFeed author: ${opts.feed.extraction_config?.author || "unknown"}\nCandidate people/terms from RSS and feed settings: ${opts.candidates.join(", ")}\nObserved IDs: ${ids.join(", ")}\n\nReturn every observed ID exactly once. Use a real person's name only when supported by self-introduction, direct address, or unambiguous dialogue. Otherwise return "Speaker N" with confidence 0. Do not infer from speaking time or candidate order.\n\nTranscript evidence:\n${mappingEvidence(opts.turns, opts.candidates)}`,
    }],
  });
  try {
    const parsed = JSON.parse(result.text);
    return Array.isArray(parsed?.mappings) ? parsed.mappings : [];
  } catch {
    return [];
  }
}

export function namedTranscript(turns: PodcastTurn[], mappings: SpeakerMapping[]): { turns: PodcastTurn[]; text: string; speakerMap: SpeakerMapping[] } {
  const names = new Map<number, string>();
  const sanitizedMappings: SpeakerMapping[] = [];
  for (const mapping of mappings) {
    const id = Number(mapping?.speaker_id);
    if (!Number.isFinite(id)) continue;
    const confidence = Number(mapping?.confidence) || 0;
    const safeName = confidence >= 0.7 && mapping?.name
      ? sanitizeSpeakerName(mapping.name, id)
      : `Speaker ${id}`;
    names.set(id, safeName);
    sanitizedMappings.push({ ...mapping, speaker_id: id, name: safeName });
  }
  const named = turns.map((turn) => ({
    ...turn,
    speaker_name: turn.speaker_id === null ? "Speaker" : names.get(turn.speaker_id) || `Speaker ${turn.speaker_id}`,
  }));
  return {
    turns: named,
    text: named.map((turn) => `[${hms(turn.start)}] ${turn.speaker_name}: ${turn.text}`).join("\n"),
    speakerMap: sanitizedMappings,
  };
}

export async function summarizeTranscript(opts: {
  userId: string;
  model: string;
  prompt: string;
  outputLanguage?: unknown;
  feed: PodcastSource;
  article: PodcastArticle;
  transcript: string;
  executionMode?: "interactive" | "automatic";
}): Promise<{ summary: string; inputMode: "full" | "chunk-notes"; chunks: number }> {
  let source = opts.transcript;
  let inputMode: "full" | "chunk-notes" = "full";
  let chunks = 1;
  if (source.length > 110_000) {
    inputMode = "chunk-notes";
    const parts: string[] = [];
    let part = "";
    for (const line of source.split("\n")) {
      const fragments = line.match(/[\s\S]{1,55000}/g) || [""];
      for (const fragment of fragments) {
        if (part && part.length + fragment.length + 1 > 55_000) {
          parts.push(part);
          part = "";
        }
        part += `${part ? "\n" : ""}${fragment}`;
      }
    }
    if (part) parts.push(part);
    if (parts.length > MAX_PODCAST_SUMMARY_CHUNKS) {
      throw new PodcastSummaryBudgetError(
        `transcript requires ${parts.length} summary chunks, exceeding the ${MAX_PODCAST_SUMMARY_CHUNKS}-chunk limit; inspect the transcript for repetition or re-transcribe with another model`,
      );
    }
    chunks = parts.length;
    const notes: string[] = [];
    for (let i = 0; i < parts.length; i++) {
      const result = await callLLM({
        model: opts.model,
        userId: opts.userId,
        credentialPolicy: "user-only",
        feature: "podcast-summary-chunk",
        system: withUntrustedSystemRule(recapOutputLanguageInstruction(opts.outputLanguage)),
        maxTokens: 7000,
        executionMode: opts.executionMode,
        messages: [{
          role: "user",
          content: `Create exhaustive chronological notes for transcript part ${i + 1}/${parts.length}. Preserve speaker attribution, every substantive topic, exact numbers, names, and a small set of verbatim quotes. Ignore ads and sponsor reads. Do not add facts.\n\n${parts[i]}`,
        }],
      });
      notes.push(`TRANSCRIPT PART ${i + 1}/${parts.length}\n${result.text}`);
    }
    source = notes.join("\n\n");
  }
  const result = await callLLM({
    model: opts.model,
    userId: opts.userId,
    credentialPolicy: "user-only",
    feature: "podcast-summary",
    system: withUntrustedSystemRule(opts.prompt),
    maxTokens: 16_000,
    executionMode: opts.executionMode,
    messages: [{
      role: "user",
      content: `Podcast: ${opts.feed.title}\nEpisode: ${opts.article.title}\nPublished: ${opts.article.published_at}\nEpisode description: ${stripHtml(opts.article.content || "").slice(0, 5000)}\n\nCOMPLETE TRANSCRIPT${inputMode === "chunk-notes" ? " NOTES" : ""}:\n${source}`,
    }],
  });
  if (!result.text.trim()) throw new Error("The selected recap model returned an empty summary");
  return { summary: result.text.trim(), inputMode, chunks };
}

export async function sendEpisodeEmail(userId: string, feed: PodcastSource, article: PodcastArticle, summary: string): Promise<void> {
  const resendKey = await getSecret("RESEND_API_KEY");
  if (!resendKey) throw new Error("Recap email delivery failed: missing email service credential");
  const user = await getAuth().getUser(userId).catch(() => null);
  if (!user?.email) throw new Error("Recap email delivery failed: recipient lookup unavailable");
  const html = renderEmailMarkdown(summary);
  const sourceUrl = safeExternalUrl(article.url);
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: "podcast@example.com",
      to: [user.email],
      subject: `🎙️ ${feed.title} — ${article.title}`.replace(/[\r\n]+/g, " "),
      html: `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:680px;margin:auto;padding:24px"><h1 style="font-size:20px">🎙️ Episode Brief</h1><div style="line-height:1.6;font-size:14px">${html}</div>${sourceUrl ? `<p style="margin-top:24px"><a href="${escapeHtml(sourceUrl)}" target="_blank" rel="noopener noreferrer">Open original episode</a></p>` : ""}</div>`,
      text: [
        "Episode Brief",
        summary,
        sourceUrl ? `Open original episode: ${sourceUrl}` : "",
      ].filter(Boolean).join("\n\n"),
    }),
  });
  if (!response.ok) throw new Error(`Recap email delivery failed (${response.status})`);
}

async function upsertEpisodeBrief(userId: string, feed: PodcastSource, article: PodcastArticle, summary: string, preferences: UserPreferences, automatic: boolean): Promise<void> {
  const config = preferences.podcast_episode_recap || {};
  if (config.enabled === false) return;
  const content = JSON.stringify({ text: summary, refs: [{ ref: 1, title: article.title, source: feed.title, url: article.url }] });
  const existing = await queryOne(
    `SELECT id FROM digests WHERE user_id = $1 AND digest_type = 'podcast_episode' AND custom_prompt = $2 LIMIT 1`,
    [userId, article.id],
  );
  if (existing) {
    await query(`UPDATE digests SET content = $1, article_count = 1 WHERE id = $2`, [content, existing.id]);
  } else {
    await query(
      `INSERT INTO digests (user_id, digest_type, content, period_start, period_end, article_count, custom_prompt)
       VALUES ($1, 'podcast_episode', $2, $3, $3, 1, $4)`,
      [userId, content, new Date().toISOString(), article.id],
    );
    if (config.emailEnabled) {
      try { await sendEpisodeEmail(userId, feed, article, summary); }
      catch {
        await reportProcessingFailure({ userId, job: `podcast-email:${article.id}`, title: article.title,
          articleId: article.id, stage: "Episode recap email delivery", automatic, outcome: "stopped",
          error: new Error("Recap email delivery failed") });
      }
    }
  }
}

export function publicProcessingError(error: unknown): string {
  if (error instanceof LLMKeyRequiredError || error instanceof LLMBudgetError || error instanceof PodcastSttInputError || error instanceof PodcastSummaryBudgetError) return error.message;
  const raw = String((error as { message?: string })?.message || error);
  if (/exceeds the \d+ MB .*safety limit/i.test(raw)) return "The audio file exceeds the selected transcription provider's safe upload limit. Choose a provider that supports this episode size.";
  return processingFailureReason(error);
}

export async function processPodcastEpisode(opts: {
  articleId: string;
  userId: string;
  regenerateSummary?: boolean;
  retranscribe?: boolean;
  executionMode?: "interactive" | "automatic";
}): Promise<{ summary: string; transcriptStatus: string; reusedTranscript: boolean }> {
  const row = await queryOne<PodcastEpisodeRow>(
    `SELECT a.*, f.title AS feed_title, f.url AS feed_url, f.extraction_config,
            pt.audio_url, pt.audio_mime_type, pt.duration_seconds, pt.status AS transcript_status,
            pt.transcript_text, pt.words, pt.turns, pt.speaker_map, pt.metadata, pt.processing_started_at
       FROM articles a
       JOIN feeds f ON f.id = a.feed_id AND f.feed_type = 'podcast'
       JOIN podcast_transcripts pt ON pt.article_id = a.id
      WHERE a.id = $1 AND a.user_id = $2`,
    [opts.articleId, opts.userId],
  );
  if (!row) throw new Error("Podcast episode not found");
  if (["transcribing", "mapping", "summarizing"].includes(row.transcript_status) && row.processing_started_at && Date.now() - new Date(row.processing_started_at).getTime() < 30 * 60_000) {
    throw new Error("This episode is already being processed");
  }
  if (row.ai_summary && row.transcript_status === "complete" && !opts.regenerateSummary && !opts.retranscribe) {
    return { summary: row.ai_summary, transcriptStatus: "complete", reusedTranscript: true };
  }

  const preferences = await getUserPrefs(opts.userId);
  const model = await getModelPref(opts.userId, "podcast_summary");
  const { provider: sttProvider, model: sttModel } = resolvePodcastSttSelection(preferences);
  const feed = { title: row.feed_title, url: row.feed_url, extraction_config: row.extraction_config || {} };
  const article = row;
  const basePrompt = String(feed.extraction_config.custom_prompt || "").trim() || await getPodcastSummaryPrompt(opts.userId);
  const prompt = appendRecapOutputLanguage(basePrompt, preferences.recap_output_language);
  let turns: PodcastTurn[] = Array.isArray(row.turns) ? row.turns : [];
  let speakerMap: SpeakerMapping[] = Array.isArray(row.speaker_map) ? row.speaker_map : [];
  let transcriptText = String(row.transcript_text || "");
  const reusedTranscript = !!transcriptText && !opts.retranscribe;

  const lock = await queryOne(
    `UPDATE podcast_transcripts
        SET status = $1, processing_started_at = now(), error = NULL,
            attempts = attempts + 1, updated_at = now()
      WHERE article_id = $2 AND user_id = $3
        AND (status NOT IN ('transcribing', 'mapping', 'summarizing')
             OR processing_started_at IS NULL
             OR processing_started_at < now() - interval '30 minutes')
      RETURNING article_id, attempts`,
    [reusedTranscript ? "summarizing" : "transcribing", opts.articleId, opts.userId],
  );
  if (!lock) throw new Error("This episode is already being processed");

  let stage = reusedTranscript ? "Episode summary" : "Audio transcription";
  const attemptStarted = Date.now();
  try {
    if (!reusedTranscript) {
      const keyterms = extractKeyterms(feed, article);
      const stt = await transcribePodcast({
        userId: opts.userId,
        provider: sttProvider,
        model: sttModel,
        audioUrl: row.audio_url,
        audioMimeType: row.audio_mime_type,
        durationSeconds: row.duration_seconds,
        language: feed.extraction_config.language || null,
        keyterms,
      });
      turns = buildPodcastTurns(stt.words, stt.segments);
      transcriptText = stt.text || turns.map((turn) => turn.text).join(" ");
      await query(
        `UPDATE podcast_transcripts
            SET status = 'mapping', stt_provider = $1, stt_model = $2, language = $3,
                duration_seconds = $4, transcript_text = $5, words = $6::jsonb,
                turns = $7::jsonb, metadata = metadata || $8::jsonb, updated_at = now()
          WHERE article_id = $9 AND user_id = $10`,
        [stt.provider, stt.model, stt.language, stt.duration, transcriptText, JSON.stringify(stt.words), JSON.stringify(turns),
          JSON.stringify({ diarized: stt.diarized, stt_usage: stt.usage, stt_input_mode: stt.inputMode || null, stt_routing: stt.routing || null, keyterm_count: keyterms.length, transcript_word_count: transcriptText.split(/\s+/).filter(Boolean).length }), opts.articleId, opts.userId],
      );
      if (stt.diarized) {
        stage = "Speaker identification";
        speakerMap = await identifySpeakers({ userId: opts.userId, model, feed, article, turns, candidates: keyterms, executionMode: opts.executionMode });
      } else {
        speakerMap = [];
      }
      const named = namedTranscript(turns, speakerMap);
      turns = named.turns;
      transcriptText = named.text;
      speakerMap = named.speakerMap;
      await query(
        `UPDATE podcast_transcripts SET status = 'summarizing', turns = $1::jsonb,
                speaker_map = $2::jsonb,
                metadata = metadata || '{"speaker_mapping_attempted":true}'::jsonb,
                updated_at = now()
          WHERE article_id = $3 AND user_id = $4`,
        [JSON.stringify(turns), JSON.stringify(speakerMap), opts.articleId, opts.userId],
      );
    } else {
      if (!row.metadata?.speaker_mapping_attempted && !speakerMap.length && turns.some((turn) => turn.speaker_id !== null)) {
        stage = "Speaker identification";
        await query(`UPDATE podcast_transcripts SET status = 'mapping', updated_at = now() WHERE article_id = $1 AND user_id = $2`, [opts.articleId, opts.userId]);
        const keyterms = extractKeyterms(feed, article);
        speakerMap = await identifySpeakers({ userId: opts.userId, model, feed, article, turns, candidates: keyterms, executionMode: opts.executionMode });
        const named = namedTranscript(turns, speakerMap);
        turns = named.turns;
        speakerMap = named.speakerMap;
        await query(
          `UPDATE podcast_transcripts SET status = 'summarizing', turns = $1::jsonb,
                  speaker_map = $2::jsonb,
                  metadata = metadata || '{"speaker_mapping_attempted":true}'::jsonb,
                  updated_at = now()
            WHERE article_id = $3 AND user_id = $4`,
          [JSON.stringify(turns), JSON.stringify(speakerMap), opts.articleId, opts.userId],
        );
      }
      transcriptText = turns.length
        ? turns.map((turn) => `[${hms(turn.start)}] ${turn.speaker_name}: ${turn.text}`).join("\n")
        : transcriptText;
    }

    stage = "Episode summary";
    const generated = await summarizeTranscript({
      userId: opts.userId,
      model,
      prompt,
      outputLanguage: preferences.recap_output_language,
      feed,
      article,
      transcript: transcriptText,
      executionMode: opts.executionMode,
    });
    await query(
      `WITH completed AS (UPDATE podcast_transcripts
          SET status = 'complete', completed_at = now(), processing_started_at = NULL,
              error = NULL, metadata = metadata || $1::jsonb, updated_at = now()
        WHERE article_id = $2 AND user_id = $3 RETURNING article_id,user_id)
       UPDATE articles a SET ai_summary=$4, recap_ready_at=now()
         FROM completed c WHERE a.id=c.article_id AND a.user_id=c.user_id`,
      [JSON.stringify({ summary_model: model, summary_input_mode: generated.inputMode, summary_chunks: generated.chunks }), opts.articleId, opts.userId, generated.summary],
    );
    await resolveProcessingFailure(opts.userId, `podcast:${opts.articleId}`);
    stage = "Episode recap delivery";
    await upsertEpisodeBrief(opts.userId, feed, article, generated.summary, preferences, opts.executionMode === "automatic");
    return { summary: generated.summary, transcriptStatus: "complete", reusedTranscript };
  } catch (error: unknown) {
    const message = publicProcessingError(error).slice(0, 1000);
    const diagnostics = podcastFailureDiagnostics(error, {
      stage, provider: stage === 'Audio transcription' ? sttProvider : model.includes('/') ? 'openrouter' : 'gemini',
      model: stage === 'Audio transcription' ? sttModel : model,
      attempt: Number(lock.attempts), elapsedSeconds: Math.floor((Date.now() - attemptStarted) / 1000),
    });
    const sttContext = stage === "Audio transcription" ? { stt_provider: sttProvider, stt_model: diagnostics.model } : {};
    const timingFailure = error instanceof PodcastSttInputError && error.timingDiagnostics
      ? { ...sttContext, recorded_at: new Date().toISOString(), timing: error.timingDiagnostics } : null;
    const retryableFailure = error instanceof LLMBudgetError
      || isRetryableLLMError(error)
      || /\b(?:429|503)\b|RESOURCE_EXHAUSTED|UNAVAILABLE|quota (?:exhausted|exceeded)|rate limit|high demand/i.test(String((error as Error)?.message || error));
    await query(
      `UPDATE podcast_transcripts SET status = 'failed', error = $1,
              processing_started_at = NULL,
              attempts = CASE WHEN $5 THEN greatest(attempts, 4) WHEN $4 THEN greatest(attempts - 1, 0) ELSE attempts END,
              metadata = COALESCE(metadata, '{}'::jsonb) || $6::jsonb,
              updated_at = now()
        WHERE article_id = $2 AND user_id = $3`,
      [message, opts.articleId, opts.userId, error instanceof LLMKeyRequiredError || retryableFailure, error instanceof PodcastSttInputError || error instanceof PodcastSummaryBudgetError,
        JSON.stringify({ last_processing_failure: { ...diagnostics, stage, recorded_at: new Date().toISOString() },
          ...(timingFailure ? { last_stt_validation_failure: timingFailure } : {}) })],
    );
    await logError({ source: opts.executionMode === "automatic" ? "cron" : "api",
      functionName: "process-podcast-episode", userId: opts.userId,
      message, details: { article_id: opts.articleId, stage, ...sttContext, diagnostics,
        ...(timingFailure ? { stt_validation: timingFailure } : {}) } });
    await reportProcessingFailure({ userId: opts.userId, job: `podcast:${opts.articleId}`,
      articleId: opts.articleId, title: article.title, stage, error, diagnostics,
      automatic: opts.executionMode === "automatic",
      outcome: error instanceof PodcastSttInputError || error instanceof PodcastSummaryBudgetError ? "stopped"
        : retryableFailure || error instanceof LLMKeyRequiredError || Number(lock.attempts) < 4 ? "retrying" : "stopped" });
    throw error;
  }
}
