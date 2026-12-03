import { stripHtml, type ParsedArticle } from "./xml.js";

export type FeedHydrationMode =
  | "article_pages"
  | "feed_content"
  | "known_incompatible";

export interface FeedHydrationPolicy {
  hydrateContent: boolean;
  mode: FeedHydrationMode;
  reason: string;
  automatic: boolean;
}

interface HydrationPolicyInput {
  feedUrl: string;
  articles?: Pick<ParsedArticle, "content" | "url">[];
  explicitHydrateContent?: unknown;
}

const KNOWN_INCOMPATIBLE_FEEDS: Array<{
  matches: (url: URL) => boolean;
  reason: string;
}> = [
  {
    matches: (url) => url.hostname.replace(/^www\./, "") === "techmeme.com",
    reason: "Techmeme supplies the useful story context in its feed and blocks automated article-page extraction.",
  },
  {
    matches: (url) => url.hostname === "feeds.finance.yahoo.com",
    reason: "Yahoo Finance ticker feeds aggregate links from other publishers; fetching every linked page would add load without improving the ticker feed.",
  },
  {
    matches: (url) => url.hostname === "news.google.com" && url.pathname.startsWith("/rss"),
    reason: "Google News is a link aggregator whose redirect URLs are not stable article pages for extraction.",
  },
];

function parsedUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function feedAlreadyHasArticleBodies(articles: Pick<ParsedArticle, "content" | "url">[]): boolean {
  const samples = articles
    .slice(0, 8)
    .map((article) => stripHtml(article.content || "").length)
    .filter((length) => length > 0);
  if (samples.length < 2) return false;

  // A single unusually long item (or an HTML-heavy footer) should not classify
  // an entire feed as full text. Require a clear majority of recent entries to
  // contain article-sized prose.
  const substantial = samples.filter((length) => length >= 1_200).length;
  return substantial >= Math.max(2, Math.ceil(samples.length * 0.6));
}

export function resolveFeedHydrationPolicy(input: HydrationPolicyInput): FeedHydrationPolicy {
  if (typeof input.explicitHydrateContent === "boolean") {
    return {
      hydrateContent: input.explicitHydrateContent,
      mode: input.explicitHydrateContent ? "article_pages" : "feed_content",
      reason: input.explicitHydrateContent
        ? "Full article-page fetching was explicitly enabled for this feed."
        : "Full article-page fetching was explicitly disabled for this feed.",
      automatic: false,
    };
  }

  const feedUrl = parsedUrl(input.feedUrl);
  if (feedUrl) {
    const known = KNOWN_INCOMPATIBLE_FEEDS.find((entry) => entry.matches(feedUrl));
    if (known) {
      return {
        hydrateContent: false,
        mode: "known_incompatible",
        reason: known.reason,
        automatic: true,
      };
    }
  }

  if (input.articles && feedAlreadyHasArticleBodies(input.articles)) {
    return {
      hydrateContent: false,
      mode: "feed_content",
      reason: "Recent feed entries already contain substantial article bodies, so separate page fetching is unnecessary.",
      automatic: true,
    };
  }

  return {
    hydrateContent: true,
    mode: "article_pages",
    reason: "The feed appears to contain excerpts, so GoodBrief will fetch each new article page directly for readable full text.",
    automatic: true,
  };
}

export function hydrationPolicyConfig(policy: FeedHydrationPolicy): Record<string, unknown> {
  return {
    hydrate_content: policy.hydrateContent,
    hydration_policy_auto: policy.automatic,
    hydration_policy_mode: policy.mode,
    hydration_policy_reason: policy.reason,
  };
}
