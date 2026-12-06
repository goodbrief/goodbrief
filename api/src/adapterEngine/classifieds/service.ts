import { createFeed, FeedCreateError } from "../../feeds/create.js";
import { boundedRead } from "../../lib/boundedReadDb.js";
import { AuthoringError } from "../authoring/mcp.js";
import { allFieldsCompatible } from "../listingHistory.js";
import { listingCountSql, listingQuery, type ListingPin } from "../listing/query.js";
import { activateInput, listInput } from "./schemas.js";
import { createFields, validate } from "./input.js";

type SourceRow = { feed_id: string; binding: { id: string } | null; pin: ListingPin | null } & Record<string, unknown>;

export function list(owner: string, input: unknown) {
  const { limit = 25, cursor, include_total = false, feed_id } = validate<{
    limit?: number; cursor?: string; include_total?: boolean; feed_id?: string;
  }>(input, listInput);
  return boundedRead(async c => {
    const { rows: [{ sources, total, today }] } = await c.query<{ sources: SourceRow[]; total: number | null; today: string }>(`
    WITH owned AS (
      SELECT id, title, category, feed_type, newsletter_address, extraction_config->'paused' AS paused
      FROM feeds WHERE user_id=$1 AND feed_subtype='classifieds' AND ($2::uuid IS NULL OR id=$2)
    ), page AS (
      SELECT * FROM owned WHERE ($3::uuid IS NULL OR id>$3) ORDER BY id LIMIT $4
    ), sources AS (
      SELECT f.id AS feed_id, f.title, f.category,
        CASE WHEN f.feed_type='newsletter' THEN 'email' ELSE 'crawl' END AS kind,
        CASE WHEN f.feed_type='newsletter' THEN f.newsletter_address END AS inbound_address,
        CASE WHEN f.paused='true'::jsonb OR b.paused_at IS NOT NULL OR d.status<>'active' THEN 'paused'
          WHEN b.id IS NULL THEN 'needs_setup' ELSE b.mode END AS status,
        coalesce(f.paused='true'::jsonb, false) AS feed_paused,
        (SELECT p.id FROM adapter_proposals p WHERE p.user_id=$1 AND p.definition_id=v.definition_id
          AND d.current_version_id=v.id AND p.base_revision=v.version AND NOT p.superseded AND p.confirmed_version_id IS NULL
          AND p.result->'passed'='true'::jsonb AND p.candidate #> '{view,listing}' IS NOT NULL LIMIT 1) AS review_proposal_id,
        CASE WHEN b.id IS NOT NULL THEN json_build_object('id', b.id, 'mode', b.mode,
          'publish_mode', b.publish_mode, 'paused', b.paused_at IS NOT NULL,
          'definition_id', v.definition_id, 'version', v.version) END AS binding,
        CASE WHEN d.id IS NOT NULL AND v.definition #> '{view,listing}' IS NOT NULL THEN
          json_build_object('definition', v.definition, 'publish_mode', b.publish_mode,
            'feed_id', f.id, 'compatible', ${allFieldsCompatible}) END AS pin,
        greatest((SELECT max(started_at) FROM adapter_runs WHERE user_id=$1 AND binding_id=b.id),
          CASE WHEN f.feed_type='newsletter' THEN
            (SELECT max(created_at) FROM newsletter_raw_emails WHERE user_id=$1 AND feed_id=f.id)
          ELSE (SELECT max(extracted_at) FROM crawler_data_points WHERE user_id=$1 AND feed_id=f.id) END) AS last_delivery_at,
        coalesce(v.definition #>> '{match,senderAddress}', v.definition #>> '{match,senderDomain}') AS accepted_sender
      FROM page f LEFT JOIN feed_adapter_bindings b ON b.user_id=$1 AND b.feed_id=f.id
      LEFT JOIN adapter_definition_versions v ON v.user_id=b.user_id AND v.id=b.definition_version_id
      LEFT JOIN adapter_definitions d ON d.user_id=v.user_id AND d.id=v.definition_id
    ) SELECT coalesce(json_agg(s ORDER BY feed_id),'[]') AS sources,
        CASE WHEN $5 THEN (SELECT count(*)::int FROM owned) END AS total,
        to_char(current_timestamp AT TIME ZONE 'UTC','YYYY-MM-DD') AS today FROM sources s`,
      [owner, feed_id, cursor, limit + 1, include_total]);
    const has_more = sources.length > limit;
    const page = sources.slice(0, limit);
    const args: unknown[] = [owner];
    const counts = page.map(({ binding, pin }) => pin ?
      `(${listingCountSql(listingQuery(owner, binding.id, pin, pin.definition.view.listing, {}, today, { args }))})` : "0");
    let totals = page.map(() => 0);
    if (args.length > 1) {
      // Run one count per bound source on this page, with one shared statement deadline.
      await c.query("SET LOCAL jit = off");
      const result = await c.query<{ counts: number[] }>(`SELECT ARRAY[${counts.join(",")}] AS counts`, args);
      totals = result.rows[0].counts;
    }
    return {
      sources: page.map(({ pin, ...source }, i) => ({ ...source, listing_count: totals[i] })),
      has_more, next_cursor: has_more ? page.at(-1).feed_id : null, ...(include_total && { total_count: total }),
    };
  }, { snapshot: true });
}

export async function create(owner: string, input: unknown) {
  const { kind, ...fields } = createFields(input);
  try {
    const row = await createFeed(owner, { ...fields, feed_type: kind === "email" ? "newsletter" : "crawler", feed_subtype: "classifieds" });
    return { feed_id: row.id, title: row.title, category: row.category, kind, inbound_address: row.newsletter_address ?? null,
      status: "needs_setup", feed_paused: false, review_proposal_id: null, binding: null, listing_count: 0, last_delivery_at: null, accepted_sender: null };
  } catch (err) {
    if (err instanceof FeedCreateError) throw new AuthoringError(400, err.message);
    if ((err as { code?: string }).code === "23505") throw new AuthoringError(409, "A source already uses this URL");
    throw err;
  }
}

export async function activate(owner: string, input: unknown) {
  const args = validate<{ feed_id: string; proposal_id: string; base_revision: number;
    candidate_digest: string; fixture_digest: string; mode?: "active" | "shadow";
    publish_mode?: "issue" | "item"; include_in_search?: boolean }>(input, activateInput);
  const { confirmClassifieds } = await import("../authoring/confirmation.js");
  return confirmClassifieds(owner, { proposalId: args.proposal_id, baseRevision: args.base_revision,
    candidateDigest: args.candidate_digest, fixtureDigest: args.fixture_digest,
    binding: { feedId: args.feed_id, mode: args.mode ?? "active", publishMode: args.publish_mode ?? "issue",
      includeInSearch: args.include_in_search ?? false } });
}
