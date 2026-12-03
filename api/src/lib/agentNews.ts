import { createHash, randomUUID } from "node:crypto";
import { getPool } from "./db.js";
import { publicAppOrigin } from "./publicOrigins.js";

export const agentNewsUrl = () => `agent-news://${randomUUID()}`;

function text(value: unknown, name: string, max: number): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name} is required`);
  if (value.length > max || value.includes("\u0000")) throw new Error(`${name} must be valid text of at most ${max} characters`);
  return value.trim();
}

export function normalizeAgentNews(input: Record<string, unknown>) {
  if (Object.prototype.hasOwnProperty.call(input, "references")) {
    throw new Error("references is not supported. Put descriptive source links or matching numbered citations and a named reference list directly in content_markdown; omit the references field.");
  }
  const feedId = text(input.feed_id, "feed_id", 36).toLowerCase();
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(feedId)) throw new Error("feed_id must be a UUID");
  const deliveryId = text(input.delivery_id, "delivery_id", 200);
  const title = text(input.title, "title", 500);
  const content = text(input.content_markdown, "content_markdown", 100000);
  let published: string | null = null;
  if (input.published_at !== undefined) {
    const raw = text(input.published_at, "published_at", 80);
    if (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(raw) || !Number.isFinite(Date.parse(raw))) throw new Error("published_at must be an ISO-8601 timestamp with timezone");
    published = new Date(raw).toISOString();
  }
  if (Buffer.byteLength(content, "utf8") > 256000) throw new Error("content_markdown must be at most 256 KB");
  const url = `agent-news://${feedId}/${createHash("sha256").update(deliveryId).digest("hex")}`;
  const excerpt = content.replace(/<[^>]*>/g, " ").replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[#*_~`>]/g, "").replace(/\s+/g, " ").slice(0, 500).trim();
  return { feedId, deliveryId, title, content, published, url, excerpt };
}

/** Append only, owner bound, no provider calls. Existing (user_id,url) uniqueness
 * serializes concurrent retries. A shared feed lock orders pause/delete vs delivery. */
export async function deliverAgentNews(userId: string, input: Record<string, unknown>) {
  const value = normalizeAgentNews(input);
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL statement_timeout = '10s'");
    await client.query("SET LOCAL lock_timeout = '5s'");
    const feed = (await client.query(
      "SELECT id, extraction_config FROM feeds WHERE id=$1 AND user_id=$2 AND feed_type='agent_news' FOR SHARE",
      [value.feedId, userId])).rows[0];
    if (!feed) throw new Error("Feed not found");
    const lookup = async () => (await client.query(
      "SELECT id, title, content, published_at FROM articles WHERE user_id=$1 AND feed_id=$2 AND url=$3",
      [userId,value.feedId,value.url])).rows[0];
    let article = await lookup();
    let created = false;
    if (!article) {
      if (feed.extraction_config?.paused === true) throw new Error("feed_id must reference an active Agent News channel; resume deliveries in source settings");
      article = (await client.query(
        `INSERT INTO articles (user_id,feed_id,title,content,excerpt,url,published_at,content_source,is_read,is_starred)
         VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7::timestamptz,now()),'agent_news',false,false)
         ON CONFLICT (user_id,url) DO NOTHING RETURNING id,title,content,published_at`,
        [userId,value.feedId,value.title,value.content,value.excerpt,value.url,value.published])).rows[0];
      created = !!article;
      if (!article) article = await lookup();
    }
    if (!article || article.title !== value.title || article.content !== value.content ||
        (value.published && new Date(article.published_at).toISOString() !== value.published)) {
      throw new Error("delivery_id must be unique per report; this ID already belongs to different content");
    }
    await client.query("COMMIT");
    return { status: created ? "created" : "duplicate", delivery_id: value.deliveryId,
      article: { id: article.id, feed_id: value.feedId, title: article.title, published_at: article.published_at,
        uri: `goodbrief://article/${article.id}`, url: `${publicAppOrigin()}/?article=${article.id}` } };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}
