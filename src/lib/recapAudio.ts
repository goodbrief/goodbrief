import { ApiError, http } from "@/lib/http";

export interface RecapAudioStatus {
  audio_url?: string | null;
  audio_generation_in_progress?: boolean;
}
export type RecapAudioOutcome =
  | { state: "ready"; audioUrl: string }
  | { state: "failed"; message: string }
  | { state: "idle" | "unconfirmed" };

const POLL_MS = 10_000;
const WATCH_MS = 31 * 60_000;

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
    if (signal.aborted) done();
  });
}

/** One explicit POST at most. Ambiguous responses only lead to read-only checks,
 * never a second paid generation. Persisted audio always wins over response errors. */
export async function reconcileRecapAudio(
  id: string,
  options: { start: boolean; signal: AbortSignal },
): Promise<RecapAudioOutcome> {
  const path = `/api/digests/${encodeURIComponent(id)}`;
  let confirmedError: string | null = null;
  let uncertain = false;
  if (options.start && !options.signal.aborted) {
    try {
      const result = await http.post<RecapAudioStatus>(`${path}/generate-audio`, undefined, { timeoutMs: 90_000, retry: false });
      if (options.signal.aborted) return { state: "unconfirmed" };
      if (typeof result?.audio_url === "string" && result.audio_url) return { state: "ready", audioUrl: result.audio_url };
      uncertain = true; // A malformed/empty success response does not prove success or failure.
    } catch (error) {
      if (error instanceof ApiError) {
        const body = error.body as { in_progress?: boolean; generation_failed?: boolean } | undefined;
        if (!body?.in_progress && ((error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 409)
          || body?.generation_failed === true)) confirmedError = error.message;
        else uncertain = !body?.in_progress;
      } else uncertain = true;
    }
  }

  const deadline = Date.now() + WATCH_MS;
  let failedReads = 0;
  while (!options.signal.aborted && Date.now() < deadline) {
    // Background/suspended tabs should not keep hitting the API.
    if (document.visibilityState === "hidden") {
      await wait(POLL_MS, options.signal);
      continue;
    }
    try {
      const status = await http.get<RecapAudioStatus>(path, { timeoutMs: 15_000, retry: false });
      if (options.signal.aborted) return { state: "unconfirmed" };
      if (status?.audio_url) return { state: "ready", audioUrl: status.audio_url };
      if (typeof status?.audio_generation_in_progress !== "boolean") return { state: "unconfirmed" };
      failedReads = 0;
      if (!status.audio_generation_in_progress) {
        if (confirmedError) return { state: "failed", message: confirmedError };
        // A lost POST may not have reached the server yet. Never turn that uncertainty
        // into a failed-generation assertion (or an automatic paid retry).
        return { state: uncertain ? "unconfirmed" : "idle" };
      }
    } catch {
      // Bounded retries for status outages. The caller offers a read-only check.
      if (++failedReads >= 3) return { state: "unconfirmed" };
    }
    await wait(POLL_MS, options.signal);
  }
  return { state: "unconfirmed" };
}
