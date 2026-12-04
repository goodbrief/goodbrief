import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { escapeHtml } from "../lib/html.js";
import { digestParts } from "./budget.js";
import { limits } from "./limits.js";
import { lockedLease, type Lease } from "./leases.js";
import { requireEngine, transaction } from "./persistence.js";
import type { Definition, PreviewResult } from "./types.js";

interface Publication {
  binding_id: string; feed_id: string; publish_mode: "item" | "issue"; include_in_search: boolean;
  definition: Definition; started_at: string; issue_published: boolean; subject?: string;
}
async function publish(c: PoolClient, owner: string, lease: Lease, binding: Publication, result: PreviewResult) {
  const { feed_id, definition, started_at } = binding;
  const issue = binding.publish_mode === "issue";
  // An issue child belongs to one delivery. The same listing can occur in a later issue.
  const keys = issue ? result.identityKeys.map(key => digestParts(lease.id, key)) : result.identityKeys;
  const { rows: existing } = await c.query(`SELECT r.identity_key,r.article_id,
    r.observed_at>$5::timestamptz AS newer, (r.article_id IS NULL OR a.id IS NOT NULL) AS owned_article
    FROM adapter_records r LEFT JOIN articles a ON a.id=r.article_id AND a.user_id=$1 AND a.feed_id=$2
    WHERE r.user_id=$1 AND r.feed_id=$2 AND r.binding_id=$3 AND r.identity_key=ANY($4::text[]) FOR UPDATE OF r`,
    [owner, feed_id, binding.binding_id, keys, started_at]);
  if (existing.some(row => !row.owned_article)) throw new Error("Record unavailable");
  const previous = new Map(existing.map(row => [row.identity_key, row]));
  let inserted = 0;
  const rows = [];
  const articles = [];
  let issueId = lease.id;
  if (issue && binding.issue_published) {
    const article = await c.query("SELECT id FROM articles WHERE id=$1 AND user_id=$2 AND feed_id=$3 FOR UPDATE",
      [issueId, owner, feed_id]);
    if (!article.rowCount) issueId = null; // Respect an article deleted after the original delivery.
  }
  const issueContent: string[] = [];
  for (const [i, fields] of result.items.entries()) {
    const key = keys[i], old = previous.get(key);
    if (old?.newer) continue;
    const articleId = old ? old.article_id : issue ? issueId : randomUUID();
    rows.push({ key, fields, article_id: articleId });
    if (!old) inserted++;
    if (!articleId) continue;
    const content = Object.entries(fields).map(([name, value]) =>
      `<dt>${escapeHtml(name)}</dt><dd>${escapeHtml(typeof value === "object" ? JSON.stringify(value) : value)}</dd>`).join("");
    if (issue) issueContent.push(`<dl>${content}</dl>`);
    else {
      const title = String(fields[definition.publish?.titleField] ?? definition.name).slice(0, 512);
      articles.push({ id: articleId, title, content: `<dl>${content}</dl>` });
    }
  }
  if (issue && issueId) {
    articles.push({ id: issueId, title: binding.subject?.slice(0, 512) || definition.name,
      content: issueContent.join("") || "<p>No items in this issue.</p>" });
  }
  if (articles.length) {
    const saved = await c.query(`INSERT INTO articles(user_id,feed_id,id,url,title,content,content_source,published_at)
      SELECT $1,$2,x.id,'adapter://'||$2::uuid::text||'/'||x.id,x.title,x.content,$3,$4
      FROM jsonb_to_recordset($5::jsonb) x(id uuid,title text,content text)
      ON CONFLICT (id) DO UPDATE SET title=excluded.title,content=excluded.content
      WHERE articles.user_id=$1 AND articles.feed_id=$2 AND articles.url=excluded.url`,
      [owner, feed_id, binding.include_in_search ? "adapter_article" : "adapter_record", started_at, JSON.stringify(articles)]);
    if (saved.rowCount !== articles.length) throw new Error("Article unavailable");
  }
  if (rows.length) {
    const saved = await c.query(`INSERT INTO adapter_records(user_id,feed_id,binding_id,identity_key,fields,article_id,observed_at)
      SELECT $1,$2,j.binding_id,x.key,x.fields,x.article_id,$4 FROM adapter_runs j,
        jsonb_to_recordset($5::jsonb) x(key text,fields jsonb,article_id uuid)
      WHERE j.user_id=$1 AND j.id=$3 ON CONFLICT (feed_id,identity_key) DO UPDATE
      SET fields=excluded.fields,observed_at=excluded.observed_at
      WHERE adapter_records.user_id=$1 AND adapter_records.binding_id=excluded.binding_id`,
      [owner, feed_id, lease.id, started_at, JSON.stringify(rows)]);
    if (saved.rowCount !== rows.length) throw new Error("Record unavailable");
  }
  const articlesInserted = issue ? Number(!!issueId && !binding.issue_published) : inserted;
  return { inserted, articlesInserted };
}

// The only publication boundary. The binding, its feed/definition and run are locked
// until the records, articles and terminal checkpoint commit together.
export function upsertRecords(owner: string, lease: Lease, result: PreviewResult, extracted = result.items.length) {
  return transaction(async c => {
    const binding = await lockedLease(c, owner, lease);
    if (result.items.length > limits.items || result.items.length !== result.identityKeys.length)
      throw new Error("Invalid preview results");
    const shadow = requireEngine() === "shadow" || binding.shadow || binding.mode === "shadow";
    const published = shadow ? { inserted: 0, articlesInserted: 0 } : await publish(c, owner, lease, binding as Publication, result);
    const counts = { extracted, items: result.items.length, rejected: result.rejected.length,
      warnings: result.warnings.length, empty: result.outcome === "matchedEmpty", ...published };
    const checkpoint = shadow ? { preview: result } : binding.publish_mode === "issue" ? { issueArticleId: lease.id } : {};
    const finished = await c.query(`UPDATE adapter_runs SET status='done',counts=counts || $3::jsonb,error_class=NULL,shadow=$5,
      finished_at=now(),lease_expires_at=NULL,lease_owner=NULL,checkpoint=checkpoint || $4::jsonb
      WHERE user_id=$1 AND id=$2 AND lease_expires_at>clock_timestamp()`, [owner, lease.id, JSON.stringify(counts), JSON.stringify(checkpoint), shadow]);
    if (!finished.rowCount) throw new Error("Adapter lease expired");
    return counts;
  });
}
