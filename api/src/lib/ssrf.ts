// Untrusted URL transport: validate every address/redirect, pin DNS at connect,
// and retain the deadline/decoded-byte limit until the response body is finished.
import { promises as dns } from "dns";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import { Agent, fetch as transportFetch, type RequestInit as TransportInit } from "undici";

export class SsrfError extends Error {
  constructor(message: string, readonly code: 'unsafe' | 'size' | 'timeout' | 'dns' = 'unsafe') { super(message); this.name = "SsrfError"; }
}
const blocked = new Set(["localhost", "metadata", "metadata.google.internal", "metadata.google.com"]);
const normalizeHost = (host: string) => host.replace(/\.$/, "").replace(/^\[|\]$/g, "").toLowerCase();
type Address = { address: string; family: number };
const globalUnicastV6 = ipaddr.IPv6.parseCIDR("2000::/3");

export function isPublicAddress(address: string): boolean {
  try {
    // process normalizes IPv4-mapped IPv6, including hexadecimal spellings.
    const ip = ipaddr.process(address);
    // range() defaults to "unicast" for unknown ranges, including reserved IPv6 space.
    return ip.range() === "unicast" && (ip.kind() === "ipv4" || ip.match(globalUnicastV6));
  } catch { return false; }
}

async function resolveSafeUrl(value: string): Promise<{ url: URL; records: Address[] }> {
  let url: URL;
  if (typeof value !== "string") throw new SsrfError("Invalid URL");
  try { url = new URL(value); } catch { throw new SsrfError("Invalid URL"); }
  if (!["http:", "https:"].includes(url.protocol)) throw new SsrfError("Disallowed protocol");
  if (url.username || url.password) throw new SsrfError("URL credentials not allowed");
  // URL.port is empty for the scheme's default and otherwise a canonical decimal string.
  if (url.port && url.port !== "80" && url.port !== "443") {
    const allowed = process.env.SAFE_FETCH_ALLOWED_PORTS?.split(",").some(port => port.trim() === url.port);
    if (!allowed || url.port === "0") throw new SsrfError("Disallowed destination port");
  }
  const host = normalizeHost(url.hostname);
  if (!host || blocked.has(host) || [".internal", ".localhost", ".local"].some(s => host.endsWith(s)))
    throw new SsrfError("Blocked hostname");
  let records: Address[];
  if (isIP(host)) records = [{ address: host, family: isIP(host) }];
  else {
    try { records = await dns.lookup(host, { all: true }); }
    catch { throw new SsrfError("DNS lookup failed", "dns"); }
  }
  if (!records.length || records.some(r => !isPublicAddress(r.address)))
    throw new SsrfError("Destination is not a public IP address");
  return { url, records };
}

// Validation-only helper for provider handoffs. Actual server-side downloads MUST
// use safeFetch; a preflight followed by ordinary fetch would reintroduce rebinding.
export async function assertSafeUrl(value: string): Promise<string> {
  const { url } = await resolveSafeUrl(value);
  return url.href;
}

interface SafeFetchInit extends RequestInit { maxBytes?: number; timeoutMs?: number; maxRedirects?: number; }

export async function safeFetch(value: string, init: SafeFetchInit = {}): Promise<Response> {
  const { maxBytes = 5 * 1024 * 1024, timeoutMs = 10_000, maxRedirects = 5,
    signal: callerSignal, ...options } = init;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || !Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new SsrfError("Invalid download limits");
  const ctrl = new AbortController();
  let agent: Agent | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let bodyController: ReadableStreamDefaultController<Uint8Array> | undefined;
  let finished = false;
  const cleanup = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    callerSignal?.removeEventListener("abort", onCallerAbort);
    void agent?.destroy().catch(() => {});
  };
  const abort = (reason: unknown) => {
    if (finished) return;
    ctrl.abort(reason);
    void reader?.cancel(reason).catch(() => {});
    try { bodyController?.error(reason); } catch { /* already cancelled/closed */ }
    cleanup();
  };
  const onCallerAbort = () => abort(callerSignal?.reason || new SsrfError("Download cancelled"));
  const timer = setTimeout(() => abort(new SsrfError("Download timed out", "timeout")), timeoutMs);
  callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
  if (callerSignal?.aborted) onCallerAbort();
  const bounded = <T>(promise: Promise<T>): Promise<T> => new Promise((resolve, reject) => {
    const cancelled = () => reject(ctrl.signal.reason);
    if (ctrl.signal.aborted) { void promise.catch(() => {}); reject(ctrl.signal.reason); return; }
    ctrl.signal.addEventListener("abort", cancelled, { once: true });
    promise.then(resolve, reject).finally(() => ctrl.signal.removeEventListener("abort", cancelled));
  });
  let current = value;
  let method = options.method || "GET";
  let body = options.body;
  const headers = new Headers(options.headers);
  headers.delete("host");
  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const { records: addresses, url } = await bounded(resolveSafeUrl(current));
      const expectedHost = normalizeHost(url.hostname);
      // The URL/Host/SNI stay unchanged. The socket lookup can ONLY return the
      // addresses already validated above, never a second resolver answer.
      agent = new Agent({ connect: { lookup: (hostname, opts, callback: (err: Error | null, address?: string | Address[], family?: number) => void) => {
        if (normalizeHost(hostname) !== expectedHost) return callback(new SsrfError("Unexpected socket host"));
        const available = addresses.filter(r => !opts?.family || r.family === opts.family);
        if (!available.length) return callback(new SsrfError("No validated address for requested family"));
        if (opts?.all) callback(null, available);
        else callback(null, available[0].address, available[0].family);
      } } });
      // Keep dispatcher and fetch from the same version. Node's bundled fetch
      // can have an older dispatcher contract than the installed Undici.
      const res = await bounded(transportFetch(current, { ...options, method, body, headers: Object.fromEntries(headers),
        redirect: "manual", signal: ctrl.signal, dispatcher: agent } as TransportInit));
      if ([301, 302, 303, 307, 308].includes(res.status) && options.redirect !== "manual") {
        const location = res.headers.get("location");
        await res.body?.cancel();
        await agent.destroy(); agent = undefined;
        if (options.redirect === "error") throw new SsrfError("Redirects are not allowed");
        if (!location || hop >= maxRedirects) throw new SsrfError("Invalid or excessive redirects");
        const next = new URL(location, current);
        if (next.origin !== new URL(current).origin) {
          for (const key of ["authorization", "cookie", "proxy-authorization", "x-api-key"]) headers.delete(key);
        }
        if ((res.status === 303 && method !== "HEAD") || ([301, 302].includes(res.status) && method === "POST")) {
          method = "GET"; body = undefined;
          headers.delete("content-type"); headers.delete("content-length");
        }
        current = next.href;
        continue;
      }
      const declared = Number(res.headers.get("content-length"));
      if (declared > maxBytes) { await res.body?.cancel(); throw new SsrfError("Response exceeds download limit", "size"); }
      if (!res.body) { cleanup(); return res as unknown as Response; }
      reader = res.body.getReader();
      let bytes = 0;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) { bodyController = controller; },
        async pull(controller) {
          try {
            const part = await bounded(reader!.read());
            if (finished) return;
            if (part.done) { controller.close(); cleanup(); return; }
            bytes += part.value.byteLength;
            if (bytes > maxBytes) { abort(new SsrfError("Response exceeds download limit", "size")); return; }
            controller.enqueue(part.value);
          } catch (error) { abort(error); }
        },
        cancel(reason) { abort(reason || new SsrfError("Download cancelled")); },
      }, { highWaterMark: 0 });
      const responseHeaders = new Headers(res.headers);
      // Native fetch decompresses; never describe decoded bytes as encoded.
      if (responseHeaders.has("content-encoding")) {
        responseHeaders.delete("content-encoding"); responseHeaders.delete("content-length");
      }
      const response = new Response(stream, { status: res.status, statusText: res.statusText, headers: responseHeaders });
      Object.defineProperties(response, { url: { value: current }, redirected: { value: hop > 0 } });
      return response;
    }
    throw new SsrfError("Excessive redirects");
  } catch (error) { abort(error); throw error; }
}
