import { randomUUID } from "node:crypto";
import type { ClientBase } from "pg";
import { containsPolicyUrl } from "./urls.js";
import { renderArticleItem } from "./articleFields.js";
import { recordArticleGuard } from "./persistence.js";
import type { RecordBinding } from "./observations.js";
import { trackerField } from "./embeddedDestination.js";
import { digestParts, observationKey } from "./identity.js";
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
  return projectWinners(c, owner, binding, rows, { publishArticles: true, issue });
}

interface ProjectionOptions {
  publishArticles: boolean; restoreLive?: boolean; inputId?: string;
}

// The caller holds the binding lock. Compare all dated observations for each changed
// identity, including older deliveries that resolved after a newer publication.
export async function projectCurrent(c: ClientBase, owner: string, binding: RecordBinding, keys: string[], options: ProjectionOptions) {
  if (!keys.length) return { inserted: 0, articlesInserted: 0 };
  // In issue mode only imported records use the unscoped listing key.
  const { rows } = await c.query<Winner>(`SELECT ${snapshot} FROM unnest($3::text[]) k(key) CROSS JOIN LATERAL (
    SELECT * FROM adapter_record_observations WHERE user_id=$1 AND binding_id=$2 AND identity_key=k.key
      AND definition_version_id=$4 AND (NOT $5 OR NOT copied) AND (NOT $6 OR copied)
    ORDER BY observed_at DESC,card_index DESC,observation_key DESC LIMIT 1
  ) o`, [owner, binding.binding_id, keys, binding.definition_version_id, options.restoreLive ?? false, binding.publish_mode === "issue"]);
  return projectWinners(c, owner, binding, rows, options);
}

async function projectWinners(c: ClientBase, owner: string, binding: RecordBinding, winners: Winner[],
  options: ProjectionOptions & { issue?: Issue }) {
  const { publishArticles, restoreLive, inputId, issue } = options;
  const { feed_id, definition } = binding;
  const keys = winners.map(o => issue && o.identity_key !== null ? digestParts(issue.id, o.identity_key) : o.identity_key);
  const { rows: existing } = await c.query(`SELECT r.id,r.identity_key,r.article_id,r.observed_at>k.date AS newer,
    r.fields->>'$canonicalUrl' AS canonical_url,prev.copied,prev.record_only,${recordArticleGuard} AS owned_article
    FROM unnest($4::text[],$5::timestamptz[]) k(key,date) JOIN adapter_records r ON r.identity_key=k.key
    LEFT JOIN adapter_record_observations prev ON prev.user_id=r.user_id AND prev.binding_id=r.binding_id AND prev.current_record_id=r.id
    WHERE r.user_id=$1 AND r.feed_id=$2 AND r.binding_id=$3 FOR UPDATE OF r`,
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
    // A replay can repair its own projection. An older delivery leaves the current winner alone.
    if (!issue && winner.current_record_id && (winner.copied || winner.input_id !== inputId)) continue;
    const create = publishArticles && (!old || old.record_only);
    const articleId = old?.article_id ?? (create ? (issue ? issueId : randomUUID()) : null);
    if (!old) inserted++;
    const fields = winner.fields;
    // Owner-attached identities and pre-canonical snapshots can win a later projection.
    // Live links can survive later live cards. A copy's verification belongs to its own observation.
    if (old?.canonical_url && !old.copied && !winner.copied && !fields.$canonicalUrl) fields.$canonicalUrl = old.canonical_url;
    rows.push({ key, fields, article_id: articleId, observed_at: winner.observed_at, observation_id: winner.id,
      identity_key: winner.identity_key, record_only: !publishArticles && !articleId });
    if (!publishArticles || !articleId) continue;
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
    await c.query(`UPDATE adapter_record_observations o SET current_record_id=NULL
      FROM adapter_records r WHERE r.user_id=$1 AND r.feed_id=$2 AND r.binding_id=$3
      AND r.identity_key IN (SELECT x.key FROM jsonb_to_recordset($4) x(key text))
      AND o.user_id=r.user_id AND o.binding_id=r.binding_id AND o.current_record_id=r.id`, params);
    const saved = await c.query(`WITH input AS MATERIALIZED (
      SELECT * FROM jsonb_to_recordset($4) x(key text,fields jsonb,article_id uuid,observed_at timestamptz,observation_id uuid,record_only boolean,identity_key text)
    ), records AS (
      INSERT INTO adapter_records(user_id,feed_id,binding_id,identity_key,fields,article_id,observed_at)
      SELECT $1,$2,$3,key,fields,article_id,observed_at FROM input
      ON CONFLICT (feed_id,identity_key) DO UPDATE SET fields=excluded.fields,
        observed_at=excluded.observed_at,article_id=excluded.article_id
      WHERE adapter_records.user_id=$1 AND adapter_records.binding_id=$3 RETURNING id,identity_key
    ) UPDATE adapter_record_observations o SET current_record_id=r.id,record_only=x.record_only FROM records r JOIN input x ON x.key=r.identity_key
      WHERE o.user_id=$1 AND o.binding_id=$3 AND o.id=x.observation_id AND o.identity_key=x.identity_key`, params);
    if (saved.rowCount !== rows.length) throw new Error("Record unavailable");
  }
  return { inserted, articlesInserted };
}
