import { safeFetch, SsrfError } from "../lib/ssrf.js";
import { RunFailure } from "./leases.js";
import { limits } from "./limits.js";
import { matchesEnvelope } from "./match.js";
import { allowedUrl, normalizeNetwork, safeFetchOptions } from "./network.js";
import type { Definition, PreviewInput } from "./types.js";

export async function fetchInput(definition: Definition, url: string, debit: (origin: string) => Promise<void>,
  fetchHop = safeFetch): Promise<PreviewInput> {
  if (!definition.network || !matchesEnvelope(definition, { kind: "crawler", url, body: "" })) throw new RunFailure("policy");
  const policy = normalizeNetwork(definition.network);
  const deadline = Date.now() + policy.timeoutMs;
  let target = allowedUrl(policy, url);
  for (let hop = 0; target && hop < policy.maxRequestsPerRun && hop <= policy.maxRedirects; hop++) {
    const options = safeFetchOptions(definition.network, target.href);
    await debit(target.origin);
    options.timeoutMs = Math.min(options.timeoutMs, deadline - Date.now());
    if (options.timeoutMs <= 0) throw new RunFailure("transport");
    options.maxBytes = Math.min(options.maxBytes, limits.bodyBytes);
    try {
      const response = await fetchHop(target.href, options);
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        const location = response.headers.get("location");
        target = location && allowedUrl(policy, location, target.href);
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 429) throw new RunFailure("rate_limit");
        if (response.status >= 400 && response.status < 500 && response.status !== 408)
          throw new RunFailure("source_http");
        throw new RunFailure("transport");
      }
      return { kind: "crawler", url: target.href, body: await response.text() };
    } catch (error) {
      if (error instanceof RunFailure) throw error;
      if (error instanceof SsrfError && error.code === "unsafe") throw new RunFailure("policy");
      if (error instanceof SsrfError && error.code === "size") throw new RunFailure("input");
      throw new RunFailure("transport");
    }
  }
  throw new RunFailure("policy");
}
