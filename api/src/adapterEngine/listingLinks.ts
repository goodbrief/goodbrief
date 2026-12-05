import { coerce } from "./coerce.js";
import { attemptCap, RunFailure } from "./failures.js";
import { compileResolver, type LinkResult, type ResolverLimiter } from "./helpers/resolveRedirects.js";
import { prepareHelpers } from "./helpers/prepare.js";
import { projectRows } from "./preview.js";
import { sourceField } from "./identity.js";
import { normalizeNetwork } from "./network.js";
import type { Definition, PreviewResult } from "./types.js";

type LinkFailure = "policy" | "transport" | "rate_limit";
interface CardResolution {
  value?: string | number;
  failure?: LinkFailure;
  retried?: boolean;
}
// The run pins both the input body and the definition. Original card indices survive selection.
export type CardResolutions = Record<number, CardResolution>;

export function usesListingResolver(def: Definition) {
  return !!def.resolveLinks && def.identity?.source === "resolved.listingId" && sourceField(def) === "listingId";
}

function classify(result: LinkResult): LinkFailure {
  switch (result.reason) {
    case "rate-limit": case "rateLimited": return "rate_limit";
    case "dns": case "timeout": case "network": case "network-error": case "server-error": return "transport";
    case "limiter-error": throw new RunFailure("database");
    default: return "policy";
  }
}

export async function resolveListingCards(def: Definition, preview: PreviewResult, previous: CardResolutions,
  attempt: number, ownerId: string, definitionId: string, limiter: ResolverLimiter) {
  const field = def.fields.find(f => f.name === "listingId");
  const policy = normalizeNetwork(def.network);
  const resolve = compileResolver(def.resolveLinks.params, "/resolveLinks/params", def.network, "ingestion");
  const cards: CardResolutions = {};
  const pending: { index: number; link: string }[] = [];
  // Use the detail anchor when declared, otherwise the card's primary link. Never fetch images.
  const linkField = def.fields.some(f => f.name === "detailLink" && f.type === "url") ? "detailLink" : "link";
  const hasUrl = def.fields.some(f => f.name === linkField && f.type === "url");
  for (const [i, fields] of preview.items.entries()) {
    const index = preview.cardIndices[i];
    const old = previous[index];
    if (old?.value !== undefined || (attempt > 1 && old?.failure === "policy")) {
      cards[index] = attempt === 1 ? { value: old.value } : old;
      continue;
    }
    const url = fields[linkField];
    if (hasUrl && typeof url === "string") pending.push({ index, link: url });
    else cards[index] = { failure: "policy" };
  }
  const results = await resolve(pending.map(row => row.link), { ownerId, definitionId, limiter });
  let retry: LinkFailure | undefined;
  for (const [i, { index }] of pending.entries()) {
    const result = results[i];
    const id = result.listingId ?? result.id;
    const value = result.status === "verified" && id !== undefined ? coerce(field, id, policy) : undefined;
    const old = previous[index];
    const card: CardResolution = {};
    if (attempt > 1 && old?.retried) card.retried = true;
    if (typeof value === "string" || typeof value === "number") card.value = value;
    else {
      card.failure = classify(result);
      // A spent run budget survives retries. Retain the failure that consumed the last GET.
      if (attempt > 1 && (result.reason === "budget" || result.reason === "request-limit") && old?.failure)
        card.failure = old.failure;
      if (card.failure !== "policy" && attempt < attemptCap) {
        retry ??= card.failure;
        card.retried = true;
      }
    }
    cards[index] = card;
  }
  const outcomes = { policy: 0, transport: 0, rate_limit: 0 };
  let resolved = 0, retried = 0;
  for (const card of Object.values(cards)) {
    if (card.failure) outcomes[card.failure]++;
    else resolved++;
    if (card.retried) retried++;
  }
  return { cards, retry, counts: { resolved, unresolved: preview.items.length - resolved, retried, linkFailures: outcomes } };
}

// Only a verified helper result may populate the identity, even if input also supplied a field.
export function resolvedPreview(def: Definition, preview: PreviewResult, cards: CardResolutions, now: () => number) {
  const result: PreviewResult = { ...preview, items: [], identityKeys: [] };
  const accepted = preview.items.map((item, i) => {
    const { listingId: _unverified, ...fields } = item;
    const { value } = cards[preview.cardIndices[i]];
    if (value !== undefined) fields.listingId = value;
    return fields;
  });
  projectRows(def, prepareHelpers(def).statistics, result, accepted, null, now);
  return result;
}
