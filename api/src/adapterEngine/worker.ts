import { adapterEngineMode } from "../lib/cloudResources.js";
import { queryOne } from "../lib/db.js";
import { debitHop, digestParts } from "./budget.js";
import { fetchInput } from "./crawl.js";
import { claim, claimNext, failLease, failShadowDelivery, lockedLease, runParents, RunFailure, type Claimed } from "./leases.js";
import { queueDelivery, type DeliveryJob } from "./deliveryQueue.js";
import { logShadowFailure, storedFailure, type FailureClass } from "./failures.js";
import { usesListingResolver } from "./listingLinks.js";
import { claimCronRepair } from "./reprocess.js";
import { pendingCards, resolveRunLinks } from "./runLinks.js";
import { limits } from "./limits.js";
import { transaction } from "./persistence.js";
import { extractDefinitionInput } from "./preview.js";
import { upsertRecords } from "./store.js";
import { validateDefinition } from "./validate.js";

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
    if (lease.repairIndices) {
      const result = await pendingCards(lease);
      const links = await resolveRunLinks(lease, result);
      return await upsertRecords(owner, lease, result, result.items.length, links);
    }
    const input = await recordedInput(lease, definition);
    stage = "internal";
    const extraction = extractDefinitionInput(definition, input, { includeCardIndices: true, clock: { now: () => lease.started_at.valueOf() } });
    const { result } = extraction;
    extracted = extraction.extracted;
    if (result.outcome === "unexpectedZero") throw new RunFailure("unexpected_zero");
    if (result.outcome === "missingHtml") throw new RunFailure("missing_html");
    if (result.outcome === "unrecognizedTemplate") throw new RunFailure("unrecognized_template");
    if (result.outcome !== "matchedEmpty" && !result.items.length && result.warnings.length) throw new RunFailure("input");
    if (!result.outcome) throw new RunFailure("unrecognized_template");
    stage = "database";
    const links = result.outcome !== "notApplicable" && usesListingResolver(definition) ? await resolveRunLinks(lease, result) : undefined;
    return await upsertRecords(owner, lease, result, extracted, links);
  } catch (error) {
    const category = error instanceof RunFailure ? error.category : stage;
    await failLease(owner, lease, category, extracted);
    throw new RunFailure(category);
  }
}

// Trusted cron discovery takes no tenant input. Claim and every subsequent write
// recheck the owner from the existing feed and its pinned binding.
export async function processNextRun(repair?: { id: string; generation: number }) {
  if (adapterEngineMode() === "off") return { processed: false };
  if (repair) {
    const lease = await claimCronRepair(repair.id, repair.generation);
    return { processed: !!await processRun(lease) };
  }
  return { processed: !!await processRun(await claimNext()) };
}

// A competing lease or a retry in backoff cannot authorize the legacy executor.
async function completeDelivery(owner: string, job: DeliveryJob) {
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

// A held lease cannot delay ordinary delivery. The generation check also fences a
// stale worker without overwriting a completed run or a concurrent owner replay.
async function completeShadow(owner: string, job: DeliveryJob) {
  if (job.status === "done") return;
  if (job.status === "failed") {
    logShadowFailure(storedFailure(job.error_class));
    return;
  }
  let generation = job.generation;
  let category: FailureClass = "pending";
  try {
    const lease = await claim(owner, job.id);
    if (lease) {
      generation = lease.generation;
      await processRun(lease);
      return;
    }
  } catch (error) {
    if (error instanceof RunFailure) {
      logShadowFailure(error.category); // processRun already committed the terminal failure.
      return;
    }
    category = "database";
  }
  try {
    const status = await failShadowDelivery(owner, job.id, generation, category);
    if (status === "paused") return status;
    if (status) logShadowFailure(status);
    else if (category === "database") logShadowFailure(category);
  } catch { logShadowFailure("database"); }
}

interface Mail {
  contentUnavailable?: boolean; observedAt?: string; eventId?: string; messageId: string; sender: string; subject: string; html: string; text: string;
}
export async function routeMail(owner: string, feedId: string, mail: Mail) {
  const delivery = await queueDelivery(owner, feedId, {
    kind: "newsletter", inputId: mail.messageId, eventId: mail.eventId, receivedAt: mail.observedAt,
    input(definition) {
      if (mail.contentUnavailable) throw new RunFailure("transport");
      const body = definition.extract?.html ? mail.html : mail.text;
      if (typeof body !== "string" || Buffer.byteLength(body) > limits.bodyBytes ||
        typeof mail.sender !== "string" || mail.sender.length > 320 || typeof mail.subject !== "string" || mail.subject.length > 1024)
        throw new RunFailure("input");
      const sender = mail.sender.match(/^[^<>]*<([^<>]+)>$/)?.[1] ?? mail.sender;
      return { kind: "newsletter", sender, subject: mail.subject, body, ...(mail.observedAt !== undefined && { receivedAt: mail.observedAt }) };
    },
  });
  if (typeof delivery === "string") return delivery;
  const { job, shadow } = delivery;
  if (job.status === "paused") return "paused";
  if (shadow && (job.shadow || job.status === "failed")) {
    if (await completeShadow(owner, job) === "paused") return "paused";
    return { shadowRunId: job.id, receivedAt: job.received_at };
  }
  if (job.status === "failed") throw new RunFailure("input");
  if (job.ordinary) {
    if (!await completeDelivery(owner, job)) throw new Error("Ordinary delivery pending");
    return { shadowRunId: job.id, receivedAt: job.received_at };
  }
  return "queued";
}

export async function routeCrawl(owner: string, feedId: string, url: string) {
  const validUrl = typeof url === "string" && url.length <= limits.value;
  const delivery = await queueDelivery(owner, feedId, {
    kind: "crawler", inputId: digestParts(validUrl ? url : "", String(Math.floor(Date.now() / 60_000))),
    input() {
      if (!validUrl) throw new RunFailure("input");
      return { kind: "crawler", url };
    },
  });
  if (delivery === "legacy") return null;
  if (delivery === "paused") return { status: "skipped", reason: "Adapter binding paused" } as const;
  const { job, shadow } = delivery;
  if (shadow && (job.shadow || job.status === "failed") && job.status !== "paused") {
    if (await completeShadow(owner, job) === "paused") return { status: "skipped", reason: "Adapter binding paused" } as const;
    return null;
  }
  const counts = await completeDelivery(owner, job);
  if (!counts) return { status: "skipped", reason: "Adapter work pending" } as const;
  return { status: "success", fetched: counts.items, inserted: counts.articlesInserted } as const;
}
