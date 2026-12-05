import { invalid } from "./limits.js";
import { domain, httpsUrl, origin, pathMatches, validPath } from "./network.js";
import type { Definition, Match, PreviewInput } from "./types.js";

function address(literal: string) {
  const parts = literal.split("@");
  return parts.length === 2 && /^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*$/i.test(parts[0]) && domain(parts[1]);
}

export function validateMatch(match: Match, kind: Definition["kind"]) {
  if (kind === "crawler") {
    origin(match.origin, "/match/origin");
    const key = match.pathPrefix ? "pathPrefix" : "pathGlob";
    if (!validPath(match[key], key === "pathGlob")) invalid("/match/" + key, "invalid path pattern");
  } else {
    if (match.senderDomain && !domain(match.senderDomain)) invalid("/match/senderDomain", "invalid literal domain");
    if (match.senderAddress && !address(match.senderAddress)) invalid("/match/senderAddress", "invalid literal address");
    for (const key of ["subjectContains", "bodyContains"] as const) {
      const literal = match[key];
      if (literal && (/[\\^${}[\]()*+?|\p{Cc}]/u.test(literal) || /^\/.*\/[a-z]*$/i.test(literal))) {
        invalid("/match/" + key, "expected plain literal text");
      }
    }
  }
}

export function matchesSender(m: Match, addressText: string) {
  const sender = addressText.toLowerCase();
  return (!m.senderAddress || m.senderAddress.toLowerCase() === sender) &&
    (!m.senderDomain || (address(sender) && sender.split("@")[1] === m.senderDomain.toLowerCase()));
}

export function matchesEnvelope(def: Definition, input: PreviewInput) {
  if (def.kind !== input.kind) return false;
  const m = def.match;
  if (input.kind === "newsletter") {
    return matchesSender(m, input.sender) && (!m.subjectContains || input.subject.includes(m.subjectContains));
  }
  const url = httpsUrl(input.url);
  if (!url || url.origin !== origin(m.origin, "/match/origin")) return false;
  if (m.pathPrefix) return pathMatches(url.pathname, m.pathPrefix);
  const segments = url.pathname.split("/");
  const glob = m.pathGlob.split("/");
  return segments.length === glob.length && glob.every((part, i) =>
    part === "*" ? segments[i].length > 0 : part === segments[i]);
}
