import type { PoolClient } from "pg";
import { transaction } from "../persistence.js";
import { appendAudit } from "../store.js";
import type { Definition } from "../types.js";
import { AuthoringError, candidate, conflict, fixtures, invalid, object, revision, unavailable, uuid, type Samples } from "./input.js";
import { replaySamples } from "./replay.js";
import { debitDraft } from "./rate.js";

export interface Proposal {
  id: string; definition_id: string; base_revision: number; candidate: Definition;
  candidate_digest: string; samples: Samples; fixture_digest: string;
  result: ReturnType<typeof replaySamples> | null; confirmed_version_id: string | null; superseded: boolean;
}

// Lock the definition first for all edits, tests, confirmations and rollbacks.
export async function lockDefinition(c: PoolClient, owner: string, id: string) {
  const { rows: [d] } = await c.query(`SELECT id,kind,current_version_id FROM adapter_definitions
    WHERE user_id=$1 AND id=$2 AND status='active' FOR UPDATE`, [owner, id]);
  if (!d) throw unavailable();
  const { rows: [v] } = await c.query(`SELECT version,digest FROM adapter_definition_versions
    WHERE user_id=$1 AND definition_id=$2 AND id=$3`, [owner, id, d.current_version_id]);
  return { kind: d.kind as Definition["kind"], base: v?.version ?? 0, digest: v?.digest as string | undefined };
}
export async function loadProposal(c: PoolClient, owner: string, id: string, lock = false) {
  const { rows: [parent] } = await c.query(`SELECT p.definition_id FROM adapter_proposals p
    JOIN profiles u ON u.user_id=p.user_id AND u.approved AND u.signup_rejected_at IS NULL
    WHERE p.id=$2 AND p.user_id=$1 FOR SHARE OF u`, [owner, id]);
  if (!parent) throw unavailable();
  const head = lock ? await lockDefinition(c, owner, parent.definition_id) : null;
  const { rows: [proposal] } = await c.query<Proposal>(`SELECT p.* FROM adapter_proposals p
    JOIN adapter_definitions d ON d.user_id=p.user_id AND d.id=p.definition_id
    WHERE p.user_id=$1 AND p.id=$2 AND d.id=$3`, [owner, id, parent.definition_id]);
  if (!proposal) throw unavailable();
  return { proposal, head };
}
export async function definitionTarget(c: PoolClient, owner: string, definitionId: string | undefined,
  kind: Definition["kind"], name: string, base: number, modelHistory = false) {
  if (!owner) throw unavailable();
  // Serialize new proposals per owner so the count cap also holds across definitions.
  const profile = await c.query("SELECT 1 FROM profiles WHERE user_id=$1 AND approved AND signup_rejected_at IS NULL FOR UPDATE", [owner]);
  if (!profile.rowCount) throw unavailable();
  const count = await c.query("SELECT 1 FROM adapter_proposals WHERE user_id=$1 OFFSET 255 LIMIT 1", [owner]);
  if (count.rowCount) throw new AuthoringError(429, "Owner proposal limit reached");
  if (definitionId) {
    const current = await lockDefinition(c, owner, definitionId);
    if (current.base !== base || current.kind !== kind) throw conflict();
    return definitionId;
  }
  if (base !== 0) throw conflict();
  // A paid attempt needs an A2 audit parent even if it produces no candidate.
  // Reuse one archived parent per owner/kind, under the owner lock above.
  if (modelHistory) {
    const previous = await c.query(`SELECT d.id FROM adapter_definitions d
      JOIN adapter_audit_events a ON a.user_id=d.user_id AND a.definition_id=d.id
      WHERE d.user_id=$1 AND d.kind=$2 AND d.status='archived' AND a.action='model_history'
      LIMIT 1`, [owner, kind]);
    if (previous.rowCount) return previous.rows[0].id as string;
  }
  // The audit FK needs a parent. A draft has no version or binding and cannot run.
  const { rows: [row] } = await c.query(`INSERT INTO adapter_definitions(user_id,name,kind,status)
    VALUES ($1,$2,$3,$4) RETURNING id`, [owner, name, kind, modelHistory ? "archived" : "active"]);
  if (modelHistory) await appendAudit(c, owner, row.id, "model_history", null);
  return row.id as string;
}
export async function propose(owner: string, input: unknown) {
  const args = object(input, ["candidate", "samples", "definitionId", "baseRevision"]);
  const base = revision(args.baseRevision);
  const target = args.definitionId === undefined ? undefined : uuid(args.definitionId);
  const data = candidate(args.candidate);
  const fixture = fixtures(args.samples);
  if ([...fixture.samples.positive, ...fixture.samples.negative].some(s => s.kind !== data.definition.kind)) invalid("Sample kind differs from definition");
  return transaction(async c => {
    const id = await definitionTarget(c, owner, target, data.definition.kind, data.definition.name, base);
    await debitDraft(c, owner, id);
    await c.query("DELETE FROM adapter_confirmation_receipts WHERE user_id=$1 AND definition_id=$2", [owner, id]);
    await c.query(`UPDATE adapter_proposals SET superseded=true WHERE user_id=$1 AND definition_id=$2
      AND NOT superseded AND confirmed_version_id IS NULL`, [owner, id]);
    const { rows: [row] } = await c.query(`INSERT INTO adapter_proposals
      (user_id,definition_id,base_revision,candidate,candidate_digest,samples,fixture_digest)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [owner, id, base, data.json, data.digest, fixture.json, fixture.digest]);
    await appendAudit(c, owner, id, "propose", data.digest);
    return { proposalId: row.id as string, definitionId: id, baseRevision: base, candidateDigest: data.digest, fixtureDigest: fixture.digest };
  });
}
export function proposalId(input: unknown) {
  return uuid(object(input, ["proposalId"]).proposalId);
}
export async function testProposal(owner: string, input: unknown) {
  const id = proposalId(input);
  const tested = await transaction(async c => {
    const { proposal: p, head } = await loadProposal(c, owner, id, true);
    if (p.superseded || p.confirmed_version_id || head.base !== p.base_revision) throw conflict();
    await debitDraft(c, owner, p.definition_id);
    let result: ReturnType<typeof replaySamples>;
    try {
      result = replaySamples(p.candidate, p.samples);
    } catch (err) {
      if (!(err instanceof AuthoringError)) throw err;
      // A replay that cannot produce a storable report still consumes a rate slot.
      await c.query("UPDATE adapter_proposals SET result=NULL WHERE user_id=$1 AND id=$2", [owner, id]);
      await c.query("DELETE FROM adapter_confirmation_receipts WHERE user_id=$1 AND proposal_id=$2", [owner, id]);
      await appendAudit(c, owner, p.definition_id, "test_failed", p.fixture_digest);
      return err;
    }
    await c.query("UPDATE adapter_proposals SET result=$3 WHERE user_id=$1 AND id=$2", [owner, id, result]);
    await appendAudit(c, owner, p.definition_id, "test", p.fixture_digest);
    return { proposalId: id, fixtureDigest: p.fixture_digest, result };
  });
  if (tested instanceof AuthoringError) throw tested;
  return tested;
}
export function getResult(owner: string, input: unknown) {
  const id = proposalId(input);
  return transaction(async c => {
    const { proposal: p } = await loadProposal(c, owner, id);
    return { proposalId: id, definitionId: p.definition_id, baseRevision: p.base_revision, candidateDigest: p.candidate_digest,
      fixtureDigest: p.fixture_digest, candidate: p.candidate, sampleTime: p.samples.now, result: p.result, superseded: p.superseded, confirmedVersionId: p.confirmed_version_id };
  });
}
export { authoringService } from "./service.js";
