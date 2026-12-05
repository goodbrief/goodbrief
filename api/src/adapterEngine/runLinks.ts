import { debitHop } from "./budget.js";
import { observationKey } from "./identity.js";
import { lockedLease, RunFailure, type Claimed } from "./leases.js";
import { resolveListingCards, type CardResolutions } from "./listingLinks.js";
import { transaction } from "./persistence.js";
import type { PreviewResult } from "./types.js";

// A repair reads only the original, still-pending snapshots selected by the terminal generation.
export function pendingCards(lease: Claimed): Promise<PreviewResult> {
  return transaction(async c => {
    const b = await lockedLease(c, lease.user_id, lease);
    const keys = lease.repairIndices.map(index => observationKey(b.feed_id, b.input_id, index));
    const { rows } = await c.query(`SELECT card_index,fields FROM adapter_record_observations
      WHERE user_id=$1 AND binding_id=$2 AND definition_version_id=$3 AND observation_key=ANY($4::text[])
        AND identity_key IS NULL AND NOT copied ORDER BY card_index`, [lease.user_id, b.binding_id, b.definition_version_id, keys]);
    return { items: rows.map(r => r.fields), cardIndices: rows.map(r => r.card_index),
      identityKeys: rows.map(() => null), rejected: [], warnings: [] };
  });
}

export async function resolveRunLinks(lease: Claimed, result: PreviewResult) {
  const owner = lease.user_id;
  const { definitionId, previous, attempt } = await transaction(async c => {
    const b = await lockedLease(c, owner, lease);
    const { rows: [run] } = await c.query("SELECT checkpoint->'listingLinks' AS links FROM adapter_runs WHERE user_id=$1 AND id=$2",
      [owner, lease.id]);
    const previous: CardResolutions = run.links ?? {};
    const keys = (result.cardIndices ?? []).map(index => observationKey(b.feed_id, b.input_id, index));
    // Owners may also have attached an ID to an older pending observation before replay.
    const known = await c.query(`SELECT card_index,resolution->'listingId' AS value,resolution->>'$canonicalUrl' AS canonical_url FROM adapter_record_observations
      WHERE user_id=$1 AND binding_id=$2 AND definition_version_id=$3 AND observation_key=ANY($4::text[])
      AND resolution ? 'listingId' AND identity_key IS NOT NULL`, [owner, b.binding_id, b.definition_version_id, keys]);
    for (const row of known.rows) previous[row.card_index] = { value: row.value, canonicalUrl: row.canonical_url ?? undefined };
    return { definitionId: b.definition_id, previous, attempt: b.counts.attempts };
  });
  async function charge(origin: string, http: boolean) {
    try {
      await debitHop(owner, lease, origin, http);
      return true;
    } catch (error) {
      if (error instanceof RunFailure && error.category === "rate_limit") return false;
      if (error instanceof RunFailure && error.category === "policy") return "request-limit" as const;
      throw error;
    }
  }
  const resolution = await resolveListingCards(lease.definition, result, previous, attempt, owner, definitionId, {
    consume: (_owner, _definition, origin) => charge(origin, true),
    consumeDns: async (_owner, _definition, origin) => await charge(origin, false) === true,
  });
  await transaction(async c => {
    await lockedLease(c, owner, lease);
    await c.query(`UPDATE adapter_runs SET checkpoint=jsonb_set(checkpoint,'{listingLinks}',coalesce(checkpoint->'listingLinks','{}') || $3::jsonb),
      counts=counts || $4::jsonb WHERE user_id=$1 AND id=$2`,
      [owner, lease.id, JSON.stringify(resolution.cards), JSON.stringify(resolution.counts)]);
  });
  if (resolution.retry) throw new RunFailure(resolution.retry);
  return resolution.cards;
}
