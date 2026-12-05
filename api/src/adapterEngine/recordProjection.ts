import { randomUUID } from "node:crypto";
import type { ClientBase } from "pg";
import { containsPolicyUrl } from "./urls.js";
import { renderArticleItem } from "./articleFields.js";
import { recordArticleGuard } from "./persistence.js";
import type { RecordBinding } from "./observations.js";
import { trackerField } from "./embeddedDestination.js";
import { digestParts, observationKey } from "./identity.js";
import { attachIssueCopies } from "./issueCopy.js";
import { limits } from "./limits.js";
import type { RecordFields } from "./recordValues.js";

interface Winner {
  id: string; input_id: string; identity_key: string | null; fields: RecordFields; observed_at: string; current_record_id: string | null; copied: boolean;
}
interface Issue {
  id: string; inputId: string; subject: string; startedAt: string; published: boolean;
}

const snapshot = "o.id,o.input_id,o.identity_key,o.fields || coalesce(o.resolution,'{}') AS fields,o.observed_at::text,o.current_record_id,o.copied";

// Issue children keep the C1 run-scoped record key. Observations keep the listing key across deliveries.
export async function projectIssue(c: ClientBase, owner: string, binding: RecordBinding, issue: Issue, indices?: number[]) {
  const cards = indices?.slice() ?? Array.from({ length: limits.items }, (_, i) => i);
  // A late resolution and a replay must render source-identity cards in the same input order.
  if (binding.definition.identity.source) cards.sort((a, b) => a - b);
  const keys = cards.map(index => observationKey(binding.feed_id, issue.inputId, index));
  // Resolved identities are digests. Each pending observation gets its own group.
  const group = "coalesce(o.identity_key, ':' || o.id::text)";
  const { rows } = await c.query<Winner>(`SELECT * FROM (
    SELECT DISTINCT ON (${group}) ${snapshot}, min(k.position) OVER (PARTITION BY ${group}) AS position
    FROM unnest($4::text[]) WITH ORDINALITY k(key,position) JOIN adapter_record_observations o ON o.observation_key=k.key
    WHERE o.user_id=$1 AND o.binding_id=$2 AND o.definition_version_id=$3 AND NOT o.copied
    ORDER BY ${group},o.observed_at DESC,o.card_index DESC,o.observation_key DESC
  ) winners ORDER BY position`, [owner, binding.binding_id, binding.definition_version_id, keys]);
  const result = await projectWinners(c, owner, binding, rows, { publishArticles: true, issue });
  await attachIssueCopies(c, owner, binding, rows.flatMap(row => row.identity_key ? [row.identity_key] : []));
  return result;
}

interface ProjectionOptions {
  publishArticles: boolean; restoreLive?: boolean; inputId?: string;
}

// The caller holds the binding lock. Compare all dated observations for each changed
// identity, including older deliveries that resolved after a newer publication.
export async function projectCurrent(c: ClientBase, owner: string, binding: RecordBinding, keys: string[], options: ProjectionOptions) {
  if (!keys.length) return { inserted: 0, articlesInserted: 0 };
  // In issue mode only imported records use the unscoped listing key.
  const eligible = `o.user_id=$1 AND o.binding_id=$2 AND (o.definition_version_id=$4 OR EXISTS (SELECT FROM feed_adapter_bindings b
      WHERE b.user_id=$1 AND b.id=$2 AND b.listing_history ? o.definition_version_id::text))
    AND (NOT $5 OR NOT o.copied) AND (NOT $6 OR o.copied)`;
  const order = "o.observed_at DESC,o.copied ASC,o.card_index DESC,o.observation_key DESC";
  // Live deliveries seek one winner per identity in the history index. For bulk
  // copies, read the whole batch together even when statistics predate the import.
  const select = options.publishArticles
    ? `SELECT winner.* FROM unnest($3::text[]) k(key) CROSS JOIN LATERAL (
        SELECT ${snapshot} FROM adapter_record_observations o WHERE ${eligible} AND o.identity_key=k.key
        ORDER BY ${order} LIMIT 1) winner`
    : `SELECT DISTINCT ON (o.identity_key) ${snapshot} FROM adapter_record_observations o
        WHERE ${eligible} AND o.identity_key=ANY($3::text[]) ORDER BY o.identity_key,${order}`;
  const { rows } = await c.query<Winner>(select,
    [owner, binding.binding_id, keys, binding.definition_version_id, options.restoreLive ?? false, binding.publish_mode === "issue"]);
  return rows.length ? projectWinners(c, owner, binding, rows, options) : { inserted: 0, articlesInserted: 0 };
}

async function projectWinners(c: ClientBase, owner: string, binding: RecordBinding, winners: Winner[],
  options: ProjectionOptions & { issue?: Issue }) {
  const { publishArticles, restoreLive, inputId, issue } = options;
  const { feed_id, definition } = binding;
  const keys = winners.map(o => issue && o.identity_key !== null ? digestParts(issue.id, o.identity_key) : o.identity_key);
  const { rows: existing } = await c.query(`WITH targets AS MATERIALIZED (
    SELECT * FROM adapter_records WHERE user_id=$1 AND feed_id=$2 AND binding_id=$3 AND identity_key=ANY($4::text[]) FOR UPDATE
  ) SELECT r.id,r.identity_key,r.article_id,r.observed_at>k.date AS newer,
    r.observed_at=k.date AS tied,prev.id AS observation_id,prev.copied,prev.record_only,
    CASE WHEN prev.copied THEN r.copy_live_head #>> '{fields,$canonicalUrl}' ELSE r.fields->>'$canonicalUrl' END AS live_url,${recordArticleGuard} AS owned_article
    FROM targets r JOIN unnest($4::text[],$5::timestamptz[]) k(key,date) ON k.key=r.identity_key
    LEFT JOIN LATERAL (
      SELECT id,user_id,binding_id,copied,record_only FROM adapter_record_observations WHERE current_record_id=r.id LIMIT 1
    ) prev ON prev.user_id=r.user_id AND prev.binding_id=r.binding_id`,
    [owner, feed_id, binding.binding_id, keys, winners.map(o => o.observed_at)]);
  const previous = new Map(existing.map(row => [row.identity_key, row]));
  let issueId = issue?.id;
  if (issue?.published) {
    const article = await c.query("SELECT id FROM articles WHERE user_id=$1 AND feed_id=$2 AND id=$3 FOR UPDATE",
      [owner, feed_id, issueId]);
    if (!article.rowCount) issueId = null;
  }
  let inserted = 0, articlesInserted = 0;
  const rows = [];
  const articles = [];
  const issueContent: string[] = [];
  const cardDisplay = issue && trackerField(definition);
  for (const [i, winner] of winners.entries()) {
    if (issue && winner.identity_key === null) {
      issueContent.push(renderArticleItem(definition, winner.fields, "pending").content);
      continue;
    }
    const key = keys[i], old = previous.get(key);
    if ((winner.current_record_id && winner.current_record_id !== old?.id) || (old && !old.owned_article) ||
        (issue && old?.article_id && old.article_id !== issueId))
      throw new Error("Record unavailable");
    if (old?.newer && !(restoreLive && old.copied)) continue;
    if (old?.tied && winner.copied && !old.copied) continue;
    // A replay can repair its own projection. An older delivery leaves the current winner alone.
    if (!issue && winner.current_record_id && (winner.copied || winner.input_id !== inputId)) continue;
    const publish = publishArticles && !winner.copied;
    const create = publish && (!old || old.record_only);
    const articleId = old?.article_id ?? (create ? (issue ? issueId : randomUUID()) : null);
    if (!old) inserted++;
    const fields = winner.fields;
    // Owner-attached identities and pre-canonical snapshots can win a later projection.
    // Live links can survive later live cards. A copy's verification belongs to its own observation.
    if (old?.live_url && !winner.copied && !fields.$canonicalUrl) fields.$canonicalUrl = old.live_url;
    rows.push({ key, fields, article_id: articleId, observed_at: winner.observed_at, observation_id: winner.id,
      identity_key: winner.identity_key, record_only: !publish && !articleId && (!old || old.record_only === true),
      record_id: old?.id, copied: winner.copied, displace_live: winner.copied && !!old && !old.copied, previous_id: old?.observation_id });
    if (!publish || !articleId) continue;
    const article = renderArticleItem(definition, fields, cardDisplay ? "card" : "all");
    if (issue) issueContent.push(article.content);
    else {
      if (create) articlesInserted++;
      articles.push({ id: articleId, ...article, observed_at: winner.observed_at });
    }
  }
  if (issueId) {
    if (!issue.published) articlesInserted++;
    const subject = definition.network && containsPolicyUrl(issue.subject, definition.network) ? undefined : issue.subject;
    articles.push({ id: issueId, title: subject?.slice(0, 512) || definition.name,
      content: issueContent.join("") || "<p>No items in this issue.</p>",
      observed_at: issue.startedAt });
  }
  if (articles.length) {
    const saved = await c.query(`INSERT INTO articles(user_id,feed_id,id,url,title,content,content_source,published_at)
      SELECT $1,$2,x.id,'adapter://'||$2::uuid::text||'/'||x.id,x.title,x.content,$3,x.observed_at
      FROM jsonb_to_recordset($4::jsonb) x(id uuid,title text,content text,observed_at timestamptz)
      ON CONFLICT (id) DO UPDATE SET title=excluded.title,content=excluded.content
      WHERE articles.user_id=$1 AND articles.feed_id=$2 AND articles.url=excluded.url`,
      [owner, feed_id, binding.include_in_search ? "adapter_article" : "adapter_record", JSON.stringify(articles)]);
    if (saved.rowCount !== articles.length) throw new Error("Article unavailable");
  }
  if (rows.length) {
    const params = [owner, feed_id, binding.binding_id, JSON.stringify(rows)];
    const displaced = rows.map(row => row.previous_id).filter(Boolean);
    if (displaced.length) {
      await c.query(`UPDATE adapter_record_observations SET current_record_id=NULL
        WHERE user_id=$1 AND binding_id=$2 AND id=ANY($3::uuid[])`, [owner, binding.binding_id, displaced]);
    }
    const saved = await c.query(`WITH input AS MATERIALIZED (
      SELECT * FROM jsonb_to_recordset($4) x(key text,fields jsonb,article_id uuid,observed_at timestamptz,observation_id uuid,record_only boolean,identity_key text,
        record_id uuid,copied boolean,displace_live boolean,previous_id uuid)
    ), records AS (
      INSERT INTO adapter_records(user_id,feed_id,binding_id,identity_key,fields,article_id,observed_at,copy_live_head)
      SELECT $1,$2,$3,x.key,x.fields,x.article_id,x.observed_at,
        CASE WHEN x.displace_live THEN jsonb_build_object('fields',r.fields,'observed_at',r.observed_at,'observation_id',x.previous_id,
          'listing_version_id',r.listing_version_id)
             WHEN x.copied THEN r.copy_live_head END
      FROM input x LEFT JOIN LATERAL (
        SELECT user_id,feed_id,binding_id,fields,observed_at,copy_live_head,listing_version_id FROM adapter_records WHERE id=x.record_id AND x.copied LIMIT 1
      ) r ON r.user_id=$1 AND r.feed_id=$2 AND r.binding_id=$3
      ON CONFLICT (feed_id,identity_key) DO UPDATE SET fields=excluded.fields,
        observed_at=excluded.observed_at,article_id=excluded.article_id,copy_live_head=excluded.copy_live_head
      WHERE adapter_records.user_id=$1 AND adapter_records.binding_id=$3 RETURNING id,identity_key
    ) UPDATE adapter_record_observations o SET current_record_id=r.id,record_only=x.record_only FROM records r JOIN input x ON x.key=r.identity_key
      WHERE o.user_id=$1 AND o.binding_id=$3 AND o.id=x.observation_id AND o.identity_key=x.identity_key`, params);
    if (saved.rowCount !== rows.length) throw new Error("Record unavailable");
  }
  return { inserted, articlesInserted };
}
