import { query, queryOne } from "../lib/db.js";
import { DEFAULT_AI_MODEL } from "../lib/aiModels.js";
import { logError } from "../lib/errorLogger.js";
import {
  RECAP_AUDIO_LEASE_MS,
  RECAP_BACKGROUND_LEASE_MS,
  RECAP_BACKGROUND_WORK_MS,
  RECAP_MODEL_MS,
  RECAP_WORK_MS,
  recapModelBudget,
} from "../lib/recapExecution.js";
import type { RecapLease } from "../lib/recapGeneration.js";
import { dispatchRecapJob, isRecapJob } from "../lib/recapJobs.js";
import {
  attachRecapLease,
  claimRecapRecovery,
  queueRecapLease,
  recapFingerprint,
  releaseRecapRecovery,
} from "../lib/recapRecovery.js";
import { getDictionary } from "../recapModules/service.js";
import { validateAudio, validatePronunciations } from "../recapModules/validate.js";
import { defaultAudio, type AudioFormat, type EditionAudio } from "./config.js";
import { checkDiscussionFeasibility, orderedSections } from "./script.js";
import { MAX_TTS_CHARS, TtsInputBudgetError } from "../lib/ttsAudio.js";
import { TtsValidationError } from "../lib/ttsConfig.js";
import { LLMBudgetError } from "../lib/llmUsage.js";
import { LLMKeyRequiredError } from "../lib/llmCredentials.js";
import { TtsProviderError } from "../lib/ttsGemini.js";

const INTERACTIVE_LEASE_MINUTES = Math.round(RECAP_AUDIO_LEASE_MS / 60_000);
const BACKGROUND_LEASE_MINUTES = Math.round(RECAP_BACKGROUND_LEASE_MS / 60_000);

// Longer than the execution window (31 min interactive, 75 min background).
// Never expose the fence or storage reference.
function liveSql(prefix = ""): string {
  return `${prefix}started_at >= now() - CASE WHEN ${prefix}kind = 'discussion' THEN interval '${BACKGROUND_LEASE_MINUTES} minutes' ELSE interval '${INTERACTIVE_LEASE_MINUTES} minutes' END`;
}

const live = liveSql();

export const audioStatusSql = `(SELECT jsonb_agg(jsonb_build_object('kind', kind,
  'ready', audio_url IS NOT NULL, 'in_progress', audio_url IS NULL AND COALESCE(${live}, false), 'failure', failure))
  FROM recap_audio WHERE digest_id = digests.id) AS recordings`;

export const audioConfigSql = `(SELECT jsonb_build_object('audio', audio, 'model', model)
  FROM recap_editions WHERE user_id = digests.user_id AND key = digests.digest_type) AS edition`;

const defaultModelSql = `(SELECT preferences->'model_preferences'->>'digest'
  FROM profiles WHERE user_id = digests.user_id) AS default_model`;

export type AudioWorkerContext = {
  token: string;
  audioLease: string;
};

export function audioJobKey(digestId: string, kind: AudioFormat["kind"]): string {
  return `_audio_${digestId}_${kind}`;
}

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
  default_model?: string | null;
};

function config(row: AudioRow): EditionAudio {
  const audio = row.edition?.audio ?? defaultAudio();
  validateAudio(audio);
  return audio;
}

export function withAudioStatus(input: Record<string, unknown>) {
  const { recordings, edition: _edition, default_model: _defaultModel, ...row } = input as AudioRow;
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
  if (error instanceof Error && (error.name === "RecapGenerationDeadlineError" || error.name === "TimeoutError")) {
    return "Audio generation exceeded its time budget before completing.";
  }
  return "Audio generation failed. Check provider access and quota before trying again.";
}

const fence = `digest_id = $1 AND kind = $3 AND started_at = $4::timestamptz
  AND EXISTS (SELECT FROM digests WHERE id = $1 AND user_id = $2)`;

const busy = {
  status: 409 as const,
  body: { error: "Check saved episode status before retrying.", in_progress: true },
};

function parseRecapMarkdown(content: string): string {
  let markdown = content;
  try {
    const parsed = JSON.parse(content);
    if (typeof parsed === "object" && parsed !== null) markdown = parsed.text;
  } catch {
    // Plain text recap.
  }
  return typeof markdown === "string" ? markdown : "";
}

async function runOwnedRecording(opts: {
  userId: string;
  id: string;
  kind: AudioFormat["kind"];
  digestType: string;
  createdAt: Date;
  format: AudioFormat;
  pronunciations: EditionAudio["pronunciations"];
  markdown: string;
  scriptModel?: string;
  initialLease: string;
  deadlineMs: number;
}) {
  const { userId, id, kind, digestType, createdAt, format, pronunciations, markdown, scriptModel, deadlineMs } = opts;
  let currentLease = opts.initialLease;
  const checkLease = async () => {
    if (Date.now() >= deadlineMs) {
      throw new TtsInputBudgetError("generation time budget exhausted. Check episode status.");
    }
    const renewed = await queryOne<{ lease: string }>(
      `UPDATE recap_audio
       SET started_at = now()
       WHERE ${fence} AND ${live}
       RETURNING started_at::text AS lease`,
      [id, userId, kind, currentLease],
    );
    if (!renewed) {
      throw new TtsInputBudgetError("generation lease expired. Check episode status.");
    }
    currentLease = renewed.lease;
  };

  try {
    const { entries } = await getDictionary(userId);
    validatePronunciations(entries);
    const { generateEpisode } = await import("../lib/tts.js");
    const audio = await generateEpisode({
      userId,
      digestId: id,
      digestType,
      format,
      markdown,
      createdAt,
      dictionary: entries,
      overrides: pronunciations,
      scriptModel,
      deadlineMs,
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
      [id, userId, kind, currentLease, audio.audioUrl, audio.durationSeconds, audio.fileSize],
    );
    if (!saved) return busy;
    return { status: 200 as const, body: { kind, ready: true, already_existed: false } };
  } catch (error) {
    const message = failureMessage(error);
    await query(`UPDATE recap_audio SET started_at = NULL, failure = $5 WHERE ${fence}`, [
      id,
      userId,
      kind,
      currentLease,
      message,
    ]);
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

export async function generateRecording(
  userId: string,
  id: string,
  kind: AudioFormat["kind"],
  worker?: AudioWorkerContext,
) {
  let attachedJobLease: RecapLease | null = null;
  if (worker) {
    if (!isRecapJob() || kind !== "discussion") return busy;
    attachedJobLease = await attachRecapLease(userId, audioJobKey(id, kind), worker.token, null, "");
    if (!attachedJobLease) return busy;
  }

  try {
    const row = await queryOne<AudioRow & { content: string; created_at: Date }>(
      `SELECT digest_type, content, created_at, ${audioConfigSql}, ${audioStatusSql}, ${defaultModelSql}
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
      const error = "Enable this audio format in Recaps settings first.";
      if (worker) {
        await query(`UPDATE recap_audio SET started_at = NULL, failure = $5 WHERE ${fence}`, [
          id,
          userId,
          kind,
          worker.audioLease,
          error,
        ]);
      }
      return { status: 400 as const, body: { error } };
    }

    const markdown = parseRecapMarkdown(row.content);
    if (!markdown.trim()) {
      const error = "Recap has no content";
      if (worker) {
        await query(`UPDATE recap_audio SET started_at = NULL, failure = $5 WHERE ${fence}`, [
          id,
          userId,
          kind,
          worker.audioLease,
          error,
        ]);
      }
      return { status: 400 as const, body: { error } };
    }

    const resolvedScriptModel = row.edition?.model || row.default_model || DEFAULT_AI_MODEL;
    const explicitScriptModel = row.edition?.model ?? row.default_model ?? undefined;
    const background =
      kind === "discussion" && recapModelBudget(resolvedScriptModel, "recap-audio-script") > RECAP_MODEL_MS;

    if (worker) {
      const attachedAudio = await queryOne<{ lease: string }>(
        `UPDATE recap_audio
         SET started_at = now()
         WHERE ${fence} AND ${live}
         RETURNING started_at::text AS lease`,
        [id, userId, kind, worker.audioLease],
      );
      if (!attachedAudio) return busy;
      return await runOwnedRecording({
        userId,
        id,
        kind,
        digestType: row.digest_type,
        createdAt: new Date(row.created_at),
        format,
        pronunciations,
        markdown,
        scriptModel: explicitScriptModel,
        initialLease: attachedAudio.lease,
        deadlineMs: Date.now() + RECAP_BACKGROUND_WORK_MS,
      });
    }

    if (background && !isRecapJob()) {
      if (process.env.RECAP_BACKGROUND_ENABLED !== "true") {
        return {
          status: 503 as const,
          body: {
            error: "Long discussion background worker is unavailable; no audio generation was started.",
            generation_failed: true,
          },
        };
      }
      try {
        if (markdown.length > MAX_TTS_CHARS) {
          throw new TtsInputBudgetError("recap exceeds the speech input limit.");
        }
        checkDiscussionFeasibility(orderedSections(markdown, format.section_order), format);
      } catch (error) {
        if (error instanceof TtsInputBudgetError) {
          return { status: 422 as const, body: { error: error.message, generation_failed: true } };
        }
        throw error;
      }
    }

    const claim = await queryOne<{ lease: string }>(
      `INSERT INTO recap_audio (id, digest_id, kind, started_at)
       SELECT CASE WHEN $3 = 'read_aloud' THEN id ELSE gen_random_uuid() END, id, $3, now()
       FROM digests WHERE id = $1 AND user_id = $2
       ON CONFLICT (digest_id, kind) DO UPDATE SET started_at = now(), failure = NULL
       WHERE recap_audio.audio_url IS NULL
         AND (recap_audio.started_at IS NULL OR NOT (${liveSql("recap_audio.")}))
       RETURNING started_at::text AS lease`,
      [id, userId, kind],
    );
    if (!claim) return busy;

    if (background && !isRecapJob()) {
      const jobKey = audioJobKey(id, kind);
      const jobConfig = recapFingerprint({ version: 1, digestId: id, kind, audioLease: claim.lease });
      let jobLease: RecapLease | null = null;
      try {
        const claimed = await claimRecapRecovery(userId, jobKey, null, jobConfig, false, true);
        jobLease = claimed.lease;
        if (!jobLease) {
          await query(`UPDATE recap_audio SET started_at = NULL WHERE ${fence}`, [id, userId, kind, claim.lease]);
          return busy;
        }
        await queueRecapLease(jobLease, {
          jobKind: "audio",
          digestId: id,
          kind,
          audioLease: claim.lease,
          generationAt: new Date().toISOString(),
        });
      } catch (error) {
        if (jobLease) await releaseRecapRecovery(jobLease).catch(() => {});
        const message = failureMessage(error);
        await query(`UPDATE recap_audio SET started_at = NULL, failure = $5 WHERE ${fence}`, [
          id,
          userId,
          kind,
          claim.lease,
          message,
        ]);
        return { status: 502 as const, body: { error: message, generation_failed: true } };
      }

      const confirmed = await dispatchRecapJob(jobLease);
      if (!confirmed) {
        await logError({
          source: "api",
          functionName: "recap-audio-background-dispatch",
          userId,
          level: "error",
          message: "Recap audio background submission could not be confirmed; no duplicate submission started",
          details: { kind },
        });
      }
      return {
        status: 202 as const,
        body: {
          kind,
          ready: false,
          in_progress: true,
          queued: true,
          submission_confirmed: confirmed,
        },
      };
    }

    return await runOwnedRecording({
      userId,
      id,
      kind,
      digestType: row.digest_type,
      createdAt: new Date(row.created_at),
      format,
      pronunciations,
      markdown,
      scriptModel: explicitScriptModel,
      initialLease: claim.lease,
      deadlineMs: Date.now() + (background ? RECAP_BACKGROUND_WORK_MS : RECAP_WORK_MS),
    });
  } finally {
    if (attachedJobLease) await releaseRecapRecovery(attachedJobLease).catch(() => {});
  }
}
