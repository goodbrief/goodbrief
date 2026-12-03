import {
  Bot,
  BookOpen,
  Globe,
  Headphones,
  LineChart,
  Linkedin,
  Mail,
  NotebookPen,
  Rss,
  Twitter,
  Youtube,
} from "lucide-react";
import { createElement } from "react";

const PLATFORM_ICONS: Record<string, { icon: typeof Globe; color: string }> = {
  "youtube.com": { icon: Youtube, color: "text-red-500" },
  "youtu.be": { icon: Youtube, color: "text-red-500" },
  "twitter.com": { icon: Twitter, color: "text-sky-500" },
  "x.com": { icon: Twitter, color: "text-sky-500" },
  "linkedin.com": { icon: Linkedin, color: "text-blue-600" },
};

export interface SourceIconContext {
  feedType?: string | null;
  contentSource?: string | null;
}

const SOURCE_TYPE_ICONS: Record<string, { icon: typeof Globe; color: string; label: string }> = {
  story: { icon: BookOpen, color: "text-primary", label: "Story update" },
  agent_news: { icon: Bot, color: "text-primary", label: "Agent News" },
  youtube: { icon: Youtube, color: "text-red-500", label: "YouTube" },
  podcast: { icon: Headphones, color: "text-primary", label: "Podcast" },
  newsletter: { icon: Mail, color: "text-amber-600", label: "Newsletter" },
  publication: { icon: BookOpen, color: "text-emerald-600", label: "Publication" },
  x: { icon: Twitter, color: "text-sky-500", label: "X" },
  crawler: { icon: Bot, color: "text-violet-500", label: "Crawler" },
  polymarket: { icon: LineChart, color: "text-orange-500", label: "Prediction" },
  notes: { icon: NotebookPen, color: "text-muted-foreground", label: "Note" },
  rss: { icon: Rss, color: "text-muted-foreground", label: "RSS feed" },
  web: { icon: Globe, color: "text-muted-foreground", label: "Web" },
};

function effectiveSourceType({ feedType, contentSource }: SourceIconContext): string | null {
  if (feedType && SOURCE_TYPE_ICONS[feedType]) return feedType;
  if (contentSource === "agent_news") return "agent_news";
  if (contentSource === "story_update") return "story";
  if (contentSource === "youtube") return "youtube";
  if (contentSource === "podcast") return "podcast";
  if (contentSource === "newsletter") return "newsletter";
  if (contentSource === "publication") return "publication";
  if (contentSource === "note") return "notes";
  return null;
}

/** Feed type is authoritative: podcast episode pages and newsletter pseudo-URLs
 * do not identify their source kind from the hostname. URL platform detection
 * remains the fallback for legacy rows that do not carry feed_type. */
export function getSourceIcon(url: string, context: SourceIconContext = {}) {
  const sourceType = effectiveSourceType(context);
  if (sourceType) {
    const { icon, color } = SOURCE_TYPE_ICONS[sourceType];
    return createElement(icon, { className: `w-3 h-3 ${color} flex-shrink-0`, "aria-hidden": true });
  }
  try {
    const hostname = new URL(url).hostname.replace("www.", "");
    for (const [domain, { icon, color }] of Object.entries(PLATFORM_ICONS)) {
      if (hostname === domain || hostname.endsWith(`.${domain}`)) {
        return createElement(icon, { className: `w-3 h-3 ${color} flex-shrink-0`, "aria-hidden": true });
      }
    }
    return createElement(Globe, { className: "w-3 h-3 text-muted-foreground flex-shrink-0", "aria-hidden": true });
  } catch {
    return null;
  }
}

/** Keep the hostname for normal links, but provide a readable label for source
 * types whose article URLs are synthetic or absent (newsletters, notes, etc.). */
export function getSourceLabel(url: string, context: SourceIconContext = {}): string | null {
  if (/^https?:\/\//i.test(url || "")) {
    try { return new URL(url).hostname.replace(/^www\./, ""); } catch { /* fall through */ }
  }
  const sourceType = effectiveSourceType(context);
  return sourceType ? SOURCE_TYPE_ICONS[sourceType].label : null;
}

export function isYouTubeUrl(url: string): string | null {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    let id = "";
    if (host === "youtu.be") {
      id = u.pathname.split("/").filter(Boolean)[0] || "";
    } else if (host === "youtube.com" || host === "m.youtube.com" || host === "youtube-nocookie.com") {
      if (u.pathname === "/watch") id = u.searchParams.get("v") || "";
      else id = u.pathname.match(/^\/(?:embed|shorts|live)\/([^/?#]+)/)?.[1] || "";
    }
    return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** Find safe, unique YouTube video ids in stored article HTML or plain text. */
export function extractYouTubeVideoIds(content: string | null | undefined, limit = 3): string[] {
  if (!content) return [];
  const candidates = content.replace(/&amp;/gi, "&").match(/https?:\/\/[^\s<>"']+/gi) || [];
  const ids: string[] = [];
  for (const candidate of candidates) {
    const id = isYouTubeUrl(candidate.replace(/[),.;]+$/g, ""));
    if (id && !ids.includes(id)) ids.push(id);
    if (ids.length >= limit) break;
  }
  return ids;
}
