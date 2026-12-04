import { marked, Renderer } from "marked";
import DOMPurify from "dompurify";

// Custom renderer that opens all links in a new tab
const renderer = new Renderer();
renderer.link = ({ href, title, tokens }) => {
  const text = tokens.map(t => t.raw ?? ("text" in t ? t.text : "") ?? "").join("");
  const titleAttr = title ? ` title="${title}"` : "";
  return `<a href="${href}"${titleAttr} target="_blank" rel="noopener noreferrer">${text}</a>`;
};

marked.use({ renderer });

export { marked };

/** Parse markdown to HTML with links opening in new tabs. */
export function parseMarkdown(content: string, opts?: { breaks?: boolean; gfm?: boolean; renderer?: Renderer }): string {
  return marked.parse(content, { breaks: true, gfm: true, ...opts }) as string;
}

/**
 * Patch raw HTML so all <a> tags open in a new tab.
 * Use this for AI-generated HTML content (ai_summary, article content, etc.)
 */
export function addTargetBlank(html: string): string {
  return html.replace(/<a\s/gi, '<a target="_blank" rel="noopener noreferrer" ');
}

/** Sanitize HTML to prevent XSS. Allows safe tags/attributes only. */
export function sanitizeHtml(html: string): string {
  return DOMPurify.sanitize(html, {
    ADD_ATTR: ["target", "rel"],
  });
}

