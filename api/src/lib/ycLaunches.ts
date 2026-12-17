import { parseArticleDate, type ParsedArticle } from "./xml.js";
import { normalizePreviewText, truncatePreview } from "./previewText.js";

export const YC_LAUNCHES_URL = "https://www.ycombinator.com/launches";

export function isYcLaunchesUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    const hostname = url.hostname.toLowerCase().replace(/^www\./, "");
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    return url.protocol === "https:" && hostname === "ycombinator.com" && pathname === "/launches";
  } catch {
    return false;
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function cleanString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function renderPlainTextBody(value: unknown): string[] {
  const body = cleanString(value);
  if (!body) return [];
  return body
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`);
}

function safeHttpUrl(value: unknown, allowedHost?: string): string | null {
  const raw = cleanString(value);
  if (!raw) return null;
  try {
    const url = new URL(raw, YC_LAUNCHES_URL);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (allowedHost && url.hostname.toLowerCase().replace(/^www\./, "") !== allowedHost) return null;
    return url.href;
  } catch {
    return null;
  }
}

function launchUrl(hit: Record<string, unknown>): string | null {
  const searchPath = safeHttpUrl(hit.search_path, "ycombinator.com");
  if (searchPath && new URL(searchPath).pathname.startsWith("/launches/")) return searchPath;
  const slug = cleanString(hit.slug);
  return slug ? `${YC_LAUNCHES_URL}/${encodeURIComponent(slug)}` : null;
}

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

/** Extract only canonical YouTube video URLs from a YC launch detail response. */
export function extractYcLaunchYoutubeUrls(html: string, limit = 3): string[] {
  const ids: string[] = [];
  const videoPattern = /https?:\/\/(?:www\.|m\.)?(?:youtu\.be\/|(?:youtube\.com|youtube-nocookie\.com)\/(?:watch\?(?:[^\s<>"']*?(?:&|\\u0026))?v=|embed\/|shorts\/|live\/))([A-Za-z0-9_-]{11})/gi;
  let match: RegExpExecArray | null;
  while ((match = videoPattern.exec(html)) !== null) {
    const id = YOUTUBE_ID.test(match[1]) ? match[1] : null;
    if (id && !ids.includes(id)) ids.push(id);
    if (ids.length >= limit) break;
  }
  return ids.map((id) => `https://www.youtube.com/watch?v=${id}`);
}

export function appendVideoLinks(content: string, urls: string[]): string {
  if (urls.length === 0) return content;
  const links = urls.map((url, index) =>
    `<a href="${escapeHtml(url)}">${urls.length === 1 ? "Watch launch video" : `Watch launch video ${index + 1}`}</a>`,
  );
  return [content, `<p><strong>Video:</strong> ${links.join(" · ")}</p>`].filter(Boolean).join("\n");
}

function renderContent(hit: Record<string, unknown>, company: Record<string, unknown>): string {
  const tagline = cleanString(hit.tagline);
  const companyName = cleanString(company.name);
  const companyUrl = safeHttpUrl(company.url);
  const batch = cleanString(company.batch);
  const industry = cleanString(company.industry);
  const tags = Array.isArray(company.tags)
    ? company.tags.map(cleanString).filter(Boolean).slice(0, 20)
    : [];
  const parts: string[] = [];

  if (tagline) parts.push(`<p><strong>${escapeHtml(tagline)}</strong></p>`);
  parts.push(...renderPlainTextBody(hit.body));
  if (companyName) {
    const companyLabel = companyUrl
      ? `<a href="${escapeHtml(companyUrl)}">${escapeHtml(companyName)}</a>`
      : escapeHtml(companyName);
    parts.push(`<p><strong>Company:</strong> ${companyLabel}</p>`);
  }
  if (batch) parts.push(`<p><strong>YC batch:</strong> ${escapeHtml(batch)}</p>`);
  if (industry) parts.push(`<p><strong>Industry:</strong> ${escapeHtml(industry)}</p>`);
  if (tags.length) parts.push(`<p><strong>Tags:</strong> ${tags.map(escapeHtml).join(", ")}</p>`);
  return parts.join("\n");
}

/** Convert YC's public /launches JSON response into ordinary GoodBrief articles. */
export function parseYcLaunchesJson(payload: string): ParsedArticle[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as { hits?: unknown[] }).hits)) return [];

  const articles: ParsedArticle[] = [];
  for (const candidate of (parsed as { hits?: unknown[] }).hits) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
    const hit = candidate as Record<string, unknown>;
    const company = hit.company && typeof hit.company === "object" && !Array.isArray(hit.company)
      ? hit.company as Record<string, unknown>
      : {};
    const url = launchUrl(hit);
    const title = cleanString(hit.title) || cleanString(company.name);
    if (!url || !title) continue;

    const tagline = cleanString(hit.tagline);
    const companyName = cleanString(company.name);
    const excerpt = truncatePreview(normalizePreviewText(tagline || companyName || title), 240);
    articles.push({
      title,
      excerpt,
      content: renderContent(hit, company),
      url,
      image_url: safeHttpUrl(company.logo),
      ...parseArticleDate(cleanString(hit.created_at)),
    });
  }
  return articles;
}
