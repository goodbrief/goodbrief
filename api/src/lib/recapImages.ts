import { inertDom } from "./inertDom.js";
import { escapeHtml } from "./html.js";

export interface RecapPhoto { url: string; caption?: string; alt?: string; portrait?: boolean }
export interface RecapVisuals { imageUrl?: string; imageUrls?: string[]; gallery?: RecapPhoto[] }

/** Only public X photographs supplied IN the report, never post/page links,
 * arbitrary hosts, credentials, private attachments, SVG or invented URLs. */
export function suppliedXPhotoUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.hostname !== "pbs.twimg.com" || url.port || url.username || url.password || url.hash) return null;
    if (!/^\/(?:media\/|news_img\/\d+\/)[\w.-]+$/.test(url.pathname)) return null;
    const format = url.searchParams.get("format") || url.pathname.split(".").pop();
    if (!format || !/^(?:jpg|jpeg|png|webp)$/i.test(format)) return null;
    if ([...url.searchParams.keys()].some(key => !["format", "name"].includes(key))) return null;
    return url.href;
  } catch { return null; }
}

/** Deliberately narrow inline Markdown images + inert HTML img elements.
 * Links in prose, code blocks/comments and raw external instructions are not
 * image authority. Existing parser dependency, with no scripts/resources. */
export function suppliedXPhotos(content: string, title: string): RecapPhoto[] {
  const clean = content.replace(/<!--[\s\S]*?-->|```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`/g, "");
  const html = clean.replace(/!\[((?:\\.|[^\]\\]){0,500})\]\(\s*(?:<(https:\/\/[^>\s]{1,2048})>|(https:\/\/[^\s)]{1,2048}))(?:\s+["'][^\n]{0,300}?["'])?\s*\)/g,
    (_match, label: string, bracketed: string, plain: string) => `<img src="${escapeHtml(bracketed || plain)}" alt="${escapeHtml(label.replace(/\\([[\]\\])/g, "$1"))}">`);
  const dom = new (inertDom())(html);
  try {
    dom.window.document.querySelectorAll("script,style,template,noscript").forEach(node => node.remove());
    const photos: RecapPhoto[] = [], seen = new Set<string>();
    for (const img of dom.window.document.querySelectorAll("img")) {
      const url = suppliedXPhotoUrl(img.getAttribute("src") || "");
      if (!url || seen.has(url)) continue;
      seen.add(url);
      const caption = (img.getAttribute("alt") || "").trim().slice(0, 500);
      photos.push({ url, ...(caption ? { caption } : {}), alt: caption || title });
      if (photos.length === 4) break;
    }
    return photos;
  } finally { dom.window.close(); }
}

/** Email-safe shared gallery primitive; no generated/model-authored markup. */
export function renderRecapEmailGallery(items: RecapPhoto[]): string {
  const caption = (photo: RecapPhoto) => photo.caption ? `<div style="font-size:12px;color:#666;line-height:1.4;margin:4px 0 0">${escapeHtml(photo.caption)}</div>` : "";
  const image = (photo: RecapPhoto) => `<img src="${escapeHtml(photo.url)}" alt="${escapeHtml(photo.alt || photo.caption || "")}" style="width:100%;height:auto;border-radius:6px;display:block">${caption(photo)}`;
  const blocks: string[] = [];
  for (let index = 0; index < items.length; index++) {
    const photo = items[index];
    if (photo.portrait && items[index + 1]?.portrait) {
      blocks.push(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin-top:10px;table-layout:fixed;border-collapse:collapse"><tr><td width="50%" style="padding-right:5px;vertical-align:top">${image(photo)}</td><td width="50%" style="padding-left:5px;vertical-align:top">${image(items[++index])}</td></tr></table>`);
    } else blocks.push(`<div style="margin-top:10px">${image(photo)}</div>`);
  }
  return blocks.join("\n");
}
