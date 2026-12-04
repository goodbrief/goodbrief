import { randomBytes } from "node:crypto";
import type { Context } from "hono";
import { internalRequestOwner } from "../../lib/internalUserRequest.js";
import { canonicalJson } from "../canonicalJson.js";
import { transaction } from "../persistence.js";
import { appendAudit, bindFeed, saveVersion, type BindingApproval } from "../store.js";
import { AuthoringError, conflict, invalid, object, revision, sha256, unavailable, uuid } from "./input.js";
import { loadProposal } from "./proposals.js";

type Binding = Omit<BindingApproval, "confirmed" | "versionId">;
function binding(value: unknown): Binding | null {
  if (value === undefined) return null;
  const b = object(value, ["feedId", "mode", "publishMode", "includeInSearch"]);
  if ((b.mode !== "shadow" && b.mode !== "active") || (b.publishMode !== "issue" && b.publishMode !== "item") ||
    typeof b.includeInSearch !== "boolean") invalid("Invalid feed binding");
  return { feedId: uuid(b.feedId), mode: b.mode, publishMode: b.publishMode, includeInSearch: b.includeInSearch };
}
function intent(input: unknown) {
  const a = object(input, ["proposalId", "operation", "baseRevision", "candidateDigest", "fixtureDigest", "binding"]);
  if (a.operation !== "confirm" && a.operation !== "rollback") invalid("Unknown confirmation operation");
  for (const digest of [a.candidateDigest, a.fixtureDigest]) {
    if (typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) invalid("Invalid digest");
  }
  return { proposalId: uuid(a.proposalId), operation: a.operation, baseRevision: revision(a.baseRevision),
    candidateDigest: a.candidateDigest, fixtureDigest: a.fixtureDigest, binding: binding(a.binding) };
}

export function sessionOwner(session: Context) {
  const owner = session.get("userId");
  if (!owner || session.get("verifiedSessionOwner") !== owner || session.get("isCron") !== false || internalRequestOwner(session.req.raw)) {
    throw new AuthoringError(403, "Authenticated owner session required");
  }
  return owner;
}

// Neither operation is part of the service capability passed to MCP.
async function review(session: Context, input: unknown, token?: string) {
  const owner = sessionOwner(session);
  const action = intent(input);
  return transaction(async c => {
    const { proposal: p, head } = await loadProposal(c, owner, action.proposalId, true);
    if (action.baseRevision !== head.base || action.candidateDigest !== p.candidate_digest ||
        action.fixtureDigest !== p.fixture_digest || p.superseded || !p.result?.passed) throw conflict();
    if (action.operation === "rollback") {
      const historical = await c.query(`SELECT 1 FROM adapter_definition_versions WHERE user_id=$1 AND definition_id=$2
        AND id=$3 AND digest=$4 AND version<$5`, [owner, p.definition_id, p.confirmed_version_id, p.candidate_digest, head.base]);
      if (!historical.rowCount || head.digest === p.candidate_digest) throw conflict();
    } else if (p.confirmed_version_id || p.base_revision !== head.base) throw conflict();
    if (action.binding) {
      const feed = await c.query("SELECT 1 FROM feeds WHERE user_id=$1 AND id=$2 AND feed_type=$3 FOR SHARE",
        [owner, action.binding.feedId, head.kind]);
      if (!feed.rowCount) throw unavailable();
    }
    const digest = sha256(canonicalJson({ owner, definitionId: p.definition_id, ...action }));
    if (token === undefined) {
      const receipt = randomBytes(32).toString("hex");
      await c.query("DELETE FROM adapter_confirmation_receipts WHERE user_id=$1 AND definition_id=$2", [owner, p.definition_id]);
      const { rows: [r] } = await c.query(`INSERT INTO adapter_confirmation_receipts
        (token_digest,user_id,definition_id,proposal_id,intent_digest) VALUES ($1,$2,$3,$4,$5) RETURNING expires_at`,
        [sha256(receipt), owner, p.definition_id, p.id, digest]);
      return { receipt, expiresAt: r.expires_at };
    }
    const used = await c.query(`DELETE FROM adapter_confirmation_receipts WHERE token_digest=$1 AND user_id=$2
      AND definition_id=$3 AND proposal_id=$4 AND intent_digest=$5 AND expires_at>clock_timestamp()`,
      [sha256(token), owner, p.definition_id, p.id, digest]);
    if (!used.rowCount) throw conflict();
    // Roll forward with the previously confirmed content. Old versions and pinned feeds retain their history.
    const version = await saveVersion(owner, p.definition_id, head.base, p.candidate, c);
    let bindingId: string | null = null;
    if (action.binding) {
      try { bindingId = await bindFeed(owner, { ...action.binding, versionId: version.id, confirmed: true }, session, c); }
      catch (err) { if (err instanceof Error && err.message === "Feed or version unavailable") throw conflict(); throw err; }
    }
    if (action.operation === "confirm") {
      await c.query("UPDATE adapter_proposals SET confirmed_version_id=$3 WHERE user_id=$1 AND id=$2", [owner, p.id, version.id]);
    }
    await appendAudit(c, owner, p.definition_id, action.operation, p.candidate_digest);
    return { version, bindingId };
  });
}
export const mintReceipt = (session: Context, input: unknown) => review(session, input);
export function consumeReceipt(session: Context, input: unknown) {
  const { intent, receipt } = object(input, ["intent", "receipt"]);
  if (typeof receipt !== "string" || !/^[a-f0-9]{64}$/.test(receipt)) invalid("Invalid receipt");
  return review(session, intent, receipt);
}
