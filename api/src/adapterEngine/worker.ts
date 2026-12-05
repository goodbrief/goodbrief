import { adapterEngineMode } from "../lib/cloudResources.js";
import { queryOne } from "../lib/db.js";
import { debit, debitHop, digestParts } from "./budget.js";
import { fetchInput } from "./crawl.js";
import { claim, claimNext, failLease, lockedLease, runParents, RunFailure, type Claimed, type WorkInput } from "./leases.js";
import { usesListingResolver } from "./listingLinks.js";
import { resolveRunLinks } from "./runLinks.js";
import { limits } from "./limits.js";
import { bindingParents, runnable, transaction } from "./persistence.js";
import { extractDefinitionInput } from "./preview.js";
import { getActiveBindingForFeed, upsertRecords } from "./store.js";
import { validateDefinition } from "./validate.js";

async function enqueue(owner: string, binding: string, inputId: string, input: WorkInput): Promise<Job> {
  if (typeof inputId !== "string" || !inputId || inputId.length > 1024) throw new RunFailure("input");
  const key = digestParts(binding, inputId);
  return transaction(async c => {
    const { rows: [b] } = await c.query(`SELECT b.mode,v.id AS version_id,d.id AS definition_id,(${runnable}) AS enabled
      FROM ${bindingParents} WHERE b.user_id=$1 AND b.id=$2 AND f.feed_type=$3 FOR UPDATE OF b`, [owner, binding, input.kind]);
    if (!b?.enabled) throw new RunFailure("policy");
    const { rows: [old] } = await c.query<Job>("SELECT id,status,shadow FROM adapter_runs WHERE user_id=$1 AND binding_id=$2 AND idempotency_key=$3",
      [owner, binding, key]);
    if (old) return old;
    await debit(c, owner, b.definition_id);
    const shadow = adapterEngineMode() === "shadow" || b.mode === "shadow";
    const { rows: [row] } = await c.query<Job>(`INSERT INTO adapter_runs(user_id,binding_id,idempotency_key,checkpoint,shadow)
      VALUES ($1,$2,$3,$4,$5) RETURNING id,status,shadow`, [owner, binding, key, JSON.stringify({ input, inputId, versionId: b.version_id }), shadow]);
    return row;
  });
}

async function recordedInput(lease: Claimed, definition: Claimed["definition"]) {
  if (lease.checkpoint.kind === "newsletter" || "body" in lease.checkpoint) return lease.checkpoint;
  const owner = lease.user_id;
  const input = await fetchInput(definition, lease.checkpoint.url, origin => debitHop(owner, lease, origin));
  await transaction(async c => {
    await lockedLease(c, owner, lease);
    await c.query("UPDATE adapter_runs SET checkpoint=jsonb_set(checkpoint,'{input}',$3::jsonb) WHERE user_id=$1 AND id=$2",
      [owner, lease.id, JSON.stringify(input)]);
  });
  return input;
}

async function processRun(lease: Claimed | null) {
  if (!lease) return null;
  const owner = lease.user_id;
  let stage: RunFailure["category"] = "input";
  let extracted = 0;
  try {
    const definition = validateDefinition(lease.definition);
    stage = "database"; // Budget storage must succeed before any network request.
    const input = await recordedInput(lease, definition);
    stage = "internal";
    const extraction = extractDefinitionInput(definition, input, { includeCardIndices: true, clock: { now: () => lease.started_at.valueOf() } });
    const { result } = extraction;
    extracted = extraction.extracted;
    if (result.outcome === "missingHtml") throw new RunFailure("missing_html");
    if (result.outcome === "unrecognizedTemplate") throw new RunFailure("unrecognized_template");
    if (result.outcome !== "matchedEmpty" && !result.items.length && result.warnings.length) throw new RunFailure("input");
    if (!result.outcome) throw new RunFailure("unrecognized_template");
    stage = "database";
    const links = usesListingResolver(definition) ? await resolveRunLinks(lease, result) : undefined;
    return await upsertRecords(owner, lease, result, extracted, links);
  } catch (error) {
    const category = error instanceof RunFailure ? error.category : stage;
    await failLease(owner, lease, category, extracted);
    throw new RunFailure(category);
  }
}

// Trusted cron discovery takes no tenant input. Claim and every subsequent write
// recheck the owner from the existing feed and its pinned binding.
export async function processNextRun() {
  if (adapterEngineMode() === "off") return { processed: false };
  return { processed: !!await processRun(await claimNext()) };
}

interface Job {
  id: string;
  status: string;
  shadow: boolean;
}

// A competing lease or a retry in backoff cannot authorize the legacy executor.
async function completeDelivery(owner: string, job: Job) {
  if (job.status !== "done") {
    const counts = await processRun(await claim(owner, job.id));
    if (counts) return counts;
    const state = await queryOne(`SELECT j.status,j.error_class FROM ${runParents} WHERE j.user_id=$1 AND j.id=$2`,
      [owner, job.id]);
    if (state?.status === "failed") throw new Error("Adapter run failed");
    if (state?.status !== "done") return null;
  }
  return { items: 0, inserted: 0, articlesInserted: 0 };
}

interface Mail {
  contentUnavailable?: boolean; observedAt?: string; messageId: string; sender: string; subject: string; html: string; text: string;
}
export async function routeMail(owner: string, feedId: string, mail: Mail) {
  const binding = await getActiveBindingForFeed(owner, feedId);
  if (!binding) return "legacy";
  if (!binding.enabled) return "paused";
  if (mail.contentUnavailable) throw new RunFailure("transport");
  const body = binding.definition.extract?.html ? mail.html : mail.text;
  if (typeof body !== "string" || Buffer.byteLength(body) > limits.bodyBytes ||
    typeof mail.sender !== "string" || mail.sender.length > 320 || typeof mail.subject !== "string" || mail.subject.length > 1024)
    throw new RunFailure("input");
  const sender = mail.sender.match(/^[^<>]*<([^<>]+)>$/)?.[1] ?? mail.sender;
  const job = await enqueue(owner, binding.id, mail.messageId, {
    kind: "newsletter", sender, subject: mail.subject, body, receivedAt: mail.observedAt,
  });
  if (job.status === "failed") throw new RunFailure("input");
  if (job.status === "paused") return "paused";
  const shadow = adapterEngineMode() === "shadow" || binding.mode === "shadow";
  if (!shadow || !job.shadow) return "queued";
  if (!await completeDelivery(owner, job)) throw new Error("Shadow delivery pending");
  return { shadowRunId: job.id };
}

export async function routeCrawl(owner: string, feedId: string, url: string) {
  const binding = await getActiveBindingForFeed(owner, feedId);
  if (!binding) return null;
  if (!binding.enabled) return { status: "skipped", reason: "Adapter binding paused" } as const;
  if (url.length > limits.value) throw new RunFailure("input");
  const key = digestParts(url, String(Math.floor(Date.now() / 60_000)));
  const job = await enqueue(owner, binding.id, key, { kind: "crawler", url });
  const counts = await completeDelivery(owner, job);
  if (!counts) return { status: "skipped", reason: "Adapter work pending" } as const;
  if (job.shadow && (binding.mode === "shadow" || adapterEngineMode() === "shadow")) return null;
  return { status: "success", fetched: counts.items, inserted: counts.articlesInserted } as const;
}
