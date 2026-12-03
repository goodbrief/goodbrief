import { formatDistanceToNow } from "date-fns";
import { previewText, normalizePreviewText, truncatePreview } from "../../api/src/lib/previewText";

export function plainExcerpt(raw: string, maxLen = 200): string {
  return truncatePreview(normalizePreviewText(raw), maxLen);
}

export function timeAgo(dateStr: string): string {
  return formatDistanceToNow(new Date(dateStr), { addSuffix: true });
}

/** Strip HTML tags and decode common HTML entities from a string */
export function cleanExcerpt(raw: string, sourceType?: string): string {
  if (["youtube", "x", "notes", "publication", "polymarket"].includes(sourceType || "")) {
    return normalizePreviewText(raw);
  }
  return previewText(raw, (html) => {
    const template = document.createElement("template");
    template.innerHTML = html; // inert; only text leaves the shared extractor
    return template.content;
  });
}

export async function shareArticle(title: string, url: string) {
  if (navigator.share) {
    try {
      await navigator.share({ title, url });
    } catch {
      // User cancelled or share failed silently
    }
  } else {
    await navigator.clipboard.writeText(url);
  }
}

export function parseOPML(xmlString: string): { title: string; url: string; category: string }[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlString, "text/xml");
  const outlines = doc.querySelectorAll("outline[xmlUrl], outline[xmlurl]");
  const feeds: { title: string; url: string; category: string }[] = [];

  outlines.forEach((outline) => {
    const url = outline.getAttribute("xmlUrl") || outline.getAttribute("xmlurl") || "";
    const title = outline.getAttribute("title") || outline.getAttribute("text") || url;
    const parent = outline.parentElement;
    const category = parent?.getAttribute("title") || parent?.getAttribute("text") || "Uncategorized";
    if (url) {
      feeds.push({ title, url, category });
    }
  });

  return feeds;
}
