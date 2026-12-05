import { resolvedPreview, type CardResolutions } from "./listingLinks.js";
import { identity, observationKey } from "./identity.js";
import { limits } from "./limits.js";
import { lockedLease, type Lease } from "./leases.js";
import { requireEngine, transaction } from "./persistence.js";
import { attachIdentities, saveObservations, type RecordBinding } from "./observations.js";
import { projectCurrent, projectIssue } from "./recordProjection.js";
import type { PreviewResult } from "./types.js";

// The binding and run stay locked until observations, records, articles and the checkpoint commit together.
export function upsertRecords(owner: string, lease: Lease, result: PreviewResult, extracted = result.items.length, links?: CardResolutions) {
  return transaction(async c => {
    const binding = await lockedLease(c, owner, lease);
    if (result.items.length > limits.items || result.items.length !== result.identityKeys.length)
      throw new Error("Invalid preview results");
    const shadow = requireEngine() === "shadow" || binding.shadow || binding.mode === "shadow";
    const pinned = binding as RecordBinding;
    let published = { inserted: 0, articlesInserted: 0 };
    if (shadow && links) result = resolvedPreview(pinned.definition, result, links, () => new Date(binding.started_at).valueOf());
    const ordinary = result.outcome === "notApplicable";
    if (!shadow && !ordinary) {
      const cards = result.items.map((fields, i) => ({
        fields, identityKey: result.identityKeys[i], inputId: binding.input_id,
        observedAt: pinned.definition.observationKey ? binding.observed_at : binding.started_at,
        cardIndex: result.cardIndices?.[i] ?? i,
      }));
      const verified = [];
      if (links) {
        for (const card of cards) {
          // Mail content cannot supply this identity. Keep the extracted snapshot separate.
          const { listingId: _unverified, ...snapshot } = card.fields;
          card.fields = snapshot;
          card.identityKey = null;
          const { value, canonicalUrl } = links[card.cardIndex];
          if (value !== undefined) verified.push({ observation_key: observationKey(pinned.feed_id, card.inputId, card.cardIndex),
            identity_key: identity(["listingId"], { listingId: value }), value, canonical_url: canonicalUrl });
        }
      }
      const saved = binding.repairing ? { keys: [] as string[] } : await saveObservations(c, owner, pinned, cards);
      if (verified.length) {
        const attached = await attachIdentities(c, owner, pinned, "listingId", verified);
        saved.keys = [...new Set([...saved.keys, ...attached])];
      }
      if (binding.publish_mode === "issue") {
        if (!binding.repairing || saved.keys.length) {
          const issue = { id: lease.id, inputId: binding.input_id, published: binding.issue_published,
            startedAt: binding.started_at, subject: binding.subject };
          published = await projectIssue(c, owner, pinned, issue, binding.repairing ? undefined : cards.map(card => card.cardIndex));
        }
      } else {
        published = await projectCurrent(c, owner, pinned, saved.keys, { publishArticles: true, inputId: binding.input_id });
      }
    }
    const counts = { extracted, items: result.items.length, rejected: result.rejected.length,
      warnings: result.warnings.length, empty: result.outcome === "matchedEmpty", ...published };
    const checkpoint = {
      ...(shadow && { preview: result }),
      ...(ordinary && { notApplicable: true }),
      ...(!shadow && !ordinary && binding.publish_mode === "issue" && { issueArticleId: lease.id }),
    };
    const finished = await c.query(`UPDATE adapter_runs SET status='done',counts=counts || $3::jsonb,error_class=NULL,shadow=$5,
      finished_at=now(),lease_expires_at=NULL,lease_owner=NULL,checkpoint=checkpoint || $4::jsonb
      WHERE user_id=$1 AND id=$2 AND lease_expires_at>clock_timestamp()`, [owner, lease.id, JSON.stringify(counts), JSON.stringify(checkpoint), shadow]);
    if (!finished.rowCount) throw new Error("Adapter lease expired");
    return counts;
  });
}
