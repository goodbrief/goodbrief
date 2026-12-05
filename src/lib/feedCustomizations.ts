import type { FeedExtractionConfig } from "@/types/rss";
import { newsletters } from "@/adapters/registry";
// Catalog of optional per-feed integrations the settings UI knows about.
//
// Two tiers:
//   1. INTEGRATIONS  — capabilities that span feeds: proxy fetchers (Bright Data,
//                      Firecrawl), image-URL rewriters (Rokka, IL). Surfaced in
//                      Settings → Sources & feeds → Integrations, configured globally per feed.
//   2. DEEP_HANDLERS — post-ingestion transformations that are not feed sync
//                      adapters.
//
// This is metadata only — it does NOT execute anything. Runtime source adapters
// are authoritative in api/src/feeds/registry.ts and fetched from /api/feeds/adapters;
// publication sub-adapters are authoritative in publicationSources.ts.

export type IntegrationId = "brightdata" | "firecrawl" | "article_hydration" | "rokka" | "il";

export interface IntegrationDef {
  id: IntegrationId;
  category: "proxy_fetcher" | "article_pipeline" | "image_provider";
  name: string;
  shortDescription: string;
  details: string;
  /** Cloud Secret Manager key the backend reads. */
  apiKeySecret?: string;
  /** User-facing credential ownership requirement. */
  credentialRequirement?: string;
  /** Per-call cost as a human-readable string. */
  costPerCall?: string;
  /** Whether this integration handles binary content (images). */
  supportsBinary: boolean;
  /** extraction_config keys the feed-level UI uses to opt into this integration. */
  feedKeys: string[];
  /** Where the implementation lives — for the developer reading the panel. */
  codePath: string;
}

export const INTEGRATIONS: IntegrationDef[] = [
  {
    id: "brightdata",
    category: "proxy_fetcher",
    name: "Bright Data Web Unlocker",
    shortDescription: "Residential-proxy fetcher for hosts that block datacenter IPs (AS15169, etc.)",
    details:
      "Routes feed XML and binary images through Bright Data's residential pool. The current default for any " +
      "blocked feed. Opt-in by feed via fetch_via='brightdata'. Pair with min_hours_between_syncs to throttle. " +
      "Every request uses the feed owner's personal Bright Data key; GoodBrief has no shared fallback.",
    credentialRequirement: "Personal Bright Data key (Settings → Connections → Provider keys)",
    costPerCall: "~$0.0015 / successful request (CPM $1.50)",
    supportsBinary: true,
    feedKeys: ["fetch_via", "min_hours_between_syncs"],
    codePath: "api/src/lib/brightdata.ts, api/src/lib/imageCache.ts",
  },
  {
    id: "article_hydration",
    category: "article_pipeline",
    name: "Full Article Hydration",
    shortDescription:
      "Generic per-article page-fetch + body extraction + image rehosting. Replaces the RSS description with the source page's curated text and gallery.",
    details:
      "Generic capability. Per article: fetches the source URL, extracts the body via content_selector " +
      "(default heuristic: <article>/<main>/.content/<body>), picks the top N images, rehosts each through the GCS " +
      "image cache, and replaces article.content with gallery + body. Sets content_source='web' so ArticleView skips " +
      "the auto re-fetch.\n" +
      "Two fetch modes: the default routes the page + images through Bright Data (~6 BD credits/article — for hosts " +
      "that block our egress, e.g. NetCarShow with .a-b / img.pvI selectors). Set image_fetch_via='direct' for hosts " +
      "that serve publicly (e.g. SRF) — a plain SSRF-safe https fetch, NO Bright Data cost.\n" +
      "Rokka galleries (SRF): set image_providers.rokka.pattern ('…/{id}.webp'); each <figure>'s data-image-id is " +
      "resolved through it (the <img src> is a lazy placeholder), and the figcaption (caption_desc_selector / " +
      "caption_source_selector, default SRF) is captured so captions show inline, in the lightbox, and in the recap. " +
      "recap_section (e.g. 'bilder_der_woche') routes the article into its own dedicated recap photo section " +
      "(full-width photos, portraits 2-up) instead of the general news; pair with exclude_from_all to keep it out of " +
      "All Articles and the regular recap.\n" +
      "Text hydration is on by default for RSS/Atom (hydrate_content=false opts out): at sync, direct-fetch every new " +
      "article and store the readable body using the same gate as the on-open retry; no Bright Data or LLM. A failed " +
      "new item gets one later-sync retry, while legacy teasers are repaired in bounded batches; repeated failures stop " +
      "automatic retries. AI summaries require an explicit user action. content_selector starting with '.' selects by class with " +
      "balanced-tag extraction — per-feed cleanup when a site lacks semantic markup (deutsche-startups: '.imageContainer,.wysiwyg' — comma-list concatenates each selector's first match, keeping the featured image).",
    supportsBinary: true,
    feedKeys: [
      "fetch_article_images", "hydrate_content", "content_selector", "gallery_selector", "highlights_count",
      "image_fetch_via", "url_include", "url_exclude",
      "image_providers.rokka.pattern", "caption_desc_selector", "caption_source_selector", "recap_section",
    ],
    codePath: "api/src/lib/articleImages.ts, api/src/feeds/adapters/rss.ts (hydration branch), api/src/routes/digests.ts (recap_section)",
  },
  {
    id: "firecrawl",
    category: "proxy_fetcher",
    name: "Firecrawl",
    shortDescription: "HTML/JSON scraper. Primary driver for Crawler feeds; legacy fallback for proxy-fetch.",
    details:
      "Used by crawler feeds for prompt-driven diff extraction (extraction_prompt + json_schema). " +
      "Was the original proxy-fetch route for blocked RSS before Bright Data; surviving feeds still " +
      "honor fetch_via='firecrawl'. Every scrape uses the feed owner's personal key; GoodBrief has no shared fallback. Does NOT handle binary images.",
    credentialRequirement: "Personal Firecrawl key (Settings → Connections → Provider keys)",
    costPerCall: "~1 credit / scrape (plan: 1,000/month)",
    supportsBinary: false,
    feedKeys: ["fetch_via", "extraction_prompt", "json_schema"],
    codePath: "api/src/routes/feeds.ts:/crawl and :/fetch (firecrawl branch)",
  },
  {
    id: "rokka",
    category: "image_provider",
    name: "Rokka CDN rewrite",
    shortDescription: "Rewrites Rokka (files.rrd.ch) image URLs to a chosen size variant. Used by SRF-style feeds.",
    details:
      "When set on a feed, every Rokka image URL in extracted article HTML gets rewritten to the " +
      "configured pattern (with optional query suffix). Lets us pull e.g. 1200px hero variants instead of the " +
      "tiny thumbnails most CMSes embed by default.",
    feedKeys: ["image_providers.rokka.pattern", "image_providers.rokka.append"],
    supportsBinary: false,
    codePath: "api/src/routes/articles.ts:applyExtractionConfig (rokka branch)",
  },
  {
    id: "il",
    category: "image_provider",
    name: "ImageLoader (IL) CDN rewrite",
    shortDescription: "Same shape as Rokka but for the IL image transform used by some Swiss publishers.",
    details:
      "Per-feed pattern + append parameters drive the URL rewrite in extracted HTML. Use when a " +
      "publisher's image CDN exposes size variants via URL path or query string and the RSS feed " +
      "only links the smallest variant.",
    feedKeys: ["image_providers.il.pattern", "image_providers.il.append"],
    supportsBinary: false,
    codePath: "api/src/routes/articles.ts:applyExtractionConfig (il branch)",
  },
];


export interface DeepHandlerDef {
  id: string;
  name: string;
  appliesTo: string;
  description: string;
  codePath: string;
  /** Whether this handler stores its data in a dedicated table (vs just articles). */
  hasDedicatedSchema: boolean;
}

export const DEEP_HANDLERS = newsletters.map(n => n.catalog);

// Lookup helpers used by Settings → Sources & feeds → Integrations + FeedManager Advanced.

export function getIntegration(id: IntegrationId): IntegrationDef | undefined {
  return INTEGRATIONS.find((i) => i.id === id);
}

export function integrationsByCategory(category: IntegrationDef["category"]): IntegrationDef[] {
  return INTEGRATIONS.filter((i) => i.category === category);
}

/** True if the feed's extraction_config opts into the given integration. */
export function feedUsesIntegration(extractionConfig: FeedExtractionConfig | null | undefined, id: IntegrationId): boolean {
  const cfg = extractionConfig || {};
  if (id === "brightdata") return cfg.fetch_via === "brightdata";
  if (id === "firecrawl") return cfg.fetch_via === "firecrawl" || cfg.fetch_via_firecrawl === true;
  if (id === "rokka") return !!cfg.image_providers?.rokka;
  if (id === "il") return !!cfg.image_providers?.il;
  return false;
}
