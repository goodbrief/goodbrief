/**
 * Typed HTTP client for the Cloud Run API.
 *
 * - Attaches the Firebase bearer token from firebase-auth.
 * - Base URL from VITE_API_URL.
 * - Non-2xx responses throw ApiError carrying status + parsed body.
 * - Query values: arrays serialize as comma-separated, undefined keys dropped.
 */

import { getIdToken } from "@/lib/firebase-auth";

const API_URL: string = import.meta.env.VITE_API_URL || "";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public body?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type QueryValue = string | number | boolean | string[] | undefined;
type RequestOptions = { tokenForRequest?: () => Promise<string>; body?: unknown; query?: Record<string, QueryValue>; timeoutMs?: number; responseType?: "blob"; retry?: boolean; signal?: AbortSignal };

function buildQuery(query?: Record<string, QueryValue>): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined) continue;
    params.set(k, Array.isArray(v) ? v.join(",") : String(v));
  }
  const s = params.toString();
  return s ? `?${s}` : "";
}

async function request<T>(
  method: string,
  path: string,
  opts: RequestOptions = {},
): Promise<T> {
  const baseHeaders: Record<string, string> = {};
  let body: BodyInit | undefined;
  if (opts.body instanceof FormData) {
    body = opts.body;
  } else if (opts.body !== undefined) {
    baseHeaders["Content-Type"] = "application/json";
    body = JSON.stringify(opts.body);
  }

  const url = `${API_URL}${path}${buildQuery(opts.query)}`;
  const isGet = method === "GET";
  const MAX_ATTEMPTS = opts.retry === false ? 1 : 4;
  let lastErr: unknown;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    opts.signal?.throwIfAborted();
    // Fresh token per attempt — it may refresh between retries.
    const token = await (opts.tokenForRequest ?? getIdToken)();
    opts.signal?.throwIfAborted();
    const headers = { ...baseHeaders };
    if (token) headers["Authorization"] = `Bearer ${token}`;

    let res: Response;
    let text = "";
    let blob: Blob | undefined;
    const controller = opts.timeoutMs ? new AbortController() : null;
    const timeout = controller
      ? window.setTimeout(() => controller.abort(), opts.timeoutMs)
      : null;
    try {
      res = await fetch(url, { method, headers, body,
        signal: controller && opts.signal ? AbortSignal.any([controller.signal, opts.signal]) : controller?.signal || opts.signal });
      // Keep the deadline active through body consumption, not just response headers.
      if (res.ok && opts.responseType === "blob") blob = await res.blob();
      else text = await res.text();
    } catch (err) {
      opts.signal?.throwIfAborted(); // Supersession is not a timeout/network retry.
      if (controller?.signal.aborted) {
        throw new ApiError(`${method} ${path} timed out after ${Math.ceil((opts.timeoutMs || 0) / 1000)} seconds`, 408);
      }
      // Network failure (offline / aborted on a fast reload). Retry idempotent GETs.
      lastErr = err;
      if (isGet && attempt < MAX_ATTEMPTS - 1) {
        await sleep(backoff(attempt), opts.signal);
        continue;
      }
      throw err;
    } finally {
      if (timeout !== null) window.clearTimeout(timeout);
    }

    // Retry on 429 (the edge rate-limiter blocks BEFORE the origin handler, so
    // the operation never ran — safe to retry any method) and on transient 5xx
    // for idempotent GETs. This keeps a burst (e.g. opening several recap links
    // at once) from surfacing as a wrong/empty view instead of self-healing.
    if (
      attempt < MAX_ATTEMPTS - 1 &&
      (res.status === 429 || (isGet && (res.status === 502 || res.status === 503 || res.status === 504)))
    ) {
      const retryAfter = Number(res.headers.get("retry-after"));
      await sleep(retryAfter > 0 ? Math.min(retryAfter * 1000, 8000) : backoff(attempt), opts.signal);
      continue;
    }

    if (res.ok && opts.responseType === "blob") return blob as T;
    let parsed: unknown = undefined;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    if (!res.ok) {
      if (res.status === 403 && parsed && typeof parsed === "object" && (parsed as { code?: string }).code === "MFA_REQUIRED" && typeof window !== "undefined") {
        // A preloaded request may finish after reauthentication or an account
        // switch. Its old token's denial must not relock the new session. The
        // request still fails; the new session is checked independently by the
        // gate and every protected API handler. Never put tokens in UI events.
        const currentToken = await getIdToken().catch(() => null);
        if (token && currentToken === token) window.dispatchEvent(new Event("goodbrief:mfa-required"));
      }
      const msg =
        (parsed && typeof parsed === "object" && "error" in parsed && typeof parsed.error === "string"
          ? parsed.error
          : null) || `${method} ${path} failed (${res.status})`;
      throw new ApiError(msg, res.status, parsed);
    }

    return parsed as T;
  }

  throw lastErr instanceof Error ? lastErr : new ApiError(`${method} ${path} failed after retries`, 0);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal!.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, ms);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}

// Exponential backoff with jitter: ~300ms, 600ms, 1200ms (capped 2s).
function backoff(attempt: number): number {
  return Math.min(300 * 2 ** attempt, 2000) + Math.floor(Math.random() * 200);
}

export const http = {
  getBlob: (path: string, opts?: Omit<RequestOptions, "body" | "responseType">) =>
    request<Blob>("GET", path, { ...opts, responseType: "blob" }),
  get: <T = unknown>(path: string, opts?: Omit<RequestOptions, "body">) =>
    request<T>("GET", path, opts),
  post: <T = unknown>(path: string, body?: unknown, opts?: Omit<RequestOptions, "body">) =>
    request<T>("POST", path, { ...opts, body }),
  patch: <T = unknown>(path: string, body?: unknown, opts?: Omit<RequestOptions, "body">) =>
    request<T>("PATCH", path, { ...opts, body }),
  put: <T = unknown>(path: string, body?: unknown, opts?: Omit<RequestOptions, "body">) =>
    request<T>("PUT", path, { ...opts, body }),
  del: <T = unknown>(path: string, opts?: Omit<RequestOptions, "body">) =>
    request<T>("DELETE", path, opts),
};
