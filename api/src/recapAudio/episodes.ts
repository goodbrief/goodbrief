import { query, queryOne } from "../lib/db.js";
import { getDictionary } from "../recapModules/service.js";
import { validateAudio, validatePronunciations } from "../recapModules/validate.js";
import { defaultAudio, type AudioFormat, type EditionAudio } from "./config.js";
import { TtsInputBudgetError } from "../lib/ttsAudio.js";
import { TtsValidationError } from "../lib/ttsConfig.js";
import { LLMBudgetError } from "../lib/llmUsage.js";
import { LLMKeyRequiredError } from "../lib/llmCredentials.js";
import { TtsProviderError } from "../lib/ttsGemini.js";

// Longer than the HTTP request window. Never expose the fence or storage reference.
const live = "started_at >= now() - interval '31 minutes'";

export const audioStatusSql = `(SELECT jsonb_agg(jsonb_build_object('kind', kind,
  'ready', audio_url IS NOT NULL, 'in_progress', audio_url IS NULL AND COALESCE(${live}, false), 'failure', failure))
  FROM recap_audio WHERE digest_id = digests.id) AS recordings`;

export const audioConfigSql = `(SELECT jsonb_build_object('audio', audio, 'model', model)
  FROM recap_editions WHERE user_id = digests.user_id AND key = digests.digest_type) AS edition`;

type Status = {
  kind: AudioFormat["kind"];
  ready: boolean;
  in_progress: boolean;
  failure?: string;
};

type AudioRow = {
  digest_type: string;
  edition?: { audio?: EditionAudio | null; model?: string | null } | null;
  recordings?: Status[] | null;
};

function config(row: AudioRow): EditionAudio {
  const audio = row.edition?.audio ?? defaultAudio();
  validateAudio(audio);
  return audio;
}

export function withAudioStatus(input: Record<string, unknown>) {
  const { recordings, edition: _edition, ...row } = input as AudioRow;
  const audio = config(input as AudioRow).formats.flatMap(({ kind, enabled }) => {
    const status = recordings?.find((item: Status) => item.kind === kind);
    return enabled || status?.ready || status?.in_progress
      ? [status ?? { kind, ready: false, in_progress: false }]
      : [];
  });
  return { ...row, audio };
}

function failureMessage(error: unknown): string {
  if (
    error instanceof TtsInputBudgetError ||
    error instanceof TtsValidationError ||
    error instanceof TtsProviderError
  ) {
    return error.message;
  }
  if (error instanceof LLMBudgetError) {
    return "Speech or script budget exhausted. Check AI limits.";
  }
  if (error instanceof LLMKeyRequiredError) {
    return "Add your own key for the selected script, speech or transcription provider.";
  }
  return "Audio generation failed. Check provider access and quota before trying again.";
}

const fence = `digest_id = $1 AND kind = $3 AND started_at = $4::timestamptz
  AND EXISTS (SELECT FROM digests WHERE id = $1 AND user_id = $2)`;

export async function generateRecording(userId: string, id: string, kind: AudioFormat["kind"]) {
  const row = await queryOne<AudioRow & { content: string; created_at: Date }>(
    `SELECT digest_type, content, created_at, ${audioConfigSql}, ${audioStatusSql}
     FROM digests WHERE id = $1 AND user_id = $2`,
    [id, userId],
  );
  if (!row) return { status: 404 as const, body: { error: "Recap not found" } };

  const { formats, pronunciations } = config(row);
  const format = formats.find((item) => item.kind === kind);
  if (row.recordings?.some((item: Status) => item.kind === kind && item.ready)) {
    return { status: 200 as const, body: { kind, ready: true, already_existed: true } };
  }
  if (!format?.enabled) {
    return { status: 400 as const, body: { error: "Enable this audio format in Recaps settings first." } };
  }

  let markdown = row.content;
  try {
    const parsed = JSON.parse(row.content);
    if (typeof parsed === "object" && parsed !== null) markdown = parsed.text;
  } catch {
    // Plain text recap.
  }
  if (typeof markdown !== "string" || !markdown.trim()) {
    return { status: 400 as const, body: { error: "Recap has no content" } };
  }

  const busy = {
    status: 409 as const,
    body: { error: "Check saved episode status before retrying.", in_progress: true },
  };
  const claim = await queryOne<{ lease: string }>(
    `INSERT INTO recap_audio (id, digest_id, kind, started_at)
     SELECT CASE WHEN $3 = 'read_aloud' THEN id ELSE gen_random_uuid() END, id, $3, now()
     FROM digests WHERE id = $1 AND user_id = $2
     ON CONFLICT (digest_id, kind) DO UPDATE SET started_at = now(), failure = NULL
     WHERE recap_audio.audio_url IS NULL
       AND (recap_audio.started_at IS NULL OR NOT (recap_audio.${live}))
     RETURNING started_at::text AS lease`,
    [id, userId, kind],
  );
  if (!claim) return busy;

  const args = [id, userId, kind, claim.lease];
  const checkLease = async () => {
    const owned = await queryOne(`SELECT 1 FROM recap_audio WHERE ${fence} AND ${live}`, args);
    if (!owned) {
      throw new TtsInputBudgetError("generation lease expired. Check episode status.");
    }
  };

  try {
    const { entries } = await getDictionary(userId);
    validatePronunciations(entries);
    const { generateEpisode } = await import("../lib/tts.js");
    const audio = await generateEpisode({
      userId,
      digestId: id,
      digestType: row.digest_type,
      format,
      markdown,
      createdAt: new Date(row.created_at),
      dictionary: entries,
      overrides: pronunciations,
      scriptModel: row.edition?.model ?? undefined,
      checkLease,
    });
    const saved = await queryOne(
      `WITH saved AS (
         UPDATE recap_audio
         SET audio_url = $5, duration_seconds = $6, file_size = $7, started_at = NULL
         WHERE ${fence} AND ${live}
         RETURNING id
       )
       UPDATE profiles
       SET podcast_feed_token = COALESCE(podcast_feed_token, gen_random_uuid()::text)
       WHERE user_id = $2 AND EXISTS (SELECT FROM saved)
       RETURNING 1`,
      [...args, audio.audioUrl, audio.durationSeconds, audio.fileSize],
    );
    if (!saved) return busy;
    return { status: 200 as const, body: { kind, ready: true, already_existed: false } };
  } catch (error) {
    const message = failureMessage(error);
    await query(`UPDATE recap_audio SET started_at = NULL, failure = $5 WHERE ${fence}`, [...args, message]);
    const status =
      error instanceof LLMBudgetError
        ? (429 as const)
        : error instanceof TtsInputBudgetError ||
            error instanceof TtsValidationError ||
            error instanceof LLMKeyRequiredError
          ? (422 as const)
          : (502 as const);
    return { status, body: { error: message, generation_failed: true } };
  }
}
