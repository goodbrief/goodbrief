import { escapeHtml } from "./html.js";

export function xHandle(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z0-9_]{1,15}$/.test(value) ? value : null;
}

/** Never treat a mention or a repost URL's account as the original author. */
export function xPostAuthor(post: { author_id?: string; text?: string }, users: Record<string, { username?: string }>, ownerId: string, ownerHandle: string): string | null {
  const authorId = post?.author_id;
  if (!authorId) return null;
  return xHandle(users[authorId]?.username)
    || (authorId === ownerId ? xHandle(ownerHandle) : null);
}

interface PostContent {
  text: string;
  author: string | null;
  isRepost: boolean;
  reposter?: string | null;
  quoted?: { text: string; author: string | null; id: string } | null;
  quoteUnavailable?: boolean;
}

/** Store attribution in the original content, so UI, search, MCP and recaps
 * all receive it without a schema migration or extra provider request. */
export function xPostContent(post: PostContent): string {
  const label = (handle: string | null | undefined) => {
    const valid = xHandle(handle);
    return valid ? `<a href="https://x.com/${valid}">@${valid}</a>` : "Unknown (not supplied)";
  };
  const body = (text: string) => `<p>${escapeHtml(text).replace(/\r?\n/g, "<br>")}</p>`;
  let html = `<p><strong>${post.isRepost ? "Original X author" : "X author"}:</strong> ${label(post.author)}`;
  if (post.isRepost) html += ` · <strong>Reposted by:</strong> ${label(post.reposter)}`;
  html += `</p>${body(post.text)}`;
  if (post.quoted) {
    html += `<blockquote><p><strong>Quoted X author:</strong> ${label(post.quoted.author)}</p>${body(post.quoted.text)}`;
    if (/^\d+$/.test(post.quoted.id)) html += `<p><a href="https://x.com/i/status/${post.quoted.id}">Original quoted post</a></p>`;
    html += "</blockquote>";
  } else if (post.quoteUnavailable) {
    html += "<p>Quoted post unavailable; its author and content are unknown.</p>";
  }
  return html;
}

export const X_RECAP_ATTRIBUTION_RULE = `\n\nX SOURCE ATTRIBUTION:
- When a recap bullet uses a specific X post's claim, analysis or commentary, include the supported @handle inline beside that claim (for example: "**@handle** argues that … [[N]]"). Keep normal numbered citations too; a handle does not replace the source reference.
- Apply this to native X sources AND X findings inside Agent News/Grokbot reports. Preserve the handle explicitly attached to that finding, not just any handle mentioned nearby. Do not force a handle onto non-X research.
- Respect stored "X author", "Original X author", "Reposted by" and "Quoted X author" labels. Attribute original claims to the original author; identify the reposter only as a reposter if useful. Keep a quoting author's own commentary separate from the quoted author's claim.
- Older native X records may lack author metadata. Their feed title or URL can identify a reposter, not necessarily the author. Never infer original authorship from the feed, URL or a mere @mention. If attribution is missing or ambiguous, omit the handle or say "author unavailable"; never invent it.
- An X News aggregate may have no single author. Use individual handles only where supplied evidence ties the specific claim to that post. For multi-source bullets, attach each handle to its own contribution rather than crediting everyone with the whole bullet.
- Handles are attribution, not verification or endorsement. Preserve uncertainty, source placement and deduplication.`;

export function xRecapAttributionRule(articles: { feed_type?: string }[]): string {
  return articles.some(a => a.feed_type === "x" || a.feed_type === "agent_news") ? X_RECAP_ATTRIBUTION_RULE : "";
}
