import { ApiError, http } from "@/lib/http";
import { recapAudioLeaseMs } from "../../api/src/lib/recapExecution";

export interface RecapAudioStatus {
  kind: "read_aloud" | "discussion";
  ready: boolean;
  in_progress: boolean;
  failure?: string;
}
export type RecapAudioOutcome =
  | { state: "ready" }
  | { state: "failed"; message: string }
  | { state: "idle" | "unconfirmed" };

const POLL_MS = 10_000;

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
  options: { kind: RecapAudioStatus["kind"]; start: boolean; signal: AbortSignal },
): Promise<RecapAudioOutcome> {
  const path = `/api/digests/${encodeURIComponent(id)}`;
  let confirmedError: string | null = null;
  let uncertain = false;
  if (options.start && !options.signal.aborted) {
    try {
      const result = await http.post<RecapAudioStatus>(`${path}/generate-audio`, {kind: options.kind}, { timeoutMs: 90_000, retry: false });
      if (options.signal.aborted) return { state: "unconfirmed" };
      if (result?.kind === options.kind && result.ready === true) return { state: "ready" };
      if (!(result?.kind === options.kind && result.in_progress === true)) {
        uncertain = true; // A malformed/empty success response does not prove success or failure.
      }
    } catch (error) {
      if (error instanceof ApiError) {
        const body = error.body as { in_progress?: boolean; generation_failed?: boolean } | undefined;
        if (!body?.in_progress && ((error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 409)
          || body?.generation_failed === true)) confirmedError = error.message;
        else uncertain = !body?.in_progress;
      } else uncertain = true;
    }
  }

  const deadline = Date.now() + recapAudioLeaseMs(options.kind);
  let failedReads = 0;
  while (!options.signal.aborted && Date.now() < deadline) {
    // Background/suspended tabs should not keep hitting the API.
    if (document.visibilityState === "hidden") {
      await wait(POLL_MS, options.signal);
      continue;
    }
    try {
      const row = await http.get<{audio:RecapAudioStatus[]}>(path, { timeoutMs: 15_000, retry: false });
      if (options.signal.aborted) return { state: "unconfirmed" };
      const status = row?.audio?.find(item => item.kind === options.kind);
      if (status?.ready) return { state: "ready" };
      if (!status && confirmedError) return {state:"failed", message:confirmedError};
      if (typeof status?.in_progress !== "boolean") return { state: "unconfirmed" };
      failedReads = 0;
      if (!status.in_progress) {
        if (status.failure) return {state:"failed",message:status.failure};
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
