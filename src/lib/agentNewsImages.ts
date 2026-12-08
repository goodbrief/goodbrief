import { Renderer } from "marked";
import { http } from "./http";
import { isAppCachedImageUrl, parseMarkdown } from "./markdownUtils";

interface ArticleFile {
  id: string;
  file_name: string;
  mime_type: string;
}

const attachmentUri = /^goodbrief:\/\/article_attachment\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// Resolve image tokens only. Code samples, links and surrounding prose keep
// the author's text, and unresolved or arbitrary external image targets never
// auto-load as <img>.
export function renderAgentNewsMarkdown(markdown: string, urls = new Map<string, string>()) {
  const targets = new Set<string>();
  const renderer = new Renderer();
  const image = renderer.image.bind(renderer);
  renderer.image = token => {
    const href = token.href;
    if (isAppCachedImageUrl(href)) return image(token);
    const uri = attachmentUri.test(href);
    const bareName = href.length <= 200 && !/[/\\]/.test(href) && /\.(?:png|jpe?g|webp)$/i.test(href);
    if (uri || bareName) {
      const key = uri ? href.toLowerCase() : href;
      targets.add(key);
      const url = urls.get(key);
      if (url) return image({ ...token, href: url });
    }
    return renderer.text({ type: "text", raw: token.raw, text: token.text });
  };
  return { targets, html: parseMarkdown(markdown, { renderer }) };
}

export async function resolveArticleImages(articleId: string, targets: Set<string>, signal: AbortSignal) {
  const base = `/api/articles/${articleId}/attachments`;
  const options = { signal, timeoutMs: 15_000 };
  const files = await http.get<ArticleFile[]>(base, options).catch(() => []);
  const urls = new Map<string, string>();
  await Promise.all(files.map(async file => {
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.mime_type)) return;
    const uri = `goodbrief://article_attachment/${file.id}`;
    const byName = targets.has(file.file_name) && files.filter(other => other.file_name === file.file_name).length === 1;
    if (!byName && !targets.has(uri)) return;
    const result = await http.get<{ url: string }>(`${base}/${file.id}/inline-image`, options).catch(() => null);
    if (result?.url?.startsWith("https://")) {
      urls.set(uri, result.url);
      if (byName) urls.set(file.file_name, result.url);
    }
  }));
  return urls;
}
