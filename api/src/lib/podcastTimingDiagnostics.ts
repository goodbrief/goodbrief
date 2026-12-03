/** Numeric-only evidence. Never include transcript text, speaker labels,
 * source URLs, raw provider responses or credentials in this structure. */
export interface PodcastTimingDiagnostics {
  version: 1;
  durationSource: "stored_episode_metadata" | "unknown";
  expectedDurationSeconds: number | null;
  toleranceSeconds: number;
  itemCount: number;
  invalidItemCount: number;
  reasons: { nonfinite: number; negative: number; reversed: number; beyondDuration: number };
  firstInvalid: { index: number; start: number | null; end: number | null } | null;
  maximumEndSeconds: number | null;
  maximumOverrunSeconds: number | null;
}

export function podcastTimingDiagnostics(items: { start: number; end: number }[], duration?: number | null): PodcastTimingDiagnostics {
  const expected = Number.isFinite(duration) && duration! > 0 ? Number(duration) : null;
  const result: PodcastTimingDiagnostics = {
    version: 1, durationSource: expected === null ? "unknown" : "stored_episode_metadata",
    expectedDurationSeconds: expected, toleranceSeconds: 2, itemCount: items.length,
    invalidItemCount: 0, reasons: { nonfinite: 0, negative: 0, reversed: 0, beyondDuration: 0 },
    firstInvalid: null, maximumEndSeconds: null, maximumOverrunSeconds: null,
  };
  const finite = (value: number) => Number.isFinite(value) ? value : null;
  items.forEach((item, index) => {
    const flags = {
      nonfinite: !Number.isFinite(item.start) || !Number.isFinite(item.end),
      negative: item.start < 0,
      reversed: item.end < item.start,
      beyondDuration: expected !== null && item.end > expected + result.toleranceSeconds,
    };
    for (const key of Object.keys(flags) as (keyof typeof flags)[]) if (flags[key]) result.reasons[key]++;
    if (Object.values(flags).some(Boolean)) {
      result.invalidItemCount++;
      result.firstInvalid ??= { index, start: finite(item.start), end: finite(item.end) };
    }
    if (Number.isFinite(item.end)) result.maximumEndSeconds = Math.max(result.maximumEndSeconds ?? item.end, item.end);
  });
  if (expected !== null && result.maximumEndSeconds !== null) {
    result.maximumOverrunSeconds = Math.max(0, result.maximumEndSeconds - expected);
  }
  return result;
}

export type PodcastTimingAdjustment = "none" | "clamped" | "rescaled" | "milliseconds";

export type FittedPodcastTimestamps<T extends { start: number; end: number }> =
  | { ok: true; items: T[]; adjustment: PodcastTimingAdjustment }
  | { ok: false; diagnostics: PodcastTimingDiagnostics };

const STRETCH_LIMIT = 2;

function structurallyInvalid(diagnostics: PodcastTimingDiagnostics): boolean {
  return diagnostics.reasons.nonfinite > 0 || diagnostics.reasons.negative > 0 || diagnostics.reasons.reversed > 0;
}

function clampToDuration<T extends { start: number; end: number }>(items: T[], duration: number): T[] {
  const fitted: T[] = [];
  for (const item of items) {
    if (item.start >= duration) continue;
    const start = Math.max(item.start, 0);
    const end = Math.min(item.end, duration);
    if (!(end > start)) continue;
    fitted.push({ ...item, start, end });
  }
  return fitted;
}

/** Keep a transcript whose only problem is a clock that runs past the
 * publisher duration. File size on the failing episodes matches that
 * duration, so the model clock is fit to the audio instead of the audio
 * being extended to the model. Clamping only shortens a turn that still
 * overlaps the episode. A turn that starts after the episode is never
 * deleted: the timeline is rescaled, or the transcript is rejected.
 * Non-finite, negative and reversed times stay rejected. A one-off turn
 * that overshoots by a large fraction stays rejected; a long ordered
 * transcript may be scaled back when it stays within twice the episode. */
export function fitPodcastTimestamps<T extends { start: number; end: number }>(
  items: T[],
  duration?: number | null,
  options?: { allowMilliseconds?: boolean },
): FittedPodcastTimestamps<T> {
  const diagnostics = podcastTimingDiagnostics(items, duration);
  if (structurallyInvalid(diagnostics)) return { ok: false, diagnostics };
  if (diagnostics.invalidItemCount === 0) return { ok: true, items, adjustment: "none" };
  const expected = diagnostics.expectedDurationSeconds;
  const maxEnd = diagnostics.maximumEndSeconds;
  if (expected === null || maxEnd === null || maxEnd <= 0) return { ok: false, diagnostics };

  if (options?.allowMilliseconds !== false) {
    const ratio = maxEnd / expected;
    if (ratio >= 800 && ratio <= 1200) {
      const converted = items.map((item) => ({ ...item, start: item.start / 1000, end: item.end / 1000 }));
      const fitted = fitPodcastTimestamps(converted, duration, { allowMilliseconds: false });
      if (!fitted.ok) return fitted;
      return { ok: true, items: fitted.items, adjustment: "milliseconds" };
    }
  }

  const overrun = diagnostics.maximumOverrunSeconds ?? Number.POSITIVE_INFINITY;
  const smallTail = overrun <= Math.max(45, expected * 0.03)
    && diagnostics.reasons.beyondDuration <= Math.max(3, Math.ceil(items.length * 0.1));
  if (smallTail) {
    const clamped = clampToDuration(items, expected);
    if (clamped.length === items.length) {
      const check = podcastTimingDiagnostics(clamped, expected);
      if (!structurallyInvalid(check) && check.invalidItemCount === 0) {
        return { ok: true, items: clamped, adjustment: "clamped" };
      }
    }
  }

  const minStart = items.reduce((min, item) => Number.isFinite(item.start) ? Math.min(min, item.start) : min, Number.POSITIVE_INFINITY);
  const startsAtAudio = minStart <= Math.max(15, Math.min(60, expected * 0.02));
  if (items.length >= 8 && maxEnd <= expected * STRETCH_LIMIT && startsAtAudio) {
    const scale = expected / maxEnd;
    const scaled = items.map((item) => ({ ...item, start: item.start * scale, end: item.end * scale }));
    const check = podcastTimingDiagnostics(scaled, expected);
    if (!structurallyInvalid(check) && check.invalidItemCount === 0) {
      return { ok: true, items: scaled, adjustment: "rescaled" };
    }
  }
  return { ok: false, diagnostics };
}
