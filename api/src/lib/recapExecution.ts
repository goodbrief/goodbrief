// Keep caller < total work < lease < Cloud Run. No output/thinking cap.
export const RECAP_MODEL_MS = 8 * 60_000;
export const RECAP_REASONING_MODEL_MS = 60 * 60_000;
export const RECAP_BACKGROUND_WORK_MS = 70 * 60_000;
export const RECAP_BACKGROUND_LEASE_MS = 75 * 60_000;
export const RECAP_JOB_MS = 80 * 60_000;
export const RECAP_WORK_MS = 25 * 60_000;
export const RECAP_LEASE_MS = 28 * 60_000;
export function recapModelBudget(model: string, feature?: string): number {
  return feature === "recap" && /^(?:google\/)?gemini-4-(?:neon|carbon|argon)$/.test(model)
    ? RECAP_REASONING_MODEL_MS : RECAP_MODEL_MS;
}
