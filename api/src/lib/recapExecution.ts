// Keep caller < total work < lease < Cloud Run. No output/thinking cap.
export const RECAP_MODEL_MS = 8 * 60_000;
export const RECAP_REASONING_MODEL_MS = 60 * 60_000;
export const RECAP_BACKGROUND_WORK_MS = 70 * 60_000;
export const RECAP_BACKGROUND_LEASE_MS = 75 * 60_000;
export const RECAP_JOB_MS = 80 * 60_000;
export const RECAP_WORK_MS = 25 * 60_000;
export const RECAP_LEASE_MS = 28 * 60_000;
export const RECAP_AUDIO_LEASE_MS = 31 * 60_000;
// Leave time to synthesize up to 40 discussion turns after factual review. Read-aloud skips both model calls.
export const RECAP_AUDIO_SPEECH_RESERVE_MS = 25 * 60_000;
export const RECAP_AUDIO_REQUEST_SPEECH_RESERVE_MS = 10 * 60_000;
export const RECAP_AUDIO_REVIEW_RESERVE_MS = 10 * 60_000;
const RECAP_REASONING_FEATURES = new Set(["recap", "recap-audio-script", "recap-audio-grounding"]);
export function recapAudioLeaseMs(kind: "read_aloud" | "discussion"): number {
  return kind === "discussion" ? RECAP_BACKGROUND_LEASE_MS : RECAP_AUDIO_LEASE_MS;
}
export function recapModelBudget(model: string, feature?: string): number {
  return !!feature && RECAP_REASONING_FEATURES.has(feature) && /^(?:google\/)?gemini-4-(?:neon|carbon|argon)$/.test(model)
    ? RECAP_REASONING_MODEL_MS : RECAP_MODEL_MS;
}
