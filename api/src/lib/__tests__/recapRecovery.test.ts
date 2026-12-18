import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  queryOne: vi.fn(),
}));

vi.mock("../db.js", () => ({
  queryOne: mocks.queryOne,
}));

import {
  failRecapRecovery,
  isRetryableRecapTransportError,
  RECAP_MAX_ATTEMPTS,
  RecapCheckpointError,
  recapFingerprint,
  recapRetryAllowed,
  recapStep,
  RecapUncertainStepError,
} from "../recapRecovery.js";
import { processingErrorDiagnostics, transportFailureCode } from "../processingDiagnostics.js";
import type { RecapLease } from "../recapGeneration.js";

const transportDrop = (code: string) =>
  Object.assign(
    new TypeError("terminated", { cause: Object.assign(new Error(`socket ${code}`), { code }) }),
    { provider: "gemini" },
  );

function makeLease(attempt = 1): RecapLease {
  return {
    userId: "alice",
    type: "sample_weekly",
    token: "lease-token-1",
    signal: new AbortController().signal,
    recovery: {
      slot: "2026-11-27T13:00:00Z",
      config: "stable-fixture",
      attempt,
      checkpoint: {},
      startedAt: Date.now(),
    },
  };
}

describe("recap retry policy for transport drops and safety invariants", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.queryOne.mockResolvedValue({ user_id: "alice" });
  });

  const retryableCodes = [
    "ECONNRESET",
    "EPIPE",
    "ETIMEDOUT",
    "ECONNREFUSED",
    "ENOTFOUND",
    "EAI_AGAIN",
    "UND_ERR_CONNECT_TIMEOUT",
    "UND_ERR_HEADERS_TIMEOUT",
    "UND_ERR_BODY_TIMEOUT",
    "UND_ERR_SOCKET",
  ] as const;

  it.each(retryableCodes)("allows bounded retry on transient transport drop %s without HTTP status", (code) => {
    const error = transportDrop(code);
    expect(transportFailureCode(error)).toBe(code);
    expect(isRetryableRecapTransportError(error)).toBe(true);
    expect(recapRetryAllowed(error)).toBe(true);
  });

  it("allows HTTP 429 and 503 while keeping HTTP 500, 502 and 504 non-retryable", () => {
    expect(recapRetryAllowed(Object.assign(new Error("quota"), { status: 429 }))).toBe(true);
    expect(recapRetryAllowed(Object.assign(new Error("unavailable"), { status: 503 }))).toBe(true);
    for (const status of [500, 502, 504]) {
      const httpOnly = Object.assign(new Error(`http ${status}`), { status });
      expect(recapRetryAllowed(httpOnly)).toBe(false);
      const withCause = Object.assign(new Error(`http ${status}`, { cause: { code: "ECONNRESET" } }), { status });
      expect(isRetryableRecapTransportError(withCause)).toBe(false);
      expect(recapRetryAllowed(withCause)).toBe(false);
    }
  });

  it("keeps ABORT_ERR, deadlines, checkpoint/uncertain errors, AbortError and generic errors non-retryable", () => {
    const abortCode = transportDrop("ABORT_ERR");
    expect(transportFailureCode(abortCode)).toBe("ABORT_ERR");
    expect(isRetryableRecapTransportError(abortCode)).toBe(false);
    expect(recapRetryAllowed(abortCode)).toBe(false);

    const deadline = Object.assign(new Error("deadline", { cause: { code: "ECONNRESET" } }), {
      name: "RecapGenerationDeadlineError",
    });
    expect(isRetryableRecapTransportError(deadline)).toBe(false);
    expect(recapRetryAllowed(deadline)).toBe(false);

    const abortErr = Object.assign(new Error("aborted", { cause: { code: "ECONNRESET" } }), {
      name: "AbortError",
    });
    expect(isRetryableRecapTransportError(abortErr)).toBe(false);
    expect(recapRetryAllowed(abortErr)).toBe(false);

    expect(isRetryableRecapTransportError(new RecapCheckpointError())).toBe(false);
    expect(recapRetryAllowed(new RecapCheckpointError())).toBe(false);
    expect(isRetryableRecapTransportError(new RecapUncertainStepError())).toBe(false);
    expect(recapRetryAllowed(new RecapUncertainStepError())).toBe(false);

    const generic = new Error("unknown failure");
    expect(processingErrorDiagnostics(generic).transportCode).toBeUndefined();
    expect(isRetryableRecapTransportError(generic)).toBe(false);
    expect(recapRetryAllowed(generic)).toBe(false);
  });

  it("clears pending checkpoint in recapStep on ECONNRESET and EPIPE so a retry can re-run while reusing prior done steps", async () => {
    const lease = makeLease(1);
    const filterWork = vi.fn(async () => ({ ids: [1, 2] }));
    expect(await recapStep(lease, "filter", "snapshot", filterWork)).toEqual({ ids: [1, 2] });

    const reset = transportDrop("ECONNRESET");
    await expect(recapStep(lease, "final", "snapshot", async () => { throw reset; })).rejects.toBe(reset);
    const finalKey = recapFingerprint([1, "final", "snapshot"]);
    expect(lease.recovery!.checkpoint[finalKey]).toBeUndefined();
    // Saved pending before work, then saved cleared checkpoint on catch
    expect(JSON.parse(String(mocks.queryOne.mock.calls.at(-1)?.[1]?.[3]))).not.toHaveProperty(finalKey);

    const epipe = transportDrop("EPIPE");
    await expect(recapStep(lease, "final", "snapshot", async () => { throw epipe; })).rejects.toBe(epipe);
    expect(lease.recovery!.checkpoint[finalKey]).toBeUndefined();

    // Next attempt reuses completed filter step and runs final step cleanly
    expect(await recapStep(lease, "filter", "snapshot", filterWork)).toEqual({ ids: [1, 2] });
    expect(filterWork).toHaveBeenCalledTimes(1);
    expect(await recapStep(lease, "final", "snapshot", async () => ({ text: "Recovered" }))).toEqual({ text: "Recovered" });
  });

  it("retains pending checkpoint on ABORT_ERR, deadline, HTTP 504 and generic errors so RecapUncertainStepError triggers", async () => {
    for (const err of [
      transportDrop("ABORT_ERR"),
      Object.assign(new Error("deadline"), { name: "RecapGenerationDeadlineError" }),
      Object.assign(new Error("gateway timeout"), { status: 504 }),
      new Error("lost response"),
    ]) {
      const lease = makeLease(1);
      await expect(recapStep(lease, "final", "snapshot", async () => { throw err; })).rejects.toBe(err);
      const finalKey = recapFingerprint([1, "final", "snapshot"]);
      expect(lease.recovery!.checkpoint[finalKey]).toEqual({ state: "pending" });
      const work = vi.fn();
      await expect(recapStep(lease, "final", "snapshot", work)).rejects.toBeInstanceOf(RecapUncertainStepError);
      expect(work).not.toHaveBeenCalled();
    }
  });

  it("marks failRecapRecovery as retrying with nextRetryAt on attempts 1..2 and stopped on attempt 3", async () => {
    const reset = transportDrop("ECONNRESET");
    const first = makeLease(1);
    await failRecapRecovery(first, reset);
    expect(first.recovery!.stopped).toBe(false);
    expect(first.recovery!.nextRetryAt).toBeTruthy();
    expect(mocks.queryOne.mock.calls.at(-1)?.[1]?.[3]).toBe("retrying");

    const second = makeLease(2);
    await failRecapRecovery(second, transportDrop("EPIPE"));
    expect(second.recovery!.stopped).toBe(false);
    expect(second.recovery!.nextRetryAt).toBeTruthy();
    expect(mocks.queryOne.mock.calls.at(-1)?.[1]?.[3]).toBe("retrying");

    const third = makeLease(RECAP_MAX_ATTEMPTS);
    await failRecapRecovery(third, reset);
    expect(third.recovery!.stopped).toBe(true);
    expect(third.recovery!.nextRetryAt).toBeUndefined();
    expect(mocks.queryOne.mock.calls.at(-1)?.[1]?.[3]).toBe("stopped");
    expect(mocks.queryOne.mock.calls.at(-1)?.[1]?.[4]).toBeNull();
  });

  it("treats TimeoutError (including with an ECONNRESET cause) as non-retryable", async () => {
    const timeoutErr = Object.assign(new Error("The operation was timed out"), {
      name: "TimeoutError",
      cause: transportDrop("ECONNRESET"),
    });
    const lease = makeLease(1);
    await expect(recapStep(lease, "final", "snapshot", async () => { throw timeoutErr; })).rejects.toBe(timeoutErr);
    const finalKey = recapFingerprint([1, "final", "snapshot"]);
    expect(lease.recovery!.checkpoint[finalKey]).toEqual({ state: "pending" });
    await failRecapRecovery(lease, timeoutErr);
    expect(lease.recovery!.stopped).toBe(true);
    expect(mocks.queryOne.mock.calls.at(-1)?.[1]?.[3]).toBe("stopped");
  });
});
