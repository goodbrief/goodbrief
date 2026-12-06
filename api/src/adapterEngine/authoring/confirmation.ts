import { randomBytes } from "node:crypto";
import type { Context } from "hono";
import { internalRequestOwner } from "../../lib/internalUserRequest.js";
import { canonicalJson } from "../canonicalJson.js";
import { transaction } from "../persistence.js";
import { appendAudit, persistReviewedBinding, saveVersion, type BindingApproval } from "../store.js";
import { AuthoringError, conflict, invalid, object, revision, sha256, uuid } from "./input.js";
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

type Authority = { path: "mint" } | { path: "session"; receipt: string } | { path: "mcp" };

async function review(owner: string, action: ReturnType<typeof intent>, authority: Authority) {
  return transaction(async c => {
    const { proposal: p, head } = await loadProposal(c, owner, action.proposalId, true);
    if (!p.result?.passed) throw new AuthoringError(409, "A passing stored proposal test is required");
    if (action.baseRevision !== head.base || action.candidateDigest !== p.candidate_digest ||
        action.fixtureDigest !== p.fixture_digest || p.superseded) throw conflict();
    if (action.operation === "rollback") {
      const historical = await c.query(`SELECT 1 FROM adapter_definition_versions WHERE user_id=$1 AND definition_id=$2
        AND id=$3 AND digest=$4 AND version<$5`, [owner, p.definition_id, p.confirmed_version_id, p.candidate_digest, head.base]);
      if (!historical.rowCount || head.digest === p.candidate_digest) throw conflict();
    } else if (p.confirmed_version_id || p.base_revision !== head.base) throw conflict();
    if (action.binding) {
      const feed = await c.query("SELECT feed_subtype FROM feeds WHERE user_id=$1 AND id=$2 AND feed_type=$3 FOR SHARE",
        [owner, action.binding.feedId, head.kind]);
      if (!feed.rowCount) throw new AuthoringError(404, "Matching feed unavailable");
      const classifieds = feed.rows[0].feed_subtype === "classifieds";
      if (authority.path === "mcp" && !classifieds) throw new AuthoringError(422, "A classifieds source is required");
      if (classifieds && !p.candidate.view?.listing) throw new AuthoringError(422, "Classifieds require view.listing");
    }
    if (authority.path !== "mcp") {
      const digest = sha256(canonicalJson({ owner, definitionId: p.definition_id, ...action }));
      if (authority.path === "mint") {
        const receipt = randomBytes(32).toString("hex");
        await c.query("DELETE FROM adapter_confirmation_receipts WHERE user_id=$1 AND definition_id=$2", [owner, p.definition_id]);
        const { rows: [r] } = await c.query(`INSERT INTO adapter_confirmation_receipts
          (token_digest,user_id,definition_id,proposal_id,intent_digest) VALUES ($1,$2,$3,$4,$5) RETURNING expires_at`,
          [sha256(receipt), owner, p.definition_id, p.id, digest]);
        return { receipt, expiresAt: r.expires_at };
      }
      const used = await c.query(`DELETE FROM adapter_confirmation_receipts WHERE token_digest=$1 AND user_id=$2
        AND definition_id=$3 AND proposal_id=$4 AND intent_digest=$5 AND expires_at>clock_timestamp()`,
        [sha256(authority.receipt), owner, p.definition_id, p.id, digest]);
      if (!used.rowCount) throw conflict();
    }
    // Roll forward with the previously confirmed content. Old versions and pinned feeds retain their history.
    const version = await saveVersion(owner, p.definition_id, head.base, p.candidate, c);
    let bindingId: string | null = null;
    if (action.binding) {
      try { bindingId = await persistReviewedBinding(c, owner, { ...action.binding, versionId: version.id, confirmed: true }); }
      catch (err) { if (err instanceof Error && err.message === "Feed or version unavailable") throw conflict(); throw err; }
    }
    if (action.operation === "confirm") {
      await c.query("UPDATE adapter_proposals SET confirmed_version_id=$3 WHERE user_id=$1 AND id=$2", [owner, p.id, version.id]);
    }
    await appendAudit(c, owner, p.definition_id, authority.path === "mcp" ? "confirm_mcp" : action.operation, p.candidate_digest);
    return { version, bindingId };
  });
}
export const mintReceipt = (session: Context, input: unknown) => review(sessionOwner(session), intent(input), { path: "mint" });
export function consumeReceipt(session: Context, input: unknown) {
  const { intent: inputIntent, receipt } = object(input, ["intent", "receipt"]);
  if (typeof receipt !== "string" || !/^[a-f0-9]{64}$/.test(receipt)) invalid("Invalid receipt");
  return review(sessionOwner(session), intent(inputIntent), { path: "session", receipt });
}

// The MCP entry point can only confirm a proposal with an explicit feed binding.
export function confirmClassifieds(owner: string, proposal: {
  proposalId: string; baseRevision: number; candidateDigest: string; fixtureDigest: string; binding: Binding;
}) {
  const action = intent({ ...proposal, operation: "confirm" });
  if (!action.binding) invalid("A classifieds binding is required");
  return review(owner, action, { path: "mcp" });
}
