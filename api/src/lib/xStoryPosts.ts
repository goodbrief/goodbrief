import { queryOne } from "./db.js";
import { resolveUserXBearerToken } from "./xCredentials.js";
import { xFetch, withXWork, xWorkFence } from "./xUsage.js";
import { buildXStoryPostsContent } from "../feeds/adapters/x.js";
import { escapeHtml } from "./html.js";

export class XStoryPostsError extends Error {
  constructor(message: string, public status: 400 | 404 | 409 | 502) { super(message); }
}

export async function loadXStoryPosts(userId: string, articleId: string) {
  const result = await withXWork(userId, `article:${articleId}`, async lease => {
    const article = await queryOne(`SELECT id,feed_id,url,excerpt,image_url,content,content_source,x_news_post_ids
      FROM articles WHERE id=$1 AND user_id=$2`, [articleId, userId]);
    if (!article) throw new XStoryPostsError("Article not found", 404);
    const match = String(article.url || "").match(/^https:\/\/x\.com\/i\/news\/([A-Za-z0-9_-]+)$/);
    if (!match) throw new XStoryPostsError("Not an X news story", 400);
    if (article.content_source === "web" && String(article.content || "").includes("<h3>Posts behind this story</h3>")) {
      return { success: true, content: article.content, image_url: article.image_url, cached: true };
    }
    const bearer = await resolveUserXBearerToken(userId);
    const context = { userId, feedId: article.feed_id, operation: "news_lookup" as const, lease };
    let postIds: string[] | null = article.x_news_post_ids;
    if (!Array.isArray(postIds) || !postIds.length) {
      // New articles save these IDs during discovery, avoiding a second paid
      // News lookup. Legacy articles resolve them only on explicit user action.
      const response = await xFetch(`https://api.x.com/2/news/${match[1]}?news.fields=cluster_posts_results`, bearer, context);
      if (!response.ok) throw new XStoryPostsError(`X News lookup returned ${response.status}. Check X access and available credits.`, 502);
      const story = ((await response.json()))?.data;
      postIds = (story?.cluster_posts_results || []).map((p) => p?.post_id ? String(p.post_id) : "").filter(Boolean).slice(0, 10);
    }
    if (!postIds?.length) throw new XStoryPostsError("No posts available for this story", 404);
    const built = await buildXStoryPostsContent(postIds, bearer, 5, context);
    if (!built?.html) throw new XStoryPostsError("X posts lookup did not return usable posts. Check X access and available credits.", 502);
    await lease.renew();
    // Optimistic fence also protects against older, pre-lease application workers.
    const params: unknown[] = [built.html, escapeHtml(article.excerpt || ""), built.thumb, postIds, articleId, userId, article.excerpt];
    const fence = xWorkFence(lease, params);
    const saved = await queryOne(`UPDATE articles SET
      content=CASE WHEN coalesce(excerpt,'')='' THEN $1 ELSE '<p>'||$2||'</p>'||$1 END,
      content_source='web',image_url=coalesce(image_url,$3),x_news_post_ids=$4
      WHERE id=$5 AND user_id=$6 AND excerpt IS NOT DISTINCT FROM $7 AND ${fence}
      RETURNING content,image_url`, params);
    if (!saved) throw new XStoryPostsError("The story changed while its posts were loading. Please try again.", 409);
    return { success: true, content: saved.content, image_url: saved.image_url, cached: false };
  });
  if (!result) throw new XStoryPostsError("Posts are already being loaded. Please try again shortly.", 409);
  return result;
}
