import { describe, expect, it } from "vitest";
import { fitPodcastTimestamps, podcastTimingDiagnostics } from "../podcastTimingDiagnostics.js";
describe("safe transcription timing evidence", () => {
  it("distinguishes malformed times from duration overshoot without recording text", () => {
    const result = podcastTimingDiagnostics([
      { start: NaN, end: 2, text: "PRIVATE TRANSCRIPT", url: "https://secret", key: "SECRET" } as { start: number; end: number },
      { start: -1, end: 4 }, { start: 7, end: 6 }, { start: 10, end: 165 },
    ], 120);
    expect(result).toMatchObject({ invalidItemCount: 4, expectedDurationSeconds: 120,
      reasons: { nonfinite: 1, negative: 1, reversed: 1, beyondDuration: 1 },
      firstInvalid: { index: 0, start: null, end: 2 }, maximumEndSeconds: 165, maximumOverrunSeconds: 45 });
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|secret|SECRET|NaN|url|key/);
  });
  it("preserves the exact two-second tolerance and rejects beyond it", () => {
    expect(podcastTimingDiagnostics([{ start: 0, end: 122 }], 120).invalidItemCount).toBe(0);
    expect(podcastTimingDiagnostics([{ start: 0, end: 122.001 }], 120).invalidItemCount).toBe(1);
  });
  it.each([undefined, null, 0, NaN])("does not invent a duration for %s", duration => {
    expect(podcastTimingDiagnostics([{ start: 0, end: 500 }], duration)).toMatchObject({
      durationSource: "unknown", expectedDurationSeconds: null, maximumOverrunSeconds: null, invalidItemCount: 0,
    });
  });
});

describe("fit transcript clocks to the stored episode", () => {
  const turns = (end: number, count = 12) => Array.from({ length: count }, (_, index) => ({
    start: (end / count) * index, end: (end / count) * (index + 1), text: `turn ${index}`,
  }));

  it("clamps a short tail and keeps the turn text", () => {
    const fitted = fitPodcastTimestamps(turns(2809, 20), 2778);
    expect(fitted.ok).toBe(true);
    if (!fitted.ok) return;
    expect(fitted.adjustment).toBe("clamped");
    expect(fitted.items).toHaveLength(20);
    expect(fitted.items.at(-1)?.end).toBe(2778);
    expect(fitted.items[0]).toMatchObject({ text: "turn 0" });
  });

  it("rescales instead of dropping turns that start after the episode", () => {
    const fitted = fitPodcastTimestamps(turns(150, 10), 120);
    expect(fitted.ok).toBe(true);
    if (!fitted.ok) return;
    expect(fitted.adjustment).toBe("rescaled");
    expect(fitted.items).toHaveLength(10);
    expect(fitted.items.map((item) => item.text)).toEqual(turns(150, 10).map((item) => item.text));
    expect(fitted.items.at(-1)?.end).toBeCloseTo(120, 5);
    expect(fitPodcastTimestamps(turns(150, 5), 120).ok).toBe(false);
  });

  it("rescales a long ordered transcript that stays within twice the episode", () => {
    const fitted = fitPodcastTimestamps(turns(5744, 40), 3480);
    expect(fitted.ok).toBe(true);
    if (!fitted.ok) return;
    expect(fitted.adjustment).toBe("rescaled");
    expect(fitted.items.at(-1)?.end).toBeCloseTo(3480, 5);
    expect(fitted.items[0]?.start).toBe(0);
    expect(podcastTimingDiagnostics(fitted.items, 3480).invalidItemCount).toBe(0);
  });

  it("treats an obvious millisecond clock as seconds once", () => {
    const fitted = fitPodcastTimestamps(turns(120_000, 10), 120);
    expect(fitted.ok).toBe(true);
    if (!fitted.ok) return;
    expect(fitted.adjustment).toBe("milliseconds");
    expect(fitted.items.at(-1)?.end).toBeCloseTo(120, 5);
  });

  it("rejects structural garbage and a single turn that runs far past the audio", () => {
    expect(fitPodcastTimestamps([{ start: 5, end: 4 }, { start: 0, end: 10 }], 120).ok).toBe(false);
    expect(fitPodcastTimestamps([{ start: -1, end: 4 }], 120).ok).toBe(false);
    expect(fitPodcastTimestamps([{ start: 0, end: 180, text: "Hello world" }], 120).ok).toBe(false);
    expect(fitPodcastTimestamps(turns(8000, 12), 1500).ok).toBe(false);
  });
});
