import { expect } from "vitest";
import type { safeFetch } from "../../../lib/ssrf.js";
import redirects from "../../examples/saved-search-alerts/fixtures/redirects.json" with { type: "json" };

export const recordedRedirect: typeof safeFetch = async (url, options) => {
  expect(options).toMatchObject({ method: "GET", headers: {}, credentials: "omit", redirect: "manual", maxRedirects: 0 });
  expect(options.maxBytes).toBeLessThanOrEqual(8192);
  const location = (redirects as Record<string, string>)[url];
  if (!location) throw new Error("Unrecorded listing link");
  return new Response(null, { status: 302, headers: { location } });
};
