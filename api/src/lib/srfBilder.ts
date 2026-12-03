export const SRF_BILDER_FEED_URL = "https://www.srf.ch/news/bnf/rss/19032223";
export const SRF_BILDER_SUBTYPE = "srf_bilder_der_woche";

export const SRF_BILDER_EXTRACTION_CONFIG = {
  url_include: "bilder-der-woche",
  image_fetch_via: "direct",
  fetch_article_images: true,
  gallery_selector: "figure.image-figure",
  highlights_count: 14,
  image_providers: {
    rokka: {
      pattern: "https://www.srf.ch/static/cms/images/1280w/{id}.webp",
    },
  },
  recap_section: "bilder_der_woche",
} as const;

export function isSrfBilderFeedUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    const hostname = url.hostname.toLowerCase().replace(/^www\./, "");
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    return url.protocol === "https:"
      && hostname === "srf.ch"
      && pathname === "/news/bnf/rss/19032223";
  } catch {
    return false;
  }
}
export function withSrfBilderConfig(existing: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const current = existing || {};
  const currentProviders = current.image_providers && typeof current.image_providers === "object"
    ? current.image_providers as Record<string, unknown>
    : {};
  return {
    ...current,
    ...SRF_BILDER_EXTRACTION_CONFIG,
    image_providers: {
      ...currentProviders,
      ...SRF_BILDER_EXTRACTION_CONFIG.image_providers,
    },
  };
}
